"use strict";

// Phase 2: record administrator approval and customer consent before payments.
// Neither operation changes booking status or touches Stripe.
const express = require("express");
const pool = require("../db");
const { authenticateAdmin } = require("../middleware/authenticateAdmin");
const { authenticateCustomer } = require("../middleware/authenticate");
const router = express.Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function runLocked(action, req, res) {
  if (!UUID.test(req.params.id || "")) return res.status(400).json({ error: "Invalid booking ID" });
  if (!req.body || Array.isArray(req.body) || typeof req.body !== "object" ||
      Object.keys(req.body).sort().join(",") !== "acknowledged_unconfirmed" ||
      req.body.acknowledged_unconfirmed !== true) {
    return res.status(400).json({ error: "Explicit acknowledgment required" });
  }
  let client;
  let tx = false;
  try {
    client = await pool.connect();
    await client.query("BEGIN"); tx = true;
    const actor = await client.query(`
      SELECT id FROM public.users WHERE id = $1 AND role = $2 AND status = 'active' FOR SHARE
    `, [action === "admin" ? req.admin.id : req.customer.id, action === "admin" ? "admin" : "customer"]);
    if (actor.rowCount !== 1) return await refuse(client, res, 403, "Access denied");

    const result = await client.query(`
      SELECT b.id, b.status, b.customer_id, b.service_id, b.quote_id,
             b.required_crew_size, b.cleaner_id, b.quoted_price_cents,
             ((b.scheduled_date + b.start_time) AT TIME ZONE 'America/New_York') > NOW() AS future,
             q.status AS quote_status, q.currency, q.customer_total_cents, q.cleaner_total_cents,
             q.service_id AS quote_service_id, cp.id AS quote_customer_profile_id
      FROM public.bookings b
      JOIN public.quotes q ON q.id = b.quote_id
      JOIN public.customer_profiles cp ON cp.user_id = q.customer_id
      WHERE b.id = $1
      FOR UPDATE OF b
    `, [req.params.id]);
    if (result.rowCount !== 1) return await refuse(client, res, 404, "Booking not found");
    const b = result.rows[0];
    if (action === "customer" && b.customer_id !== req.customer.customer_profile_id) {
      return await refuse(client, res, 404, "Booking not found");
    }
    const total = Number(b.quoted_price_cents);
    if (b.status !== "accepted" || !b.future || b.quote_status !== "used" ||
        String(b.currency).toUpperCase() !== "USD" ||
        !Number.isSafeInteger(total) || total <= 0 ||
        String(b.quoted_price_cents) !== String(b.customer_total_cents) ||
        b.customer_id !== b.quote_customer_profile_id || b.service_id !== b.quote_service_id) {
      return await refuse(client, res, 409, "Booking is not eligible for approval");
    }

    const crew = await client.query(`
      SELECT id, cleaner_id, crew_role, payout_cents FROM public.booking_cleaners
      WHERE booking_id = $1 AND assignment_status = 'assigned'
      ORDER BY crew_role, id FOR SHARE
    `, [b.id]);
    const size = Number(b.required_crew_size);
    const lead = crew.rows.filter(x => x.crew_role === "lead");
    const second = crew.rows.filter(x => x.crew_role === "second");
    if (![1, 2].includes(size) || crew.rowCount !== size || lead.length !== 1 ||
        second.length !== size - 1 || lead[0].cleaner_id !== b.cleaner_id ||
        new Set(crew.rows.map(x => x.cleaner_id)).size !== size ||
        crew.rows.some(x => x.payout_cents === null || !/^[0-9]+$/.test(String(x.payout_cents))) ||
        crew.rows.reduce((acc, x) => acc + BigInt(x.payout_cents || 0), 0n) !== BigInt(b.cleaner_total_cents || 0)) {
      return await refuse(client, res, 409, "Complete crew and compensation allocation required");
    }
    const fingerprint = crew.rows.map(x => `${x.id}:${x.cleaner_id}:${x.crew_role}`).join("|");
    const prior = await client.query(`
      SELECT booking_id, crew_fingerprint, approved_price_cents, customer_confirmed_at
      FROM public.booking_approvals WHERE booking_id = $1 FOR UPDATE
    `, [b.id]);
    if (action === "admin") {
      if (prior.rowCount) return await refuse(client, res, 409, "Booking already approved; changes require administrator review");
      await client.query(`
        INSERT INTO public.booking_approvals
          (booking_id, admin_user_id, crew_fingerprint, approved_price_cents)
        VALUES ($1, $2, $3, $4)
      `, [b.id, req.admin.id, fingerprint, total]);
      await client.query("COMMIT"); tx = false;
      return res.status(200).json({ status: "admin_approved", booking_id: b.id, customer_confirmation_required: true, payment_enabled: false });
    }
    if (!prior.rowCount || prior.rows[0].customer_confirmed_at ||
        prior.rows[0].crew_fingerprint !== fingerprint ||
        String(prior.rows[0].approved_price_cents) !== String(total)) {
      return await refuse(client, res, 409, "Administrator approval missing, stale, or already confirmed");
    }
    const update = await client.query(`
      UPDATE public.booking_approvals
      SET customer_user_id = $2, customer_confirmed_at = NOW()
      WHERE booking_id = $1 AND customer_confirmed_at IS NULL
      RETURNING booking_id
    `, [b.id, req.customer.id]);
    if (update.rowCount !== 1) return await refuse(client, res, 409, "Already confirmed");
    await client.query("COMMIT"); tx = false;
    return res.status(200).json({ status: "customer_approved", booking_id: b.id, payment_enabled: false, note: "Consent recorded. No money charged and appointment not yet confirmed." });
  } catch (error) {
    if (tx && client) { try { await client.query("ROLLBACK"); } catch (_) {} }
    console.error("Booking approval error", { code: error.code, message: error.message });
    return res.status(503).json({ error: "Approval unavailable" });
  } finally { if (client) client.release(); }
}
async function refuse(client, res, status, message) {
  await client.query("ROLLBACK");
  return res.status(status).json({ error: message });
}

// Disabled until schema and admin/customer UI are integrated and reviewed.
function gate(req, res, next) {
  if (process.env.ENABLE_BOOKING_APPROVALS !== "true") {
    return res.status(503).json({ error: "Booking approvals are not enabled" });
  }
  return next();
}
router.post("/admin/bookings/:id/approve", authenticateAdmin, gate, (req, res) => runLocked("admin", req, res));
router.post("/bookings/:id/customer-confirm", authenticateCustomer, gate, (req, res) => runLocked("customer", req, res));
module.exports = router;
