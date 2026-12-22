"use strict";
const { randomBytes, randomUUID, createHash } = require('node:crypto');
const jwt = require('jsonwebtoken');
const V = require('./recruitmentValidation');
const { storageConfig } = require('./recruitmentStorage');
const ISSUER='scrubado-recruitment', AUDIENCE='scrubado-applicant';
const digest = value=>createHash('sha256').update(value).digest('hex');
const deny=(status,message)=>{throw new V.RecruitmentError(status,message);};
function config(env) {
  if(env.ENABLE_RECRUITMENT!=='true')deny(503,'Applications are not open yet.');
  if(!env.JWT_SECRET || Buffer.byteLength(env.JWT_SECRET)<32 || !env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL)throw new Error('Recruitment configuration missing');
  const url=new URL(env.RECRUITMENT_APP_ORIGIN);
  if(url.username || url.password || url.search || url.hash || url.pathname!=='/' ||
    !(url.protocol==='https:' || (url.protocol==='http:' && ['localhost','127.0.0.1'].includes(url.hostname))))throw new Error('Invalid recruitment origin');
  storageConfig(env);
  return {origin:url.origin};
}
function createRecruitmentService({pool,storage,sendEmail,env=process.env}) {
  async function tx(fn) {
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout='5s'");
      await client.query("SET LOCAL statement_timeout='20s'");
      const result=await fn(client);
      await client.query('COMMIT');
      return result;
    } catch(error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  async function ready() {
    const settings=config(env);
    const {rows}=await pool.query("SELECT version FROM public.schema_migrations WHERE version='012'");
    if(!rows.length)deny(503,'Applications are not open yet.');
    return settings;
  }
  async function begin(value) {
    const {origin}=await ready();
    const email=V.email(value?.email);
    if(value?.consent!==true)deny(400,'Consent is required to start an application.');
    const token=randomBytes(32).toString('hex');
    const id=randomUUID();
    await tx(async client=>{
      // A database lock makes quotas effective across Netlify function instances.
      await client.query('SELECT pg_advisory_xact_lock($1,$2)',[2026,1212]);
      const counts=await client.query(`SELECT
        count(*) FILTER (WHERE created_at > now()-interval '1 hour')::int AS hourly,
        count(*)::int AS daily FROM public.cleaner_application_verifications
        WHERE created_at > now()-interval '1 day'`);
      if(counts.rows[0].hourly>=100 || counts.rows[0].daily>=500)deny(429,'Email requests are temporarily limited. Please try later.');
      const existing=await client.query('SELECT id FROM public.cleaner_applications WHERE email=$1',[email]);
      let applicationId=existing.rows[0]?.id;
      if(applicationId) {
        const attempts=await client.query(`SELECT count(*)::int AS count,
          COALESCE(bool_or(created_at > now()-interval '1 minute'),false) AS recent
          FROM public.cleaner_application_verifications WHERE application_id=$1 AND created_at>now()-interval '1 hour'`,[applicationId]);
        if(attempts.rows[0].count>=3 || attempts.rows[0].recent)deny(429,'Please wait before requesting another link. Up to three links are available per hour.');
      } else {
        const inserted=await client.query('INSERT INTO public.cleaner_applications(email) VALUES ($1) RETURNING id',[email]);
        applicationId=inserted.rows[0].id;
      }
      await client.query(`INSERT INTO public.cleaner_application_verifications(id,application_id,token_hash,expires_at)
        VALUES ($1,$2,$3,now()+interval '1 hour')`,[id,applicationId,digest(token)]);
    });
    try {
      await sendEmail({to:email,subject:'Your Scrubado application link',
        text:`Open this link to verify your email and start or resume your application:\n\n${origin}/apply/#verify=${token}\n\nThis single-use link expires in one hour. If you did not request it, you can ignore this email.`,
        idempotencyKey:`recruitment-verification/${id}`});
    } catch { deny(503,'We could not confirm that the email was sent. Check your inbox; if no link arrives, request another in a minute.'); }
    return {message:'Check your inbox for your application link. It expires in one hour.'};
  }
  async function verify(value) {
    await ready();
    if(typeof value?.token!=='string' || !/^[0-9a-f]{64}$/.test(value.token))deny(400,'Invalid verification link.');
    return tx(async client=>{
      const verified=await client.query(`UPDATE public.cleaner_application_verifications SET consumed_at=now()
        WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at>now()
        RETURNING id,application_id`,[digest(value.token)]);
      const record=verified.rows[0];
      if(!record)deny(400,'This link has expired or has already been used. Request a new link.');
      await client.query('UPDATE public.cleaner_applications SET email_verified_at=COALESCE(email_verified_at,now()) WHERE id=$1',[record.application_id]);
      const access_token=jwt.sign({sid:record.id},env.JWT_SECRET,{algorithm:'HS256',issuer:ISSUER,audience:AUDIENCE,subject:record.application_id,expiresIn:'12h'});
      return {access_token};
    });
  }
  async function authenticate(header) {
    config(env);
    const match=/^Bearer ([^\s]+)$/i.exec(header||'');
    let claims;
    try {
      if(!match)throw new Error();
      claims=jwt.verify(match[1],env.JWT_SECRET,{algorithms:['HS256'],issuer:ISSUER,audience:AUDIENCE});
      if(!V.UUID.test(claims.sub)||!V.UUID.test(claims.sid))throw new Error();
    } catch {deny(401,'Your application session has expired. Request a new email link.');}
    const found=await pool.query(`SELECT a.id FROM public.cleaner_applications a
      JOIN public.cleaner_application_verifications v ON v.application_id=a.id
      WHERE a.id=$1 AND v.id=$2 AND v.consumed_at IS NOT NULL AND a.email_verified_at IS NOT NULL`,[claims.sub,claims.sid]);
    if(!found.rows.length)deny(401,'Application session is unavailable. Request a new email link.');
    return claims.sub;
  }
  async function read(id) {
    const {rows}=await pool.query(`SELECT id,email,status,application_data,submitted_at,xmin::text AS revision
      FROM public.cleaner_applications WHERE id=$1`,[id]);
    if(!rows.length)deny(404,'Application not found.');
    const files=await pool.query(`SELECT id,kind,original_name,content_type,size_bytes,state FROM public.cleaner_application_files WHERE application_id=$1 ORDER BY kind`,[id]);
    return {application:rows[0],files:files.rows};
  }
  async function lockDraft(client,id) {
    const result=await client.query('SELECT *,xmin::text AS revision FROM public.cleaner_applications WHERE id=$1 FOR UPDATE',[id]);
    if(!result.rows[0])deny(404,'Application not found.');
    if(result.rows[0].status!=='draft')deny(409,'This application has already been submitted or withdrawn.');
    return result.rows[0];
  }
  async function save(id,value) {
    const data=V.application(value?.data);
    if(typeof value?.revision!=='string')deny(400,'Application revision is required.');
    return tx(async client=>{
      const row=await lockDraft(client,id);
      if(row.revision!==value.revision)deny(409,'This draft changed in another tab. Reload it before saving.');
      const saved=await client.query(`UPDATE public.cleaner_applications SET application_data=$2,updated_at=clock_timestamp()
        WHERE id=$1 RETURNING xmin::text AS revision`,[id,JSON.stringify(data)]);
      return {revision:saved.rows[0].revision,message:'Draft saved.'};
    });
  }
  async function signUpload(id,value) {
    const file=V.upload(value); let oldKey;
    const result=await tx(async client=>{
      await lockDraft(client,id);
      const current=await client.query('SELECT * FROM public.cleaner_application_files WHERE application_id=$1 AND kind=$2',[id,file.kind]);
      const previous=current.rows[0];
      if(previous && Date.now()-new Date(previous.created_at).getTime()<10000)deny(429,'Please wait ten seconds before replacing this file.');
      oldKey=previous?.object_key;
      const fileId=randomUUID();
      const key=`applications/${id}/staging/${fileId}`;
      const url=await storage().signUpload(key,file.type,file.size);
      await client.query(`INSERT INTO public.cleaner_application_files(id,application_id,kind,object_key,original_name,content_type,size_bytes)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(application_id,kind) DO UPDATE SET id=EXCLUDED.id,object_key=EXCLUDED.object_key,
          original_name=EXCLUDED.original_name,content_type=EXCLUDED.content_type,size_bytes=EXCLUDED.size_bytes,
          state='pending',verified_at=NULL,created_at=now()`,[fileId,id,file.kind,key,file.name,file.type,file.size]);
      return {id:fileId,url,content_type:file.type};
    });
    if(oldKey)await cleanup(oldKey);
    return result;
  }
  async function cleanup(key) {
    try {await storage().remove(key);} catch { console.warn('Recruitment object cleanup deferred; run the cleanup script.'); }
  }
  async function complete(id,fileId) {
    if(!V.UUID.test(fileId))deny(400,'Invalid file identifier.');
    let staging, finalKey;
    try {
      const response=await tx(async client=>{
        await lockDraft(client,id);
        const found=await client.query('SELECT * FROM public.cleaner_application_files WHERE id=$1 AND application_id=$2 FOR UPDATE',[fileId,id]);
        const file=found.rows[0];
        if(!file)deny(404,'Upload not found.');
        if(file.state==='ready')return {message:'File ready.'};
        if(file.state!=='pending')deny(400,'Select and upload the file again.');
        staging=file.object_key;
        finalKey=await storage().finalize(file);
        await client.query("UPDATE public.cleaner_application_files SET object_key=$2,state='ready',verified_at=now() WHERE id=$1",[fileId,finalKey]);
        return {message:'File ready.'};
      });
      if(staging)await cleanup(staging);
      return response;
    } catch(error) {
      // Commit errors may have an unknown outcome. Do not delete a possibly referenced final object.
      // The orphan cleanup script removes only old, unreferenced objects after a grace period.
      if(error.$metadata?.httpStatusCode===404)deny(400,'Upload not found in storage. Select the file again.');
      throw error;
    }
  }
  async function submit(id,value) {
    return tx(async client=>{
      const found=await client.query('SELECT *,xmin::text AS revision FROM public.cleaner_applications WHERE id=$1 FOR UPDATE',[id]);
      const row=found.rows[0];
      if(!row)deny(404,'Application not found.');
      if(row.status==='submitted')return {id,status:'submitted',message:'Your application has been received.'};
      if(row.status!=='draft')deny(409,'Application is not open for submission.');
      if(!row.email_verified_at)deny(403,'Verify your email before submitting.');
      if(value?.revision!==row.revision)deny(409,'Save the latest draft before submitting.');
      const files=await client.query('SELECT kind,state FROM public.cleaner_application_files WHERE application_id=$1',[id]);
      V.application(row.application_data,true,files.rows);
      await client.query("UPDATE public.cleaner_applications SET status='submitted',submitted_at=now(),updated_at=clock_timestamp() WHERE id=$1",[id]);
      return {id,status:'submitted',message:'Your application has been received. The recruitment team will review it.'};
    });
  }
  async function list(page=1) {
    if(!Number.isInteger(page)||page<1||page>10000)deny(400,'Invalid page.');
    const result=await pool.query(`SELECT id,email,status,submitted_at,
      application_data->>'first_name' AS first_name,application_data->>'last_name' AS last_name
      FROM public.cleaner_applications WHERE status='submitted'
      ORDER BY submitted_at DESC,id LIMIT 26 OFFSET $1`,[(page-1)*25]);
    return {applications:result.rows.slice(0,25),has_more:result.rows.length>25,page};
  }
  async function download(applicationId,fileId) {
    if(!V.UUID.test(applicationId)||!V.UUID.test(fileId))deny(400,'Invalid identifier.');
    const result=await pool.query(`SELECT f.object_key FROM public.cleaner_application_files f
      JOIN public.cleaner_applications a ON a.id=f.application_id
      WHERE f.id=$1 AND f.application_id=$2 AND f.state='ready' AND a.status='submitted'`,[fileId,applicationId]);
    if(!result.rows[0])deny(404,'Submitted attachment not found.');
    return {url:await storage().download(result.rows[0].object_key)};
  }
  return {ready,begin,verify,authenticate,read,save,signUpload,complete,submit,list,download};
}
module.exports={createRecruitmentService,config};
