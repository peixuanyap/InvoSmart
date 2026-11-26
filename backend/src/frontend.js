// ── The Angular app, served by this backend ──────────────────────────────────
// Deployed as ONE service: the browser loads the app and calls /api on the
// same address, so the frontend needs no API address and no CORS.
//
// Built with `npm run build` in einvoice-assistant (Render's build command does
// it). The pages are served as the browser-rendered shell (index.csr.html):
// every page needs a login, so the pre-rendered copies add nothing.
//
// FRONTEND_DIST may point elsewhere; with no build present (local development
// with `ng serve`), nothing is mounted and the backend works as before.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DIST = path.resolve(here, '../../einvoice-assistant/dist/einvoice-assistant/browser');

/** The folder holding the built app, or null when there is none. */
export const findFrontend = (dir = process.env.FRONTEND_DIST || DEFAULT_DIST) => {
  const shell = ['index.csr.html', 'index.html'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  return shell ? { dir, shell } : null;
};

/** Paths that are never pages: the API and the developer test routes. */
const NOT_PAGES = /^\/(api|test-db|test-token|test-tin|test-ubl|healthz)(\/|$)/;

/**
 * Serves the built files (scripts, styles, icons) and, for any other GET of a
 * page address, the app's shell. Returns false when there is no build.
 */
export const mountFrontend = (app, found = findFrontend()) => {
  if (!found) return false;

  app.use(express.static(found.dir, {
    index: false,           // a page address always gets the shell below
    redirect: false,
    setHeaders(res, file) {
      // Built file names carry a content hash (main-T336HUHE.js): cache them
      // for a year. Anything else is checked on every visit.
      if (/-[A-Z0-9]{8}\.(js|css)$/.test(file)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      else res.setHeader('Cache-Control', 'no-cache');
    },
  }));

  app.get(/.*/, (req, res, next) => {
    if (NOT_PAGES.test(req.path) || path.extname(req.path)) return next();   // an API call or a missing file: 404
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(found.shell);
  });
  return true;
};
