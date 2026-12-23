"use strict";

const { randomUUID } = require("node:crypto");
const {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand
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
    throw new Error("Invalid R2 endpoint");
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

  const Bucket = process.env.R2_BUCKET_NAME;
  const Key = `_connection-tests/${randomUUID()}.txt`;
  const Body = "Scrubado private storage connection test.";
  let uploadAttempted = false;

  try {
    uploadAttempted = true;

    await client.send(new PutObjectCommand({
      Bucket,
      Key,
      Body,
      ContentType: "text/plain"
    }));
    console.log("PASS: Upload.");

    const result = await client.send(new GetObjectCommand({
      Bucket,
      Key
    }));

    const downloaded = await result.Body.transformToString();

    if (downloaded !== Body) {
      throw new Error("Downloaded content did not match");
    }

    console.log("PASS: Download and content match.");
  } finally {
    try {
      if (uploadAttempted) {
        await client.send(new DeleteObjectCommand({
          Bucket,
          Key
        }));
        console.log("PASS: Temporary test file deleted.");
      }
    } catch {
      console.error("FAIL: Cleanup. Remove this test object manually:", Key);
      process.exitCode = 1;
    } finally {
      client.destroy();
    }
  }
}

main().catch(error => {
  console.error("FAIL:", error.name || "Error");
  console.error("HTTP status:", error.$metadata?.httpStatusCode || "Unavailable");
  process.exitCode = 1;
});
