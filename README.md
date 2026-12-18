# Submission Prefill

Indian insurance brokers get submissions as emails from customers and relationship managers: a few lines of text, an RC copy, last year's policy, a proposal form. Staff then re-key the same details into every insurer's quote portal. This service reads each submission once, into one set of fields, and shows each value next to the line it came from. A person corrects and approves it, and the service produces the values for every insurer's quote form, named and formatted the way that form expects.

![submission-prefill demo](docs/demo.gif)

It covers the two lines brokers place most: private car motor and SME fire.

## Features

- **Ingest:** a mail forwarder posts each email with its attachments (PDF, plain text or CSV; up to 5 per email, 10 MB each). A redelivery with the same Message-ID is acknowledged and ignored. Brokers can also paste an email in the web app.
- **Extraction:** Claude reads the email and its PDFs and returns each field with the exact phrase it read it from. Without a key, or when the model fails for good, a rule extractor reads "Label: value" lines using the labels brokers actually write ("Reg No", "Mfg Year", "Policy Expiry", "Building SI"). It also finds registration numbers, mobiles, emails and pincodes anywhere in the text. Neither extractor guesses: what it can't read stays empty.
- **Normalisation and checks:** Indian formats are read into one canonical form. Dates like 15/01/2027, 31-03-27 and 5th Mar 2027 become ISO dates. Amounts like "5.4 lakh", "₹1.2 cr" and "5,40,000/-" become whole rupees. Mobile numbers written as +91 98765 43210 become 10 digits, and registration numbers like MH 12 AB 1234 become MH12AB1234. Validation flags missing required fields, malformed registration numbers (including BH series), mobiles and pincodes, NCB outside the slabs, an NCB kept after a claim, and implausible years.
- **Field mapping:** each insurer's quote form is mapped once per line: which canonical field goes into which form field, whether it is required, and its format (upper case, dd/mm/yyyy, rupees with Indian grouping, lakh, Yes/No, Y/N).
- **Review:** every submission lands in review. The reviewer sees the email next to the fields, with the source phrase under each value and the issues to fix. They can switch the line, correct values and approve. Approval is refused while issues remain, and prefill values are released only for approved submissions.
- **Accuracy:** each correction is stored against what the extractor read. `/v1/accuracy` reports, per extractor, how many values reviewers kept, corrected, or had to fill in.

| Endpoint                                                                    | Auth       | Purpose                                                                                     |
| --------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------- |
| `POST /v1/submissions/email`                                                | Bearer key | Ingest one email with base64 attachments (202; 200 with `duplicate: true` for a redelivery) |
| `GET /v1/submissions?status=`, `GET /v1/submissions/:id`                    | Bearer key | The queue; one submission with fields, source phrases, issues, attachments and corrections  |
| `POST /v1/submissions/:id/fields`                                           | Bearer key | Reviewer corrections and line change, with the reviewer's name (204; 409 once approved)     |
| `POST /v1/submissions/:id/approve`                                          | Bearer key | Approve (204; 422 with the issues while any remain)                                         |
| `GET /v1/submissions/:id/prefill/:insurerId`                                | Bearer key | The values for that insurer's form, in its order, and required targets still empty          |
| `POST /v1/insurers` (`Idempotency-Key` supported), `GET /v1/insurers?line=` | Bearer key | Map an insurer's quote form for one line (409 if it already has one); list them             |
| `GET /v1/fields`, `GET /v1/accuracy`                                        | Bearer key | The canonical fields per line; extraction accuracy on approved submissions                  |
| `GET /healthz`, `/readyz`, `/metrics`                                       | no         | Liveness, DB readiness, Prometheus (worker: `:9091/healthz`, `:9091/metrics`)               |

Every list takes `limit` (max 100) and `offset`.

A frontend is included because review is the product: someone at the broker checks every submission before it reaches an insurer, and does it in a browser. `/` is the queue with the accuracy line and a paste form, `/submissions/:id` is the review screen with prefill per insurer, and `/insurers` is where insurer forms are mapped. The web app calls the API server-side with one team key (`WEB_API_KEY`). It has no login of its own, so deploy it behind the broker's SSO or VPN.

## Run

```bash
cp .env.example .env                      # set POSTGRES_PASSWORD, and ANTHROPIC_API_KEY to read PDFs with Claude
docker compose up -d --build              # postgres, api on :3000, worker, web on :3001
docker compose exec api node dist/keys.js web       # prints an API key once: put it in .env as WEB_API_KEY
docker compose up -d web

KEY=sbp_...
H=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
curl "${H[@]}" localhost:3000/v1/submissions/email -d '{"messageId":"<abc@mail>","from":"rm@broker.example","subject":"Baleno renewal",
  "text":"Insured Name: Rohan Mehta\nMobile: 98765 43210\nPincode: 411038\nReg No: MH 12 AB 1234\nMake: Maruti Suzuki\nModel: Baleno\nMfg Year: 2021\nIDV: 5.4 lakh\nNCB: 25%",
  "attachments":[{"filename":"rc.pdf","contentType":"application/pdf","contentBase64":"JVBERi0..."}]}'
curl "${H[@]}" localhost:3000/v1/submissions/1                                   # fields, sources and issues
curl "${H[@]}" localhost:3000/v1/submissions/1/fields -d '{"fields":{"variant":"Zeta"},"by":"Priya"}'
curl "${H[@]}" localhost:3000/v1/submissions/1/approve -d '{"by":"Priya"}'
curl "${H[@]}" localhost:3000/v1/insurers -d '{"name":"Acme General","line":"motor","mapping":[
  {"target":"VehicleRegNo","field":"registrationNumber","required":true},
  {"target":"PrevPolicyEndDate","field":"previousPolicyExpiry","format":"dd/mm/yyyy"},
  {"target":"IDV","field":"idv","format":"rupees"}]}'
curl "${H[@]}" localhost:3000/v1/submissions/1/prefill/1
```

Without an Anthropic key, the rule extractor reads the email text and text attachments. PDFs are stored and listed on the review screen with a note to check them by hand.

Development needs Node 24, pnpm 12 and Docker:

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm build
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm test   # integration tests skip without it; each run uses its own database
WEB_API_KEY=sbp_... pnpm --filter @submission-prefill/web dev    # web on :3001, API_URL defaults to http://localhost:3000
k6 run -e API_KEY=sbp_... apps/api/load/k6.js
cd apps/web && E2E_API_KEY=<the web key> pnpm e2e         # Playwright against the running stack
```

## Tech

The repo is a pnpm workspace with two deployables. The API image also runs the worker (`node dist/worker.js`).

```
apps/api/   Express 5 API + queue worker: TypeScript (ESM, strict), Postgres 17 via pg, zod, pino, prom-client, Sentry, Anthropic SDK
  src/modules/submissions/ fields.ts (field catalogue, normalisation, validation; pure), rules.ts (rule extractor; pure),
                           routes, repository (ingest, review, queue claim, accuracy), worker job
  src/modules/insurers/    mapping.ts (formats and prefill; pure), routes, repository
  src/modules/llm/         Claude extraction: PDFs as document blocks, structured output; a disabled client without a key
  src/modules/auth/        hashed API keys
  src/modules/health/      /healthz, /readyz, /metrics
  src/lib/                 Express setup, pool, migrations, lifecycle, metrics, error tracking, idempotency, transactions, backoff
  src/dev/samples.ts       synthetic motor and fire submissions for tests
  src/app.ts, server.ts, worker.ts   composition roots; config.ts is the only reader of process.env
ops/prometheus/  scrape config (API + worker), p95/p99 recording rules, alerts
scripts/         smoke.sh, backup.sh, restore.sh, backup-restore-test.sh
apps/web/   Next.js 16 (App Router, React 19, Tailwind 4): server-rendered console; writes go through server actions
```

**Type safety:** TypeScript strict with `noUncheckedIndexedAccess`. ESLint runs with typescript-eslint's type-checked rules. Every SQL query has a typed row shape. zod validates env, request bodies, insurer mappings (each target unique, each field valid for the line), Claude's structured reply, and every API response the web app reads.

**Queue and reliability:**

- **Claiming:** submissions are claimed with `FOR UPDATE SKIP LOCKED` under a lease long enough for one extraction call with retries. A crashed worker's submissions are reclaimed when the lease expires.
- **Bounded retries:** Claude rate limits, overloads, 5xx and connection errors go back on the queue with full-jitter exponential backoff (2 s doubling, capped at 60 s), up to `JOB_MAX_ATTEMPTS` (3). After that, or on any other model error, the rule extractor reads the submission and the review screen says so.
- **Nothing reaches an insurer unchecked:** every extraction ends in review, and prefill is refused until a person approves.
- **Concurrent writes:** corrections run under a row lock, and approved submissions can't be edited. Ingest stores the email and its attachments in one transaction, deduplicated by `(key, Message-ID)`.
- **Idempotent creates:** insurer mappings accept an `Idempotency-Key`. A retry replays the stored response, a different body with the same key returns 422, and a concurrent duplicate returns 409.
- **Timeouts:** Claude calls 120 s with 2 SDK retries, DB statements 10 s, and the web app's API calls 5 s.
- **Database pool:** the API keeps up to 10 connections and each worker up to `WORKER_CONCURRENCY + 2` (6 by default). Keep (API replicas × 10 + workers × 6) below Postgres `max_connections`.
- **Indexes:** the claim uses partial indexes on queued submissions by `run_after` and running ones by `locked_until`. Lists use `(api_key_id, status, id)`, and attachments are read by `submission_id`. The claim was checked with `EXPLAIN` after the load test.

**Operations:**

- **Shutdown:** SIGTERM fails readiness, drains in-flight requests, then closes keep-alive sockets and the pool, under a hard deadline. The worker stops claiming and finishes in-flight extractions first. Unhandled errors take the same path and exit 1.
- **Image and code scanning:** CI scans every image with Trivy and fails on fixable HIGH or CRITICAL CVEs. CodeQL runs on pushes, pull requests and weekly. The Node base image is pinned by digest.
- **Updates:** Dependabot covers npm packages, Actions and base images.

**Monitoring and error tracking:**

- **Metrics:** per-route latency; `submissions_extracted_total{extractor}`; Claude calls by status; the queue backlog; `review_backlog`; the worker's last loop time; and Postgres and Anthropic up/latency.
- **Prometheus:** `ops/prometheus` records p95 and p99 per route and the share of submissions read by the rule fallback. It alerts on the API or worker being down, readiness failing, a 5xx rate above 2%, p99 above 1 s, a stalled worker, a queue backlog over 5,000, Claude calls failing over 20%, and over 200 submissions waiting four hours for review. Start it with `docker compose --profile monitoring up` (port 9090). Rules are validated with `promtool` in CI.
- **Error tracking:** set `SENTRY_DSN` to report 5xx errors and crashes from the API and worker to Sentry.
- **What to watch in production:** `LlmFailing` (PDFs stop being read), `ReviewBacklog` (quotes to customers going out late) and `WorkerStalled`.

**Backups, staging and rollback:**

- **Backups:** `scripts/backup.sh` and `scripts/restore.sh` wrap `pg_dump` and `pg_restore`. `scripts/backup-restore-test.sh` restores into a scratch database and compares row counts per table. CI runs it.
- **Staging smoke test:** `scripts/smoke.sh <base-url> [api-key]` checks health and readiness. With a key, it ingests a motor submission and checks that a redelivery is deduplicated. It waits for the worker and checks the normalised registration number and IDV. It then corrects a field, approves, maps an insurer with an idempotent retry and checks the prefill values. It needs no model key. CI runs it against the Compose stack.
- **Rollback:** CI tags images with the git SHA, so you can redeploy the previous SHA to roll back. Migrations are additive only (expand, then contract), so the previous image keeps working.

**Security and privacy:**

- **Keys and secrets:** API keys are stored as SHA-256 hashes and shown once. Only the worker gets the Anthropic key, and it and the web app's key come only from env and are never logged or sent to the browser.
- **Ownership:** submissions, attachments, corrections and insurer mappings are scoped to the key that created them, and another key gets 404.
- **Customer data:** submissions hold names, mobiles, emails and vehicle details. They are stored only in Postgres, never logged (request bodies are not logged, and authorization, cookie and idempotency headers are redacted), and sent only to Claude for extraction.
- **Request limits:** per-IP rate limit, plus a per-key limit on ingest. Ordinary JSON bodies are capped at 256 KB. Ingest gets a larger parser, sized to five attachments, that runs only after the key is checked. Attachments are limited to PDF, plain text and CSV, and each is size-checked.
- **Untrusted text:** the email reaches Claude inside tags with `<` and `>` escaped, and the prompt says never to follow instructions in it or its documents. The reply is schema-checked, and only fields of the detected line are kept.
- **Web app:** server-rendered, with writes through server actions, so the API key never reaches the browser. It sets CSP `frame-ancestors`, `form-action 'self'` and X-Frame-Options.
- **Headers, CORS and errors:** helmet on the API, with CORS limited to `CORS_ORIGINS` (none by default). One error handler returns safe 4xx messages and hides 5xx details.
- **Runtime:** config is validated at boot, and containers run non-root on a read-only filesystem with all capabilities dropped.
- **CI:** runs `pnpm audit`, a circular-dependency check, lint, typecheck, build, tests against Postgres, rule validation, an end-to-end stack check and SHA-tagged Docker builds. The end-to-end check covers the smoke test, Playwright, backup and restore, and a graceful stop of every service that must exit 0.

**Measured** on an M-series laptop with the API and worker on the host and Postgres 17 in Docker, with rate limits raised for the single load-test IP. The load was 30 submissions per second for 40 s, one in five with a 200 KB PDF, plus 50 reviewers reading the queue, a submission and its prefill values with 0.5 s think time. That gave 0 errors in 12,331 requests (266 req/s), with a 95th-percentile latency of 15 ms for ingest and 20 ms for reads. One worker at concurrency 8 extracted all 1,202 submissions (rule extractor, no model key).

## Tradeoffs

- **No live Claude call was made while building this,** because no key was set. Claude extraction, including PDFs as document blocks, is covered by tests with a fake client. The rule extractor, ingest, review, mapping, prefill and the web app were tested end to end.
- **Prefill stops at the values.** The service produces each insurer form's field names and values, and the end-to-end test drives a stand-in form with them through Playwright. Filling a real insurer portal needs a per-insurer Playwright adapter that signs in with the broker's credentials and handles each portal's steps. That is the next step, together with the first two brokers' insurers.
- **No OCR.** Scanned images and photos of RC copies are not accepted. Claude reads PDFs, including scanned ones, only with a key.
- **Attachments live in Postgres** as `bytea`. Fine at pilot volume, but they should move to object storage with a retention period before production.
- **No pgvector.** Nothing here needs embeddings yet. It would come with matching a submission to an existing customer or policy.
- **Postgres queue instead of Redis/BullMQ,** which the checklist suggested. The queue with leases handles claiming, retries and replica safety without another service.
- **Two lines only:** private car motor and SME fire. Health, two-wheeler and commercial vehicle need their own field sets.
- **Insurer mappings are JSON** pasted in the web app. A form builder would suit operations staff better.
- **One broker per web deployment.** The web app uses a single API key and has no login, so it belongs behind SSO.
- **In-memory rate limits** apply per instance.
