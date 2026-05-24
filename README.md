# MikroPlan

**MikroPlan is a minimalist, local-first Kanban tool for people who want it painless and simple.**

![MikroPlan product view](./mikroplan.png)

MikroPlan is a local-first Kanban tool for people who want it painless and simple. It starts with the only columns it needs: **Do**, **Doing**, and **Done**, but you are free to go as far as you want.

Use it when a paid workspace product feels too heavy for the board you actually need: see the work, move the work, finish the work, and keep a portable backup you control.

_Use MikroPlan online for free at [plan.mikrosuite.com](https://plan.mikrosuite.com). It runs directly in the browser over HTTPS, needs no account, and stores local boards privately in browser storage for that site unless you export them._

## Why MikroPlan

- **Own the board**: work can stay in the browser, move through JSON, or move as a complete ZIP archive with assets.
- **Keep the surface small**: no workflow administration, ticket taxonomy, report theatre, or process machinery.
- **Pay for less software**: run a static local board for free or host a small Node/SQLite service when collaboration matters.
- **Collaborate only when needed**: API mode adds magic-link sign-in, SQLite, and live sync without turning the product into a platform.

## Features

- Local-first boards stored in IndexedDB
- One-screen board canvas with draggable cards and columns
- Cards with Markdown-friendly notes, comments, labels, due dates, compressed images, and checklist items
- Data export for JSON and archive export for complete ZIP backups with assets
- Optional Node API with SQLite persistence
- Optional MikroAuth magic-link authentication for server mode
- Server-Sent Events keep API-mode boards in sync across browser sessions
- Revision-checked saves prevent stale clients from overwriting newer board changes

## Moving From SaaS Boards

MikroPlan imports its own JSON data files and complete ZIP archives. It does not include a vendor-specific migration UI for Trello, Jira, Linear, or similar products.

For migrations, export from the current tool, decide what active work is worth carrying over, then map lists to columns, cards or issues to work items, labels to labels, and owners to people. Keep the old export as a historical record instead of dragging every stale card into the new board.

## Quick Start

Open [plan.mikrosuite.com](https://plan.mikrosuite.com) to use MikroPlan immediately, securely, and without an account.

### Local-Only App

```bash
curl -sSL -o mikroplan_app.zip https://releases.mikrosuite.com/mikroplan_app_latest.zip
unzip mikroplan_app.zip -d mikroplan_app
cd mikroplan_app/*
npx http-server . -a 127.0.0.1 -p 8000 -c-1
```

Open `http://127.0.0.1:8000`.

### API-Backed App

```bash
mkdir -p mikroplan/app mikroplan/api
ROOT="$PWD/mikroplan"

curl -sSL -o "$ROOT/mikroplan_app.zip" https://releases.mikrosuite.com/mikroplan_app_latest.zip
curl -sSL -o "$ROOT/mikroplan_api.zip" https://releases.mikrosuite.com/mikroplan_api_latest.zip

unzip -q "$ROOT/mikroplan_app.zip" -d "$ROOT/app"
unzip -q "$ROOT/mikroplan_api.zip" -d "$ROOT/api"

APP_DIR="$(find "$ROOT/app" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
API_DIR="$(find "$ROOT/api" -mindepth 1 -maxdepth 1 -type d | head -n 1)"

cd "$API_DIR"
node server.mjs --static-root "$APP_DIR"
```

Use the API-backed mode when you want one shared SQLite workspace, optional auth, and live updates with support for multiple users.

## Configuration

MikroPlan uses MikroConf for server configuration. The API reads `mikroplan.config.json` when present, then applies environment overrides and CLI arguments.

Copy the example config when running server mode:

```bash
cp mikroplan.config.json.example mikroplan.config.json
```

Auth is disabled by default. To enable magic links, set `auth.enabled` to `true`, add `auth.allowedEmails` or `auth.allowedDomains`, change `auth.jwtSecret` to at least 32 characters, and configure SMTP under `email`. When auth is enabled, startup validation requires an allowlist, a mail host, user, password, subject, and valid ports before the server will run.

MikroPlan stores MikroAuth magic-link and session state in the same SQLite database as the workspace, so server restarts do not invalidate active sessions. Verified sessions are also written to an HttpOnly cookie so live collaboration events do not need tokens in URLs. Storage defaults to `data/mikroplan.sqlite`; set `MIKROPLAN_DB_PATH` only when a deployment needs a different file. JSON config can be overridden with env vars such as `MIKROPLAN_APP_URL`, `MIKROPLAN_AUTH_ALLOWED_EMAILS`, `MIKROPLAN_AUTH_ALLOWED_DOMAINS`, `MIKROPLAN_AUTH_JWT_SECRET`, `MIKROPLAN_EMAIL_HOST`, `MIKROPLAN_EMAIL_USER`, `MIKROPLAN_EMAIL_PASSWORD`, `MIKROPLAN_EMAIL_PORT`, and `MIKROPLAN_EMAIL_SECURE`.

The browser app reads `/config.json` at startup for API mode, auth mode, and public auth route paths. Secrets remain in server config, environment variables, and SQLite.

## API

- `GET /config.json` returns public browser runtime config
- `GET /health` returns API health
- `GET /api/openapi.json` returns the OpenAPI document
- Board routes cover loading, saving, and revision-checked updates
- Auth routes cover MikroAuth magic-link requests, verification, session state, and logout when auth is enabled

## Release Downloads

Latest release downloads:

- `https://releases.mikrosuite.com/mikroplan_app_latest.zip` - static local-first app
- `https://releases.mikrosuite.com/mikroplan_api_latest.zip` - Node API for shared workspace mode

GitHub Releases provide versioned archives for pinned deployments.

## Technology

- **Frontend**: Vanilla HTML, CSS, and TypeScript compiled with esbuild
- **Storage**: IndexedDB for local mode and SQLite for API mode
- **Auth**: Optional MikroAuth magic links with HttpOnly session cookies
- **Realtime**: Server-Sent Events for API-mode board updates
- **Configuration**: MikroConf with JSON config and deployment overrides
- **Build**: Prebuilt app and API release archives

## License

MIT.
