"use strict";

const { Pool } = require("pg");
const { parse } = require("pg-connection-string");

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is required");
}

const config = parse(process.env.DATABASE_URL);

// Require an encrypted connection with verified server identity.
// Explicit configuration prevents weaker SSL URL parameters
// from overriding certificate verification.
config.ssl = {
  rejectUnauthorized: true
};

config.connectionTimeoutMillis = 10000;

const pool = new Pool(config);

module.exports = pool;