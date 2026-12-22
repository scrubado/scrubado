const keys = [
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET_NAME",
  "R2_ENDPOINT",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL"
];

for (const key of keys) {
  console.log(key + ": " + (process.env[key] ? "SET" : "MISSING"));
}
