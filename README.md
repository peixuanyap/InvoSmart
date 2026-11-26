# InvoSmart

An AI-assisted e-invoicing system for Malaysian SMEs. It reads a receipt or
supplier invoice, fills in an LHDN e-invoice from it, checks the invoice
against LHDN's rules, and submits it to the **MyInvois** API, then follows
its status (validated, rejected, cancelled) and the documents the company
receives.

Final Year Project, Faculty of Computer Science and Information Technology,
Universiti Malaya. Author: Yap Pei Xuan. Supervisor: Dr. Hoo Wai Lam.

## The three parts

```
 Browser ──► Angular app (einvoice-assistant)
                 │  /api
                 ▼
            Node.js backend (backend) ──► PostgreSQL
                 │            │
                 │            └──► LHDN MyInvois API (sandbox or production)
                 ▼
            ai-service (Python, separate repository) ──► Gemini (only if picked)
```

| Part | Folder / repository | Tech | Port (local) |
|---|---|---|---|
| Web app | `einvoice-assistant/` | Angular 21 | 4200 |
| Backend API | `backend/` | Node.js, Express, PostgreSQL | 5001 |
| AI service | [InvoSmart-ai-service](https://github.com/peixuanyap/InvoSmart-ai-service) (its own repository) | Python, FastAPI, RapidOCR, scikit-learn | 8001 |

The `ai-service/` folder in this repository is an **older copy** and is not
used. The current AI service is the separate InvoSmart-ai-service repository.

## What it does

- **Companies and roles:** owners invite staff; each role has its own
  permissions (upload, view history, approve, manage users).
- **Invoices from receipts:** upload a photo, screenshot or PDF (or take a
  photo with a phone through a QR code). The AI service reads the fields,
  shows its confidence for each, and learns a supplier's layout from the
  user's corrections.
- **LHDN rules before submission:** TIN, registration, SST, classification
  codes, tax and totals are checked before anything is sent; a client's TIN
  can be verified with LHDN.
- **MyInvois:** submission (version 1.0, or 1.1 signed), status follow-up,
  cancellation within 72 hours, credit notes, debit notes, refunds,
  consolidated invoices, and documents received from suppliers.
- **Approvals:** high-value or flagged invoices wait for a manager's
  approval before submission.

## Run it on your PC

You need Node.js 22, PostgreSQL, and Python for the AI service. Open three
terminals.

**1. AI service** (in the InvoSmart-ai-service folder; first-time install:
see its README)
```
venv\Scripts\activate
uvicorn app.main:app --reload --port 8001 --env-file .env
```
`--env-file .env` loads that folder's `.env` (for example the Gemini key).
Leave it out if there is no `.env`.

**2. Backend** (in `backend/`; first time: `npm install`, then copy
`.env.example` to `.env` and fill it in; see [backend/README.md](backend/README.md))
```
npm run dev
```

**3. Web app** (in `einvoice-assistant/`; first time: `npm install`)
```
npm start
```

Open http://localhost:4200. Register a company owner, then
**Profile → LHDN Connection** to enter the company's MyInvois sandbox
Client ID and Secret.

Start them in this order: the upload page asks the AI service which readers
(Off / Ollama / Gemini) are available when it opens.

## Tests

| Where | Command | What |
|---|---|---|
| `backend/` | `npm test` | Unit tests |
| `backend/` | `npm run test:integration` | The whole API against a test database and a stand-in MyInvois (see backend/README.md) |
| `einvoice-assistant/` | `npm test` | Component and service tests |
| ai-service | `python -m pytest -q` | OCR rules, learning, LLM, API |

## Deploying

[DEPLOYMENT.md](DEPLOYMENT.md): Supabase (database), Render (backend and
web app as one service, `render.yaml`), Google Cloud Run (AI service),
Brevo (email), all on free plans.

## More documents

| Document | About |
|---|---|
| [backend/README.md](backend/README.md) | Backend settings, API areas, background jobs, tests |
| [einvoice-assistant/README.md](einvoice-assistant/README.md) | Web app: pages, structure, build |
| [VALIDATION-GUIDE.md](VALIDATION-GUIDE.md) | How invoice validation works, every rule with examples, client TIN rules |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Putting the system online |
| ai-service `README.md`, `LLM_SETUP.md`, `REVIEW_API.md` | How receipts are read, the LLM options, click-to-correct learning |

## Privacy

Receipts and invoices carry personal data (names, MyKad numbers, TINs).
Never commit `.env` files, real receipts or database dumps. Use only sample
or fictional invoices with Gemini's free tier.
