"use strict";

// Admin-only, read-only booking overview. No booking, payment, or cleaner changes.
const express = require("express");
const pool = require("../db");
const { authenticateAdmin } = require("../middleware/authenticateAdmin");

const router = express.Router();

router.get("/bookings", authenticateAdmin, async (req, res) => {
  // Bound pagination protects the API from accidental unbounded reads.
  const limit = 50;
  const rawPage = req.query.page === undefined ? "1" : req.query.page;
  if (typeof rawPage !== "string" || !/^[1-9]\d{0,3}$/.test(rawPage)) {
    return res.status(400).json({ error: "Invalid page (expected 1–1000)" });
  }
  const page = Number(rawPage);
  if (page > 1000) {
    return res.status(400).json({ error: "Invalid page (expected 1–1000)" });
  }
  try {
    // Always confirm that admin access is still active in the database.
    const actor = await pool.query(`
      SELECT id FROM public.users
      WHERE id = $1 AND role = 'admin' AND status = 'active'
    `, [req.admin.id]);
    if (actor.rowCount !== 1) {
      return res.status(403).json({ error: "Administrator access required" });
    }

    // No private street address, customer notes, email, or payment identifiers.
    // Assignment counts include only currently assigned cleaner records.
    const result = await pool.query(`
      SELECT b.id AS booking_id,
             s.name AS service_name,
             TO_CHAR(b.scheduled_date, 'YYYY-MM-DD') AS scheduled_date,
             TO_CHAR(b.start_time, 'HH24:MI') AS start_time,
             CASE WHEN b.end_time IS NULL THEN NULL
                  ELSE TO_CHAR(b.end_time, 'HH24:MI') END AS end_time,
             b.city, b.state,
             b.status,
             b.required_crew_size,
             b.quoted_price_cents,
             b.created_at,
             COALESCE(a.assigned_cleaners, 0)::integer AS assigned_cleaners
      FROM public.bookings b
      JOIN public.services s ON s.id = b.service_id
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::integer AS assigned_cleaners
        FROM public.booking_cleaners bc
        WHERE bc.booking_id = b.id AND bc.assignment_status = 'assigned'
      ) a ON TRUE
      ORDER BY b.scheduled_date DESC, b.start_time DESC, b.id DESC
      LIMIT $1 OFFSET $2
    `, [limit, (page - 1) * limit]);

    return res.status(200).json({
      status: "ok",
      bookings: result.rows,
      count: result.rows.length,
      page,
      limit,
      has_more: result.rowCount === limit,
      read_only: true
    });
  } catch (error) {
    console.error("Admin booking listing failed:", error.code || error.message);
    return res.status(503).json({ error: "Booking list temporarily unavailable" });
  }
});

module.exports = router;
