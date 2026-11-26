# Deploying InvoSmart (free plans)

| Part | Where | Cost |
|---|---|---|
| Database | **Supabase** free plan, Singapore | Free, no card |
| Backend + Angular app (one service) | **Render** free web service, Singapore | Free |
| ai-service (OCR, rules, learning) | **Google Cloud Run**, `asia-southeast1` (Singapore) | Google Cloud Free Trial credit (US$300, 90 days); in practice almost nothing |
| Email | **Brevo** free plan (Render's free plan blocks SMTP) | Free, 300 emails a day |
| LLM (optional) | **Gemini** API key | Free tier; sample invoices only |

Time needed: about an hour the first time.

```
 Browser ──► Render: backend + Angular app ──► Supabase (data, and the ai-service's learning)
                         │
                         └──► Cloud Run: ai-service ──► Gemini (only if switched on)
```

---

## 0. Before you start

1. **Commit and push both repositories.** Render builds from `github.com/peixuanyap/InvoSmart`, and Cloud Run from `github.com/peixuanyap/InvoSmart-ai-service`.
   - The **ai-service to deploy is the one in `Downloads\ai-service\ai-service`** (its own repository). The `ai-service` folder inside the InvoSmart repository is an older copy and is not used.
   - Never commit a `.env` file. `git status` should not list one.
2. **Make one secret** for the backend and the ai-service to share. Run it in any terminal and keep the output for steps 3 and 4:
   ```
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

## 1. Database: Supabase

1. supabase.com → **New project**. Region **Southeast Asia (Singapore)**. Set a database password and keep it.
2. When it is ready: **Connect** → **Session pooler** → copy the URI. It looks like:
   ```
   postgresql://postgres.<project-id>:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres
   ```
   Put your password in place of `[YOUR-PASSWORD]`. This is your **DATABASE_URL**.
   - Use the **Session pooler**, not "Direct connection": Render cannot reach the direct address (it is IPv6-only).
   - If the password contains `@`, `:` or `/`, encode it (`@` → `%40`), or choose a password without them.
3. Nothing else: the backend creates every table when it first starts.

## 2. Email: Brevo

1. brevo.com → sign up (free, no card).
2. **Senders, domains & dedicated IPs → Senders → Add a sender**: your Gmail address. Brevo emails you a code to verify it. This is your **EMAIL_FROM**.
3. **SMTP & API → API keys → Generate a new API key**. This is your **BREVO_API_KEY**.

Emails sent "from" a Gmail address through Brevo can land in spam. Tell testers to check spam for the verification code and invitations.

## 3. ai-service: Google Cloud Run

1. console.cloud.google.com → start the **Free Trial**. It may ask for a card to verify you, but it does not charge during the trial, and when the trial ends services stop instead of billing.
   Then **Billing → Budgets & alerts → Create budget**: US$5, as a second safety net.
2. **Cloud Run → Deploy container → Service** (the wording may differ slightly):
   - **Continuously deploy from a repository** → **Set up with Cloud Build** → connect GitHub → repository **InvoSmart-ai-service**, branch `main` → Build type **Dockerfile** (path `/Dockerfile`).
   - Service name: `invosmart-ai`. Region: **asia-southeast1 (Singapore)**.
   - Authentication: **Allow public access**. The service still refuses every call without the shared secret (only `/health` is open).
   - Billing: **Request-based**. Minimum instances **0**, maximum instances **1**. Exactly one instance: the learning is saved as one record, and two instances would overwrite each other.
   - **Container → Resources**: Memory **2 GiB**, CPU **1**. **Settings**: request timeout **180** seconds, maximum concurrent requests **2**, **Startup CPU boost** on.
   - **Variables & secrets**:

     | Name | Value |
     |---|---|
     | `AI_SERVICE_TOKEN` | the secret from step 0 |
     | `AI_DATABASE_URL` | the same DATABASE_URL as step 1 |
     | `GEMINI_API_KEY` | optional: your Gemini key |
     | `GEMINI_MODELS` | optional: e.g. `gemini-3.8-flash,gemini-3.5-flash-lite` (the names AI Studio lists) |

     Never set `LLM_DEBUG` here: it prints invoice text to the logs.
3. **Create**. The first build takes 5–10 minutes. Copy the service **URL** (`https://invosmart-ai-….a.run.app`): this is your **AI_SERVICE_URL**.
4. Check it:
   - `<URL>/health` shows `"status": "ok"`.
   - `<URL>/llm/options` shows `{"detail":"Not allowed"}`. That is correct: it proves the service is locked.

From then on, every push to `main` of InvoSmart-ai-service rebuilds and redeploys it.

## 4. Backend + app: Render

1. render.com → **New → Blueprint** → connect GitHub → repository **InvoSmart**. Render reads `render.yaml`.
2. It asks for the values marked secret:

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | from step 1 |
   | `FRONTEND_URL` | `https://invosmart.onrender.com` (the service's address: if Render gives another name, change this after the first deploy) |
   | `AI_SERVICE_URL` | from step 3 (no `/` at the end) |
   | `AI_SERVICE_TOKEN` | the secret from step 0 (the same as Cloud Run's) |
   | `BREVO_API_KEY` | from step 2 |
   | `EMAIL_FROM` | your verified Brevo sender |

   `JWT_SECRET` and `CREDENTIALS_KEY` are generated by Render. **Never change `CREDENTIALS_KEY` afterwards**: it decrypts each company's saved LHDN secrets.
3. **Apply**. The first build takes about 5–10 minutes (it builds the Angular app, then the backend).
4. Check it:
   - `https://<your-service>.onrender.com/healthz` shows `{"status":"ok","database":"ok"}`.
   - `https://<your-service>.onrender.com` shows the InvoSmart landing page.

## 5. First use

1. Register the company owner. The verification code arrives by email (check spam).
2. **Profile → LHDN Connection**: enter the company's MyInvois **sandbox** Client ID and Secret → **Test connection**.
3. Create an invoice from one of the sample invoices: **Upload a file** shows the AI reading switch. Ollama is greyed out (there is none on Cloud Run); Gemini is offered if you set its key.

## 6. Living with the free plans

| What | Effect | What to do |
|---|---|---|
| Render free sleeps after 15 minutes with no visitors | The first visit takes about a minute | Open the site a minute before UAT sessions and before your viva |
| LHDN background checks pause while Render sleeps | A submission's result is still read at once. A buyer's rejection, a portal cancellation or a newly received invoice appears within 2 minutes of the next visit | Tell testers |
| Cloud Run scales to zero | The first receipt read after a quiet spell waits ~10–30 s more | Nothing; what it learned is in the database |
| Supabase pauses after 7 days with no use | The app cannot reach the database | Supabase dashboard → **Restore** (keep using it during UAT) |
| Supabase free has no backups | | Back up weekly and before the viva (step 7) |
| Gemini free tier | Google may use what is sent; limits per day | Only sample or fictional invoices |

A paid Render plan (Starter) removes the first two rows and allows SMTP email.

## 7. Backups

The database (all InvoSmart data, plus the ai-service's learning), from any PC with PostgreSQL's tools installed:
```
pg_dump "<DATABASE_URL>" -Fc -f invosmart-2026-12-01.dump
```
Restore into an empty database: `pg_restore -d "<DATABASE_URL>" --no-owner invosmart-2026-12-01.dump`.

The ai-service's learning as files (to retrain the layout model on your PC), from the ai-service folder:
```
$env:AI_DATABASE_URL="<DATABASE_URL>"
python -m app.persist export learning-backup
```

## 8. Settings that must stay off when deployed

`ENABLE_TEST_ROUTES=false`, `LHDN_DEBUG=false` (backend); no `LLM_DEBUG` (ai-service). Each prints or exposes invoice data. Nothing in `.env` files is ever committed.

## 9. When something goes wrong

| Symptom | Likely cause |
|---|---|
| Render build fails in `npm run build` | Look at the first `ERROR` line. The size budgets in `angular.json` were raised for this deployment. |
| `/healthz` → `database: unreachable`, log says `ENETUNREACH` or `ENOTFOUND` | The direct Supabase address was used: use the **Session pooler** string |
| Log says `password authentication failed` | `[YOUR-PASSWORD]` not replaced, or a special character not encoded |
| Everything fails, Supabase dashboard says *paused* | Restore the project |
| Upload: "The AI service is unavailable" | `AI_SERVICE_URL` wrong, or the Cloud Run service has no revision yet |
| Upload fails, ai-service log says `401 Not allowed` | `AI_SERVICE_TOKEN` differs between Render and Cloud Run |
| Upload takes long the first time | Cloud Run starting (cold start). Try again |
| Cloud Run log: *Memory limit exceeded* | Memory below 2 GiB |
| No verification email | Brevo sender not verified, or the email is in spam; Render logs show `Brevo refused the email (…)` with the reason |
| Learning seems forgotten | `AI_DATABASE_URL` missing on Cloud Run (then it learns into files that vanish), or more than one instance |
