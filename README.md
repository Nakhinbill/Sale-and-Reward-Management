# Sale-and-Reward-Management — Thai sales lucky draw

Mobile-first Thai web app. Employees record their sales and earn lottery tickets. An organizer spins a
shared live wheel for three prizes. The stack is React/TypeScript (Vite), FastAPI, and Supabase Auth +
Postgres.

**Contract:** [db/001_lucky_draw_fresh.sql](db/001_lucky_draw_fresh.sql) (kept byte-for-byte as supplied).
Every write goes through its four functions (`new_campaign`, `set_member`, `record_sale`, `spin`), plus
`reset_draws` from the add-on [db/002_reset_draws.sql](db/002_reset_draws.sql) and `set_excluded` from
[db/003_draw_exclusions.sql](db/003_draw_exclusions.sql) (which also replaces `spin` so excluded people
are not in the pool) and `join_current` from [db/004_self_join.sql](db/004_self_join.sql) (employees put
themselves into the one running campaign, the most recently created one).
[db/005_rls_and_optional_team.sql](db/005_rls_and_optional_team.sql) turns on row level security for every
table with a read-only policy for the backend role (Supabase may enable RLS on new tables by itself, which
would otherwise hide every row from the API) and makes the team optional.
[db/006_flexible_rules.sql](db/006_flexible_rules.sql) adds `set_rules` (organizer-editable ticket price and prize
list with optional goals), stops spins from closing sales, and leaves people taken out of the wheel out of the
team total. [db/007_admin_sales.sql](db/007_admin_sales.sql) adds `admin_set_sale` (organizers add, change or
delete anyone's receipts; every change is logged in `lucky_draw.sale_changes`). Ticket counts, ranks, goal status,
winners and prize values all come from the database.

| Rule (from the SQL) | |
|---|---|
| Tickets | 0 below the first-ticket amount; otherwise 1 + ⌊(total − first) / step⌋. Defaults: first ฿25,000, step ฿18,000 (organizer-editable) |
| Prizes | An organizer-editable list, drawn top to bottom. Each prize has a name, an amount and an optional goal: it can only be drawn when the team total is **more than** the goal. Default: ฿500, ฿300, bonus ฿500 over ฿400,000 |
| Team total | All sales, except those of people taken out of the wheel |
| Draw | Weighted by tickets, inside `lucky_draw.spin`. A prior winner can't win again. Sales stay open: a new sale counts from the next spin. A saved draw keeps the prize name and amount it was drawn with |

```
db/        contract SQL (+ db/local/ stub used ONLY for the isolated local database)
backend/   FastAPI app (app/), pytest suite (tests/)
frontend/  React app (src/), Playwright walkthrough (e2e/)
dev/       local-only tooling: isolated Postgres cluster, MOCK Supabase Auth, fictional accounts
docs/screenshots/  screenshots from the browser walkthrough
```

## Environment variables

**Backend** (server only; `backend/.env`, see [backend/.env.example](backend/.env.example)):

| Name | Value |
|---|---|
| `DATABASE_URL` | `postgresql://lucky_draw_api.<project-ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require`. This is the dedicated login, connected through the Supabase **Session pooler**. URL-encode the password. |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co`. Tokens are verified against `<SUPABASE_URL>/auth/v1/.well-known/jwks.json` (ES256/RS256). |
| `SUPABASE_JWT_SECRET` | Optional. Set it only if the project still uses the legacy HS256 shared secret. |
| `SUPABASE_SECRET_KEY` | Optional, **secret**. A secret API key (`sb_secret_…`, Project Settings → API Keys) or the legacy `service_role` key. It lets organizers create employee accounts in the app (**จัดการ › + เพิ่มพนักงาน**). Without it, that button answers "not set up" and everything else works. Never put it in the frontend. |
| `CORS_ORIGINS` | Comma-separated browser origins, for example `https://lucky-draw-web.onrender.com`. Leave empty for local dev. |
| `DB_POOL_MAX` | Optional, default `10`. |

**Frontend** (public; compiled into the bundle; `frontend/.env`, see [frontend/.env.example](frontend/.env.example)):

| Name | Value |
|---|---|
| `VITE_SUPABASE_URL` | `https://<project-ref>.supabase.co` |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…`. **Never** the secret or service_role key. |
| `VITE_API_BASE_URL` | Public API URL, for example `https://lucky-draw-api.onrender.com`. Leave empty locally (Vite forwards `/api` to `127.0.0.1:8000`). |

The browser receives only these three values plus its own Auth session. It never sends an actor ID: the
API reads the user's UUID from the verified token (`sub`).

## Supabase setup and account bootstrap (once per project)

Use a separate **test** project first. Don't run this against a project that has the old prototype
migrations. The script aborts if a `lucky_draw` schema already exists.

1. **SQL Editor** (as project owner): paste and run `db/001_lucky_draw_fresh.sql` once, then
   `db/002_reset_draws.sql`, then `db/003_draw_exclusions.sql`, then `db/004_self_join.sql`, then
   `db/005_rls_and_optional_team.sql`, then `db/006_flexible_rules.sql`, then `db/007_admin_sales.sql`. On an
   existing project run whichever of 002–007 you haven't run yet (006 and 007 are safe to re-run; 006 keeps saved
   draws and reopens sales). The API refuses to start without 003 or 006, or when RLS hides a table from it
   (run 005). Without 007 it starts, but editing sales answers "feature unavailable".
   004 creates the campaign (named ลุ้นโชคยอดขาย) if there is none; rename it with
   `update lucky_draw.campaigns set name='…';`. The app has no screen for creating campaigns.
2. **Authentication → Users → Add user**: create the organizer with email + password and tick *Auto
   Confirm User*. Copy the **UID**. Employees create their own account from the sign-in screen
   (**สร้างบัญชีใหม่**) with their name (no team needed), and join the campaign automatically on first
   sign-in.
   Self sign-up needs *Allow new users to sign up* to be on (Authentication → Sign In / Providers). If
   *Confirm email* is on, new users get a confirmation link first: set **Site URL** to the deployed
   frontend URL and add `<frontend-url>/**` under **Redirect URLs** (Authentication → URL Configuration),
   otherwise the link leads to `http://localhost:3000`.
3. **SQL Editor**: run the bootstrap from the end of the contract with real values:
   ```sql
   insert into lucky_draw.organizers(user_id) values ('<organizer-auth-uuid>');
   create role lucky_draw_api login inherit password '<new-strong-unique-password>';
   grant lucky_draw_backend to lucky_draw_api;
   ```
   Use `lucky_draw_api` only in the FastAPI `DATABASE_URL`. The API refuses to start if its login is a
   superuser, bypasses RLS, isn't in `lucky_draw_backend`, or doesn't default to READ COMMITTED.
4. Organizers can create accounts themselves under **จัดการ › รายชื่อพนักงานและทีม › + เพิ่มพนักงาน**. They
   enter an email, a password, a name, an optional team and an optional opening sale. This needs `SUPABASE_SECRET_KEY` on the API.
   The account is confirmed at once (no email is sent) and is added to the campaign. Anyone can change their own
   password from the **☰** menu (**เปลี่ยนรหัสผ่าน**).
   Employees can also join by themselves (`POST /api/join`). Accounts without a name in their sign-up data
   (e.g. created in the dashboard) are asked for it once after signing in.

## Local run

Prerequisites: Python 3.13 with [uv](https://docs.astral.sh/uv/), Node 20+, and PostgreSQL 15+ binaries
(found automatically under `C:\Program Files\PostgreSQL\<v>\bin`, or set `PG_BIN`).

### A. Fully local: isolated database + MOCK Auth (no Supabase project needed)

```powershell
cd backend; uv sync
uv run python ../dev/localstack.py init            # new cluster in .local/ (port 54329) + contract + bootstrap
uv run python ../dev/localstack.py seed-rehearsal  # optional: open fictional campaign, 3 eligible, undrawn
# three terminals:
uv run python ../dev/mock_auth.py --port 54321                                    # MOCK Supabase Auth
$env:LUCKY_DRAW_ENV_FILE="../.local/backend.env"; uv run uvicorn app.main:build --factory --port 8000
cd ../frontend; npm ci; npm run dev:localmock                                     # http://127.0.0.1:5173
```

Fictional accounts are in [dev/fictional_users.json](dev/fictional_users.json) (all use password
`rehearsal-only-2026`). Organizer: `organizer@lucky.test`. Employees: `nattawut@`, `kamonchanok@`,
`thanapon@`, `piyanuch@`, `somsak@lucky.test`. Non-member: `outsider@lucky.test`.
`localstack.py stop` / `start` stops and restarts the cluster.
To try **+ เพิ่มพนักงาน** locally, add `SUPABASE_SECRET_KEY=sb_secret_local_mock_not_a_real_key` to
`.local/backend.env` (new `init` runs write it for you). The local DB also needs `db/006` and `db/007`.
The mock Auth server is a test double: the sign-in screen shows a **MOCK AUTH (local)** badge. Never deploy it.
Accounts created with **สร้างบัญชีใหม่** against the mock are auto-confirmed but kept in memory only (lost
on restart). They aren't in the local `auth.users`, so they can't join a campaign.

### B. Against a real (test) Supabase project

Fill `backend/.env` and `frontend/.env` from the examples, then:

```powershell
cd backend; uv run uvicorn app.main:build --factory --port 8000
cd frontend; npm run dev
```

### Tests

```powershell
cd backend;  uv run pytest            # creates and removes its OWN throwaway Postgres cluster
cd frontend; npm test                 # money + wheel geometry unit tests
cd frontend; $env:WEB_URL="http://127.0.0.1:5173"; npm run e2e   # needs stack A running and Microsoft Edge
```

## Deploy on Vercel

Two Vercel projects, both connected to this repository (pushes to `main` deploy to production):

- **`sale-and-reward-management-api`** (FastAPI):
  - root directory `backend`, framework FastAPI, function region `sin1` (same region as Supabase)
  - entry point [backend/app/vercel_app.py](backend/app/vercel_app.py), set in `[tool.vercel]` in `backend/pyproject.toml`; Python 3.13 from `backend/.python-version`
  - env `DATABASE_URL` (Sensitive), `SUPABASE_URL`, `SUPABASE_JWT_SECRET` (usually unset), `CORS_ORIGINS` = the web URL, `DB_POOL_MAX=3`
  - Vercel runs many short-lived instances, so use the Supabase **transaction pooler** (port `6543`) in `DATABASE_URL`
    and keep `DB_POOL_MAX` small. Prepared statements are already disabled, so the transaction pooler works.
- **`sale-and-reward-management`** (Vite):
  - root directory `frontend`, build `npm run build`, output `dist`
  - [frontend/vercel.json](frontend/vercel.json) rewrites every path to `/index.html` and sends `X-Frame-Options: DENY`
  - env `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_BASE_URL` = the API URL

Vite reads these at **build** time, so redeploy the site after changing them. In Supabase, add the web URL
under Authentication → URL Configuration (Site URL and `<web-url>/**` in Redirect URLs).

## Deploy on Render (previous host)

[render.yaml](render.yaml) is a Blueprint with two services:

- **API (Web Service, Python)**:
  - root `backend`
  - build `pip install -r requirements.txt`
  - start `uvicorn app.main:build --factory --host 0.0.0.0 --port $PORT --proxy-headers`
  - health check `/api/health`
  - env `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_JWT_SECRET` (usually empty), `CORS_ORIGINS` = the static site URL, `PYTHON_VERSION=3.13.7`
  - Use the Supabase **Session pooler** host (IPv4) in `DATABASE_URL`. The transaction pooler (6543) also works, because prepared statements are disabled.
- **Web (Static Site)**:
  - root `frontend`
  - build `npm ci && npm run build`
  - publish `dist`
  - rewrite `/*` → `/index.html`
  - env `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_API_BASE_URL` = the API URL

Vite reads these at **build** time, so redeploy the site after changing them. In Supabase, add the static
site URL under Authentication → URL Configuration.

## How it behaves

- **Sales**:
  - A save gets a submission UUID that is stored (per account + campaign) *before* sending. Ambiguous failures, retries and reloads reuse it. A deliberate new sale gets a new UUID.
  - The receipt comes from the save. Totals are read separately and retried if that read fails, without re-sending the sale.
  - Celebration appears only when the server's ticket count goes up.
- **Live wheel**:
  - The signed-in app shell polls `GET /api/campaigns/{id}/live` about every 2 s while the page is visible, and immediately on focus, visibility and reconnect.
  - Every open page renders the saved draw (`id`, ordered `pool`, tickets, `winner_id`, `started_at`, `reveal_at`). Sectors are proportional to tickets in pool order.
  - The landing angle is derived from the draw ID, so it always lands inside the winner's sector, and the animation is computed from the database clock. Late arrivals join mid-spin or see the saved winner.
  - Dismissals are stored per account + campaign + draw ID. The organizer's button response and the poll merge by draw ID, so a draw is never shown twice.
- **Spin button**: sends the prize number shown on screen (also on retry). It does not close sales. It is disabled until the previous reveal ends, and stays disabled with a Thai explanation when nobody qualifies, when everyone eligible has won, when the next prize's goal isn't passed yet (it unlocks as soon as sales pass it), or when all prizes are drawn.
- **Prize and ticket settings** (organizer, จัดการ › ตั้งค่ารางวัลและตั๋ว): first-ticket amount, amount per extra ticket, and the prize list (name, amount, optional team-total goal; add, remove, reorder; **+ เพิ่มเป้าถัดไป** adds a bonus at the next goal step, e.g. ฿200,000 → ฿400,000 → ฿600,000). Editable at any time, applies from the next spin. Prizes already drawn are read-only and keep their saved amount. API: `PUT /api/campaigns/{id}/rules` with `{"first_ticket_at": "25000", "ticket_step": "18000", "prizes": [{"name": "…", "baht": 500, "goal": "200000" | null}]}`.
- **Reset goal** (organizer, จัดการ › เป้ายอดรวมทีม › รีเซ็ตเป้า, with a confirmation): the team total used for prize goals restarts from ฿0 and only counts sales recorded afterwards, so goal prizes not drawn yet must be reached again. Personal totals, tickets and receipts don't change. **ยกเลิกการรีเซ็ต** counts every sale again. API: `POST /api/campaigns/{id}/goal/reset` with `{"restart": true|false}`.
- **Reset draws** (organizer, จัดการ › จับรางวัล › รีเซ็ตการจับรางวัล, with a confirmation): deletes every saved draw of the campaign. Everyone with tickets is eligible again and the next spin is prize 1. Refused while a wheel is still revealing; repeating it is harmless. API: `POST /api/campaigns/{id}/draws/reset`.
- **Who joins the wheel** (organizer, **✕** in the eligible list or **นำออก / นำกลับ** in the roster): takes a person (e.g. a test account) out of the wheel and out of the team total used for goals, or puts them back. They are also left off the leaderboard (the others are ranked among themselves, with no gap); their own sales page still shows their total and tickets with a note. Their sales and receipts stay, and putting them back brings them back onto the leaderboard. It works at any time and applies to the next spins only (a saved draw keeps its pool). Exclusions are kept across a draw reset. API: `PUT /api/campaigns/{id}/excluded/{user_id}` with `{"excluded": true|false}`.
- **Sale history** (organizer, จัดการ › รายชื่อพนักงานและทีม, tap a person's total): lists that person's receipts, newest first. The organizer can change an amount, delete a receipt (with a confirmation) or add one for them. Totals, tickets and the team total follow at once; saved draws keep their pool. A changed receipt keeps its original time and is tagged แก้ไขโดยผู้จัด. Every change (old amount, new amount, organizer, time) is logged in `lucky_draw.sale_changes`. Each call is keyed by the receipt's request ID, so a retry after a lost reply never adds a sale twice. Employees still can't edit their own receipts. API: `GET /api/campaigns/{id}/members/{user_id}/sales`, `PUT …/sales/{request_id}` with `{"amount": "43000"}` (adds the receipt if that request ID is new), `DELETE …/sales/{request_id}`.
