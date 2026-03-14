# Bug Report Server

A Cloudflare Worker that receives bug reports from any application, saves them to R2 storage, and auto-creates GitHub Issues.

Built as a universal bug report backend for [JoshuaGoth Software](https://joshuagoth.com).

## How It Works

```
User clicks "Report Bug" in any app
        ↓
App POSTs JSON → Cloudflare Worker
        ↓
Worker validates API key + rate-limits by IP
        ↓
Stores report in R2   →   Creates GitHub Issue
        ↓                         ↓
  Archival backup         GitHub emails you
```

## Features

- **API key authentication** — rejects requests without a valid `X-API-Key` header
- **IP-based rate limiting** — 10 reports per IP per hour
- **R2 archival storage** — every report saved as `{software}/{date}/{uuid}.json`
- **GitHub Issue auto-creation** — maps software names to repos and creates labeled issues
- **Multi-software support** — one Worker handles all your projects
- **Schema validation** — rejects malformed payloads
- **CORS enabled** — works from web apps too
- **Open source safe** — no secrets in code; everything via environment variables

## Setup

### 1. Install Wrangler

```bash
npm install
```

### 2. Create R2 Bucket

```bash
npx wrangler r2 bucket create bug-reports
```

### 3. Set Secrets

```bash
# Generate a random API key
npx wrangler secret put API_KEY
# Paste a random string, e.g.: openssl rand -hex 32

# GitHub Personal Access Token (needs repo scope)
npx wrangler secret put GITHUB_TOKEN

# Map software names to GitHub repos
npx wrangler secret put GITHUB_REPO_MAP
# Paste: {"unicent":"JoshuaMGoth/unicent","centienc":"JoshuaMGoth/centienc"}
```

### 4. Deploy

```bash
npx wrangler deploy
```

Your Worker will be live at `https://bug-report-server.<your-subdomain>.workers.dev`.

### 5. Local Development

```bash
cp .dev.vars.example .dev.vars
# Edit .dev.vars with your test secrets
npx wrangler dev
```

## API

### `POST /`

Submit a bug report. Requires `X-API-Key` header.

**Headers:**
| Header | Required | Description |
|--------|----------|-------------|
| `Content-Type` | Yes | `application/json` |
| `X-API-Key` | Yes | Your API key |

**Body (JSON):**
| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `software` | string | Yes | Software name (e.g. `"unicent"`) |
| `version` | string | Yes | Software version (e.g. `"1.0.0"`) |
| `description` | string | Yes | What happened |
| `title` | string | No | Short summary (auto-generated from description if omitted) |
| `error` | string | No | Error/traceback text |
| `system` | object | No | System info (os, arch, python, hostname, etc.) |
| `logs` | string | No | Recent log output (truncated to 10KB) |

**Response:**
```json
{
  "id": "uuid",
  "status": "received",
  "issue_url": "https://github.com/owner/repo/issues/123",
  "message": "Bug report submitted successfully. Thank you!"
}
```

**Error responses:** `400`, `401`, `405`, `429` with `{"error": "..."}`.

## Client Integration

Any HTTP client can submit reports. For Python apps, see the `shared/bug_report.py` module in UniCent for a ready-to-use client that collects system info automatically.

### curl example

```bash
curl -X POST https://bug-report-server.your-subdomain.workers.dev \
  -H "Content-Type: application/json" \
  -H "X-API-Key: your-api-key" \
  -d '{
    "software": "unicent",
    "version": "1.0.0",
    "description": "Cursor gets stuck on the edge after Mac wakes from sleep",
    "error": "Traceback...",
    "system": {"os": "Linux 6.x", "arch": "x86_64"}
  }'
```

## Report Storage (R2)

Reports are stored in R2 as:

```
bug-reports/
├── unicent/
│   ├── 2026-03-13/
│   │   ├── <uuid>.json
│   │   └── <uuid>.json
│   └── 2026-03-14/
│       └── <uuid>.json
└── centienc/
    └── 2026-03-13/
        └── <uuid>.json
```

## Rate Limits

- **10 reports per IP per hour** (in-memory, resets on isolate restart)
- For stricter limits, add Cloudflare Rate Limiting rules in the dashboard

## Security

- API key required for all submissions
- Per-IP rate limiting prevents spam
- Report payload size validated (logs truncated to 10KB)
- GitHub token stored as a Cloudflare secret — never in code, never sent to clients
- Open source safe: fork this repo and deploy with your own secrets

## License

MIT
