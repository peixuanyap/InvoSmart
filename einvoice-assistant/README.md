# InvoSmart web app (einvoice-assistant)

The Angular 21 front end of InvoSmart. It talks only to the backend, through
`/api`; the backend talks to the database, LHDN MyInvois and the AI service.

## Run (development)

```
npm install      # once
npm start        # ng serve
```

Open http://localhost:4200. `proxy.conf.json` forwards every `/api` request
to the backend at http://localhost:5001, so start the backend first
(`npm run dev` in `../backend`). Pages reload on every change.

## Build (as deployed)

```
npm run build
```

The result is in `dist/einvoice-assistant/browser`. The backend serves that
folder itself (`backend/src/frontend.js`), so when deployed one address
serves both the app and `/api`; on Render this build runs automatically
(`render.yaml`). The size budgets in `angular.json` were raised to fit the
app.

## Tests

```
npm test
```

Specs sit next to the code they test (`*.spec.ts`): for example the address
and scenario rules in `core/einvoice`, the pending approvals priority, and
the AI reading switch on the upload page.

## Pages

| Path | Page | Who |
|---|---|---|
| `/landing`, `/login`, `/register`, `/verify-email`, `/forgot-password`, `/reset-password` | Public pages and sign-in | everyone |
| `/accept-invite` | Join a company from an invitation email | invited users |
| `/capture/:token` | Take a receipt photo on a phone (opened from a QR code) | the user's phone |
| `/dashboard` | Totals, items needing attention, recent activity | signed in |
| `/invoices`, `/invoices/new`, `/invoices/:id`, `/invoices/:id/edit` | Invoices; **new** includes reading a receipt with the AI service | view history / upload |
| `/my-invoices` | The user's own invoices | signed in |
| `/credit-notes`, `/debit-notes`, `/refunds` (and `/new`, `/:id`, `/:id/edit`) | Adjustments to validated invoices | view history / upload |
| `/clients`, `/clients/add`, `/clients/:id/edit` | Buyers, with LHDN TIN check | view history / upload |
| `/consolidated`, `/consolidated/:id` | Consolidated invoices | view history |
| `/received` | Documents received from suppliers | view history |
| `/pending-approvals` | Invoices waiting for approval, by priority | approvers |
| `/user-management` | Invite users, roles and permissions | owners and managers |
| `/profile` | Profile, company, invoice settings, LHDN connection | signed in |

Access is checked twice: the route guards (`core/guards`) hide pages, and the
backend refuses the request anyway.

## Structure (`src/app`)

| Folder | What is in it |
|---|---|
| `core/services` | HTTP services for each backend area (`invoice.service.ts`, `ai.service.ts`, …) |
| `core/guards`, `core/interceptors` | Sign-in and permission guards; the interceptor that adds the login token |
| `core/validators` | Form rules for LHDN fields (TIN, phone, SST…), matching the backend's |
| `core/lhdn` | LHDN code lists (classification, MSIC, tax types, states, currencies…) |
| `core/einvoice` | Shared e-invoice logic: addresses, scenarios, consolidation grid |
| `core/components`, `core/models` | Shared confirm dialog; data types |
| `auth`, `landing`, `capture` | Sign-in pages, landing page, phone capture |
| `dashboard`, `invoice`, `clients`, `consolidated`, `received`, `profile`, `admin` | One folder per area of the app |

See [VALIDATION-GUIDE.md](../VALIDATION-GUIDE.md) for how the form rules and
the backend's checks work together.
