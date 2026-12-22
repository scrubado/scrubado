"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { sendEmail } = require("../src/services/emailService");
const env = { RESEND_API_KEY: "test-only-key", RESEND_FROM_EMAIL: "Scrubado <notifications@scrubado.com>" };
const message = { to: "applicant@example.com", subject: "Verify your email", text: "Test message", idempotencyKey: "verification/test-event" };
test("sends server-configured sender and stable key, reports acceptance only", async () => {
  const result = await sendEmail(message, { env, fetchImpl: async (url, request) => {
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(request.headers.Authorization, "Bearer test-only-key");
    assert.equal(request.headers["Idempotency-Key"], message.idempotencyKey);
    assert.deepEqual(JSON.parse(request.body), { from: env.RESEND_FROM_EMAIL, to: [message.to], subject: message.subject, text: message.text });
    assert.ok(request.signal instanceof AbortSignal);
    return { ok: true, json: async () => ({ id: "provider-id" }) };
  }});
  assert.deepEqual(result, { id: "provider-id", status: "accepted" });
});
test("missing configuration and invalid input never call the provider", async () => {
  const fetchImpl = () => assert.fail("must not send");
  await assert.rejects(sendEmail(message, { env: {}, fetchImpl }), /not configured/);
  for (const change of [{ to: "invalid" }, { subject: "bad\r\nheader" }, { text: "" }, { idempotencyKey: "" }]) {
    await assert.rejects(sendEmail({ ...message, ...change }, { env, fetchImpl }));
  }
});
test("provider rejection does not leak its response", async () => {
  await assert.rejects(sendEmail(message, { env, fetchImpl: async () => ({ ok: false, status: 403 }) }), /HTTP 403/);
});
test("network failure reports unknown acceptance without leaking exception", async () => {
  await assert.rejects(sendEmail(message, { env, fetchImpl: async () => { throw new Error("secret provider detail"); } }), /^Error: Email request failed or timed out; acceptance is unknown$/);
});
test("malformed successful responses cannot claim acceptance", async () => {
  for (const json of [async () => ({}), async () => { throw new Error("bad JSON"); }]) {
    await assert.rejects(sendEmail(message, { env, fetchImpl: async () => ({ ok: true, json }) }));
  }
});
