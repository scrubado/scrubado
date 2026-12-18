"use strict";

// Phase 7 isolated tests. No network, Stripe, or Neon connection.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

const quoteId = "0012301e-0a95-41d7-a039-3270aa529d95";
const customerId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const baseBody = { quote_id: quoteId, scheduled_date: "2099-06-15", start_time: "09:00" };

function loadIsolated(file, dependencies, processValue = { env: {} }) {
  const moduleObj = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, file), "utf8");
  vm.runInNewContext(`(function(require, module, exports, process, console) {\n${source}\n})`, { Date })(
    (name) => {
      if (!Object.hasOwn(dependencies, name)) throw new Error(`Unexpected dependency: ${name}`);
      return dependencies[name];
    }, moduleObj, moduleObj.exports, processValue, { error() {} }
  );
  return moduleObj.exports;
}

function setup({ quoteExists = true, owned = true, quoteStatus = "active", expired = false,
                 served = true, future = true, withinWindow = true, schedulingError = null } = {}) {
  const queries = [];
  const handlers = new Map();
  const authenticateCustomer = function mockCustomerAuth() {};
  const router = { post(route, middleware, callback) { handlers.set(route, { middleware, callback }); } };
  const quote = {
    id: quoteId, customer_id: owned ? customerId : "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    status: quoteStatus, expires_at: expired ? "2000-01-01T00:00:00Z" : "2099-06-20T00:00:00Z",
    state: served ? "RI" : "MA", postal_code: served ? "02860" : "02766",
    square_feet: 1500, service_code: "standard", full_baths: 1,
    half_baths: 0, addon_selections: []
  };
  let matchingCalls = 0;
  const pool = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (sql.includes("FROM public.quotes"))
        return { rows: quoteExists ? [quote] : [], rowCount: quoteExists ? 1 : 0 };
      if (sql.includes("AS future") && sql.includes("AS within_window"))
        return { rows: [{ future, within_window: withinWindow }], rowCount: 1 };
      throw new Error(`Unexpected SQL: ${sql.slice(0, 100)}`);
    }
  };
  loadIsolated("../src/routes/bookingAvailability.js", {
    express: { Router: () => router },
    "../db": pool,
    "../middleware/authenticate": { authenticateCustomer },
    "../services/serviceArea": { isServedAddress: (state, zip) => state === "RI" && zip === "02860" },
    "../services/schedulingService": {
      async findAvailableCleaners(db, savedQuote, date, startTime) {
        matchingCalls++;
        if (schedulingError) throw schedulingError;
        assert.equal(db, pool);
        assert.equal(savedQuote.id, quoteId);
        assert.equal(date, baseBody.scheduled_date);
        assert.equal(startTime, baseBody.start_time);
        return { required_crew_size: 1, available_count: 1, crew_available: true,
                 available_cleaners: [{ cleaner_profile_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }],
                 read_only: true };
      }
    },
    "../services/durationService": { DurationError: class DurationError extends Error {} }
  });

  async function invoke(body = baseBody, actor = customerId) {
    const entry = handlers.get("/availability");
    assert.ok(entry, "availability route must be registered");
    assert.equal(entry.middleware, authenticateCustomer, "customer authentication must be registered");
    const req = { body, customer: { id: actor } };
    const res = { statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.payload = payload; return this; } };
    await entry.callback(req, res);
    return res;
  }
  return { invoke, queries, get matchingCalls() { return matchingCalls; } };
}

test("customer authentication middleware is required and lookup is read-only", async () => {
  const h = setup();
  const res = await h.invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.status, "ok");
  assert.equal(res.payload.crew_available, true);
  assert.equal(res.payload.read_only, true);
  assert.equal(h.matchingCalls, 1);
  assert.ok(h.queries.every(({ sql }) => !/\b(INSERT|UPDATE|DELETE|BEGIN|COMMIT)\b/i.test(sql)));
});

test("invalid or impossible dates, times and IDs reject before database access", async () => {
  const h = setup();
  for (const body of [
    { ...baseBody, quote_id: "bad-id" },
    { ...baseBody, scheduled_date: "2099-02-30" },
    { ...baseBody, scheduled_date: "not-a-date" },
    { ...baseBody, start_time: "25:00" },
    { ...baseBody, start_time: null },
    {}
  ]) assert.equal((await h.invoke(body)).statusCode, 400);
  assert.equal(h.queries.length, 0);
});

test("missing or foreign quote returns 404 and does not search cleaners", async () => {
  for (const options of [{ quoteExists: false }, { owned: false }]) {
    const h = setup(options);
    assert.equal((await h.invoke()).statusCode, 404);
    assert.equal(h.matchingCalls, 0);
  }
});

test("expired and used quotes return 409", async () => {
  for (const options of [{ expired: true }, { quoteStatus: "used" }]) {
    const h = setup(options);
    assert.equal((await h.invoke()).statusCode, 409);
    assert.equal(h.matchingCalls, 0);
  }
});

test("unsupported service area returns 422", async () => {
  const h = setup({ served: false });
  assert.equal((await h.invoke()).statusCode, 422);
  assert.equal(h.matchingCalls, 0);
});

test("past or outside-90-day appointments return 422", async () => {
  for (const options of [{ future: false }, { withinWindow: false }]) {
    const h = setup(options);
    assert.equal((await h.invoke()).statusCode, 422);
    assert.equal(h.matchingCalls, 0);
  }
});

test("scheduling failures fail closed without creating a booking", async () => {
  const h = setup({ schedulingError: new Error("simulated database error") });
  assert.equal((await h.invoke()).statusCode, 503);
  assert.ok(h.queries.every(({ sql }) => !/\b(INSERT|UPDATE|DELETE)\b/i.test(sql)));
});

const { estimateJob, scheduledEnd } = require("../src/services/durationService");
function schedulingHarness(rows) {
  const queries = [];
  const db = { async query(sql, params) {
    queries.push({ sql, params });
    return { rows };
  } };
  const { findAvailableCleaners } = loadIsolated("../src/services/schedulingService.js", {
    "./durationService": { estimateJob, scheduledEnd }
  });
  return { db, queries, findAvailableCleaners };
}

const sampleQuote = { square_feet: 1500, service_code: "standard", full_baths: 1,
                      half_baths: 0, addon_selections: [] };

test("matching calculates end time and filters eligibility and legacy conflicts in SQL", async () => {
  const h = schedulingHarness([{ cleaner_profile_id: "cleaner-1" }]);
  const result = await h.findAvailableCleaners(h.db, sampleQuote, "2099-06-15", "09:00");
  assert.equal(result.end_time, "12:00");
  assert.equal(result.required_crew_size, 1);
  assert.equal(result.crew_available, true);
  assert.equal(result.read_only, true);
  assert.equal(h.queries.length, 1);
  assert.equal(h.queries[0].params.join("|"), "2099-06-15|09:00|12:00");
  for (const part of ["cp.is_verified = true", "cp.accepts_new_jobs = true",
    "FROM cleaner_availability", "b.cleaner_id = cp.id", "b.start_time < $3::time",
    "b.end_time > $2::time", "LIMIT 101"]) {
    assert.ok(h.queries[0].sql.includes(part), `matching SQL must contain ${part}`);
  }
});

test("two-person work requires two distinct returned cleaners", async () => {
  const quote = { ...sampleQuote, service_code: "move" };
  const one = schedulingHarness([{ cleaner_profile_id: "one" }]);
  assert.equal((await one.findAvailableCleaners(one.db, quote, "2099-06-15", "09:00")).crew_available, false);
  const two = schedulingHarness([{ cleaner_profile_id: "one" }, { cleaner_profile_id: "two" }]);
  assert.equal((await two.findAvailableCleaners(two.db, quote, "2099-06-15", "09:00")).crew_available, true);
});

test("results cap at 100 and flag truncation", async () => {
  const rows = Array.from({ length: 101 }, (_, i) => ({ cleaner_profile_id: String(i) }));
  const h = schedulingHarness(rows);
  const result = await h.findAvailableCleaners(h.db, sampleQuote, "2099-06-15", "09:00");
  assert.equal(result.available_count, 100);
  assert.equal(result.available_cleaners.length, 100);
  assert.equal(result.truncated, true);
});

test("cross-midnight appointments reject before cleaner lookup", async () => {
  const h = schedulingHarness([]);
  await assert.rejects(() => h.findAvailableCleaners(h.db, sampleQuote, "2099-06-15", "23:00"),
    /past midnight/);
  assert.equal(h.queries.length, 0);
});
