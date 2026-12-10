"use strict";
// Isolated authorization and transaction tests: no Neon/Stripe connections.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const IDS = {
  booking: "a742983e-8c4e-4a36-a7cd-4b8fb590c271",
  admin: "309f8a4e-26ce-4835-8363-53fbe7e73028",
  customer: "7a3f1336-6e2c-4bc6-bfe3-5350b637b112",
  profile: "5f864214-18b3-450e-a30a-5ce63a22bf52",
  lead: "93d8f5ac-9912-4621-ac0a-d91ccf930a30",
  assignment: "1bb6ba45-fc20-4956-83e1-d3a1146e37c7",
  service: "119b2c5b-aeaa-4f59-8374-e4c7dba9f326"
};
const asRows = values => ({ rowCount: values.length, rows: values });
const fingerprint = `${IDS.assignment}:${IDS.lead}:lead`;

function setup(opts = {}) {
  const handlers = new Map();
  const adminAuth = function adminAuth() {};
  const customerAuth = function customerAuth() {};
  let connections = 0;
  let released = 0;
  const queries = [];
  const writes = [];
  const booking = {
    id: IDS.booking, status: "accepted", customer_id: IDS.profile, service_id: IDS.service,
    quote_id: IDS.booking, required_crew_size: 1, cleaner_id: IDS.lead,
    quoted_price_cents: 21750, future: true, quote_status: "used", currency: "USD",
    customer_total_cents: 21750, cleaner_total_cents: 16530,
    quote_service_id: IDS.service, quote_customer_profile_id: IDS.profile,
    ...opts.booking
  };
  const assigned = opts.crew ?? [{ id: IDS.assignment, cleaner_id: IDS.lead, crew_role: "lead", payout_cents: "16530" }];
  const existing = opts.prior === undefined ? [{
    booking_id: IDS.booking, crew_fingerprint: fingerprint, approved_price_cents: 21750,
    customer_confirmed_at: null
  }] : opts.prior;
  const client = {
    async query(sql, params = []) {
      const q = sql.trim().replace(/\s+/g, " ");
      queries.push({ sql: q, params });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(q)) { writes.push(q); return asRows([]); }
      if (q.includes("FROM public.users")) return asRows(opts.actorActive === false ? [] : [{ id: params[0] }]);
      if (q.includes("FROM public.bookings b")) return asRows(opts.bookingMissing ? [] : [booking]);
      if (q.includes("FROM public.booking_cleaners")) return asRows(assigned);
      if (q.includes("FROM public.booking_approvals WHERE")) return asRows(existing);
      if (q.includes("INSERT INTO public.booking_approvals")) {
        if (opts.failInsert) throw new Error("Simulated insert failure");
        writes.push("INSERT"); return asRows([]);
      }
      if (q.includes("UPDATE public.booking_approvals")) {
        if (opts.failUpdate) throw new Error("Simulated update failure");
        writes.push("UPDATE"); return asRows(opts.updateMissing ? [] : [{ booking_id: IDS.booking }]);
      }
      throw new Error(`Unexpected SQL: ${q}`);
    },
    release() { released++; }
  };
  const router = {
    post(route, auth, gate, action) { handlers.set(route, { auth, gate, action }); }
  };
  const source = fs.readFileSync(path.join(__dirname, "../src/routes/bookingApprovals.js"), "utf8");
  const mod = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports,process,console){${source}\n})`, {}) (
    name => {
      if (name === "express") return { Router: () => router };
      if (name === "../db") return { connect: async () => { connections++; return client; } };
      if (name === "../middleware/authenticateAdmin") return { authenticateAdmin: adminAuth };
      if (name === "../middleware/authenticate") return { authenticateCustomer: customerAuth };
      throw new Error(`Unknown dependency ${name}`);
    }, mod, mod.exports,
    { env: { ENABLE_BOOKING_APPROVALS: opts.enabled ?? "true" } },
    { error() {} }
  );
  async function invoke(action = "admin", overrides = {}) {
    const route = handlers.get(action === "admin" ? "/admin/bookings/:id/approve" : "/bookings/:id/customer-confirm");
    assert.ok(route, "approval route registered");
    assert.equal(route.auth, action === "admin" ? adminAuth : customerAuth);
    const req = {
      params: { id: IDS.booking },
      body: { acknowledged_unconfirmed: true },
      admin: { id: IDS.admin },
      customer: { id: IDS.customer, customer_profile_id: IDS.profile },
      ...overrides
    };
    const res = { statusCode: 200, body: undefined,
      status(n) { this.statusCode = n; return this; },
      json(data) { this.body = data; return this; }
    };
    let passedGate = false;
    const next = () => { passedGate = true; };
    route.gate(req, res, next);
    if (passedGate) await route.action(req, res);
    return res;
  }
  return { invoke, queries, writes, get connections() { return connections; }, get released() { return released; } };
}

test("approval endpoints are disabled without the exact production feature flag", async () => {
  for (const flag of ["false", "TRUE", "1", ""]) {
    const h = setup({ enabled: flag });
    const res = await h.invoke();
    assert.equal(res.statusCode, 503);
    assert.equal(h.connections, 0);
  }
});

test("requires a valid booking UUID and exact acknowledgment before a connection", async () => {
  for (const overrides of [
    { params: { id: "bad" } },
    { body: {} },
    { body: { acknowledged_unconfirmed: false } },
    { body: { acknowledged_unconfirmed: true, extra: true } }
  ]) {
    const h = setup();
    assert.equal((await h.invoke("admin", overrides)).statusCode, 400);
    assert.equal(h.connections, 0);
  }
});

test("inactive admin or customer is refused and rolled back", async () => {
  for (const action of ["admin", "customer"]) {
    const h = setup({ actorActive: false });
    assert.equal((await h.invoke(action)).statusCode, 403);
    assert.ok(h.writes.includes("ROLLBACK"));
    assert.equal(h.released, 1);
  }
});

test("customer cannot confirm someone else's booking", async () => {
  const h = setup();
  const res = await h.invoke("customer", { customer: { id: IDS.customer, customer_profile_id: IDS.admin } });
  assert.equal(res.statusCode, 404);
  assert.ok(!h.writes.includes("UPDATE"));
  assert.ok(h.writes.includes("ROLLBACK"));
});

test("missing, past, or financially inconsistent bookings are refused", async () => {
  const cases = [
    { bookingMissing: true, expected: 404 },
    { booking: { future: false }, expected: 409 },
    { booking: { status: "requested" }, expected: 409 },
    { booking: { quoted_price_cents: 20000 }, expected: 409 },
    { booking: { quote_customer_profile_id: IDS.admin }, expected: 409 }
  ];
  for (const { expected, ...settings } of cases) {
    const h = setup(settings);
    assert.equal((await h.invoke("admin")).statusCode, expected);
    assert.ok(!h.writes.includes("INSERT"));
  }
});

test("rejects incomplete crews and payout totals inconsistent with the quote", async () => {
  for (const settings of [
    { crew: [] },
    { crew: [{ id: IDS.assignment, cleaner_id: IDS.lead, crew_role: "lead", payout_cents: null }] },
    { crew: [{ id: IDS.assignment, cleaner_id: IDS.lead, crew_role: "lead", payout_cents: "16529" }] },
    { crew: [{ id: IDS.assignment, cleaner_id: IDS.customer, crew_role: "lead", payout_cents: "16530" }] }
  ]) {
    const h = setup(settings);
    assert.equal((await h.invoke("admin")).statusCode, 409);
    assert.ok(!h.writes.includes("INSERT"));
  }
});

test("admin stores approval for exact crew and quote, without charging or confirming booking", async () => {
  const h = setup({ prior: [] });
  const res = await h.invoke("admin");
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "admin_approved");
  assert.equal(res.body.payment_enabled, false);
  assert.ok(h.writes.includes("INSERT"));
  const insert = h.queries.find(q => q.sql.includes("INSERT INTO public.booking_approvals"));
  assert.deepEqual(Array.from(insert.params), [IDS.booking, IDS.admin, fingerprint, 21750]);
  assert.ok(h.writes.includes("COMMIT"));
  assert.equal(h.released, 1);
});

test("duplicate administrator approval rejected", async () => {
  const h = setup();
  assert.equal((await h.invoke("admin")).statusCode, 409);
  assert.ok(!h.writes.includes("INSERT"));
});

test("customer confirmation requires existing current approval and matching crew and amount", async () => {
  for (const prior of [
    [],
    [{ crew_fingerprint: "stale", approved_price_cents: 21750, customer_confirmed_at: null }],
    [{ crew_fingerprint: fingerprint, approved_price_cents: 22200, customer_confirmed_at: null }],
    [{ crew_fingerprint: fingerprint, approved_price_cents: 21750, customer_confirmed_at: "2026-12-10" }]
  ]) {
    const h = setup({ prior });
    assert.equal((await h.invoke("customer")).statusCode, 409);
    assert.ok(!h.writes.includes("UPDATE"));
  }
});

test("customer records consent only once without changing booking status or touching Stripe", async () => {
  const h = setup();
  const res = await h.invoke("customer");
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "customer_approved");
  assert.equal(res.body.payment_enabled, false);
  const update = h.queries.find(q => q.sql.includes("UPDATE public.booking_approvals"));
  assert.deepEqual(Array.from(update.params), [IDS.booking, IDS.customer]);
  assert.ok(h.writes.includes("COMMIT"));
});

test("concurrent or stale customer confirmation fails when conditional update affects zero rows", async () => {
  const h = setup({ updateMissing: true });
  assert.equal((await h.invoke("customer")).statusCode, 409);
  assert.ok(h.writes.includes("ROLLBACK"));
});

test("database failures roll back and never return internal errors", async () => {
  for (const [action, options] of [["admin", { prior: [], failInsert: true }], ["customer", { failUpdate: true }]]) {
    const h = setup(options);
    const res = await h.invoke(action);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.error, "Approval unavailable");
    assert.ok(h.writes.includes("ROLLBACK"));
    assert.equal(h.released, 1);
  }
});
