"use strict";

const express = require("express");
const pool = require("../db");
const { authenticateCustomer } = require("../middleware/authenticate");
const { isServedAddress } = require("../services/serviceArea");
const { findAvailableCleaners } = require("../services/schedulingService");
const { DurationError } = require("../services/durationService");

const router = express.Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function validDate(value) {
  if (typeof value !== "string" || !DATE.test(value)) return false;

  const [year, month, day] = value.split("-").map(Number);
  const actual = new Date(Date.UTC(year, month - 1, day));

  return actual.getUTCFullYear() === year &&
    actual.getUTCMonth() === month - 1 &&
    actual.getUTCDate() === day;
}

// Read-only availability lookup.
// Does not create bookings, reserve cleaners, or collect payment.
router.post("/availability", authenticateCustomer, async (req, res) => {
  const { quote_id, scheduled_date, start_time } = req.body || {};

  if (
    typeof quote_id !== "string" ||
    !UUID.test(quote_id) ||
    !validDate(scheduled_date) ||
    typeof start_time !== "string" ||
    !TIME.test(start_time)
  ) {
    return res.status(400).json({
      error: "Valid quote ID, date and start time are required"
    });
  }

  try {
    const quoteResult = await pool.query(`
      SELECT id, customer_id, status, expires_at,
             state, postal_code, square_feet,
             service_code, full_baths, half_baths,
             addon_selections
      FROM public.quotes
      WHERE id = $1
    `, [quote_id]);

    const quote = quoteResult.rows[0];

    if (!quote || quote.customer_id !== req.customer.id) {
      return res.status(404).json({ error: "Quote not found" });
    }

    if (
      quote.status !== "active" ||
      new Date(quote.expires_at).getTime() <= Date.now()
    ) {
      return res.status(409).json({
        error: "Quote expired or already used"
      });
    }

    if (!isServedAddress(quote.state, quote.postal_code)) {
      return res.status(422).json({
        error: "Quote is outside the current service area"
      });
    }

    // PostgreSQL evaluates the appointment in Eastern Time.
    const timeResult = await pool.query(`
      SELECT
        (($1::date + $2::time)
          AT TIME ZONE 'America/New_York') > NOW()
          AS future,
        $1::date >=
          (NOW() AT TIME ZONE 'America/New_York')::date
          AND
        $1::date <=
          (NOW() AT TIME ZONE 'America/New_York')::date + 90
          AS within_window
    `, [scheduled_date, start_time]);

    const timing = timeResult.rows[0];

    if (!timing.future || !timing.within_window) {
      return res.status(422).json({
        error: "Choose a future appointment within 90 days"
      });
    }

    const availability = await findAvailableCleaners(
      pool,
      quote,
      scheduled_date,
      start_time
    );

    return res.status(200).json({
      status: "ok",
      quote_id,
      ...availability,
      note: "Availability is a snapshot, not a reservation."
    });

  } catch (error) {
    if (error instanceof DurationError) {
      return res.status(422).json({
        error: error.message
      });
    }

    console.error("Booking availability lookup failed:", {
      code: error.code,
      message: error.message
    });

    return res.status(503).json({
      error: "Unable to retrieve booking availability"
    });
  }
});

module.exports = router;
