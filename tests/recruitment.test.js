"use strict";
const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const jwt=require('jsonwebtoken');
const express=require('express');
const {PGlite}=require('@electric-sql/pglite');
const {createRecruitmentService,config}=require('../src/services/recruitmentService');
const {createRecruitmentRouter}=require('../src/routes/recruitment');
const {validateBytes,storageConfig}=require('../src/services/recruitmentStorage');
const V=require('../src/services/recruitmentValidation');
let db,service,server,base,emails,storageCalls,failMail,failUpload;
const env={ENABLE_RECRUITMENT:'true',JWT_SECRET:'test-secret-'.repeat(5),RESEND_API_KEY:'test',RESEND_FROM_EMAIL:'Scrubado <notifications@example.com>',
  RECRUITMENT_APP_ORIGIN:'http://localhost:8888',R2_ENDPOINT:'https://example.r2.cloudflarestorage.com',R2_BUCKET_NAME:'test',R2_ACCESS_KEY_ID:'test',R2_SECRET_ACCESS_KEY:'test'};
function adapt(result){return {...result,rowCount:result.affectedRows??result.rows.length};}
const pool={query:async(sql,args)=>adapt(await db.query(sql,args)),connect:async()=>({query:pool.query,release(){}})};
const storage={signUpload:async(...args)=>{storageCalls.push(['sign',...args]);return 'https://example.r2.cloudflarestorage.com/test?signature=test';},
  finalize:async file=>{if(failUpload)throw new Error('storage unavailable');storageCalls.push(['finalize',file.id]);return `applications/${file.application_id}/files/${randomUUID()}`;},
  remove:async key=>storageCalls.push(['remove',key]),download:async key=>{storageCalls.push(['download',key]);return 'https://example.r2.cloudflarestorage.com/private?signature=test';}};
before(async()=>{
  db=new PGlite();await db.waitReady;
  await db.exec("CREATE TABLE public.schema_migrations(version text PRIMARY KEY); INSERT INTO public.schema_migrations VALUES ('012');");
  await db.exec(fs.readFileSync(require('node:path').join(__dirname,'../scripts/012-cleaner-applications.sql'),'utf8'));
  service=createRecruitmentService({pool,env,storage:()=>storage,sendEmail:async message=>{emails.push(message);if(failMail)throw new Error('provider secret detail');return {id:'mail'};}});
  const app=express();app.use(express.json());
  app.use('/api/recruitment',createRecruitmentRouter({service,env,authenticateAdmin:(req,res,next)=>req.get('authorization')==='Bearer admin-test'?next():res.status(403).json({error:'Denied'})}));
  server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));base=`http://127.0.0.1:${server.address().port}/api/recruitment`;
});
after(async()=>{if(server)await new Promise(resolve=>server.close(resolve));if(db)await db.close();});
beforeEach(async()=>{emails=[];storageCalls=[];failMail=false;failUpload=false;await db.exec('TRUNCATE public.cleaner_applications CASCADE');env.ENABLE_RECRUITMENT='true';});
function rawToken(){return /#verify=([0-9a-f]{64})/.exec(emails.at(-1).text)[1];}
async function applicant(email='test@example.com'){
  await service.begin({email,consent:true});const raw=rawToken();const verified=await service.verify({token:raw});
  const id=await service.authenticate(`Bearer ${verified.access_token}`);return {id,raw,token:verified.access_token};
}
function fullData(){return {first_name:'Test',last_name:'Applicant',phone:'4015550100',city:'Pawtucket',postal_code:'02860',bio:'Reliable cleaner',work_history:'Household cleaning',interview_availability:'Weekday afternoons',available_start_date:'2027-01-10',state:'RI',preferred_contact:'email',experience:'none',preferred_hours:'flexible',reliable_transportation:'yes',has_supplies:'yes',service_areas:['Pawtucket'],available_days:['monday'],specialties:['learning'],...Object.fromEntries(V.agreements.map(x=>[x,true]))};}
async function request(path,method='GET',body,token,origin=env.RECRUITMENT_APP_ORIGIN){
  const headers={Origin:origin};if(body!==undefined)headers['Content-Type']='application/json';if(token)headers.Authorization=`Bearer ${token}`;
  const response=await fetch(base+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,data:await response.json(),headers:response.headers};
}
test('complete database flow: draft, verified session, saved data, upload, submit, read-only review',async()=>{
  const a=await applicant('TEST@example.com');let state=await service.read(a.id);
  assert.equal(state.application.email,'test@example.com');assert.equal(state.application.status,'draft');
  const saved=await service.save(a.id,{data:fullData(),revision:state.application.revision});
  await assert.rejects(service.submit(a.id,{revision:saved.revision}),/headshot/);
  const upload=await service.signUpload(a.id,{kind:'headshot',name:'photo.png',size:100});
  await assert.rejects(service.submit(a.id,{revision:saved.revision}),/headshot/);
  await service.complete(a.id,upload.id);await service.complete(a.id,upload.id);
  assert.equal(storageCalls.filter(x=>x[0]==='finalize').length,1);
  assert.equal(storageCalls.filter(x=>x[0]==='remove').length,1);
  const submitted=await service.submit(a.id,{revision:saved.revision});assert.equal(submitted.status,'submitted');
  assert.equal((await service.submit(a.id,{})).status,'submitted');
  await assert.rejects(service.save(a.id,{data:fullData(),revision:saved.revision}),/already been submitted/);
  await assert.rejects(service.signUpload(a.id,{kind:'resume',name:'resume.pdf',size:100}),/already been submitted/);
  assert.equal((await service.list()).applications.length,1);
  assert.match((await service.download(a.id,upload.id)).url,/private/);
  const record=await pool.query('SELECT object_key FROM public.cleaner_application_files WHERE id=$1',[upload.id]);
  assert.match(record.rows[0].object_key,/\/files\//);
  assert.equal(JSON.stringify(await service.read(a.id)).includes('object_key'),false);
});
test('tokens are hashed, single use, expiring, and sessions have a separate audience',async()=>{
  const a=await applicant();
  const row=(await pool.query('SELECT token_hash FROM public.cleaner_application_verifications')).rows[0];
  assert.notEqual(row.token_hash,a.raw);assert.match(row.token_hash,/^[0-9a-f]{64}$/);
  await assert.rejects(service.verify({token:a.raw}),/already been used/);
  const customer=jwt.sign({sid:randomUUID()},env.JWT_SECRET,{issuer:'scrubado-api',audience:'scrubado-customer',subject:a.id});
  await assert.rejects(service.authenticate('Bearer '+customer),/session has expired/);
  await service.begin({email:'expired@example.com',consent:true});const expired=rawToken();
  await pool.query("UPDATE public.cleaner_application_verifications SET created_at=now()-interval '2 hours',expires_at=now()-interval '1 hour' WHERE consumed_at IS NULL");
  await assert.rejects(service.verify({token:expired}),/expired/);
});
test('saved drafts resume via a fresh email link; drafts do not appear in review',async()=>{
  const a=await applicant();let state=await service.read(a.id);
  await service.save(a.id,{data:{bio:'Saved draft'},revision:state.application.revision});
  await pool.query("UPDATE public.cleaner_application_verifications SET created_at=created_at-interval '2 minutes'");
  await service.begin({email:'test@example.com',consent:true});const session=await service.verify({token:rawToken()});
  assert.equal(await service.authenticate('Bearer '+session.access_token),a.id);
  assert.equal((await service.read(a.id)).application.application_data.bio,'Saved draft');
  assert.equal((await service.list()).applications.length,0);
});
test('stale drafts cannot overwrite newer saves and user-controlled extra fields are rejected',async()=>{
  const a=await applicant();const state=await service.read(a.id);
  await service.save(a.id,{data:{bio:'new'},revision:state.application.revision});
  await assert.rejects(service.save(a.id,{data:{bio:'stale'},revision:state.application.revision}),/another tab/);
  await assert.rejects(service.save(a.id,{data:{role:'admin'},revision:state.application.revision}),/Unrecognized/);
  assert.equal((await service.read(a.id)).application.application_data.bio,'new');
});
test('verification requests have persistent cooldowns and require consent',async()=>{
  await assert.rejects(service.begin({email:'test@example.com'}),/Consent/);
  await service.begin({email:'test@example.com',consent:true});
  await assert.rejects(service.begin({email:'test@example.com',consent:true}),/wait/);
  assert.equal(emails.length,1);
});
test('unknown provider acceptance retains a usable link without claiming email success',async()=>{
  failMail=true;
  await assert.rejects(service.begin({email:'test@example.com',consent:true}),/could not confirm/);
  const result=await service.verify({token:rawToken()});assert.ok(result.access_token);
});
test('failed storage completion leaves pending metadata and cannot submit',async()=>{
  const a=await applicant();const file=await service.signUpload(a.id,{kind:'headshot',name:'a.png',size:100});
  failUpload=true;await assert.rejects(service.complete(a.id,file.id),/storage unavailable/);
  assert.equal((await service.read(a.id)).files[0].state,'pending');
});
test('attachment ownership enforced even for valid sessions',async()=>{
  const a=await applicant('a@example.com');const b=await applicant('b@example.com');
  const file=await service.signUpload(a.id,{kind:'headshot',name:'a.png',size:100});
  await assert.rejects(service.complete(b.id,file.id),/not found/);
  await assert.rejects(service.download(b.id,file.id),/not found/);
  assert.equal(storageCalls.filter(x=>x[0]==='finalize').length,0);
});
test('HTTP routes reject unauthorized admin access, missing sessions and wrong origins',async()=>{
  assert.equal((await request('/admin/applications')).status,403);
  assert.equal((await request('/me')).status,401);
  assert.equal((await request('/start','POST',{email:'test@example.com',consent:true},null,'https://evil.example')).status,403);
  const a=await applicant();const me=await request('/me','GET',undefined,a.token);
  assert.equal(me.status,200);assert.equal(me.headers.get('cache-control'),'no-store');
  assert.equal((await request('/admin/applications','GET',undefined,'admin-test')).status,200);
  assert.equal((await request('/admin/applications/'+a.id,'GET',undefined,'admin-test')).status,404);
});
test('enable flag fails closed for public and admin recruitment routes',async()=>{
  env.ENABLE_RECRUITMENT='false';
  assert.equal((await request('/config')).data.enabled,false);
  assert.equal((await request('/start','POST',{email:'a@example.com',consent:true})).status,503);
  assert.equal((await request('/admin/applications','GET',undefined,'admin-test')).status,503);
});
test('server validates allowed cities, enums, file sizes and agreements',()=>{
  assert.throws(()=>V.application({...fullData(),service_areas:['Boston']},true,[]),/service areas/);
  assert.throws(()=>V.application({...fullData(),age_confirmed:false},true,[]),/agreements/);
  assert.throws(()=>V.upload({kind:'headshot',name:'x.svg',size:10}),/supported/);
  assert.throws(()=>V.upload({kind:'resume',name:'x.pdf',size:5242881}),/5 MB/);
  assert.throws(()=>V.application({available_start_date:'2027-02-30'}),/valid start date/);
});
test('content checks reject renamed arbitrary files and fake DOCX ZIPs',async()=>{
  await assert.rejects(validateBytes(Buffer.from('not an image'),'image/png'),/file type/);
  await assert.rejects(validateBytes(Buffer.from('not a zip'),'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),/DOCX/);
  await validateBytes(Buffer.from('%PDF-1.7\n'),'application/pdf');
});
test('invalid or insecure endpoints and origin configuration fail closed',()=>{
  assert.throws(()=>storageConfig({...env,R2_ENDPOINT:'http://example.r2.cloudflarestorage.com'}));
  assert.throws(()=>storageConfig({...env,R2_ENDPOINT:'https://attacker.example'}));
  assert.throws(()=>config({...env,RECRUITMENT_APP_ORIGIN:'https://example.com/path'}));
});
test('R2 presigned uploads bind content length/type and have a short lifetime',async()=>{
  const {createStorage}=require('../src/services/recruitmentStorage');const real=createStorage(env);
  try{
    const url=new URL(await real.signUpload('applications/test/staging/file','image/png',100));
    assert.match(url.searchParams.get('X-Amz-SignedHeaders'),/content-length/);
    assert.match(url.searchParams.get('X-Amz-SignedHeaders'),/content-type/);
    assert.equal(url.searchParams.get('X-Amz-Expires'),'300');
  }finally{real.destroy();}
});
test('R2 completion validates a snapshot and stores it under an unshared final key',async()=>{
  const {createStorage}=require('../src/services/recruitmentStorage');
  const {Readable}=require('node:stream');const sent=[];
  const bytes=Buffer.from('%PDF-1.7\nTest document\n');
  const client={send:async command=>{
    sent.push(command);
    if(command.constructor.name==='GetObjectCommand')return {ContentLength:bytes.length,Body:Readable.from([bytes])};
    return {};
  },destroy(){}};
  const r2=createStorage(env,{client});const id=randomUUID();
  const key=await r2.finalize({application_id:id,object_key:`applications/${id}/staging/test`,size_bytes:bytes.length,content_type:'application/pdf'});
  assert.match(key,new RegExp(`^applications/${id}/files/`));
  assert.equal(sent[1].input.Key,key);assert.deepEqual(sent[1].input.Body,bytes);
  assert.equal(sent[1].input.ContentDisposition,'attachment');
});
test('R2 completion refuses oversized or mismatched actual bytes before accepting a file',async()=>{
  const {createStorage}=require('../src/services/recruitmentStorage');const {Readable}=require('node:stream');
  let put=false;
  const client={send:async command=>{if(command.constructor.name==='PutObjectCommand')put=true;return {ContentLength:999,Body:Readable.from([Buffer.from('bad')])};},destroy(){}};
  await assert.rejects(createStorage(env,{client}).finalize({object_key:'applications/test/staging/test',size_bytes:10,content_type:'image/png'}),/size does not match/);
  assert.equal(put,false);
});
test('DOCX archive structure accepts the required Word parts',async()=>{
  const bytes=fs.readFileSync(require('node:path').join(__dirname,'fixtures/recruitment/minimal.docx'));
  await validateBytes(bytes,'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
});
