
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const BOOKING = "cbd03ea7-195b-4fb3-80f4-8639c14e3d2c";
const CUSTOMER_PROFILE = "0ecc89d4-0f40-4153-81e8-9e3781feffe0";
const USER = "d6a56247-35fe-4d2b-8d77-a348858fa49d";
function setup({ found = true, sqlError = false, row = {} } = {}) {
  const calls = [];
  const handlers = new Map();
  const middleware = () => {};
  const base = {
    id: BOOKING, status: "accepted", quoted_price_cents: "21750",
    required_crew_size: 1, scheduled_date: "2026-12-16", start_time: "10:00",
    end_time: "13:00", city: "Pawtucket", state: "RI", postal_code: "02860",
    service_name: "Standard", currency: "USD", customer_total_cents: "21750",
    quote_status: "used", crew_count: 1, lead_count: 1, second_count: 0,
    cleaners: [{ role: "lead", first_name: "Test", last_name: "Cleaner" }],
  };
  const pool = { async query(sql, args) {
    calls.push({ sql, args });
    if (sqlError) throw Error("offline");
    return found ? { rowCount: 1, rows: [{ ...base, ...row }] } : { rowCount: 0, rows: [] };
  } };
  const source = fs.readFileSync(path.join(__dirname, "../src/routes/customerBookingReview.js"), "utf8");
  const mod = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports,console){${source}\n})`, {})((name) => {
    if (name === "express") return { Router: () => ({ get(route, auth, handler) { handlers.set(route, { auth, handler }); } }) };
    if (name === "../db") return pool;
    if (name === "../middleware/authenticate") return { authenticateCustomer: middleware };
    throw Error(`Unknown dependency: ${name}`);
  }, mod, mod.exports, { error() {} });
  const route = handlers.get("/:id/review");
  assert.equal(route.auth, middleware);
  async function invoke(id = BOOKING) {
    const res = { statusCode: 200, status(value) { this.statusCode = value; return this; },
      json(body) { this.body = body; return this; } };
    await route.handler({ params: { id }, customer: { id: USER, customer_profile_id: CUSTOMER_PROFILE } }, res);
    return res;
  }
  return { invoke, calls };
}

test("invalid ID denied before database access", async () => {
  const h = setup();
  assert.equal((await h.invoke("bad")).statusCode, 400);
  assert.equal(h.calls.length, 0);
});
test("booking lookup requires matching booking profile and quote user", async () => {
  const h = setup({ found: false });
  assert.equal((await h.invoke()).statusCode, 404);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].args[1], CUSTOMER_PROFILE);
  assert.equal(h.calls[0].args[2], USER);
  assert.match(h.calls[0].sql, /b\.customer_id = \$2/);
  assert.match(h.calls[0].sql, /q\.customer_id = \$3/);
});
test("customer sees assigned cleaner and final quote but checkout remains disabled", async () => {
  const res = await setup().invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.booking.price_cents, 21750);
  assert.equal(res.body.booking.crew_complete, true);
  assert.equal(res.body.booking.cleaners[0].role, "lead");
  assert.equal(res.body.payment_enabled, false);
  assert.equal(res.body.customer_confirmation_enabled, false);
  assert.equal(JSON.stringify(res.body).includes("client_secret"), false);
});
test("incomplete crew and inconsistent totals don't show a valid final amount", async () => {
  const res = await setup({ row: { crew_count: 1, required_crew_size: 2, customer_total_cents: "23000" } }).invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.booking.crew_complete, false);
  assert.equal(res.body.booking.price_cents, null);
  assert.equal(res.body.payment_enabled, false);
});
test("database errors fail without leaking customer information", async () => {
  const res = await setup({ sqlError: true }).invoke();
  assert.equal(res.statusCode, 503);
  assert.equal(JSON.stringify(res.body).includes("offline"), false);
});
