// routes/captureRoutes.js — phone capture (see services/captureSessions.js)
//
//   Laptop (signed in, needs can_upload):
//     POST   /api/capture/sessions               → { token, expiresAt }
//     GET    /api/capture/sessions/:token        → { state: waiting|uploaded|expired }
//     GET    /api/capture/sessions/:token/photo  → the photo (once)
//     DELETE /api/capture/sessions/:token
//
//   Phone (no sign-in; the single-use link is the permission):
//     GET    /api/capture/phone/:token           → { state: open|used|expired }
//     POST   /api/capture/phone/:token           → raw image body, stores one photo

import express from 'express';
import { requireAuth } from '../middlewares/authMiddleware.js';
import { can, attachPermissions } from '../middlewares/permissionMiddleware.js';
import { ALLOWED_RECEIPT_TYPES, MAX_RECEIPT_BYTES } from '../services/aiService.js';
import * as capture from '../services/captureSessions.js';

const router = express.Router();

// A token is 32 base64url characters; anything else is answered as expired
// without touching the store.
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const checkToken = (req, res, next) =>
  TOKEN.test(req.params.token) ? next() : res.status(404).json({ state: 'expired', message: 'This link has expired.' });

// ── Phone (public) ────────────────────────────────────────────────
router.get('/phone/:token', checkToken, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(capture.phoneStatus(req.params.token));
});

router.post(
  '/phone/:token',
  checkToken,
  express.raw({ type: ALLOWED_RECEIPT_TYPES, limit: '11mb' }),
  (req, res) => {
    const mimeType = String(req.headers['content-type'] || '').split(';')[0].trim();
    if (!ALLOWED_RECEIPT_TYPES.includes(mimeType) || !Buffer.isBuffer(req.body) || !req.body.length) {
      return res.status(415).json({ message: 'Please send a JPG, PNG, WebP photo or a PDF.' });
    }
    if (req.body.length > MAX_RECEIPT_BYTES) {
      return res.status(413).json({ message: 'The photo is larger than 10 MB.' });
    }
    const raw = String(req.headers['x-file-name'] || '');
    let fileName = 'phone-photo';
    try { fileName = decodeURIComponent(raw).replace(/[^\w.\- ]+/g, '_').slice(0, 120) || fileName; } catch { /* keep default */ }

    const r = capture.upload(req.params.token, { buffer: req.body, mimeType, fileName });
    if (r === 'expired') return res.status(410).json({ state: 'expired', message: 'This link has expired. Scan a new code on your computer.' });
    if (r === 'used') return res.status(409).json({ state: 'used', message: 'A photo was already sent with this link.' });
    res.status(201).json({ state: 'used', message: 'Photo sent.' });
  },
);

// Too-large bodies from express.raw arrive here as errors.
router.use('/phone/:token', (err, req, res, next) => {
  if (err?.type === 'entity.too.large') return res.status(413).json({ message: 'The photo is larger than 10 MB.' });
  next(err);
});

// ── Laptop (signed in) ────────────────────────────────────────────
router.use('/sessions', requireAuth, attachPermissions, can('can_upload'));

router.post('/sessions', (req, res) => {
  res.status(201).json(capture.create(req.user));
});

router.get('/sessions/:token', checkToken, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(capture.status(req.params.token, req.user));
});

router.get('/sessions/:token/photo', checkToken, (req, res) => {
  const file = capture.take(req.params.token, req.user);
  if (!file) return res.status(404).json({ message: 'No photo is waiting for this link.' });
  res.set({
    'Content-Type': file.mimeType,
    'Content-Length': file.buffer.length,
    'X-File-Name': encodeURIComponent(file.fileName),
    'Cache-Control': 'no-store',
  });
  res.send(file.buffer);
});

router.delete('/sessions/:token', checkToken, (req, res) => {
  capture.cancel(req.params.token, req.user);
  res.status(204).end();
});

export default router;
