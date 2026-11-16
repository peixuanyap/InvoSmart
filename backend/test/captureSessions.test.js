import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import * as capture from '../src/services/captureSessions.js';
import captureRoutes from '../src/routes/captureRoutes.js';

const me = { id: 7, company_id: 3 };
const someoneElse = { id: 8, company_id: 3 };
const photo = { buffer: Buffer.from('fake-jpeg'), mimeType: 'image/jpeg', fileName: 'r.jpg' };

beforeEach(() => capture._reset());

test('a link takes one photo, and the laptop collects it once', () => {
  const { token } = capture.create(me);
  assert.equal(capture.status(token, me).state, 'waiting');
  assert.equal(capture.phoneStatus(token).state, 'open');

  assert.equal(capture.upload(token, photo), 'ok');
  assert.equal(capture.upload(token, photo), 'used');
  assert.equal(capture.phoneStatus(token).state, 'used');
  assert.equal(capture.status(token, me).state, 'uploaded');

  assert.equal(capture.take(token, me).fileName, 'r.jpg');
  assert.equal(capture.take(token, me), null);
  assert.equal(capture.status(token, me).state, 'expired');
  assert.equal(capture.phoneStatus(token).state, 'used');      // the phone still reads "already sent"
  assert.equal(capture.upload(token, photo), 'used');
});

test('only the user who opened the link can see or collect the photo', () => {
  const { token } = capture.create(me);
  capture.upload(token, photo);
  assert.equal(capture.status(token, someoneElse).state, 'expired');
  assert.equal(capture.take(token, someoneElse), null);
  capture.cancel(token, someoneElse);
  assert.ok(capture.take(token, me));
});

test('a link expires after 10 minutes', () => {
  const t0 = Date.now();
  const { token } = capture.create(me, t0);
  const later = t0 + capture.CAPTURE_TTL_MS;
  assert.equal(capture.phoneStatus(token, later).state, 'expired');
  assert.equal(capture.upload(token, photo, later), 'expired');
});

test('a user keeps at most three open links', () => {
  const tokens = [1, 2, 3, 4].map((i) => capture.create(me, Date.now() + i).token);
  assert.equal(capture.phoneStatus(tokens[0]).state, 'expired');
  assert.equal(capture.phoneStatus(tokens[3]).state, 'open');
});

// ── Phone routes (public) ─────────────────────────────────────────
const server = async () => {
  const app = express();
  app.use('/api/capture', captureRoutes);
  const s = app.listen(0);
  await new Promise((r) => s.once('listening', r));
  return { s, base: `http://127.0.0.1:${s.address().port}/api/capture` };
};

test('the phone page can check a link and send one photo', async () => {
  const { s, base } = await server();
  try {
    const { token } = capture.create(me);
    assert.equal((await (await fetch(`${base}/phone/${token}`)).json()).state, 'open');

    const send = () => fetch(`${base}/phone/${token}`, {
      method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'X-File-Name': 'IMG_0001.jpg' }, body: Buffer.from('x'),
    });
    assert.equal((await send()).status, 201);
    assert.equal((await send()).status, 409);
    assert.equal(capture.take(token, me).fileName, 'IMG_0001.jpg');
  } finally { s.close(); }
});

test('the phone page refuses unknown links and non-photo files', async () => {
  const { s, base } = await server();
  try {
    assert.equal((await fetch(`${base}/phone/not-a-token`)).status, 404);
    const unknown = 'A'.repeat(32);
    const r = await fetch(`${base}/phone/${unknown}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: Buffer.from('x') });
    assert.equal(r.status, 410);
    const { token } = capture.create(me);
    const txt = await fetch(`${base}/phone/${token}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'hi' });
    assert.equal(txt.status, 415);
    assert.equal(capture.phoneStatus(token).state, 'open');
  } finally { s.close(); }
});

test('the laptop routes need a sign-in', async () => {
  const { s, base } = await server();
  try {
    assert.equal((await fetch(`${base}/sessions`, { method: 'POST' })).status, 401);
  } finally { s.close(); }
});
