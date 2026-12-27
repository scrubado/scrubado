"use strict";
const { RecruitmentError, UUID } = require('./recruitmentValidation');
const STAGES = Object.freeze([
  {value:'new',label:'New'}, {value:'under_review',label:'Under review'},
  {value:'first_interview',label:'First interview'}, {value:'second_interview',label:'Second interview'},
  {value:'trial_clean',label:'Trial clean'}, {value:'approved',label:'Approved'}, {value:'declined',label:'Declined'}
]);
const fail = (status,message) => { throw new RecruitmentError(status,message); };
function createRecruitmentHiringService({pool,env=process.env}) {
  const enabled = () => env.ENABLE_RECRUITMENT_HIRING === 'true';
  async function ready() {
    if(!enabled()) fail(503,'Hiring updates are not enabled.');
    const result=await pool.query("SELECT version FROM public.schema_migrations WHERE version='013'");
    if(!result.rows.length) fail(503,'Hiring setup is incomplete. Application viewing is still available.');
  }
  function id(value) { if(typeof value!=='string'||!UUID.test(value)) fail(400,'Invalid application identifier.'); }
  async function read(applicationId,before) {
    id(applicationId);
    if(!enabled()) return {enabled:false};
    await ready();
    let cursor=2147483647;
    if(before!==undefined) {
      if(!/^\d+$/.test(String(before))||!Number.isSafeInteger(Number(before))||Number(before)<1||Number(before)>2147483647) fail(400,'Invalid history cursor.');
      cursor=Number(before);
    }
    const result=await pool.query(`SELECT COALESCE(h.stage,'new') AS stage,COALESCE(h.revision,0) AS revision,h.updated_at
      FROM public.cleaner_applications a LEFT JOIN public.cleaner_application_hiring h ON h.application_id=a.id
      WHERE a.id=$1 AND a.status='submitted'`,[applicationId]);
    if(!result.rows.length) fail(404,'Submitted application not found.');
    const history=await pool.query(`SELECT id,revision,from_stage,to_stage,actor_email,note,created_at
      FROM public.cleaner_application_hiring_history WHERE application_id=$1 AND revision<$2
      ORDER BY revision DESC LIMIT 51`,[applicationId,cursor]);
    const rows=history.rows.slice(0,50);
    return {enabled:true,...result.rows[0],stages:STAGES,history:rows,
      next_before:history.rows.length>50?rows[rows.length-1].revision:null};
  }
  async function update(applicationId,actorId,value) {
    id(applicationId);
    if(typeof actorId!=='string'||!UUID.test(actorId)) fail(403,'Active administrator account required.');
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['stage','revision','note'].includes(k))) fail(400,'Invalid hiring update.');
    if(!STAGES.some(s=>s.value===value.stage)) fail(400,'Choose a valid hiring stage.');
    if(!Number.isInteger(value.revision)||value.revision<0||value.revision>=2147483647) fail(400,'Reload the application before updating its stage.');
    if(typeof value.note!=='string'||!value.note.trim()||value.note.trim().length>1000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value.note)) fail(400,'Enter a change note of 1–1000 characters.');
    await ready();
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout='5s'");
      await client.query("SET LOCAL statement_timeout='15s'");
      // Lock the actor as well: revocation cannot race a committed hiring update.
      const actors=await client.query('SELECT id,email,role,status FROM public.users WHERE id=$1 FOR SHARE',[actorId]);
      const actor=actors.rows[0];
      if(!actor||actor.role!=='admin'||actor.status!=='active') fail(403,'Active administrator account required.');
      const apps=await client.query('SELECT status FROM public.cleaner_applications WHERE id=$1 FOR UPDATE',[applicationId]);
      if(apps.rows[0]?.status!=='submitted') fail(404,'Submitted application not found.');
      const states=await client.query('SELECT stage,revision FROM public.cleaner_application_hiring WHERE application_id=$1',[applicationId]);
      const state=states.rows[0]||{stage:'new',revision:0};
      if(state.revision!==value.revision) fail(409,'Another admin changed this application. Reload it before making a change.');
      if(state.stage===value.stage) {
        await client.query('COMMIT');return {stage:state.stage,revision:state.revision,changed:false};
      }
      const revision=state.revision+1;
      await client.query(`INSERT INTO public.cleaner_application_hiring(application_id,stage,revision)
        VALUES($1,$2,$3) ON CONFLICT(application_id) DO UPDATE SET stage=EXCLUDED.stage,revision=EXCLUDED.revision,updated_at=clock_timestamp()`,[applicationId,value.stage,revision]);
      await client.query(`INSERT INTO public.cleaner_application_hiring_history
        (application_id,revision,from_stage,to_stage,actor_user_id,actor_email,note)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,[applicationId,revision,state.stage,value.stage,actor.id,actor.email,value.note.trim()]);
      await client.query('COMMIT');
      return {stage:value.stage,revision,changed:true};
    } catch(error) {await client.query('ROLLBACK');throw error;}
    finally {client.release();}
  }
  return {read,update};
}
module.exports={createRecruitmentHiringService,STAGES};
