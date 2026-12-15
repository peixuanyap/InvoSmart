import { RenderMode, ServerRoute } from '@angular/ssr';

// Only the public pages are prerendered. Every signed-in page renders in the
// browser: prerendering happens with nobody signed in, so the login check would
// be baked in as a redirect, and refreshing such a page sent the user to the
// login page and on to the Dashboard instead of staying where they were.
const PUBLIC_ROUTES = ['landing', 'login', 'register', 'verify-email', 'forgot-password', 'reset-password', 'accept-invite'];

export const serverRoutes: ServerRoute[] = [
  ...PUBLIC_ROUTES.map((path): ServerRoute => ({ path, renderMode: RenderMode.Prerender })),
  { path: '**', renderMode: RenderMode.Client },
];
