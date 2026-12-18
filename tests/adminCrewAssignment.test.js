
"use strict";
// Isolated Phase 6 route tests. No network, credentials, or Neon connection.
// Uses the same node:test + vm dependency-injection pattern as bookings.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const bookingId = "0012301e-0a95-41d7-a039-3270aa529d95";
const cleanerId = "e5a92cbb-95ac-4e9a-88ac-4d1b187cc2df";
const otherCleanerId = "b342e810-9560-4e69-a9fe-b4a82f197fb5";
const adminId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const validBody = { cleaner_profile_id: cleanerId, confirmed_cleaner_consent: true };
const empty = () => ({ rowCount: 0, rows: [] });
const found = (rows = [{ id: cleanerId }]) => ({ rowCount: rows.length, rows });

function setup({ context = "dev", flag = "true", adminActive = true,
  cleanerEligible = true, available = true, conflict = false,
  bookingStatus = "requested", requiredCrew = 1, existingLead = null,
  future = true, served = true, failOn = null, failCode = null } = {}) {
  const calls = [];
  const auth = function mockAuthenticateAdmin() {};
  const handlers = { get: new Map(), post: new Map() };
  const router = {
    get(route, middleware, callback) { handlers.get.set(route, { middleware, callback }); },
    post(route, middleware, callback) { handlers.post.set(route, { middleware, callback }); }
  };
  const data = { status: bookingStatus, lead: existingLead,
    assigned: existingLead ? [{ cleaner_id: existingLead, crew_role: "lead" }] : [],
    audit: [], insertionCount: 0 };
  let transaction = null;

  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (sql === "BEGIN") {
        transaction = { status: data.status, lead: data.lead,
          assigned: data.assigned.map(row => ({ ...row })), audit: [...data.audit], insertionCount: data.insertionCount };
        return empty();
      }
      if (sql === "COMMIT") {
        Object.assign(data, transaction);
        transaction = null;
        return empty();
      }
      if (sql === "ROLLBACK") { transaction = null; return empty(); }
      if (failOn && sql.includes(failOn)) {
        const error = new Error("Injected database failure");
        if (failCode) error.code = failCode;
        throw error;
      }
      const current = transaction || data;
      if (sql.includes("FROM public.users") && sql.includes("role = 'admin'")) return adminActive ? found([{ id: adminId }]) : empty();
      if (sql.includes("FROM public.cleaner_profiles cp") && sql.includes("FOR UPDATE OF cp")) {
        return cleanerEligible ? found([{ id: params[0] }]) : empty();
      }
      if (sql.includes("FROM public.bookings WHERE id = $1")) return found([{
        id: bookingId, status: current.status, cleaner_id: current.lead,
        required_crew_size: requiredCrew, scheduled_date: "2099-06-15",
        start_time: "10:00", end_time: "13:00", state: served ? "RI" : "MA", postal_code: served ? "02860" : "02766"
      }]);
      if (sql.includes("AS future")) return found([{ future }]);
      if (sql.includes("FROM public.booking_cleaners") && sql.includes("WHERE booking_id = $1") && !sql.includes("JOIN public.bookings")) {
        return found(current.assigned.map(row => ({ ...row })));
      }
      if (sql.includes("FROM public.cleaner_availability")) return available ? found([{ 1: 1 }]) : empty();
      if (sql.includes("JOIN public.bookings b ON b.id = bc.booking_id") && sql.includes("SELECT 1")) {
        return conflict ? found([{ 1: 1 }]) : empty();
      }
      if (sql.includes("INSERT INTO public.booking_cleaners")) {
        current.assigned.push({ cleaner_id: params[1], crew_role: params[2] });
        current.insertionCount++;
        return empty();
      }
      if (sql.includes("UPDATE public.bookings") && sql.includes("status = 'accepted'")) {
        current.lead = params[1]; current.status = "accepted"; return empty();
      }
      if (sql.includes("INSERT INTO public.audit_logs")) { current.audit.push(params); return empty(); }
      if (sql.includes("UPDATE public.bookings")) return empty();
      if (sql.includes("FROM public.cleaner_profiles cp") && sql.includes("SELECT cp.id AS cleaner_profile_id")) {
        return cleanerEligible && available && !conflict ? found([{
          cleaner_profile_id: cleanerId, first_name: "Test", last_name: "Cleaner",
          is_verified: true, accepts_new_jobs: true
        }]) : empty();
      }
      throw new Error(`Unexpected SQL in test mock: ${sql.slice(0, 140)}`);
    },
    release() { calls.push({ sql: "RELEASE" }); }
  };
  const pool = {
    connect: async () => client,
    query: (...args) => client.query(...args)
  };
  const moduleObj = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, "../src/routes/adminBookings.js"), "utf8");
  vm.runInNewContext(`(function(require, module, exports, process, console) {\n${source}\n})`, { Date })(
    name => {
      if (name === "express") return { Router: () => router };
      if (name === "../db") return pool;
      if (name === "../middleware/authenticateAdmin") return { authenticateAdmin: auth };
      if (name === "../services/serviceArea") return { isServedAddress: (state, zip) => state === "RI" && zip === "02860" };
      throw new Error(`Unexpected dependency: ${name}`);
    }, moduleObj, moduleObj.exports,
    { env: { CONTEXT: context, ENABLE_DEV_JOB_ACCEPTANCE: flag } },
    { error() {} }
  );
  function invoke(method = "post", body = validBody, { id = bookingId, actor = adminId } = {}) {
    const route = method === "post" ? "/bookings/:id/assign" : "/bookings/:id/eligible-cleaners";
    const entry = handlers[method].get(route);
    assert.equal(entry.middleware, auth, `${method} handler must register admin authentication`);
    const req = { body, params: { id }, admin: { id: actor } };
    const res = { statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; return this; } };
    return entry.callback(req, res).then(() => res);
  }
  return { invoke, calls, data };
}

const writes = calls => calls.filter(c => /INSERT INTO public\.(booking_cleaners|audit_logs)|UPDATE public\.bookings/.test(c.sql));

test("assignment route requires admin middleware and rejects disabled environments before DB access", async () => {
  for (const context of ["production", "deploy-preview", "branch-deploy", null, ""]) {
    const h = setup({ context });
    const result = await h.invoke();
    assert.equal(result.statusCode, 503);
    assert.equal(h.calls.length, 0);
  }
  for (const flag of ["false", null, "TRUE", "1", ""]) {
    const h = setup({ flag });
    assert.equal((await h.invoke()).statusCode, 503);
    assert.equal(h.calls.length, 0);
  }
});

test("rejects invalid booking and cleaner UUIDs before transaction", async () => {
  const h = setup();
  assert.equal((await h.invoke("post", validBody, { id: "not-a-uuid" })).statusCode, 400);
  assert.equal((await h.invoke("post", { ...validBody, cleaner_profile_id: "bad" })).statusCode, 400);
  assert.equal(h.calls.length, 0);
});

test("rejects false, absent, or malformed consent without touching DB", async () => {
  const h = setup();
  for (const body of [
    { cleaner_profile_id: cleanerId },
    { ...validBody, confirmed_cleaner_consent: false },
    { ...validBody, confirmed_cleaner_consent: "true" },
    { ...validBody, unexpected: "field" },
    [validBody]
  ]) assert.equal((await h.invoke("post", body)).statusCode, 400);
  assert.equal(h.calls.length, 0);
});

test("deactivated administrator is denied and transaction rolls back", async () => {
  const h = setup({ adminActive: false });
  assert.equal((await h.invoke()).statusCode, 403);
  assert.ok(h.calls.some(c => c.sql === "ROLLBACK"));
  assert.equal(writes(h.calls).length, 0);
});

test("unverified or nonaccepting cleaner is rejected before booking write", async () => {
  const h = setup({ cleanerEligible: false });
  const res = await h.invoke();
  assert.equal(res.statusCode, 409);
  assert.match(res.payload.error, /eligible/);
  assert.equal(writes(h.calls).length, 0);
  assert.ok(h.calls.some(c => c.sql === "ROLLBACK"));
});

test("past and outside-service-area bookings reject assignment", async () => {
  for (const settings of [{ future: false }, { served: false }]) {
    const h = setup(settings);
    assert.equal((await h.invoke()).statusCode, 409);
    assert.equal(writes(h.calls).length, 0);
  }
});

test("rejects cleaner without full availability and a conflicting assignment", async () => {
  for (const settings of [{ available: false }, { conflict: true }]) {
    const h = setup(settings);
    assert.equal((await h.invoke()).statusCode, 409);
    assert.equal(writes(h.calls).length, 0);
    assert.ok(h.calls.some(c => c.sql === "ROLLBACK"));
  }
});

test("fills solo lead role in one audited transaction", async () => {
  const h = setup();
  const res = await h.invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.status, "assigned");
  assert.equal(res.payload.crew_role, "lead");
  assert.equal(res.payload.filled, true);
  assert.equal(h.data.status, "accepted");
  assert.equal(h.data.lead, cleanerId);
  assert.equal(h.data.assigned.length, 1);
  assert.equal(h.data.audit.length, 1);
  assert.ok(h.calls.some(c => c.sql.includes("FOR UPDATE OF cp")));
  assert.ok(h.calls.some(c => c.sql.includes("FROM public.bookings WHERE id = $1") && c.sql.includes("FOR UPDATE")));
  assert.ok(h.calls.some(c => c.sql === "COMMIT"));
});

test("rejects subsequent assignment when crew is already full", async () => {
  const h = setup();
  assert.equal((await h.invoke()).statusCode, 200);
  const attempt = await h.invoke("post", { cleaner_profile_id: otherCleanerId, confirmed_cleaner_consent: true });
  assert.equal(attempt.statusCode, 409);
  assert.equal(h.data.assigned.length, 1);
  assert.equal(h.data.audit.length, 1);
  assert.equal(h.data.insertionCount, 1);
});

test("second-cleaner assignment fills two-person crew while retaining lead", async () => {
  const h = setup({ bookingStatus: "accepted", requiredCrew: 2, existingLead: otherCleanerId });
  const result = await h.invoke();
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.crew_role, "second");
  assert.equal(result.payload.filled, true);
  assert.equal(h.data.lead, otherCleanerId);
  assert.equal(h.data.assigned.length, 2);
});

test("audit insert failure rolls back booking and crew assignment", async () => {
  const h = setup({ failOn: "INSERT INTO public.audit_logs" });
  const res = await h.invoke();
  assert.equal(res.statusCode, 503);
  assert.ok(h.calls.some(c => c.sql === "ROLLBACK"));
  assert.ok(!h.calls.some(c => c.sql === "COMMIT"));
  assert.equal(h.data.status, "requested");
  assert.equal(h.data.assigned.length, 0);
  assert.equal(h.data.audit.length, 0);
});

test("unique constraint failure returns 409 with rollback", async () => {
  const h = setup({ failOn: "INSERT INTO public.booking_cleaners", failCode: "23505" });
  const res = await h.invoke();
  assert.equal(res.statusCode, 409);
  assert.ok(h.calls.some(c => c.sql === "ROLLBACK"));
  assert.equal(h.data.assigned.length, 0);
});

test("eligible cleaner preview is read-only and requires active admin", async () => {
  const h = setup();
  const res = await h.invoke("get");
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.read_only, true);
  assert.equal(res.payload.count, 1);
  assert.equal(res.payload.open_role, "lead");
  assert.equal(writes(h.calls).length, 0);
  const inactive = setup({ adminActive: false });
  assert.equal((await inactive.invoke("get")).statusCode, 403);
});

// NOTE: This suite simulates sequential stale-state protection, not true PostgreSQL
// concurrency. Real parallel lock-contention tests require a disposable Postgres DB.
