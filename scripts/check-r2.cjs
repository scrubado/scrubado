"use strict";

const {
  S3Client,
  ListObjectsV2Command
} = require("@aws-sdk/client-s3");

async function main() {
  const endpoint = new URL(process.env.R2_ENDPOINT);

  if (
    endpoint.protocol !== "https:" ||
    !endpoint.hostname.endsWith(".r2.cloudflarestorage.com") ||
    endpoint.pathname !== "/" ||
    endpoint.search ||
    endpoint.hash ||
    endpoint.username ||
    endpoint.password
  ) {
    throw new Error("R2_ENDPOINT must be the HTTPS account endpoint without a bucket path.");
  }

  const client = new S3Client({
    region: "auto",
    endpoint: endpoint.origin,
    credentials: {
      accessKeyId: process.env.R2_ACCESS_KEY_ID,
      secretAccessKey: process.env.R2_SECRET_ACCESS_KEY
    },
    maxAttempts: 1
  });

  try {
    await client.send(new ListObjectsV2Command({
      Bucket: process.env.R2_BUCKET_NAME,
      MaxKeys: 1
    }));

    console.log("PASS: R2 authentication and bucket listing work.");
    console.log("No files were uploaded, changed, or deleted.");
  } finally {
    client.destroy();
  }
}

main().catch(error => {
  console.error("FAIL:", error.name || "Error");
  console.error("HTTP status:", error.$metadata?.httpStatusCode || "Unavailable");
  process.exitCode = 1;
});
