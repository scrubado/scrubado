"use strict";

// Admin booking overview and safeguarded development-only crew assignments.
const express = require("express");
const pool = require("../db");
const { authenticateAdmin } = require("../middleware/authenticateAdmin");
const { isServedAddress } = require("../services/serviceArea");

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


const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function currentAdmin(db, id, lock = false) {
  return db.query(`
    SELECT id FROM public.users
    WHERE id = $1 AND role = 'admin' AND status = 'active'
    ${lock ? 'FOR SHARE' : ''}
  `, [id]);
}

async function bookingForAssignment(db, bookingId, lock = false) {
  const result = await db.query(`
    SELECT id, status, cleaner_id, required_crew_size,
           TO_CHAR(scheduled_date, 'YYYY-MM-DD') AS scheduled_date,
           TO_CHAR(start_time, 'HH24:MI') AS start_time,
           CASE WHEN end_time IS NULL THEN NULL ELSE TO_CHAR(end_time, 'HH24:MI') END AS end_time,
           state, postal_code
    FROM public.bookings WHERE id = $1
    ${lock ? 'FOR UPDATE' : ''}
  `, [bookingId]);
  return result.rows[0] || null;
}

async function openCrewSlot(db, booking) {
  if (!booking) return { error: 'Booking not found', status: 404 };
  if (!isServedAddress(booking.state, booking.postal_code)) {
    return { error: 'Booking is outside the current service area', status: 409 };
  }
  if (!booking.end_time || booking.start_time >= booking.end_time ||
      ![1, 2].includes(Number(booking.required_crew_size))) {
    return { error: 'Booking scheduling or crew information requires review', status: 409 };
  }
  const schedule = await db.query(`
    SELECT (($1::date + $2::time) AT TIME ZONE 'America/New_York') > NOW() AS future
  `, [booking.scheduled_date, booking.start_time]);
  if (!schedule.rows[0]?.future) {
    return { error: 'Assignments require a future booking', status: 409 };
  }
  const assignedResult = await db.query(`
    SELECT cleaner_id, crew_role FROM public.booking_cleaners
    WHERE booking_id = $1 AND assignment_status = 'assigned'
  `, [booking.id]);
  const assigned = assignedResult.rows;
  if (booking.status === 'requested' && booking.cleaner_id === null && assigned.length === 0) {
    return { role: 'lead', assigned };
  }
  if (Number(booking.required_crew_size) === 2 && booking.status === 'accepted' &&
      assigned.length === 1 && assigned[0].crew_role === 'lead' &&
      booking.cleaner_id === assigned[0].cleaner_id) {
    return { role: 'second', assigned };
  }
  return { error: 'Booking has no open crew position or inconsistent assignments', status: 409 };
}

// Admin-only, read-only candidate list. This is a preview, NOT a reservation;
// the write endpoint repeats checks under row locks before any assignment.
router.get('/bookings/:id/eligible-cleaners', authenticateAdmin, async (req, res) => {
  if (!UUID.test(req.params.id || '')) {
    return res.status(400).json({ error: 'Invalid booking ID' });
  }
  try {
    const actor = await currentAdmin(pool, req.admin.id);
    if (actor.rowCount !== 1) return res.status(403).json({ error: 'Administrator access required' });

    const booking = await bookingForAssignment(pool, req.params.id);
    const slot = await openCrewSlot(pool, booking);
    if (slot.error) return res.status(slot.status).json({ error: slot.error });

    const result = await pool.query(`
      SELECT cp.id AS cleaner_profile_id, u.first_name, u.last_name,
             cp.is_verified, cp.accepts_new_jobs
      FROM public.cleaner_profiles cp
      JOIN public.users u ON u.id = cp.user_id
      WHERE u.role = 'cleaner' AND u.status = 'active'
        AND cp.is_verified = true AND cp.accepts_new_jobs = true
        AND NOT EXISTS (
          SELECT 1 FROM public.booking_cleaners bc
          WHERE bc.booking_id = $1 AND bc.cleaner_id = cp.id
            AND bc.assignment_status = 'assigned'
        )
        AND EXISTS (
          SELECT 1 FROM public.cleaner_availability av
          WHERE av.cleaner_id = cp.id AND av.is_available = true
            AND av.available_date = $2::date
            AND av.start_time <= $3::time AND av.end_time >= $4::time
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.booking_cleaners bc
          JOIN public.bookings b ON b.id = bc.booking_id
          WHERE bc.cleaner_id = cp.id AND bc.assignment_status = 'assigned'
            AND b.status IN ('requested','accepted','confirmed','in_progress')
            AND b.scheduled_date = $2::date
            AND b.start_time < $4::time AND b.end_time > $3::time
        )
      ORDER BY u.last_name, u.first_name, cp.id
      LIMIT 100
    `, [booking.id, booking.scheduled_date, booking.start_time, booking.end_time]);
    return res.status(200).json({
      status: 'ok', booking_id: booking.id, open_role: slot.role,
      cleaners: result.rows, count: result.rowCount, limit: 100,
      read_only: true,
      note: 'Candidate list is a snapshot; all eligibility and conflict checks repeat on assignment.'
    });
  } catch (error) {
    console.error('Admin eligible cleaner lookup failed:', error.code || error.message);
    return res.status(503).json({ error: 'Eligible cleaners temporarily unavailable' });
  }
});

// INITIAL assignment only; never substitutes an existing cleaner.
// Development mode only; NO Stripe, payment capture, payout allocation or booking confirmation.
router.post('/bookings/:id/assign', authenticateAdmin, async (req, res) => {
  if (process.env.CONTEXT !== 'dev' || process.env.ENABLE_DEV_JOB_ACCEPTANCE !== 'true') {
    return res.status(503).json({ error: 'Administrative crew assignment is disabled' });
  }
  if (!UUID.test(req.params.id || '') || !UUID.test(req.body?.cleaner_profile_id || '')) {
    return res.status(400).json({ error: 'Valid booking and cleaner profile IDs are required' });
  }
  // An admin must confirm the cleaner has agreed to the specific assignment.
  if (!req.body || Array.isArray(req.body) ||
      Object.keys(req.body).sort().join(',') !== 'cleaner_profile_id,confirmed_cleaner_consent' ||
      req.body.confirmed_cleaner_consent !== true) {
    return res.status(400).json({ error: 'Explicit cleaner consent confirmation is required' });
  }

  const cleanerId = req.body.cleaner_profile_id;
  let client;
  let tx = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN'); tx = true;
    const actor = await currentAdmin(client, req.admin.id, true);
    if (actor.rowCount !== 1) {
      await client.query('ROLLBACK'); tx = false;
      return res.status(403).json({ error: 'Administrator access required' });
    }

    // SAME lock order as cleaner acceptance and availability edits:
    // cleaner profile first, booking second.
    const eligibility = await client.query(`
      SELECT cp.id FROM public.cleaner_profiles cp
      JOIN public.users u ON u.id = cp.user_id
      WHERE cp.id = $1 AND u.role = 'cleaner' AND u.status = 'active'
        AND cp.is_verified = true AND cp.accepts_new_jobs = true
      FOR UPDATE OF cp
    `, [cleanerId]);
    if (eligibility.rowCount !== 1) {
      await client.query('ROLLBACK'); tx = false;
      return res.status(409).json({ error: 'Cleaner is not currently eligible' });
    }

    const booking = await bookingForAssignment(client, req.params.id, true);
    const slot = await openCrewSlot(client, booking);
    if (slot.error) {
      await client.query('ROLLBACK'); tx = false;
      return res.status(slot.status).json({ error: slot.error });
    }
    if (slot.assigned.some(row => row.cleaner_id === cleanerId)) {
      await client.query('ROLLBACK'); tx = false;
      return res.status(409).json({ error: 'Cleaner is already assigned to this booking' });
    }

    const availability = await client.query(`
      SELECT 1 FROM public.cleaner_availability
      WHERE cleaner_id = $1 AND is_available = true
        AND available_date = $2::date
        AND start_time <= $3::time AND end_time >= $4::time
      LIMIT 1
    `, [cleanerId, booking.scheduled_date, booking.start_time, booking.end_time]);
    if (!availability.rowCount) {
      await client.query('ROLLBACK'); tx = false;
      return res.status(409).json({ error: 'Cleaner is unavailable for the full booking' });
    }
    const conflicts = await client.query(`
      SELECT 1 FROM public.booking_cleaners bc
      JOIN public.bookings b ON b.id = bc.booking_id
      WHERE bc.cleaner_id = $1 AND bc.assignment_status = 'assigned'
        AND b.status IN ('requested','accepted','confirmed','in_progress')
        AND b.scheduled_date = $2::date
        AND b.start_time < $4::time AND b.end_time > $3::time
      LIMIT 1
    `, [cleanerId, booking.scheduled_date, booking.start_time, booking.end_time]);
    if (conflicts.rowCount) {
      await client.query('ROLLBACK'); tx = false;
      return res.status(409).json({ error: 'Cleaner has an overlapping assignment' });
    }

    await client.query(`
      INSERT INTO public.booking_cleaners
        (booking_id, cleaner_id, crew_role, assignment_status)
      VALUES ($1, $2, $3, 'assigned')
    `, [booking.id, cleanerId, slot.role]);
    if (slot.role === 'lead') {
      await client.query(`
        UPDATE public.bookings
        SET cleaner_id = $2, status = 'accepted', updated_at = NOW()
        WHERE id = $1
      `, [booking.id, cleanerId]);
    } else {
      await client.query('UPDATE public.bookings SET updated_at = NOW() WHERE id = $1', [booking.id]);
    }
    // Audit in same transaction: failure rolls back both booking and assignment.
    await client.query(`
      INSERT INTO public.audit_logs
        (actor_user_id, action, entity_type, entity_id, old_values, new_values)
      VALUES ($1, 'booking.cleaner_assigned', 'booking', $2, $3::jsonb, $4::jsonb)
    `, [
      req.admin.id, booking.id,
      JSON.stringify({ status: booking.status, assigned_count: slot.assigned.length }),
      JSON.stringify({ status: 'accepted', cleaner_profile_id: cleanerId,
        crew_role: slot.role, assigned_count: slot.assigned.length + 1,
        confirmed_cleaner_consent: true })
    ]);
    await client.query('COMMIT'); tx = false;
    return res.status(200).json({
      status: 'assigned', booking_id: booking.id, cleaner_profile_id: cleanerId,
      crew_role: slot.role, assigned_count: slot.assigned.length + 1,
      required_count: Number(booking.required_crew_size),
      filled: slot.assigned.length + 1 === Number(booking.required_crew_size),
      note: 'Development-only assignment. No payout, payment, or confirmation performed.'
    });
  } catch (error) {
    if (client && tx) {
      try { await client.query('ROLLBACK'); }
      catch (rollbackError) { console.error('Admin assignment rollback failed:', rollbackError.code || rollbackError.message); }
    }
    if (error.code === '23505') return res.status(409).json({ error: 'Conflicting or duplicate assignment' });
    console.error('Admin crew assignment failed:', error.code || error.message);
    return res.status(503).json({ error: 'Unable to assign cleaner; review booking state' });
  } finally {
    if (client) client.release();
  }
});

module.exports = router;
