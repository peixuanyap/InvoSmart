import pkg from 'pg';
import dotenv from 'dotenv';
dotenv.config();
const { Pool, types, defaults } = pkg;

// ── Dates and times mean the same thing on every computer ──────────────────
// Most columns are TIMESTAMP (no timezone). They hold UTC: every connection
// runs in UTC (below), JavaScript dates are written as UTC, and they are read
// back as UTC. Without this a backend running in Malaysia time read LHDN's
// validation time 8 hours early (closing the 72-hour window early) and sent
// issue dates a day early. On Render (UTC) nothing changes.
defaults.parseInputDatesAsUTC = true;
types.setTypeParser(1114, (s) => (s == null ? null : new Date(s.replace(' ', 'T') + 'Z'))); // TIMESTAMP
types.setTypeParser(1082, (s) => (s == null ? null : new Date(s + 'T00:00:00Z')));          // DATE: that day, 00:00 UTC

/**
 * Two ways to reach the database:
 *
 *   Local (your PC):  DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD, as before.
 *   Deployed:         DATABASE_URL, the connection string Supabase gives under
 *                     Connect -> "Session pooler" (it works from Render, which
 *                     has no IPv6 to reach Supabase's direct address).
 *
 * SSL: on by default with DATABASE_URL (Supabase refuses unencrypted
 * connections), off for the local settings. DB_SSL=true / false overrides.
 * The connection is encrypted; the server's certificate is checked only when
 * DB_SSL_CA holds Supabase's CA certificate (PEM text), downloadable from the
 * project's Database settings.
 */
export const dbConfig = (env = process.env) => {
  const url = env.DATABASE_URL?.trim();
  const sslWanted = env.DB_SSL ? env.DB_SSL === 'true' : Boolean(url);
  const ca = env.DB_SSL_CA?.trim();
  const ssl = sslWanted ? (ca ? { ca, rejectUnauthorized: true } : { rejectUnauthorized: false }) : false;
  const common = {
    ssl,
    // Supabase's free pooler allows few connections: a small pool, and idle
    // connections closed after 30 s.
    max: Number(env.DB_POOL_MAX) || 10,
    idleTimeoutMillis: 30_000,
  };
  if (url) return { connectionString: url, ...common };
  return {
    user: env.DB_USER,
    host: env.DB_HOST,
    database: env.DB_NAME,
    password: env.DB_PASSWORD,
    port: env.DB_PORT,
    ...common,
  };
};

/** Where the database is, for the log: never the password. */
export const describeDb = (env = process.env) => {
  const c = dbConfig(env);
  if (c.connectionString) {
    try {
      const u = new URL(c.connectionString);
      return `${u.hostname}:${u.port || 5432}${u.pathname} as ${decodeURIComponent(u.username)} (DATABASE_URL, SSL ${c.ssl ? 'on' : 'off'})`;
    } catch {
      return 'DATABASE_URL (could not be read: check its format)';
    }
  }
  return `${c.host}:${c.port}/${c.database} as ${c.user} (SSL ${c.ssl ? 'on' : 'off'})`;
};

console.log('Database:', describeDb());

const pool = new Pool(dbConfig());

pool.on('connect', (client) => {
  // NOW() / CURRENT_TIMESTAMP defaults then store UTC, like Supabase does.
  client.query("SET TIME ZONE 'UTC'").catch((err) => console.error('SET TIME ZONE failed:', err.message));
  console.log('Connected to the database');
});

// A dropped idle connection (the pooler restarting) must not crash the server.
pool.on('error', (err) => {
  console.error('Database connection error:', err.message);
});

export default pool;
