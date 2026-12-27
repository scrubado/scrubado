"use strict";
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const filename = '013-recruitment-hiring.sql';
const sql = fs.readFileSync(path.join(__dirname, filename), 'utf8');
const checksum = createHash('sha256').update(sql).digest('hex');
// Deliberately installs ONLY 013. Never replays unrecorded production migrations.
async function install(client, apply = false) {
  await client.query(apply ? 'BEGIN' : 'BEGIN READ ONLY');
  try {
    await client.query("SET LOCAL lock_timeout='5s'");
    await client.query("SET LOCAL statement_timeout='30s'");
    if (apply) await client.query('SELECT pg_advisory_xact_lock($1,$2)', [2026,1009]);
    const prerequisite = await client.query("SELECT version FROM public.schema_migrations WHERE version='012'");
    if (!prerequisite.rows.length) throw new Error('Migration 012 must be recorded first.');
    const existing = await client.query("SELECT checksum FROM public.schema_migrations WHERE version='013'");
    if (existing.rows.length && existing.rows[0].checksum !== checksum) throw new Error('Migration 013 checksum mismatch. Stop and review.');
    const relations = await client.query("SELECT to_regclass('public.cleaner_application_hiring') AS state, to_regclass('public.cleaner_application_hiring_history') AS history");
    const present = relations.rows[0];
    if (existing.rows.length) {
      if (!present.state || !present.history) throw new Error('Migration 013 is recorded but tables are missing.');
      await client.query('COMMIT');return 'Migration 013 already installed; checksum matches.';
    }
    if (present.state || present.history) throw new Error('Hiring tables exist without a migration record. Stop and review.');
    if (!apply) { await client.query('COMMIT');return 'Migration 013 is pending. Read-only check complete.'; }
    await client.query(sql);
    await client.query(`INSERT INTO public.schema_migrations(version,checksum,filename,application_method)
      VALUES('013',$1,$2,'executed')`, [checksum, filename]);
    await client.query('COMMIT');return 'Applied migration 013 only; ledger recorded in the same transaction.';
  } catch(error) {await client.query('ROLLBACK');throw error;}
}
if (require.main === module) {
  require('dotenv').config();
  (async()=>{
    const args=process.argv.slice(2);
    if(args.some(a=>a!=='--apply'&&!a.startsWith('--expected-host='))) throw new Error('Unknown option.');
    const expected=args.find(a=>a.startsWith('--expected-host='))?.slice('--expected-host='.length);
    if(!expected) throw new Error('Supply --expected-host=YOUR_CONFIRMED_DATABASE_HOST');
    let target;
    try {target=new URL(process.env.DATABASE_URL);}catch{throw new Error('DATABASE_URL is missing or invalid.');}
    if(target.hostname!==expected) throw new Error('Database host does not match --expected-host. Nothing changed.');
    console.log('Target host:',target.hostname);
    const pool=require('../src/db');
    try {const client=await pool.connect();try {console.log(await install(client,args.includes('--apply')));}finally {client.release();}}
    finally {await pool.end();}
  })().catch(error=>{console.error('Hiring migration failed:',error.code||error.message);process.exitCode=1;});
}
module.exports={install,checksum};
