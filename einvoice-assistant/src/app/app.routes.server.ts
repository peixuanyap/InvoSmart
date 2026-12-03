import { RenderMode, ServerRoute } from '@angular/ssr';

// Routes with an :id cannot be prerendered (there is no list of ids at build
// time), so they render in the browser.
const CLIENT_ROUTES = [
  'invoices/:id', 'invoices/:id/edit',
  'credit-notes/:id', 'credit-notes/:id/edit',
  'debit-notes/:id', 'debit-notes/:id/edit',
  'refunds/:id', 'refunds/:id/edit',
  'clients/:id/edit',
  'consolidated/:id',
  'received/:uuid',
  'capture/:token',
];

export const serverRoutes: ServerRoute[] = [
  ...CLIENT_ROUTES.map((path): ServerRoute => ({ path, renderMode: RenderMode.Client })),
  {
    path: '**',
    renderMode: RenderMode.Prerender
  }
];
