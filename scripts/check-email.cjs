"use strict";

const { sendEmail } = require("../src/services/emailService");

sendEmail({
  to: "pawtucketcoder@gmail.com",
  subject: "Scrubado email connection test",
  text: "Michael, this is a test of Scrubado's recruitment email service. If you received this message, live email delivery is working.",
  idempotencyKey: "scrubado-email-connection-test-20261222-01"
})
  .then(result => {
    console.log("PASS: Resend accepted the test email.");
    console.log("Email ID:", result.id);
    console.log("Check your inbox and spam folder to confirm delivery.");
  })
  .catch(error => {
    console.error("FAIL:", error.message);
    process.exitCode = 1;
  });
