# Atlas

[Open the live Atlas demo](https://atlas-five-phi-11.vercel.app/) · [Portfolio case study](PORTFOLIO-CASE-STUDY.md)

Create a task, plan your day and start a focus session. Your workspace is tied to this browser profile. AI generation is disabled in the public demo.

Atlas is a productivity workspace for turning goals and unstructured notes into reviewed action plans, organizing work by date, focusing in timed sessions, and understanding progress from recorded activity.

![Today in Dark Sage with a list of tasks and a completion ring](docs/screenshots/today.webp)

The screenshots use synthetic tasks and activity. New visitors start with an empty workspace.

<details>
<summary>Explore the planner, goal map and mobile layouts</summary>

| Daily Planner · Botanical | Goal Map · Dark Sage |
| --- | --- |
| ![Proposed daily schedule](docs/screenshots/daily-planner.webp) | ![Connected goals and tasks](docs/screenshots/goal-map.webp) |

<p align="center">
  <img src="docs/screenshots/focus-sanctuary.webp" width="36%" alt="Focus Sanctuary timer on mobile">
  <img src="docs/screenshots/insights.webp" width="36%" alt="Productivity Insights charts on mobile">
</p>

</details>

## Features

- Task creation, editing, completion, dependencies, priorities, estimates, scheduled dates, deadlines and reminders.
- AI goal decomposition and Brain Dump suggestions with an editable review step before tasks are saved.
- Deterministic daily planning based on available time, energy, estimates, deadlines and dependencies.
- Focus timers with task links, session history and optional ambient sound.
- Goal Map with a list alternative, plus activity-based productivity insights.
- Botanical light and dark themes, responsive layouts, keyboard support and an optional replayable guided tour.

AI suggestions are proposals. Atlas only saves them after the user reviews and confirms them.

## Technology

- Frontend: React, Vite, Motion, Lucide and CSS.
- Backend: Node.js, Express and PostgreSQL for hosted workspaces and versioned JSON for local development.
- AI providers: Gemini or optional OpenAI for development. The public demo defaults to AI off. Provider credentials stay on the backend.

## Architecture

`frontend/` is a single-page React application. It calls the REST API through `frontend/src/api.js`; set `VITE_API_URL` to the backend origin when it is not `http://127.0.0.1:3001`. `backend/` validates requests, handles task, planning, focus, reminder and insight routes, and stores the workspace as a versioned document. Goal plans and Brain Dump output are validated by the backend before being returned. Daily schedule proposals use deterministic server-side logic and are only persisted when confirmed.

The local JSON backend migrates legacy task-array data to its version 2 document format and creates a backup before the first migration write. Existing tasks receive defaults for new fields; no historical focus or activity records are invented.

## Prerequisites

- Node.js 24.x for both services.
- npm.
- A Gemini API key for live AI generation. The task workspace and non-AI features run without one.

## Local setup

Install each app's dependencies:

```sh
cd backend
npm ci
cd ../frontend
npm ci
```

Configure the backend environment in `backend/.env`. Start both servers in separate terminals:

```sh
cd backend
npm start
```

```sh
cd frontend
npm run dev -- --host 127.0.0.1
```

Open <http://127.0.0.1:5173>. The API listens on <http://127.0.0.1:3001> by default. The frontend calls that API origin directly, so the backend CORS allowlist must include the frontend origin.

## Local AI provider configuration

For a fresh local setup only, copy `backend/.env.example` to `backend/.env`. The backend uses Node's native `--env-file-if-exists` option when started with `npm start` or `npm run dev`. Variables supplied by the process environment take precedence over `.env`.

Gemini is the default provider:

```dotenv
AI_PROVIDER=gemini
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_API_KEY=your-key-here
```

Create a key through Google AI Studio and enter it only in the local backend environment. Do not place it in frontend variables, source files or commits. Atlas does not configure billing; check current provider quotas and eligibility in the provider console.

OpenAI remains an optional local provider and may incur charges. It is used only when explicitly selected:

```dotenv
AI_PROVIDER=openai
OPENAI_MODEL=gpt-4o-mini
OPENAI_API_KEY=your-key-here
```

Atlas does not automatically fall back between providers. See `backend/README.md` for the complete environment table, endpoint contract, storage details and AI behavior.

## Testing and production build

Run the frontend tour-positioning regression test and create the production assets:

```sh
cd frontend
npm test
VITE_API_URL=https://api.example.org npm run build
```

Run backend unit and API tests:

```sh
cd backend
npm test
```

The default suite uses Node's test runner without an AI key. PostgreSQL tests require a disposable database. They change data and clear quota counters. Never point them at production or your personal workspace. With PostgreSQL running locally, use the following commands from the backend directory.

```sh
createdb atlas_test
TEST_DATABASE_URL=postgresql://localhost/atlas_test npm test
```

Live provider tests are optional and may incur charges. Leave them off for this demo.

`npm run build` writes static frontend assets to `frontend/dist/`. The repository currently has no frontend preview script; use `npm run dev` for local interactive review and serve the build directory with an appropriate static web server when needed.

## Portfolio deployment

Use Vercel Hobby for the static site, Render Free for Express and a dedicated Supabase Free PostgreSQL project. The target is $0/month with provider subdomains, free capacity and billing disabled. No service has to import a local workspace. The example build URL above is a placeholder. Replace it with the actual HTTPS API origin before hosting.

### How anonymous workspaces work

The production client creates a random 256-bit secret in a single IndexedDB transaction. Requests carry it in the Authorization header over HTTPS. The API derives a workspace key from its hash. Each workspace has its own JSONB document. PostgreSQL transactions serialize competing changes to that document. The local JSON file is never a fallback for a failed production database connection.

Anyone with the secret or access to the same browser profile can use the workspace. Clearing site data, changing site origins or losing the browser profile loses access. There is no account recovery or cross-device sync. Use sample data. Keep scripts and the frontend origin trusted because same-origin JavaScript can access browser storage.

### Setup order

1. **Release gate.** After approval, use the clean release commit on the production branch in a private personal GitHub repository. Limit hosting integrations to Atlas. Use Supabase Free, Render Free and Vercel Hobby for personal non-commercial use. Decline trials, paid resources and upgrades. Choose a stable production hostname for Vercel. Keep preview origins out of CORS.
2. **Supabase.** Create an empty project near the Render region. Disable the Data API and enable SSL enforcement. Follow the role setup below before connecting Render. Use the [session pooler](https://supabase.com/docs/guides/database/connecting-to-postgres) for IPv4. Never upload local JSON, environment files, database dumps or backups.
3. **Render.** New > Blueprint, select the approved branch and root `render.yaml`. Confirm a single Free Node web service, root `backend`, Node 24, build `npm ci --omit=dev`, start `npm start`, health path `/api/health`, automatic deploys off. Supply only `DATABASE_URL` and `PUBLIC_ORIGIN` at the prompts. The latter is the exact planned Vercel origin including https, without a trailing slash. Keep the assigned PORT and exclude shared environment groups and provider keys. Verify GET /api/health returns 200 and an unauthenticated GET /api/workspace returns 401. For the Supabase session pooler, mount the official Supabase root certificate as a Render secret file named `prod-ca-2021.crt` and set `NODE_EXTRA_CA_CERTS=/etc/secrets/prod-ca-2021.crt`. Keep certificate verification enabled. Stop on any TLS or privilege error.
4. **Vercel.** Add New > Project, import the approved branch, set Root Directory to `frontend`, framework Vite, Node 24.x, install `npm ci`, build `npm run build`, output `dist`. Set production `VITE_API_URL` to the assigned Render HTTPS origin without /api or a trailing slash and `VITE_ENABLE_AI=false`. Rebuild after changes. If Vercel assigns a different hostname, correct PUBLIC_ORIGIN in Render and restart the API before testing. Keep a stable frontend origin for browser storage.
5. Use two separate browser profiles. Confirm a new workspace is empty, add synthetic tasks and reminders, reload and restart the API, then verify both persistence and separation. Confirm blocked origins and missing credentials fail. Verify both AI endpoints return 503 for valid requests with a test workspace credential. Check the first visit after idle and the retry button. Never use personal data for these checks.

### Supabase setup

Use a new project with no personal data. From an administrator psql session on that project, create a login that owns only the private Atlas schema. The password prompt keeps the new password out of command history. Run these once, before starting Render.

```sql
CREATE ROLE atlas_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
\password atlas_runtime
GRANT atlas_runtime TO postgres;
CREATE SCHEMA atlas AUTHORIZATION atlas_runtime;
REVOKE ALL ON SCHEMA atlas FROM PUBLIC, anon, authenticated;
REVOKE atlas_runtime FROM postgres;
```

Use the Session pooler address from Connect, port 5432, database postgres and username `atlas_runtime.<project-ref>`. Percent-encode the password in the connection URL. Use the form `postgresql://atlas_runtime.<project-ref>:<encoded-password>@<session-pooler-host>:5432/postgres` with no query parameters. Keep TLS certificate verification enabled. If needed, mount the project CA as a Render secret file and set NODE_EXTRA_CA_CERTS to its path. Never put database credentials in Vercel. The backend initializes tables at startup. Production refuses to start if it cannot verify that PUBLIC, anon and authenticated lack schema and table access. Correct grants and inherited role memberships before restarting. For local browser tests against a separate PostgreSQL API, use VITE_ISOLATED=true with the development server and point VITE_API_URL at that test server.

### Environment and limits

| Location | Setting | Purpose |
| --- | --- | --- |
| Vercel | VITE_API_URL | Public API origin. Only public values belong in Vite variables. |
| Vercel | VITE_ENABLE_AI | Set to false for the public demo. This controls the UI only. |
| Render | NODE_ENV=production, HOST=0.0.0.0 | Require isolated PostgreSQL storage and listen on the assigned port. |
| Render | PUBLIC_ORIGIN, DATABASE_URL | Allowed website and private database connection. |
| Render | DATABASE_POOL_MAX | Up to four simultaneous PostgreSQL connections per service process. |
| Render | TRUST_PROXY_HOPS | Defaults to zero. Verify the trusted proxy chain for the deployed service before setting the hop count. With zero, IP budgets may be shared across visitors behind a proxy. |
| Render | MAX_NEW_WORKSPACES_PER_IP | 20 new workspace write attempts per IP per quota window. |
| Render | MAX_WORKSPACES, MAX_DOCUMENT_BYTES | The demo allows 500 saved workspaces and 256 KiB per serialized workspace. |
| Render | AI_PROVIDER=gemini | Production accepts only Gemini. Leave both provider keys unset. |
| Render | AI_QUOTA_WORKSPACE, AI_QUOTA_IP, AI_QUOTA_GLOBAL | Blueprint budgets of 3, 8 and 30 attempts per 24 hours respectively. |
| Render | AI_QUOTA_WINDOW_MS | 86400000 milliseconds. These ceilings do not guarantee provider capacity. |

The unrestricted public demo keeps AI disabled. [Gemini API terms](https://ai.google.dev/gemini-api/terms) restrict age, use, geography and data submitted to unpaid services. Only enable AI for an eligible audience with a separate unbilled project, restricted key and verified quota. Set the key only on the API. Never configure paid fallback.

The two generation endpoints share persistent budgets. A second provider attempt after invalid output counts again. Verify the trusted proxy path before enabling public AI so visitors receive separate IP budgets. Workspace and global caps also apply. The storage limits reserve room for database overhead, indexes and quota records. They do not guarantee a fixed database size. Monitor usage and reject new writes at capacity without deleting existing data.

### Operations and rollback

- [Render Free](https://render.com/docs/free) can sleep after 15 minutes. The client explains slow starts, waits up to 90 seconds per request and offers a manual startup retry. Writes are never replayed automatically. If a response is lost, reload to check the result before resubmitting.
- [Supabase Free](https://supabase.com/pricing) has finite capacity and may pause after inactivity. Monitor database size, service usage and quota errors. Keep encrypted backups outside Git and rehearse restoration before relying on the data.
- Record both deployment IDs and the source revision before changes. Roll back both services to the last compatible isolated release. Never deploy the old shared JSON server publicly. For a failed first launch, disable public traffic and preserve the database. Restore backups to a separate database and verify them before switching connections.
- Reminders are checked while Atlas is open. Closed-app delivery is unreliable. Insights use recorded history only.
