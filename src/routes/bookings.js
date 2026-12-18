
"use strict";

const express = require("express");
const pool = require("../db");

const {
  authenticateCustomer
} = require("../middleware/authenticate");

const {
  estimateJob,
  scheduledEnd,
  DurationError
} = require("../services/durationService");

const {
  isServedAddress,
  SERVICE_AREAS
} = require("../services/serviceArea");

// Scrubado Phase 1 - Rhode Island.
// Use the shared service-area configuration.
// City/ZIP matching is preliminary and does not
// constitute street-level address verification.

function cityMatchesZip(city, zip) {
  if (
    typeof city !== "string" ||
    typeof zip !== "string"
  ) {
    return false;
  }

  const normalized = city
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

  return Object.entries(SERVICE_AREAS).some(
    ([allowedCity, allowedZips]) =>
      allowedCity.toLowerCase() === normalized &&
      allowedZips.includes(zip)
  );
}

const router = express.Router();

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const timePattern =
  /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isDate(value) {
  if (
    typeof value !== "string" ||
    !datePattern.test(value)
  ) {
    return false;
  }

  const [year, month, day] =
    value.split("-").map(Number);

  const actual = new Date(
    Date.UTC(year, month - 1, day)
  );

  return (
    actual.getUTCFullYear() === year &&
    actual.getUTCMonth() === month - 1 &&
    actual.getUTCDate() === day
  );
}

function textField(value, max) {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.trim().length <= max
  );
}

function optionalText(value, max) {
  return (
    value == null ||
    (
      typeof value === "string" &&
      value.trim().length <= max
    )
  );
}

// This route creates an UNCONFIRMED request only.
// It never reserves a cleaner, confirms an appointment,
// or charges a payment.
// Production is separately gated.
// Street-level address verification is not yet implemented.

router.post("/", authenticateCustomer, async (req, res) => {

  // Netlify Dev can execute local functions
  // with NODE_ENV=production.
  // Only explicitly enabled development contexts
  // permit test bookings.

  const localDevelopment =
    process.env.CONTEXT === "dev" &&
    process.env.ENABLE_DEV_BOOKINGS === "true";

  // Netlify does not automatically expose CONTEXT
  // to Functions at runtime.
  // Scope ENABLE_BOOKING_REQUESTS=true to
  // Production Functions ONLY in Netlify.
  // Use false for deploy previews, branch deploys
  // and local development.

  const productionRequests =
    process.env.ENABLE_BOOKING_REQUESTS === "true";

  if (!localDevelopment && !productionRequests) {
    return res.status(503).json({
      error: "Booking creation is not enabled yet"
    });
  }

  const body = req.body || {};

  const {
    quote_id,
    scheduled_date,
    start_time,
    address_line1,
    address_line2,
    city,
    state,
    postal_code,
    customer_notes
  } = body;

  if (
    !uuidPattern.test(quote_id || "") ||
    !isDate(scheduled_date) ||
    !timePattern.test(start_time || "") ||
    !textField(address_line1, 200) ||
    !optionalText(address_line2, 200) ||
    !textField(city, 100) ||
    !isServedAddress(state, postal_code) ||
    !optionalText(customer_notes, 2000)
  ) {
    return res.status(400).json({
      error: "Invalid booking details"
    });
  }

  if (
    productionRequests &&
    body.acknowledged_unconfirmed !== true
  ) {
    return res.status(400).json({
      error: "Acknowledge that this is an unconfirmed request"
    });
  }

  // Validate the approved Rhode Island city/ZIP
  // combinations in production.
  // ZIP-only checks cannot establish municipal coverage.

  if (
    productionRequests &&
    !cityMatchesZip(city, postal_code)
  ) {
    return res.status(422).json({
      error: "City does not match the service ZIP code"
    });
  }

  let client;
  let transactionStarted = false;

  try {
    client = await pool.connect();

    await client.query("BEGIN");

    transactionStarted = true;

    // Serialize concurrent booking attempts
    // for the same quote.

    const found = await client.query(`
      SELECT id, customer_id, service_id, status, expires_at,
             postal_code, state, customer_total_cents,
             square_feet, full_baths, half_baths,
             service_code, addon_selections
      FROM public.quotes
      WHERE id = $1
      FOR UPDATE
    `, [quote_id]);

    const savedQuote = found.rows[0];

    if (
      !savedQuote ||
      savedQuote.customer_id !== req.customer.id
    ) {
      await client.query("ROLLBACK");

      transactionStarted = false;

      return res.status(404).json({
        error: "Quote not found"
      });
    }

    if (
      savedQuote.status !== "active" ||
      new Date(savedQuote.expires_at).getTime() <= Date.now()
    ) {
      await client.query("ROLLBACK");

      transactionStarted = false;

      return res.status(409).json({
        error: "Quote is expired or already used. Request a new quote."
      });
    }

    if (
      savedQuote.postal_code !== postal_code ||
      savedQuote.state.trim() !== state
    ) {
      await client.query("ROLLBACK");

      transactionStarted = false;

      return res.status(422).json({
        error: "Booking address must match the quoted service area"
      });
    }

    // PostgreSQL interprets scheduled local
    // wall-clock values in Eastern time.

    const timeCheck = await client.query(`
      SELECT
        (($1::date + $2::time)
          AT TIME ZONE 'America/New_York') > NOW()
          AS future,
        $1::date <=
          (NOW() AT TIME ZONE 'America/New_York')::date + 90
          AS within_window
    `, [scheduled_date, start_time]);

    if (
      !timeCheck.rows[0].future ||
      (
        productionRequests &&
        !timeCheck.rows[0].within_window
      )
    ) {
      await client.query("ROLLBACK");

      transactionStarted = false;

      return res.status(422).json({
        error: productionRequests
          ? "Choose a future appointment within the next 90 days"
          : "Scheduled start must be in the future"
      });
    }

    // Resolve the profile from the trusted
    // authenticated identity.

    const customerProfile = await client.query(`
      SELECT id
      FROM public.customer_profiles
      WHERE user_id = $1
    `, [req.customer.id]);

    if (
      customerProfile.rowCount !== 1 ||
      customerProfile.rows[0].id !==
        req.customer.customer_profile_id
    ) {
      throw new Error(
        "Authenticated customer profile missing or inconsistent"
      );
    }

    // Derive crew size and duration ONLY
    // from the locked, persisted quote.
    // The client cannot supply either value.

    const schedule = estimateJob(savedQuote);

    const endTime = scheduledEnd(
      start_time,
      schedule.estimated_minutes
    );

    // Persist the validated state instead of
    // hardcoding a geographic region.

    const created = await client.query(`
      INSERT INTO public.bookings (
        customer_id,
        service_id,
        quote_id,
        quoted_price_cents,
        scheduled_date,
        start_time,
        end_time,
        required_crew_size,
        address_line1,
        address_line2,
        city,
        state,
        postal_code,
        customer_notes,
        status
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12, $13, $14,
        'requested'
      )
      RETURNING
        id,
        quote_id,
        status,
        scheduled_date,
        start_time,
        end_time,
        required_crew_size,
        quoted_price_cents,
        created_at
    `, [
      customerProfile.rows[0].id,
      savedQuote.service_id,
      savedQuote.id,
      savedQuote.customer_total_cents,
      scheduled_date,
      start_time,
      endTime,
      schedule.required_crew_size,
      address_line1.trim(),
      address_line2?.trim() || null,
      city.trim(),
      state,
      postal_code,
      customer_notes?.trim() || null
    ]);

    const consumed = await client.query(`
      UPDATE public.quotes
      SET
        status = 'used',
        used_at = NOW()
      WHERE
        id = $1
        AND status = 'active'
        AND expires_at > NOW()
      RETURNING id
    `, [savedQuote.id]);

    if (consumed.rowCount !== 1) {
      await client.query("ROLLBACK");

      transactionStarted = false;

      return res.status(409).json({
        error: "Quote expired during booking. Request a new quote."
      });
    }

    await client.query("COMMIT");

    transactionStarted = false;

    return res.status(201).json({
      status: "created",
      booking: created.rows[0],
      scheduling: schedule,
      disclaimer: productionRequests
        ? "Request received, not confirmed. No cleaner is assigned, no appointment is reserved, and no payment is taken. Street address has not been independently verified."
        : "Development-only booking request. Address, cleaner availability, and payment have not been verified."
    });

  } catch (error) {
    if (client && transactionStarted) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        console.error(
          "Booking rollback failed:",
          rollbackError
        );
      }
    }

    if (error instanceof DurationError) {
      return res.status(422).json({
        error: error.message
      });
    }

    if (error.code === "23505") {
      return res.status(409).json({
        error: "Quote already has a booking"
      });
    }

    console.error(
      "Booking creation failed:",
      error
    );

    return res.status(500).json({
      error: "Unable to create booking"
    });

  } finally {
    if (client) {
      client.release();
    }
  }
});

module.exports = router;
