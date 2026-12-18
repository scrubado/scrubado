
"use strict";
// Isolated production request tests. No live Neon database or Stripe access.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const quoteId = "11111111-1111-4111-8111-111111111111";
const customerId = "22222222-2222-4222-8222-222222222222";
const profileId = "33333333-3333-4333-8333-333333333333";
const futureDate = "2099-01-12";

const SERVICE_AREAS = {
  Providence: ["02903", "02904", "02905", "02906", "02907", "02908", "02909", "02912"],
  Cranston: ["02905", "02907", "02910", "02920", "02921"],
  Johnston: ["02919"],
  Warwick: ["02886", "02888", "02889"],
  Lincoln: ["02802", "02838", "02865"],
  Cumberland: ["02864"],
  Pawtucket: ["02860", "02861"]
};

const body = {
  quote_id: quoteId, scheduled_date: futureDate, start_time: "10:00",
  address_line1: "123 Test Street", city: "Pawtucket", state: "RI",
  postal_code: "02860", customer_notes: "", acknowledged_unconfirmed: true
};

const found = (rows) => ({ rows, rowCount: rows.length });

function setup({ context = "production", enabled = "true", dev = "false", quoteStatus = "active",
  quoteOwner = customerId, withinWindow = true, future = true, failQuoteUpdate = false } = {}) {
  const calls = [];
  let handler, auth;
  const router = { post(route, middleware, callback) { assert.equal(route, "/"); auth = middleware; handler = callback; } };
  const quote = {
    id: quoteId, customer_id: quoteOwner, status: quoteStatus,
    expires_at: "2099-12-31T00:00:00.000Z", postal_code: "02860", state: "RI",
    service_id: "44444444-4444-4444-8444-444444444444", customer_total_cents: 10000,
    square_feet: 1500, full_baths: 1, half_baths: 0, service_code: "standard", addon_selections: []
  };
  const client = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return found([]);
      if (sql.includes("FROM public.quotes")) return found([quote]);
      if (sql.includes("AS future")) return found([{ future, within_window: withinWindow }]);
      if (sql.includes("FROM public.customer_profiles")) return found([{ id: profileId }]);
      if (sql.includes("INSERT INTO public.bookings")) return found([{ id: "55555555-5555-4555-8555-555555555555", quote_id: quoteId, status: "requested" }]);
      if (sql.includes("UPDATE public.quotes")) return found(failQuoteUpdate ? [] : [{ id: quoteId }]);
      throw new Error(`Unexpected SQL: ${sql.slice(0, 90)}`);
    }, release() { calls.push({ sql: "RELEASE" }); }
  };
  const pool = { connect: async () => client };
  const moduleObj = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, "../src/routes/bookings.js"), "utf8");
  vm.runInNewContext(`(function(require,module,exports,process,console) {\n${source}\n})`, { Date })(
    name => {
      if (name === "express") return { Router: () => router };
      if (name === "../db") return pool;
      if (name === "../middleware/authenticate") return { authenticateCustomer: function customerAuth() {} };
      if (name === "../services/durationService") {
        class DurationError extends Error {}
        return { DurationError,
          estimateJob: () => ({ estimated_minutes: 180, required_crew_size: 1 }),
          scheduledEnd: () => "13:00" };
      }
      if (name === "../services/serviceArea") {
        return {
          SERVICE_AREAS,
          isServedAddress: (state, zip) =>
            state === "RI" &&
            Object.values(SERVICE_AREAS).some(zips => zips.includes(zip))
        };
      }
      throw new Error(`Unexpected dependency: ${name}`);
    }, moduleObj, moduleObj.exports,
    { env: { CONTEXT: context, ENABLE_BOOKING_REQUESTS: enabled, ENABLE_DEV_BOOKINGS: dev } },
    { error() {} }
  );
  async function invoke(data = body) {
    assert.equal(typeof auth, "function");
    const res = { code: 200, status(code) { this.code = code; return this; }, json(payload) { this.payload = payload; return this; } };
    await handler({ body: data, customer: { id: customerId, customer_profile_id: profileId } }, res);
    return res;
  }
  return { invoke, calls };
}

const written = calls => calls.some(x => /INSERT INTO public\.bookings|UPDATE public\.quotes/.test(x.sql));

test("booking requests require explicitly enabled runtime flag before DB access", async () => {
  for (const params of [
    { context: "production", enabled: "false" },
    { context: "deploy-preview", enabled: "false" },
    { context: "branch-deploy", enabled: "false" },
    { context: "dev", enabled: "false" },
    { context: null, enabled: null }
  ]) {
    const h = setup(params);
    assert.equal((await h.invoke()).code, 503);
    assert.equal(h.calls.length, 0);
  }
});

test("production Function accepts enabled flag when CONTEXT is unset", async () => {
  const h = setup({ context: null, enabled: "true" });
  const res = await h.invoke();
  assert.equal(res.code, 201);
  assert.equal(res.payload.booking.status, "requested");
});

test("production requires explicit unconfirmed-request acknowledgment", async () => {
  const h = setup();
  const { acknowledged_unconfirmed, ...withoutConsent } = body;
  assert.equal((await h.invoke(withoutConsent)).code, 400);
  assert.equal((await h.invoke({ ...body, acknowledged_unconfirmed: "true" })).code, 400);
  assert.equal(h.calls.length, 0);
});

test("production denies mismatched city and ZIP before DB access", async () => {
  const h = setup();
  const res = await h.invoke({ ...body, city: "Warwick" });
  assert.equal(res.code, 422);
  assert.equal(h.calls.length, 0);
});

test("production rejects Massachusetts bookings before DB access", async () => {
  const h = setup();
  const res = await h.invoke({
    ...body,
    city: "Norton",
    state: "MA",
    postal_code: "02766"
  });
  assert.equal(res.code, 400);
  assert.equal(h.calls.length, 0);
});

test("production rejects Rhode Island ZIP codes outside Phase 1", async () => {
  const h = setup();
  const res = await h.invoke({
    ...body,
    city: "Newport",
    state: "RI",
    postal_code: "02840"
  });
  assert.equal(res.code, 400);
  assert.equal(h.calls.length, 0);
});

test("production requires valid input before any DB access", async () => {
  const h = setup();
  assert.equal((await h.invoke({ ...body, start_time: "26:00" })).code, 400);
  assert.equal(h.calls.length, 0);
});

test("production rejects quotes belonging to another customer", async () => {
  const h = setup({ quoteOwner: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" });
  assert.equal((await h.invoke()).code, 404);
  assert.equal(written(h.calls), false);
  assert.ok(h.calls.some(x => x.sql === "ROLLBACK"));
});

test("production rejects used quotes", async () => {
  const h = setup({ quoteStatus: "used" });
  assert.equal((await h.invoke()).code, 409);
  assert.equal(written(h.calls), false);
});

test("production rejects appointments outside scheduling window", async () => {
  const h = setup({ withinWindow: false });
  assert.equal((await h.invoke()).code, 422);
  assert.equal(written(h.calls), false);
});

test("production creates requested record and consumes quote atomically without cleaner/payment", async () => {
  const h = setup();
  const res = await h.invoke();
  assert.equal(res.code, 201);
  assert.equal(res.payload.status, "created");
  assert.equal(res.payload.booking.status, "requested");
  assert.match(res.payload.disclaimer, /not confirmed/i);

  const bookingInsert = h.calls.find(x =>
    x.sql.includes("INSERT INTO public.bookings")
  );

  assert.ok(bookingInsert);
  assert.equal(bookingInsert.params[10], "Pawtucket");
  assert.equal(bookingInsert.params[11], "RI");
  assert.equal(bookingInsert.params[12], "02860");

  assert.ok(h.calls.some(x => x.sql.includes("UPDATE public.quotes")));
  assert.ok(h.calls.some(x => x.sql === "COMMIT"));
  assert.equal(h.calls.some(x => /payments|stripe|booking_cleaners/i.test(x.sql)), false);
});

test("production rolls back if quote is consumed concurrently", async () => {
  const h = setup({ failQuoteUpdate: true });
  assert.equal((await h.invoke()).code, 409);
  assert.ok(h.calls.some(x => x.sql === "ROLLBACK"));
  assert.equal(h.calls.some(x => x.sql === "COMMIT"), false);
});
