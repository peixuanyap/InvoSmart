// services/captureSessions.js
// ─────────────────────────────────────────────────────────────────────────────
// Phone capture: a user on a laptop opens a QR code, takes the photo on their
// phone, and the photo appears on the laptop.
//
//   laptop  create()            → a single-use link, valid for 10 minutes
//   phone   phoneStatus(token)  → is the link still open?
//   phone   upload(token, file) → stores one photo (a second upload is refused)
//   laptop  status(token, user) → waiting | uploaded | expired
//   laptop  take(token, user)   → the photo, once; the link is then closed
//
// The link is the only thing the phone holds, so it is long and random, works
// once, and expires quickly. Sessions live in memory: a backend restart simply
// closes any open links, and the user scans a new code.
// ─────────────────────────────────────────────────────────────────────────────

import crypto from 'node:crypto';

export const CAPTURE_TTL_MS = 10 * 60 * 1000;
export const MAX_OPEN_PER_USER = 3;

const sessions = new Map(); // token → session

/** A session belongs to the user (and company) that created it. */
const owns = (s, user) => s && s.userId === user?.id && (s.companyId ?? null) === (user?.company_id ?? null);

const isExpired = (s, now) => now >= s.expiresAt;

export const sweep = (now = Date.now()) => {
  for (const [t, s] of sessions) if (isExpired(s, now)) sessions.delete(t);
};

// Clears expired sessions in the background; unref so tests and shutdown are not held up.
setInterval(sweep, 60 * 1000).unref?.();

export const create = (user, now = Date.now()) => {
  sweep(now);
  // Keep at most a few open links per user: the oldest are closed first.
  const mine = [...sessions.entries()].filter(([, s]) => s.userId === user.id).sort((a, b) => a[1].createdAt - b[1].createdAt);
  while (mine.length >= MAX_OPEN_PER_USER) sessions.delete(mine.shift()[0]);

  const token = crypto.randomBytes(24).toString('base64url');
  const s = {
    userId: user.id,
    companyId: user.company_id ?? null,
    createdAt: now,
    expiresAt: now + CAPTURE_TTL_MS,
    file: null,
  };
  sessions.set(token, s);
  return { token, expiresAt: new Date(s.expiresAt).toISOString() };
};

/** What the phone page may know: only whether it can still upload. */
export const phoneStatus = (token, now = Date.now()) => {
  const s = sessions.get(token);
  if (!s || isExpired(s, now)) return { state: 'expired' };
  if (s.file) return { state: 'used' };
  return { state: 'open', expiresAt: new Date(s.expiresAt).toISOString() };
};

/** Stores the phone's photo. Returns 'ok', 'expired' or 'used'. */
export const upload = (token, file, now = Date.now()) => {
  const s = sessions.get(token);
  if (!s || isExpired(s, now)) return 'expired';
  if (s.file) return 'used';
  s.file = { buffer: file.buffer, mimeType: file.mimeType, fileName: file.fileName, receivedAt: now };
  return 'ok';
};

/** What the laptop sees while it waits. Someone else's token reads as expired. */
export const status = (token, user, now = Date.now()) => {
  const s = sessions.get(token);
  if (!owns(s, user) || isExpired(s, now) || s.taken) return { state: 'expired' };
  if (s.file) return { state: 'uploaded', fileName: s.file.fileName, mimeType: s.file.mimeType, bytes: s.file.buffer.length };
  return { state: 'waiting', expiresAt: new Date(s.expiresAt).toISOString() };
};

/**
 * Hands the photo to the laptop once and closes the link. The photo is dropped
 * from memory; the spent link is kept until it expires so the phone still
 * reads "already sent" rather than "expired".
 */
export const take = (token, user, now = Date.now()) => {
  const s = sessions.get(token);
  if (!owns(s, user) || isExpired(s, now) || !s.file || s.taken) return null;
  const file = { ...s.file };
  s.taken = true;
  s.file = { ...s.file, buffer: null };
  return file;
};

export const cancel = (token, user) => {
  const s = sessions.get(token);
  if (owns(s, user)) sessions.delete(token);
};

/** For tests. */
export const _reset = () => sessions.clear();
