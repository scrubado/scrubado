"use strict";

// Server-only helper. Never import this file into public/ scripts.
async function sendEmail({ to, subject, text, idempotencyKey }, options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const apiKey = env.RESEND_API_KEY;
  const from = env.RESEND_FROM_EMAIL;
  if (!apiKey || !from) throw new Error("Email service is not configured");
  if (typeof to !== "string" || to.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    throw new Error("A valid recipient email is required");
  }
  if (typeof subject !== "string" || !subject.trim() || subject.length > 200 || /[\r\n]/.test(subject)) {
    throw new Error("A valid email subject is required");
  }
  if (typeof text !== "string" || !text.trim() || text.length > 50000) {
    throw new Error("Email text is required and must not exceed 50000 characters");
  }
  if (typeof idempotencyKey !== "string" || !/^[A-Za-z0-9/_-]{1,256}$/.test(idempotencyKey)) {
    throw new Error("A stable email idempotency key is required");
  }
  let response;
  try {
    response = await fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey
      },
      body: JSON.stringify({ from, to: [to], subject, text }),
      signal: AbortSignal.timeout(10000)
    });
  } catch {
    // Do not expose credentials, recipients or provider response details.
    throw new Error("Email request failed or timed out; acceptance is unknown");
  }
  if (!response.ok) throw new Error(`Email provider rejected the request (HTTP ${response.status})`);
  let result;
  try { result = await response.json(); } catch {
    throw new Error("Email provider returned an invalid response; acceptance is unknown");
  }
  if (!result || typeof result.id !== "string" || !result.id) {
    throw new Error("Email provider did not confirm acceptance");
  }
  // Accepted by the provider does not mean delivered to the recipient.
  return { id: result.id, status: "accepted" };
}

module.exports = { sendEmail };
