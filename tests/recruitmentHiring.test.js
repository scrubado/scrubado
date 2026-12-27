"use strict";
const {test,before,after,beforeEach}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const {randomUUID}=require('node:crypto');
const {PGlite}=require('@electric-sql/pglite');const express=require('express');
const {createRecruitmentHiringService}=require('../src/services/recruitmentHiringService');
const {createRecruitmentService}=require('../src/services/recruitmentService');
const {createRecruitmentRouter}=require('../src/routes/recruitment');
const {install}=require('../scripts/migrate-recruitment-hiring.cjs');
const env={ENABLE_RECRUITMENT:'true',ENABLE_RECRUITMENT_HIRING:'true',RECRUITMENT_APP_ORIGIN:'http://localhost:8888'};
let db,service,appId,admins,server,base;let mutex=Promise.resolve();
const adapt=r=>({...r,rowCount:r.affectedRows??r.rows.length});
const pool={query:async(q,v)=>adapt(v===undefined?(await db.exec(q)).at(-1):await db.query(q,v)),connect:async()=>{
 const previous=mutex;let release;mutex=new Promise(r=>{release=r});await previous;
 return {query:pool.query,release};
}};
const sql=n=>fs.readFileSync(path.join(__dirname,'../scripts/',n),'utf8');
before(async()=>{
 db=new PGlite();await db.waitReady;
 await db.exec("CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),email text NOT NULL,role text NOT NULL,status text NOT NULL); CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text,filename text,application_method text); INSERT INTO schema_migrations(version) VALUES('012');");
 await db.exec(sql('012-cleaner-applications.sql'));
 await install(pool,true);
 service=createRecruitmentHiringService({pool,env});
 const app=express();app.use(express.json());
 app.use('/api/recruitment',createRecruitmentRouter({env,service:{},hiring:service,authenticateAdmin:(req,res,next)=>{
  const id=req.get('authorization')?.replace('Bearer ','');if(!admins?.includes(id))return res.status(403).json({error:'Denied'});req.admin={id};next();
 }}));
 server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));base=`http://127.0.0.1:${server.address().port}/api/recruitment/admin/applications`;
});
after(async()=>{if(server)await new Promise(r=>server.close(r));if(db)await db.close();});
beforeEach(async()=>{
 env.ENABLE_RECRUITMENT='true';env.ENABLE_RECRUITMENT_HIRING='true';
 await db.exec('TRUNCATE cleaner_application_hiring_history,cleaner_application_hiring,cleaner_applications,users CASCADE');
 admins=[];for(const email of ['michael@example.invalid','jared@example.invalid','kristen@example.invalid'])admins.push((await pool.query("INSERT INTO users(email,role,status) VALUES($1,'admin','active') RETURNING id",[email])).rows[0].id);
 appId=(await pool.query("INSERT INTO cleaner_applications(email,status,email_verified_at,submitted_at) VALUES('applicant@example.invalid','submitted',now(),now()) RETURNING id")).rows[0].id;
});
const change=(stage='under_review',revision=0,note='Reviewed application')=>({stage,revision,note});
test('existing submitted applications begin at New without changing submission records',async()=>{
 const state=await service.read(appId);assert.equal(state.stage,'new');assert.equal(state.revision,0);assert.deepEqual(state.history,[]);
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM cleaner_application_hiring')).rows[0].n,0);
});
test('each active admin may independently change stage with attributable history',async()=>{
 for(let i=0;i<3;i++)await service.update(appId,admins[i],change(['under_review','first_interview','second_interview'][i],i));
 const state=await service.read(appId);assert.equal(state.stage,'second_interview');assert.equal(state.revision,3);
 assert.deepEqual(state.history.map(x=>x.actor_email),['kristen@example.invalid','jared@example.invalid','michael@example.invalid']);assert.ok(state.history.every(x=>x.created_at));
});
test('approval and reopening do not activate users or alter submission state',async()=>{
 await service.update(appId,admins[0],change('approved'));await service.update(appId,admins[1],change('under_review',1,'Reopened for correction'));
 assert.equal((await pool.query('SELECT status FROM cleaner_applications WHERE id=$1',[appId])).rows[0].status,'submitted');
 assert.equal((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n,3);
});
test('all seven stages are supported and no-op saves do not create history',async()=>{
 for(const [i,stage] of ['under_review','first_interview','second_interview','trial_clean','approved','declined','new'].entries())await service.update(appId,admins[0],change(stage,i));
 assert.equal((await service.update(appId,admins[0],change('new',7))).changed,false);assert.equal((await service.read(appId)).history.length,7);
});
test('stale and simultaneous updates cannot overwrite a newer decision',async()=>{
 const result=await Promise.allSettled([service.update(appId,admins[0],change('under_review')),service.update(appId,admins[1],change('declined'))]);
 assert.equal(result.filter(x=>x.status==='fulfilled').length,1);assert.equal(result.find(x=>x.status==='rejected').reason.status,409);
 assert.equal((await service.read(appId)).history.length,1);
});
test('inactive and non-admin actors cannot write even after middleware authentication',async()=>{
 for(const [role,status] of [['admin','inactive'],['customer','active'],['super_admin','active']]){
  await pool.query('UPDATE users SET role=$2,status=$3 WHERE id=$1',[admins[0],role,status]);await assert.rejects(service.update(appId,admins[0],change()),e=>e.status===403);
 }
 assert.equal((await service.read(appId)).revision,0);
});
test('draft, withdrawn and missing applications cannot be reviewed or changed',async()=>{
 for(const status of ['draft','withdrawn']){
  await pool.query('UPDATE cleaner_applications SET status=$2,submitted_at=NULL WHERE id=$1',[appId,status]);
  await assert.rejects(service.read(appId),e=>e.status===404);await assert.rejects(service.update(appId,admins[0],change()),e=>e.status===404);
 }
 await assert.rejects(service.update(randomUUID(),admins[0],change()),e=>e.status===404);
});
test('stage, revision, note and extra actor fields are validated',async()=>{
 for(const bad of [null,[],change('hired'),change('approved',-1),change('approved','0'),change('approved',0,''),change('approved',0,'a'.repeat(1001)),{...change(),actor_user_id:admins[1]}])await assert.rejects(service.update(appId,admins[0],bad),e=>e.status===400);
 await assert.rejects(service.read('invalid'),e=>e.status===400);
});
test('history failure rolls back the stage change',async()=>{
 await db.exec("CREATE FUNCTION reject_history_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test'; END $$;CREATE TRIGGER reject_history_test BEFORE INSERT ON cleaner_application_hiring_history FOR EACH ROW EXECUTE FUNCTION reject_history_test();");
 try{await assert.rejects(service.update(appId,admins[0],change()));assert.equal((await service.read(appId)).revision,0);}
 finally{await db.exec('DROP TRIGGER reject_history_test ON cleaner_application_hiring_history;DROP FUNCTION reject_history_test()');}
});
test('history cannot be updated/deleted and snapshots survive admin email changes',async()=>{
 await service.update(appId,admins[0],change());
 await assert.rejects(db.exec("UPDATE cleaner_application_hiring_history SET note='rewrite'"),/append-only/);
 await assert.rejects(db.exec('DELETE FROM cleaner_application_hiring_history'),/append-only/);
 await pool.query("UPDATE users SET email='changed@example.invalid' WHERE id=$1",[admins[0]]);
 assert.equal((await service.read(appId)).history[0].actor_email,'michael@example.invalid');
});
test('history pagination is stable and bounded',async()=>{
 for(let i=0;i<52;i++)await service.update(appId,admins[i%3],change(i%2?'new':'under_review',i));
 const first=await service.read(appId);assert.equal(first.history.length,50);assert.equal(first.next_before,3);
 const last=await service.read(appId,first.next_before);assert.deepEqual(last.history.map(x=>x.revision),[2,1]);assert.equal(last.next_before,null);
 await assert.rejects(service.read(appId,'abc'),e=>e.status===400);
});
test('applicant read API never includes hiring decisions or internal notes',async()=>{
 await service.update(appId,admins[0],change('declined',0,'Internal test reason'));
 const applicantService=createRecruitmentService({pool});const view=JSON.stringify(await applicantService.read(appId));
 assert.ok(!view.includes('Internal test reason'));assert.ok(!view.includes('declined'));assert.ok(!view.includes('actor_email'));
});
test('disabled flag and missing migration fail closed',async()=>{
 env.ENABLE_RECRUITMENT_HIRING='false';assert.deepEqual(await service.read(appId),{enabled:false});await assert.rejects(service.update(appId,admins[0],change()),e=>e.status===503);
 env.ENABLE_RECRUITMENT_HIRING='true';await db.exec("UPDATE schema_migrations SET version='999' WHERE version='013'");
 try{await assert.rejects(service.read(appId),e=>e.status===503);}finally{await db.exec("UPDATE schema_migrations SET version='013' WHERE version='999'");}
});
test('HTTP hiring routes require admin identity, exact origin and no-store responses',async()=>{
 async function request(token,origin=env.RECRUITMENT_APP_ORIGIN,method='PUT',body=change()){
  const response=await fetch(`${base}/${appId}/hiring`,{method,headers:{Origin:origin,'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},...(method==='GET'?{}:{body:JSON.stringify(body)})});return {status:response.status,headers:response.headers,body:await response.json()};
 }
 assert.equal((await request(null)).status,403);assert.equal((await request('applicant-token')).status,403);assert.equal((await request(admins[0],'https://evil.invalid')).status,403);
 const saved=await request(admins[0]);assert.equal(saved.status,200);assert.equal(saved.headers.get('cache-control'),'no-store');
 assert.equal((await request(admins[0],env.RECRUITMENT_APP_ORIGIN,'GET')).body.stage,'under_review');
 env.ENABLE_RECRUITMENT='false';assert.equal((await request(admins[0])).status,503);
});
test('targeted installer skips matching 013 and refuses mismatched checksums',async()=>{
 assert.match(await install(pool,true),/already installed/);
 await db.exec("UPDATE schema_migrations SET checksum='wrong' WHERE version='013'");
 try{await assert.rejects(install(pool,true),/checksum mismatch/);}finally{const {checksum}=require('../scripts/migrate-recruitment-hiring.cjs');await pool.query("UPDATE schema_migrations SET checksum=$1 WHERE version='013'",[checksum]);}
});

test('Neon installer restores only 013 and records the same canonical checksum',async()=>{
 const isolated=new PGlite();await isolated.waitReady;
 try{
  await isolated.exec("CREATE TABLE users(id uuid PRIMARY KEY); CREATE TABLE schema_migrations(version text PRIMARY KEY,checksum text,filename text,application_method text);INSERT INTO schema_migrations(version) VALUES('012');");
  await isolated.exec(sql('012-cleaner-applications.sql'));
  const wrapper=fs.readFileSync(path.join(__dirname,'../docs/recruitment/install-hiring.sql'),'utf8');
  assert.ok(wrapper.includes(sql('013-recruitment-hiring.sql')));
  await isolated.exec(wrapper);
  const {checksum}=require('../scripts/migrate-recruitment-hiring.cjs');
  assert.equal((await isolated.query("SELECT checksum FROM schema_migrations WHERE version='013'")).rows[0].checksum,checksum);
  await assert.rejects(isolated.exec(wrapper),/already recorded/);await isolated.exec('ROLLBACK');
  assert.equal((await isolated.query('SELECT count(*)::int AS n FROM schema_migrations')).rows[0].n,2);
 }finally{await isolated.close();}
});
test('installer failure to record ledger rolls back all new hiring objects',async()=>{
 const isolated=new PGlite();await isolated.waitReady;
 try{
  await isolated.exec("CREATE TABLE users(id uuid PRIMARY KEY);CREATE TABLE schema_migrations(version text PRIMARY KEY CHECK(version='012'),checksum text,filename text,application_method text);INSERT INTO schema_migrations(version) VALUES('012');");
  await isolated.exec(sql('012-cleaner-applications.sql'));
  const client={query:async(q,v)=>adapt(v===undefined?(await isolated.exec(q)).at(-1):await isolated.query(q,v))};
  assert.match(await install(client,false),/pending/);
  await assert.rejects(install(client,true),e=>e.code==='23514');
  const result=(await isolated.query("SELECT to_regclass('public.cleaner_application_hiring') AS state,to_regclass('public.cleaner_application_hiring_history') AS history")).rows[0];
  assert.deepEqual(result,{state:null,history:null});
 }finally{await isolated.close();}
});
