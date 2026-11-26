// Deployment pieces: the database connection (local settings or a Supabase
// connection string over SSL), the Angular app served by this backend, and
// the secret sent to the ai-service.  Run: npm test
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import pool, { dbConfig, describeDb } from '../src/config/db.js';
import { findFrontend, mountFrontend } from '../src/frontend.js';
import { aiHeaders } from '../src/services/aiService.js';
import { sendMail, emailProvider, esc, generateOTP, generateToken, sendInvitationEmail } from '../src/services/emailService.js';

after(() => pool.end());

describe('database connection', () => {
  const URL = 'postgresql://postgres.abcd:s3cret@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres';

  test('local settings: as before, no SSL', () => {
    const c = dbConfig({ DB_HOST: 'localhost', DB_PORT: '5432', DB_NAME: 'invosmart', DB_USER: 'postgres', DB_PASSWORD: 'pw' });
    assert.deepEqual([c.host, c.database, c.user, c.ssl, c.connectionString], ['localhost', 'invosmart', 'postgres', false, undefined]);
  });

  test('a connection string wins, with SSL on', () => {
    const c = dbConfig({ DATABASE_URL: URL, DB_HOST: 'localhost' });
    assert.equal(c.connectionString, URL);
    assert.equal(c.host, undefined);
    assert.deepEqual(c.ssl, { rejectUnauthorized: false });
  });

  test("with Supabase's CA certificate the server is verified", () => {
    const c = dbConfig({ DATABASE_URL: URL, DB_SSL_CA: '-----BEGIN CERTIFICATE-----\nMIIx\n-----END CERTIFICATE-----' });
    assert.equal(c.ssl.rejectUnauthorized, true);
    assert.match(c.ssl.ca, /BEGIN CERTIFICATE/);
  });

  test('DB_SSL overrides either way; an empty DATABASE_URL counts as none', () => {
    assert.equal(dbConfig({ DATABASE_URL: URL, DB_SSL: 'false' }).ssl, false);
    assert.deepEqual(dbConfig({ DB_HOST: 'h', DB_SSL: 'true' }).ssl, { rejectUnauthorized: false });
    assert.equal(dbConfig({ DATABASE_URL: '', DB_HOST: 'localhost' }).host, 'localhost');
  });

  test('a small pool by default, adjustable', () => {
    assert.equal(dbConfig({}).max, 10);
    assert.equal(dbConfig({ DB_POOL_MAX: '4' }).max, 4);
  });

  test('the log line never shows the password', () => {
    const line = describeDb({ DATABASE_URL: URL });
    assert.match(line, /pooler\.supabase\.com:5432\/postgres as postgres\.abcd/);
    assert.doesNotMatch(line, /s3cret/);
  });
});

describe('the Angular app served by the backend', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'invosmart-dist-'));
  fs.writeFileSync(path.join(dir, 'index.csr.html'), '<html>InvoSmart shell</html>');
  fs.writeFileSync(path.join(dir, 'main-T336HUHE.js'), 'console.log(1)');
  fs.writeFileSync(path.join(dir, 'favicon.ico'), 'x');

  const start = async () => {
    const app = express();
    app.get('/api/ping', (req, res) => res.json({ pong: true }));
    assert.equal(mountFrontend(app, findFrontend(dir)), true);
    app.use((req, res) => res.status(404).json({ message: 'Not found' }));
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    return { server, base: `http://127.0.0.1:${server.address().port}` };
  };

  test('pages get the shell, files are served, the API is untouched', async () => {
    const { server, base } = await start();
    try {
      for (const page of ['/', '/dashboard', '/invoices/12/edit', '/pending-approvals?x=1']) {
        const r = await fetch(base + page);
        assert.equal(r.status, 200, page);
        assert.match(await r.text(), /InvoSmart shell/, page);
        assert.equal(r.headers.get('cache-control'), 'no-cache');
      }
      const js = await fetch(`${base}/main-T336HUHE.js`);
      assert.equal(js.status, 200);
      assert.match(js.headers.get('cache-control'), /immutable/);
      assert.deepEqual(await (await fetch(`${base}/api/ping`)).json(), { pong: true });
      assert.equal((await fetch(`${base}/api/nope`)).status, 404);        // never the shell for an API path
      assert.equal((await fetch(`${base}/missing-file.js`)).status, 404); // nor for a missing file
      assert.equal((await fetch(`${base}/healthz`)).status, 404);         // left to the health route
    } finally { server.close(); }
  });

  test('no build: nothing is mounted (development with ng serve)', () => {
    assert.equal(findFrontend(path.join(dir, 'nowhere')), null);
    assert.equal(mountFrontend(express(), null), false);
  });
});

describe('the ai-service secret', () => {
  test('sent only when set', () => {
    assert.deepEqual(aiHeaders({ AI_SERVICE_TOKEN: 'abc' }), { 'X-AI-Token': 'abc' });
    assert.deepEqual(aiHeaders({}), {});
  });

  test('sent on every call to the ai-service', async () => {
    const real = globalThis.fetch;
    const seen = [];
    process.env.AI_SERVICE_TOKEN = 'tok-123';
    globalThis.fetch = async (url, init) => { seen.push(init.headers); return new Response('{}', { status: 200 }); };
    try {
      const { getHealth, extractReceipt } = await import('../src/services/aiService.js');
      await getHealth();
      await extractReceipt(Buffer.from('x'), 'image/png', 'r.png', {});
      assert.ok(seen.length === 2 && seen.every((h) => h['X-AI-Token'] === 'tok-123'), JSON.stringify(seen));
    } finally {
      globalThis.fetch = real;
      delete process.env.AI_SERVICE_TOKEN;
    }
  });
});

describe('email on a host that blocks SMTP (Render free)', () => {
  const withFetch = async (fn, status = 201) => {
    const real = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async (url, init) => { seen.push({ url: String(url), init }); return new Response('{"messageId":"x"}', { status }); };
    try { await fn(seen); } finally { globalThis.fetch = real; }
  };

  test('Gmail SMTP locally, Brevo when its key is set', () => {
    assert.equal(emailProvider({ EMAIL_USER: 'a@gmail.com' }), 'gmail');
    assert.equal(emailProvider({ BREVO_API_KEY: 'k' }), 'brevo');
  });

  test("Brevo gets the email over HTTPS, from the verified sender", async () => {
    await withFetch(async (seen) => {
      await sendMail({ to: 'buyer@example.com', subject: 'Hi', html: '<p>x</p>' },
        { BREVO_API_KEY: 'xkeysib-test', EMAIL_USER: 'me@gmail.com' });
      assert.equal(seen[0].url, 'https://api.brevo.com/v3/smtp/email');
      assert.equal(seen[0].init.headers['api-key'], 'xkeysib-test');
      assert.deepEqual(JSON.parse(seen[0].init.body), {
        sender: { name: 'InvoSmart', email: 'me@gmail.com' }, to: [{ email: 'buyer@example.com' }],
        subject: 'Hi', htmlContent: '<p>x</p>',
      });
    });
  });

  test('a refused email is an error, not silence', async () => {
    await withFetch(async () => {
      await assert.rejects(sendMail({ to: 'x@example.com', subject: 's', html: 'h' }, { BREVO_API_KEY: 'bad' }), /Brevo refused the email \(401\)/);
    }, 401);
  });

  test('names and messages cannot add markup to an invitation', async () => {
    assert.equal(esc('<a href="http://x">click</a> & "q"'), '&lt;a href=&quot;http://x&quot;&gt;click&lt;/a&gt; &amp; &quot;q&quot;');
    process.env.BREVO_API_KEY = 'k';
    try {
      await withFetch(async (seen) => {
        await sendInvitationEmail('new@example.com', '<b>Ali</b>', 'Owner', 'Kedai <i>Contoh</i>', 'staff', 'tok123',
          '<a href="http://phish.example">claim your prize</a>');
        const html = JSON.parse(seen[0].init.body).htmlContent;
        assert.doesNotMatch(html, /phish\.example">/);
        assert.match(html, /&lt;a href=&quot;http:\/\/phish\.example&quot;&gt;/);
        assert.match(html, /&lt;b&gt;Ali&lt;\/b&gt;/);
      });
    } finally { delete process.env.BREVO_API_KEY; }
  });

  test('codes and tokens keep their shape', () => {
    for (let i = 0; i < 200; i++) assert.match(generateOTP(), /^[1-9]\d{5}$/);
    assert.match(generateToken(), /^[A-Za-z0-9]{64}$/);
    assert.notEqual(generateToken(), generateToken());
  });
});

