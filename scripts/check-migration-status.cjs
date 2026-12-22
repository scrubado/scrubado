"use strict";

require("dotenv").config();
const pool = require("../src/db");

async function main() {
  try {
    const exists = await pool.query(
      "SELECT to_regclass('public.schema_migrations') AS table_name"
    );

    if (!exists.rows[0].table_name) {
      console.log("Migration history table is missing.");
      return;
    }

    const result = await pool.query(`
      SELECT version, applied_at
      FROM public.schema_migrations
      ORDER BY version
    `);

    if (result.rows.length === 0) {
      console.log("No migrations are recorded.");
    } else {
      console.table(result.rows);
    }
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error("Check failed:", error.code || error.name);
  process.exitCode = 1;
});
