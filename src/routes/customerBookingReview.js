"use strict";

// Phase 2: authenticated, read-only customer review of a saved booking.
// This route does not grant approval, prepare a PaymentIntent, or confirm a booking.
const express = require("express");
const pool = require("../db");
const { authenticateCustomer } = require("../middleware/authenticate");

const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

router.get("/:id/review", authenticateCustomer, async (req, res) => {
  if (!UUID.test(req.params.id || "")) {
    return res.status(400).json({ error: "Invalid booking ID" });
  }
  try {
    const result = await pool.query(`
      SELECT b.id, b.status, b.quoted_price_cents, b.required_crew_size,
             TO_CHAR(b.scheduled_date, 'YYYY-MM-DD') AS scheduled_date,
             TO_CHAR(b.start_time, 'HH24:MI') AS start_time,
             CASE WHEN b.end_time IS NULL THEN NULL
                  ELSE TO_CHAR(b.end_time, 'HH24:MI') END AS end_time,
             b.city, b.state, b.postal_code,
             s.name AS service_name,
             q.currency, q.customer_total_cents, q.status AS quote_status,
             (SELECT COUNT(*)::integer FROM public.booking_cleaners bc
              WHERE bc.booking_id = b.id AND bc.assignment_status = 'assigned') AS crew_count,
             (SELECT COUNT(*)::integer FROM public.booking_cleaners bc
              WHERE bc.booking_id = b.id AND bc.assignment_status = 'assigned'
                AND bc.crew_role = 'lead') AS lead_count,
             (SELECT COUNT(*)::integer FROM public.booking_cleaners bc
              WHERE bc.booking_id = b.id AND bc.assignment_status = 'assigned'
                AND bc.crew_role = 'second') AS second_count,
             (SELECT COALESCE(json_agg(json_build_object(
                'role', crew.crew_role,
                'first_name', u.first_name,
                'last_name', u.last_name
              ) ORDER BY CASE WHEN crew.crew_role = 'lead' THEN 0 ELSE 1 END), '[]'::json)
              FROM public.booking_cleaners crew
              JOIN public.cleaner_profiles cp ON cp.id = crew.cleaner_id
              JOIN public.users u ON u.id = cp.user_id
              WHERE crew.booking_id = b.id AND crew.assignment_status = 'assigned') AS cleaners
      FROM public.bookings b
      JOIN public.quotes q ON q.id = b.quote_id
      JOIN public.services s ON s.id = b.service_id
      WHERE b.id = $1
        AND b.customer_id = $2
        AND q.customer_id = $3
    `, [req.params.id, req.customer.customer_profile_id, req.customer.id]);

    if (result.rowCount !== 1) {
      // Do not distinguish nonexistent bookings from other customers' bookings.
      return res.status(404).json({ error: "Booking not found" });
    }
    const b = result.rows[0];
    const required = Number(b.required_crew_size);
    const assigned = Number(b.crew_count);
    const crewComplete = [1, 2].includes(required) && assigned === required &&
      Number(b.lead_count) === 1 && Number(b.second_count) === required - 1;
    const amount = Number(b.quoted_price_cents);
    const priceMatches = Number.isSafeInteger(amount) && amount > 0 &&
      String(b.quoted_price_cents) === String(b.customer_total_cents) &&
      String(b.currency).trim().toUpperCase() === "USD" && b.quote_status === "used";
    return res.status(200).json({
      status: "ok",
      booking: {
        id: b.id,
        status: b.status,
        service_name: b.service_name,
        scheduled_date: b.scheduled_date,
        start_time: b.start_time,
        end_time: b.end_time,
        city: b.city,
        state: b.state,
        postal_code: b.postal_code,
        price_cents: priceMatches ? amount : null,
        currency: b.currency,
        required_crew_size: required,
        assigned_crew_size: assigned,
        crew_complete: crewComplete,
        cleaners: b.cleaners || []
      },
      // Phase 2 approval/checkout is intentionally not live yet.
      customer_confirmation_enabled: false,
      payment_enabled: false,
      next_step: crewComplete && b.status === "accepted" && priceMatches
        ? "Awaiting administrator approval and customer confirmation"
        : "Booking requires review before customer confirmation"
    });
  } catch (error) {
    console.error("Customer booking review failed:", error.code || error.message);
    return res.status(503).json({ error: "Booking review temporarily unavailable" });
  }
});

module.exports = router;
