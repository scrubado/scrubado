"use strict";

const express = require("express");
const pool = require("../db");
const { authenticateCleaner } = require("../middleware/authenticateCleaner");

const router = express.Router();

router.patch("/job-preferences", authenticateCleaner, async (req, res) => {
  const body = req.body;

  if (
    !body ||
    typeof body !== "object" ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    typeof body.accepts_new_jobs !== "boolean"
  ) {
    return res.status(400).json({
      error: "accepts_new_jobs must be a boolean"
    });
  }

  try {
    const result = await pool.query(`
      UPDATE cleaner_profiles cp
      SET accepts_new_jobs = $1
      FROM users u
      WHERE cp.user_id = u.id
        AND cp.id = $2
        AND cp.user_id = $3
        AND u.role = 'cleaner'
        AND u.status = 'active'
        AND ($1 = false OR cp.is_verified = true)
      RETURNING cp.id, cp.is_verified, cp.accepts_new_jobs
    `, [
      body.accepts_new_jobs,
      req.cleaner.cleaner_profile_id,
      req.cleaner.id
    ]);

    if (result.rowCount !== 1) {
      return res.status(403).json({
        error: "Active, verified cleaner required to accept new jobs"
      });
    }

    return res.status(200).json({
      status: "ok",
      cleaner: result.rows[0]
    });

  } catch (error) {
    console.error("Cleaner job preferences update failed:", {
      code: error.code,
      message: error.message
    });

    return res.status(503).json({
      error: "Unable to update job preferences"
    });
  }
});

module.exports = router;
