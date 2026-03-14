/**
 * Bug Report Server — Cloudflare Worker
 *
 * Receives bug reports from any JoshuaGoth Software application
 * and creates GitHub Issues automatically.
 *
 * Environment variables (set via `wrangler secret put`):
 *   API_KEY          — shared secret for X-API-Key header validation
 *   GITHUB_TOKEN     — GitHub PAT with repo scope
 *   GITHUB_REPO_MAP  — JSON: {"software_name": "owner/repo", ...}
 *
 * Expected POST body (JSON):
 * {
 *   "software":    "unicent",          // required
 *   "version":     "1.0.0",            // required
 *   "title":       "Short summary",    // optional (auto-generated if missing)
 *   "description": "What happened",    // required
 *   "error":       "Traceback ...",     // optional
 *   "system": {                        // auto-collected by client
 *     "os":            "Linux 6.x",
 *     "arch":          "x86_64",
 *     "python":        "3.14.0",
 *     "hostname":      "mypc",
 *     "display":       "wayland",
 *     "desktop":       "KDE"
 *   },
 *   "logs":        "recent log lines"  // optional
 * }
 */

// ── CORS headers ──────────────────────────────────────────────
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-API-Key',
  'Access-Control-Max-Age': '86400',
};

// ── Simple per-isolate rate limiter ───────────────────────────
// Cloudflare Workers share isolates across requests, so this map
// persists for the lifetime of the isolate (typically minutes).
// Not globally accurate, but good enough to stop basic spam.
const _hits = new Map();
const RATE_LIMIT = 10;          // max reports
const RATE_WINDOW_MS = 3600000; // per hour

function isRateLimited(ip) {
  const now = Date.now();
  const entry = _hits.get(ip);
  if (!entry || now - entry.start > RATE_WINDOW_MS) {
    _hits.set(ip, { start: now, count: 1 });
    return false;
  }
  entry.count++;
  if (entry.count > RATE_LIMIT) return true;
  return false;
}

// ── GitHub Issue body formatter ───────────────────────────────
function formatIssueBody(report) {
  const lines = [];
  lines.push(`**Submitted via automated bug report** — ${report.timestamp}`);
  lines.push('');

  if (report.description) {
    lines.push('## Description');
    lines.push(report.description);
    lines.push('');
  }

  if (report.error) {
    lines.push('## Error / Traceback');
    lines.push('```');
    lines.push(report.error);
    lines.push('```');
    lines.push('');
  }

  if (report.system) {
    lines.push('## System Info');
    lines.push('| Field | Value |');
    lines.push('|-------|-------|');
    for (const [k, v] of Object.entries(report.system)) {
      lines.push(`| ${k} | ${v} |`);
    }
    lines.push('');
  }

  if (report.logs) {
    lines.push('<details><summary>Recent Logs</summary>');
    lines.push('');
    lines.push('```');
    lines.push(report.logs.substring(0, 5000));
    lines.push('```');
    lines.push('</details>');
    lines.push('');
  }

  lines.push(`---`);
  lines.push(`*Report ID: ${report.id} · Software: ${report.software} v${report.version}*`);
  return lines.join('\n');
}

// ── Main handler ──────────────────────────────────────────────
export default {
  async fetch(request, env) {
    // CORS preflight
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }

    // Only POST allowed
    if (request.method !== 'POST') {
      return jsonResponse(405, { error: 'Method not allowed' });
    }

    // ── Auth ──
    const apiKey = request.headers.get('X-API-Key') || '';
    if (!env.API_KEY || apiKey !== env.API_KEY) {
      return jsonResponse(401, { error: 'Unauthorized' });
    }

    // ── Rate limit ──
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (isRateLimited(ip)) {
      return jsonResponse(429, { error: 'Rate limited. Try again later.' });
    }

    // ── Parse body ──
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse(400, { error: 'Invalid JSON body' });
    }

    // ── Validate required fields ──
    if (!body.software || typeof body.software !== 'string') {
      return jsonResponse(400, { error: 'Missing required field: software' });
    }
    if (!body.version || typeof body.version !== 'string') {
      return jsonResponse(400, { error: 'Missing required field: version' });
    }
    if (!body.description || typeof body.description !== 'string') {
      return jsonResponse(400, { error: 'Missing required field: description' });
    }

    // ── Build report ──
    const reportId = crypto.randomUUID();
    const timestamp = new Date().toISOString();
    const report = {
      id: reportId,
      timestamp,
      ip,
      software: body.software.toLowerCase().trim(),
      version: body.version.trim(),
      title: (body.title || body.description.substring(0, 80)).trim(),
      description: body.description.trim(),
      error: (body.error || '').trim(),
      system: body.system || {},
      logs: (body.logs || '').substring(0, 10000),
    };

    // ── Create GitHub Issue ──
    let issueUrl = null;
    if (env.GITHUB_TOKEN) {
      try {
        const repoMap = JSON.parse(env.GITHUB_REPO_MAP || '{}');
        const repo = repoMap[report.software];
        if (repo) {
          const issueBody = formatIssueBody(report);
          const ghResp = await fetch(`https://api.github.com/repos/${repo}/issues`, {
            method: 'POST',
            headers: {
              'Authorization': `Bearer ${env.GITHUB_TOKEN}`,
              'Accept': 'application/vnd.github.v3+json',
              'User-Agent': 'JoshuaGoth-BugReportWorker/1.0',
            },
            body: JSON.stringify({
              title: `[Bug Report] ${report.title}`,
              body: issueBody,
              labels: ['bug', 'auto-report'],
            }),
          });
          if (ghResp.ok) {
            const ghData = await ghResp.json();
            issueUrl = ghData.html_url;
          } else {
            const errText = await ghResp.text();
            console.error(`GitHub issue creation failed (${ghResp.status}): ${errText}`);
          }
        }
      } catch (err) {
        console.error('GitHub issue creation error:', err);
      }
    }

    // ── Response ──
    return jsonResponse(200, {
      id: reportId,
      status: 'received',
      issue_url: issueUrl,
      message: 'Bug report submitted successfully. Thank you!',
    });
  },
};

function jsonResponse(status, data) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}
