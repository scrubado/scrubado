"use strict";

const pool = require("./src/db");

(async () => {
  try {
    const result = await pool.query(`
      SELECT id, scheduled_date, start_time, status
      FROM bookings
      WHERE scheduled_date = '2026-12-16'
      ORDER BY start_time
    `);

    console.table(result.rows);
  } catch (error) {
    console.error(error.code, error.message);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
})();
