"use strict";
require("dotenv").config();
const fs = require("node:fs/promises");
const path = require("node:path");
const assert = require("node:assert/strict");
const pool = require("../src/db");

async function main() {
  const client = await pool.connect();
  let transaction = false;
  try {
    await client.query("BEGIN");
    transaction = true;
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SET LOCAL statement_timeout = '20s'");
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [2026, 1009]);
    const existing = await client.query("SELECT version FROM public.schema_migrations WHERE version = '012'");
    if (existing.rowCount) throw new Error("Migration 012 already recorded; this pre-install check must not run again");
    const sql = await fs.readFile(path.join(__dirname, "012-cleaner-applications.sql"), "utf8");
    await client.query(sql);
    console.log("PASS: Migration SQL executes.");
    const inserted = await client.query("INSERT INTO public.cleaner_applications(email) VALUES ($1) RETURNING id", ["migration-test@example.invalid"]);
    const id = inserted.rows[0].id;
    async function rejects(label, query, values, code) {
      await client.query("SAVEPOINT negative_check");
      let rejected = false;
      try { await client.query(query, values); }
      catch (error) { assert.equal(error.code, code, label); rejected = true; }
      finally {
        await client.query("ROLLBACK TO SAVEPOINT negative_check");
        await client.query("RELEASE SAVEPOINT negative_check");
      }
      assert.ok(rejected, label);
      console.log("PASS: " + label);
    }
    await rejects("Unverified submission rejected", "UPDATE public.cleaner_applications SET status='submitted', submitted_at=now() WHERE id=$1", [id], "23514");
    await rejects("Duplicate email rejected", "INSERT INTO public.cleaner_applications(email) VALUES ($1)", ["migration-test@example.invalid"], "23505");
    await rejects("Non-object application data rejected", "UPDATE public.cleaner_applications SET application_data='[]'::jsonb WHERE id=$1", [id], "23514");
    await rejects("Expired-on-creation token rejected", "INSERT INTO public.cleaner_application_verifications(application_id,token_hash,expires_at) VALUES ($1,$2,now()-interval '1 minute')", [id, "a".repeat(64)], "23514");
    const fileSql = "INSERT INTO public.cleaner_application_files(application_id,kind,object_key,original_name,content_type,size_bytes) VALUES ($1,'headshot',$2,'test.png',$3,$4)";
    await rejects("Oversized upload metadata rejected", fileSql, [id, `applications/${id}/size.png`, "image/png", 5242881], "23514");
    await rejects("Wrong headshot MIME type rejected", fileSql, [id, `applications/${id}/type.pdf`, "application/pdf", 10], "23514");
    await client.query(fileSql, [id, `applications/${id}/valid.png`, "image/png", 10]);
    await rejects("Unverified ready file rejected", "UPDATE public.cleaner_application_files SET state='ready' WHERE application_id=$1", [id], "23514");
    await client.query("UPDATE public.cleaner_applications SET email_verified_at=now(), submitted_at=now(), status='submitted' WHERE id=$1", [id]);
    console.log("PASS: Verified submission state accepted.");
  } finally {
    try {
      if (transaction) {
        await client.query("ROLLBACK");
        console.log("ROLLBACK complete: test tables and records were not retained.");
      }
    } finally { client.release(); }
  }
}
main().catch(error => {
  console.error("FAIL:", error.code || error.name, error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
