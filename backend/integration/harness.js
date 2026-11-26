// backend/integration/harness.js
// ─────────────────────────────────────────────────────────────────────────────
// Starts everything the API integration tests need, and nothing else:
//   1. reads the TEST database settings from backend/.env.test;
//   2. refuses to run unless that database's name contains "test", because
//      every run deletes all data in it;
//   3. starts the stand-in MyInvois (fakeMyInvois.js);
//   4. starts the real backend (src/index.js) as a separate process on a free
//      port, pointed at the test database and the stand-in MyInvois, with the
//      background jobs off; it builds the tables itself on first start;
//   5. empties every table and creates two companies with their users.
// ─────────────────────────────────────────────────────────────────────────────
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import dotenv from "dotenv";
import pg from "pg";
import bcrypt from "bcrypt";
import { startFakeMyInvois } from "./fakeMyInvois.js";

const backendDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PASSWORD = "Passw0rd!";

const readTestDbSettings = () => {
  const file = path.join(backendDir, ".env.test");
  if (!fs.existsSync(file)) {
    throw new Error("backend/.env.test not found. Copy backend/.env.test.example to backend/.env.test and fill in a TEST database.");
  }
  const env = dotenv.parse(fs.readFileSync(file));
  for (const k of ["TEST_DB_HOST", "TEST_DB_PORT", "TEST_DB_NAME", "TEST_DB_USER"]) {
    if (!env[k]) throw new Error(`${k} is missing in backend/.env.test`);
  }
  if (!/test/i.test(env.TEST_DB_NAME)) {
    throw new Error(`Refusing to run: TEST_DB_NAME "${env.TEST_DB_NAME}" does not contain "test". Every run deletes all data in that database.`);
  }
  return {
    DB_HOST: env.TEST_DB_HOST, DB_PORT: env.TEST_DB_PORT, DB_NAME: env.TEST_DB_NAME,
    DB_USER: env.TEST_DB_USER, DB_PASSWORD: env.TEST_DB_PASSWORD || "",
    // Never the deployed database: a DATABASE_URL in backend/.env would win
    // over the DB_* settings above, and these tests empty every table.
    DATABASE_URL: "", DB_SSL: "false",
  };
};

const freePort = () => new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const startStack = async () => {
  const dbEnv = readTestDbSettings();
  // This test process imports backend modules too (the background checks), so
  // it must point at the test database before any of them is loaded.
  Object.assign(process.env, dbEnv, { CREDENTIALS_KEY: "integration-test-credentials-key", JWT_SECRET: "integration-test-jwt", DISABLE_JOBS: "true" });
  const db = new pg.Pool({ host: dbEnv.DB_HOST, port: Number(dbEnv.DB_PORT), database: dbEnv.DB_NAME, user: dbEnv.DB_USER, password: dbEnv.DB_PASSWORD });
  await db.query("SELECT 1"); // fails fast with a clear error if the test database is unreachable

  const lhdn = await startFakeMyInvois();
  process.env.LHDN_SANDBOX_URL = lhdn.url;
  process.env.LHDN_PRODUCTION_URL = lhdn.url;

  const port = await freePort();
  const output = [];
  const server = spawn(process.execPath, ["src/index.js"], {
    cwd: backendDir,
    env: {
      ...process.env, ...dbEnv, PORT: String(port),
      JWT_SECRET: "integration-test-jwt", JWT_EXPIRES_IN: "1h",
      CREDENTIALS_KEY: "integration-test-credentials-key",
      LHDN_SANDBOX_URL: lhdn.url, LHDN_PRODUCTION_URL: lhdn.url,
      DISABLE_JOBS: "true", ENABLE_TEST_ROUTES: "false", FRONTEND_URL: "http://localhost:4200",
      // Nothing listens here: the tests never reach a real ai-service running on this machine.
      AI_SERVICE_URL: "http://127.0.0.1:9",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout.on("data", (b) => output.push(String(b)));
  server.stderr.on("data", (b) => output.push(String(b)));

  // Ready = it answers HTTP and has run every migration (the last table exists).
  const api = `http://127.0.0.1:${port}/api`;
  const deadline = Date.now() + 90_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`The backend stopped while starting:\n${output.join("").slice(-3000)}`);
    try {
      await fetch(`${api}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      const { rows } = await db.query(`SELECT to_regclass('public.ownership_transfers') AS t`);
      if (rows[0].t) break;
    } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error(`The backend did not start within 90 s:\n${output.join("").slice(-3000)}`);
    await sleep(500);
  }

  return {
    api, db, lhdn, output,
    stop: async () => {
      server.kill();
      await lhdn.close();
      await db.end();
    },
  };
};

/** Empties every table in the test database. */
export const resetDatabase = async (db) => {
  const { rows } = await db.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
  if (rows.length) await db.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
};

export const seedCompany = async (db, { name, tin, brn }) => {
  const [a] = (await db.query(
    `INSERT INTO addresses (add_line1, city, state, postcode, country) VALUES ('1 Jalan Ujian', 'Petaling Jaya', '10', '47300', 'MYS') RETURNING id`)).rows;
  const [c] = (await db.query(
    `INSERT INTO companies (name, tin, registration_type, registration_no, phone, email, address_id, msic_code, business_description)
     VALUES ($1, $2, 'BRN', $3, '+60312345678', $4, $5, '62010', 'Computer programming') RETURNING id`,
    [name, tin, brn, `${tin.toLowerCase()}@example.com`, a.id])).rows;
  return c.id;
};

let hashed = null;
/** perms = [can_upload, can_view_history, can_export, can_invite_users, can_manage_users, can_approve_invoices] */
export const seedUser = async (db, { name, email, role, companyId, perms = null }) => {
  hashed = hashed || (await bcrypt.hash(PASSWORD, 6));
  let permissionsId = null;
  if (perms) {
    permissionsId = (await db.query(
      `INSERT INTO permissions (can_upload, can_view_history, can_export, can_invite_users, can_manage_users, can_approve_invoices)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, perms)).rows[0].id;
  }
  return (await db.query(
    `INSERT INTO users (name, email, password, role, company_id, permissions_id, is_verified, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, true, true) RETURNING id`,
    [name, email, hashed, role, companyId, permissionsId])).rows[0].id;
};

/** A small fetch wrapper: { status, body, data }. */
export const client = (api) => async (method, p, token, body) => {
  const r = await fetch(api + p, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await r.json(); } catch { /* no body */ }
  return { status: r.status, body: json, data: json?.data };
};

/** Waits for notifications, which are written just after the response. */
export const settle = (ms = 300) => sleep(ms);
