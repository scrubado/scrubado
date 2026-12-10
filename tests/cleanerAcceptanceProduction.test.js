"use strict";
// Isolated tests: no Neon connection or external services.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const BOOKING = "a742983e-8c4e-4a36-a7cd-4b8fb590c271";
const CLEANER = "93d8f5ac-9912-4621-ac0a-d91ccf930a30";
const USER = "309f8a4e-26ce-4835-8363-53fbe7e73028";
const empty = () => ({ rowCount: 0, rows: [] });
const rows = (x) => ({ rowCount: x.length, rows: x });

function setup({ enabled = undefined, context = undefined, devEnabled = undefined,
  verified = true, accepts = true, requested = true, available = true,
  conflict = false, future = true, failInsert = false, allocationFails = false } = {}) {
  const queries = [];
  const handlers = new Map();
  const middleware = () => {};
  const router = { post(route, auth, handler) { handlers.set(route, { auth, handler }); } };
  let writeCount = 0;
  const allocationCalls = [];
  let released = false;
  const client = {
    async query(sql, params = []) {
      queries.push(sql);
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return empty();
      if (sql.includes("FROM cleaner_profiles cp") && sql.includes("FOR UPDATE OF cp")) {
        return rows([{ id: CLEANER, is_verified: verified, accepts_new_jobs: accepts }]);
      }
      if (sql.includes("FROM bookings WHERE id = $1 FOR UPDATE")) {
        return rows([{ id: BOOKING, scheduled_date: "2099-07-11", start_time: "10:00", end_time: "13:00",
          status: requested ? "requested" : "accepted", cleaner_id: requested ? null : CLEANER, required_crew_size: 1 }]);
      }
      if (sql.includes("FROM booking_cleaners") && sql.includes("WHERE booking_id = $1")) return empty();
      if (sql.includes("AS in_future")) return rows([{ in_future: future, valid_interval: true }]);
      if (sql.includes("FROM cleaner_availability")) return available ? rows([{ one: 1 }]) : empty();
      if (sql.includes("JOIN bookings b ON b.id = bc.booking_id")) return conflict ? rows([{ one: 1 }]) : empty();
      if (sql.includes("INSERT INTO booking_cleaners")) {
        if (failInsert) { const e = new Error("duplicate"); e.code = "23505"; throw e; }
        writeCount++; return empty();
      }
      if (sql.includes("UPDATE bookings SET cleaner_id")) {
        writeCount++; return rows([{ id: BOOKING, status: "accepted", required_crew_size: 1 }]);
      }
      throw Error("Unhandled SQL: " + sql.slice(0, 100));
    },
    release() { released = true; }
  };
  const source = fs.readFileSync(path.join(__dirname, "../src/routes/cleanerAcceptance.js"), "utf8");
  const mod = { exports: {} };
  vm.runInNewContext(`(function(require, module, exports, process, console) { ${source}\n})`, { Date })(
    name => {
      if (name === "express") return { Router: () => router };
      if (name === "../db") return { connect: async () => client };
      if (name === "../middleware/authenticateCleaner") return { authenticateCleaner: middleware };
      if (name === "../services/crewPayoutService") return {
        async allocateCrewPayouts(bookingId) {
          assert.equal(released, true, "acceptance DB connection must be released first");
          assert.ok(queries.includes("COMMIT"), "acceptance must commit before allocation");
          allocationCalls.push(bookingId);
          if (allocationFails) throw new Error("Simulated allocation failure");
          return {
            status: "allocated", booking_id: bookingId,
            cleaner_total_cents: "16530",
            crew_size: 1,
            payouts: [{ cleaner_id: CLEANER, crew_role: "lead", payout_cents: "16530" }]
          };
        }
      };
      throw Error("Unknown dependency: " + name);
    }, mod, mod.exports,
    { env: { ENABLE_JOB_ACCEPTANCE: enabled, ENABLE_DEV_JOB_ACCEPTANCE: devEnabled, CONTEXT: context } },
    { error() {} }
  );
  const route = handlers.get("/jobs/:id/accept");
  assert.equal(route.auth, middleware);
  async function invoke(id = BOOKING) {
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; },
      json(value) { this.body = value; return this; } };
    await route.handler({ params: { id }, cleaner: { id: USER, cleaner_profile_id: CLEANER } }, res);
    return res;
  }
  return { invoke, queries, allocationCalls, get writeCount() { return writeCount; } };
}

test("gate refuses missing/disabled/invalid production flag without database access", async () => {
  for (const flag of [undefined, "false", "TRUE", "1"]) {
    const h = setup({ enabled: flag });
    assert.equal((await h.invoke()).statusCode, 503);
    assert.equal(h.queries.length, 0);
  }
});
test("gate allows explicit runtime flag with CONTEXT unset", async () => {
  const h = setup({ enabled: "true" });
  const res = await h.invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "accepted");
  assert.equal(res.body.crew.filled, true);
  assert.equal(res.body.compensation.status, "allocated");
  assert.equal(res.body.compensation.cleaner_total_cents, "16530");
  assert.equal(h.allocationCalls.length, 1);
  assert.equal(h.allocationCalls[0], BOOKING);
  assert.equal(h.writeCount, 2);
  assert.ok(h.queries.includes("COMMIT"));
});
test("legacy development enablement stays context restricted", async () => {
  const dev = setup({ context: "dev", devEnabled: "true" });
  assert.equal((await dev.invoke()).statusCode, 200);
  const other = setup({ context: "deploy-preview", devEnabled: "true" });
  assert.equal((await other.invoke()).statusCode, 503);
});
test("unverified or nonaccepting cleaners cannot take a request", async () => {
  for (const settings of [{ verified: false }, { accepts: false }]) {
    const h = setup({ enabled: "true", ...settings });
    assert.equal((await h.invoke()).statusCode, 403);
    assert.equal(h.writeCount, 0);
    assert.ok(h.queries.includes("ROLLBACK"));
  }
});
test("unavailable, conflicting, or already-assigned bookings do not write", async () => {
  for (const settings of [{ available: false }, { conflict: true }, { requested: false }, { future: false }]) {
    const h = setup({ enabled: "true", ...settings });
    assert.equal((await h.invoke()).statusCode, 409);
    assert.equal(h.writeCount, 0);
  }
});
test("duplicate assignment causes rollback and 409", async () => {
  const h = setup({ enabled: "true", failInsert: true });
  assert.equal((await h.invoke()).statusCode, 409);
  assert.ok(h.queries.includes("ROLLBACK"));
});
test("invalid booking UUID fails before database connection", async () => {
  const h = setup({ enabled: "true" });
  assert.equal((await h.invoke("invalid")).statusCode, 400);
  assert.equal(h.queries.length, 0);
});

test("allocation failure does not undo a committed cleaner acceptance", async () => {
  const h = setup({ enabled: "true", allocationFails: true });
  const res = await h.invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "accepted");
  assert.equal(res.body.compensation.status, "pending_review");
  assert.equal(h.allocationCalls.length, 1);
  assert.equal(h.writeCount, 2);
  assert.ok(h.queries.includes("COMMIT"));
  assert.equal(h.queries.includes("ROLLBACK"), false);
});

test("rejected acceptances do not attempt compensation allocation", async () => {
  const h = setup({ enabled: "true", available: false });
  assert.equal((await h.invoke()).statusCode, 409);
  assert.equal(h.allocationCalls.length, 0);
});
