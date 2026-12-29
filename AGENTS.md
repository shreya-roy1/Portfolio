# Workspace Agent Instructions

---

## Project Demo Media (`/demo?portfolio`)

Deployed projects can expose a `/demo?portfolio` endpoint so portfolio project cards automatically display a live photo, GIF, or muted looping video instead of the fallback cover image. Clicking the media opens `{homepage_url}/demo?portfolio` in a new tab.

### Response Contract
- **URL:** `{homepage_url}/demo?portfolio`
- **Methods:** Must support `HEAD` (or `GET` with `Range: bytes=0-0` if `HEAD` returns `405`).
- **Status & Content-Type:** HTTP `200` (or `206` for range-streamed video) with `Content-Type` starting with `image/` (`image/png`, `image/jpeg`, `image/webp`, `image/gif`) or `video/` (`video/mp4`, `video/webm`).
- **No HTML fallback:** Do **not** return `200 text/html` (e.g. an SPA `index.html` catch-all), or the card will fall back to the default cover image.
- **Asset placement:** Store the media file in `public/` (e.g. `public/demo.mp4`, `public/demo.gif`, or `public/demo.png`).

---

### Setup by Stack

#### 1. Next.js (App Router) — `app/demo/route.ts`
Place your asset at `public/demo.mp4` (or `.webm`, `.gif`, `.webp`, `.png`, `.jpg`):

```ts
import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';

const CANDIDATES = [
  { file: 'demo.mp4', type: 'video/mp4' },
  { file: 'demo.webm', type: 'video/webm' },
  { file: 'demo.gif', type: 'image/gif' },
  { file: 'demo.webp', type: 'image/webp' },
  { file: 'demo.png', type: 'image/png' },
  { file: 'demo.jpg', type: 'image/jpeg' },
];

function findDemoAsset() {
  for (const item of CANDIDATES) {
    const fullPath = path.join(process.cwd(), 'public', item.file);
    if (fs.existsSync(fullPath)) {
      return { ...item, fullPath, size: fs.statSync(fullPath).size };
    }
  }
  return null;
}

export async function HEAD() {
  const asset = findDemoAsset();
  if (!asset) return new NextResponse(null, { status: 404 });

  return new NextResponse(null, {
    status: 200,
    headers: {
      'Content-Type': asset.type,
      'Content-Length': String(asset.size),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

export async function GET(req: NextRequest) {
  const asset = findDemoAsset();
  if (!asset) return new NextResponse('Demo asset not found', { status: 404 });

  const range = req.headers.get('range');
  if (range && asset.type.startsWith('video/')) {
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10) || 0;
    const end = endStr ? Math.min(parseInt(endStr, 10), asset.size - 1) : asset.size - 1;
    const chunkSize = end - start + 1;
    const stream = fs.createReadStream(asset.fullPath, { start, end });

    return new NextResponse(stream as unknown as ReadableStream, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${end}/${asset.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(chunkSize),
        'Content-Type': asset.type,
        'Cache-Control': 'public, max-age=3600',
      },
    });
  }

  const buffer = fs.readFileSync(asset.fullPath);
  return new NextResponse(buffer, {
    status: 200,
    headers: {
      'Content-Type': asset.type,
      'Content-Length': String(asset.size),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}
```

> If the app also has a UI page at `/demo`, route `/demo` to `/api/demo` only when `?portfolio` is present using `has: [{ type: 'query', key: 'portfolio' }]` in `next.config.js`.

#### 2. Next.js (Pages Router) — `next.config.js` + `pages/api/demo.js`
1. Add a conditional rewrite in `next.config.js`:
   ```js
   async rewrites() {
     return [
       {
         source: '/demo',
         has: [{ type: 'query', key: 'portfolio' }],
         destination: '/api/demo',
       },
     ];
   }
   ```
2. Create `pages/api/demo.js` serving `public/demo.mp4` (or `.gif` / `.png`) for `HEAD` and `GET` (including `206` Range headers for video).

#### 3. Vite / Static SPA (Vercel or Netlify)
Add the `/demo?portfolio` rule **above** the SPA `index.html` catch-all:

- **Vercel (`vercel.json`):**
  ```json
  {
    "rewrites": [
      {
        "source": "/demo",
        "has": [{ "type": "query", "key": "portfolio" }],
        "destination": "/demo.mp4"
      },
      { "source": "/(.*)", "destination": "/index.html" }
    ]
  }
  ```
- **Netlify (`netlify.toml`):**
  ```toml
  [[redirects]]
    from = "/demo"
    to = "/demo.mp4"
    status = 200
    force = true
    query = { portfolio = "" }

  [[redirects]]
    from = "/*"
    to = "/index.html"
    status = 200
  ```

#### 4. Express / Node.js
```js
const path = require('path');
const fs = require('fs');

app.all('/demo', (req, res, next) => {
  if (!('portfolio' in req.query)) return next();
  const filePath = path.join(__dirname, 'public', 'demo.mp4'); // or demo.gif / demo.png
  if (!fs.existsSync(filePath)) return res.status(404).end();
  return res.sendFile(filePath);
});
```

#### 5. Go (`net/http` or `chi`)
```go
func DemoHandler(w http.ResponseWriter, r *http.Request) {
	if !r.URL.Query().Has("portfolio") {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=3600")
	http.ServeFile(w, r, "./public/demo.mp4") // supports HEAD, GET, Range, and Content-Type
}
```

### Verification
```bash
curl -I "https://<deployed-domain>/demo?portfolio"
```
Expected: `HTTP/2 200` (or `206`) with `content-type: image/...` or `content-type: video/...`.


---

## Creating a Project Brag Video (`/brag-slim`)

When generating a demo/launch video for a project in this workspace:

- **Format & Duration:** `1920×1080` (`landscape`), `30fps`, `40–45 seconds`.
- **1:1 Deployed UI Accuracy:** Inspect the actual page components and `docs/` screenshots so every page in the video is shown **separately** and matches its real layout, headings, columns, and charts (never merge separate pages into one combined mockup).
- **Consistent App Shell:** Keep the exact full navigation sidebar, top header bar, and persistent footer consistent across every UI scene.
- **Smooth, Varied Transitions:** Never use abrupt snap-cuts or muddy overlapping crossfades. Use distinct `0.65s–0.8s` transitions between scenes (depth fade-in, horizontal slide, vertical curtain slide, 2-stage 3D flip with zero double-exposure, circular iris expand, diagonal wipe, and zoom-out settle).
- **"What & How" Narrative Cards:** Include a clean bottom bar below the app window (never overlapping UI) explaining *what* the module does and *how* it works under the hood, held long enough to read.
- **Clean UI:** Do not include cheesy synthetic status tags (e.g., `"System Online"`, `"DB: Connected"`, `"LIVE // DB-PROD"`).
- **Deliverables & README:**
  - Output `brag-output/brag.mp4` (with the best settled frame baked as `brag-output/brag.jpg` at frame 0) and `brag-output/share-copy.txt`.
  - Generate a lightweight **highlight GIF** (`brag-output/brag-preview.gif`, ~300–500 KB, starting directly on the UI with no dark intro delay) and embed it in `README.md` linked to the raw `.mp4` so it auto-plays immediately on GitHub.
  - Copy `brag.mp4` to `public/demo.mp4` (or `public/demo/brag.mp4`) if wiring `/demo?portfolio` and/or the webapp's demo page (with `controlsList="nodownload"` and `disablePictureInPicture`).
  - Keep intermediate build files (`brag-output/work/`) out of git via `.gitignore`.
  - **Do not commit brag video deliverables (`brag-output/`, `public/demo.mp4`, or README/vercel demo embeds) until the user explicitly reviews and finalizes the video.**

---

## Git Commit Discipline

- **Hold iterative work before committing/pushing:** Whenever completing work that may need visual or functional iterations (such as UI redesigns, brag videos, or demo assets), leave it uncommitted until the user explicitly reviews and approves it.
- **Amend when revising the latest commit:** If the user asks to tweak or change something you implemented in the immediately preceding commit, stage the updates and use `git commit --amend` (and `git push --force-with-lease` if already pushed) instead of stacking a follow-up fix commit.

---

## GitHub Environment Variables & Workflow Secrets

Follow this convention when syncing `.env` files to GitHub:

1. **Backup all `.env` keys in `Local` Environment Variables (not Secrets):**
   - Push every key from local `.env` files to **Settings → Environments → `Local` → Environment variables** (`gh variable set <KEY> --env Local`).
2. **Workflow-used keys go in Repository Secrets (not inside an Environment job):**
   - Any variable referenced by a GitHub Actions workflow must **also** be added as a **Repository Secret** (`gh secret set <KEY>`).
   - Do **not** set `environment: Local` on workflow jobs—running a workflow under an environment creates a `Local` entry in GitHub's **Deployments** UI, whereas repository secrets keep the Deployments UI clean and still mask values in workflow logs.
3. **Update both places together:**
   - Whenever a variable used by a workflow changes, update it in **both** `Local` Environment Variables and Repository Secrets.

---

## Environment Variables & Secrets on GitHub

Never commit `.env`, `.env.local`, or raw API keys to Git. Always keep `.env*` in `.gitignore` and commit a `.env.example` with empty placeholder keys.

### Secrets vs. Variables
- **Secrets** (`secrets.*`): Encrypted values for API keys, database URLs, and tokens (masked in logs).
- **Variables** (`vars.*`): Non-sensitive configuration values such as `NODE_ENV`, public URLs, or feature flags.

### 1. Via GitHub Web UI
1. Open your repository on GitHub → **Settings** → **Secrets and variables** → **Actions**.
2. Choose the **Secrets** tab (or **Variables** tab).
3. Click **New repository secret** (or **New repository variable**), enter the `NAME` and `VALUE`, and save.
   - For environment-specific values (e.g. `production`, `staging`), add them under **Settings** → **Environments**.

### 2. Via GitHub CLI (`gh`)
- **Set a single secret or variable:**
  ```bash
  gh secret set DATABASE_URL --body "postgres://..."
  gh variable set NEXT_PUBLIC_API_BASE --body "/api"
  ```
- **Bulk-import from a local `.env` file:**
  ```bash
  gh secret set -f .env.local
  ```
- **List configured secrets / variables:**
  ```bash
  gh secret list
  gh variable list
  ```

### 3. Using Them in GitHub Actions (`.github/workflows/*.yml`)
```yaml
jobs:
  build:
    runs-on: ubuntu-latest
    env:
      DATABASE_URL: ${{ secrets.DATABASE_URL }}
      NEXT_PUBLIC_SITE_URL: ${{ vars.NEXT_PUBLIC_SITE_URL }}
    steps:
      - uses: actions/checkout@v4
      - run: npm ci && npm run build
```

---

## Design, UI/UX Polish & Micro-Interactions

Apply these standards to every frontend/UI implementation so interfaces feel intentional, cohesive, and production-grade rather than generic:

### Visual Craft & Anti-Generic Defaults
- **Alignment & Layout:** Align elements to a strict 2–3 edge grid. Prevent horizontal overflow (`no side scroll`) and mobile layout shifts/CLS (reserve media dimensions, avoid late-loading layout jumps).
- **Color & Contrast:** Stick to the project's existing palette and use **one consistent gray temperature** across all neutrals. Ensure readable text contrast on every surface, and tint colored shadows with the element's own hue.
- **Typography:** Avoid thin font weights on small text. Enable slashed zeros (`slashed-zero` / `tabular-nums`) in code and numeric UI. Use hanging punctuation on pull quotes.
- **Buttons & Controls:** Keep button labels on a single line (`whitespace-nowrap`). Explain errors in plain text (never rely on red color alone) with clear recovery/retry actions.
- **Gradients & Transitions:** Use smooth multi-stop gradients to prevent banding. When overlapping elements fade out, fade them as a single composited group. Keep animations smooth (`60fps`, GPU-composited) or omit them, and always respect `prefers-reduced-motion`.
- **Accessibility & Metadata:** Never strip `:focus-visible` outlines on Tab; support full keyboard navigation and restore focus when closing dialogs. Give every page a proper `<title>` and social preview image.

### Tactile Micro-Interactions
When building interactive controls, prefer physics-inspired, responsive feedback:
- **Toggle squash:** Stretch the knob during slide, then settle round.
- **Hold-to-confirm:** For destructive actions (e.g., delete), drain progress back if released early.
- **Magnetic button:** Subtle cursor-tracking lean on the button, with the label leaning slightly further.
- **Tab pill glide:** Animate the active pill's leading edge first, with the trailing edge catching up.
- **Skeleton handoff:** Reveal loaded content through the shimmer smoothly with no hard swap.
- **Button-to-progress:** Morph action buttons into an inline progress bar and back upon completion.
- **Origin-aware menus:** Grow popovers/menus from the trigger button's origin.
- **Search expand:** Unroll the search icon into an input field while sliding adjacent controls aside.
- **Velocity tilt:** Tilt draggable elements proportionally to drag velocity.
- **Liquid state feedback:** Use fluid fill-and-settle animations for stateful reactions (e.g., likes/favorites) and crisp click feedback.

---

## Production Readiness & Scalability Standards

Apply these engineering practices across backend, database, infrastructure, and product UX when building or hardening applications:

### 1. Performance (`Make It Fast`)
- **Caching & Edge:** Serve static/public pages via CDN/edge caching; configure browser caching with `ETag`s; use Redis for hot reads, request coalescing for identical concurrent reads, and write-behind caching for frequent writes.
- **Database & Queries:** Add targeted indexes, use connection pooling, eliminate N+1 queries, inspect slow queries with `EXPLAIN ANALYZE`, and batch database writes.
- **Network & Payloads:** Enable Brotli compression and HTTP/3; run independent API calls in parallel; cancel stale in-flight requests (`AbortController`); debounce search inputs; prevent duplicate submissions; and paginate results (preferring cursor pagination for deep sets).
- **Frontend Loading:** Use code splitting, lazy-load offscreen images, prioritize hero images, convert photos to WebP/AVIF, preload key fonts to prevent FOUT/CLS, and apply virtual scrolling to large lists.

### 2. Security (`Make It Secure`)
- **Auth & Sessions:** Support Passkeys/WebAuthn and 2FA; hash passwords with Argon2id; use stateless or centrally revocable sessions (invalidate all sessions on password change); rotate refresh tokens; enforce single-use reset links; set `HttpOnly`, `Secure`, `SameSite` cookies; and return uniform login errors to prevent account enumeration.
- **API, Input & Transport:** Validate all inputs server-side (e.g., Zod); use parameterized queries to prevent SQL injection; enforce CSRF protection, strict CORS allowlists, CSP headers, and HTTPS everywhere; block SSRF on user-supplied URLs; place WAF, DDoS protection, bot detection, and admin access gateways in front of sensitive routes.
- **Data, Files & Secrets:** Never expose API keys to the client; store secrets in a secrets manager, encrypt sensitive fields at rest, rotate encryption keys, enforce Row-Level Security (RLS) and least-privilege service permissions, redact credentials/tokens from logs, and maintain tamper-proof audit logs.
- **Uploads & Supply Chain:** Validate upload MIME types/sizes, scan uploads for malware, serve private files via expiring signed URLs, verify webhook signatures + timestamps/event IDs to prevent replay attacks, run SAST/DAST/secret scanning in CI, maintain an SBOM with automated dependency updates, sign container images, and use mTLS between internal services.

### 3. Scalability (`Make It Scalable`)
- **Traffic & Architecture:** Use load balancing, auto-scaling, an API gateway, BFFs (Backend for Frontend) tailored to web/mobile payloads, rate limiting, and explicit API versioning.
- **Data Layer:** Separate reads and writes (read replicas / CQRS), partition large tables, shard databases when single-node limits are reached, and offload binary/media files to object storage.
- **Async & Concurrency:** Offload heavy work to background queues with bounded worker concurrency and backpressure; use distributed locks to prevent duplicate job execution, a transactional outbox for reliable event publishing, and WebSocket/pub-sub broadcasting across server instances.

### 4. Reliability & Operations (`Make It Reliable`)
- **Resilience:** Configure API timeouts, retries with exponential backoff, circuit breakers, idempotency keys (especially for payments/mutations), cache stampede protection, bulkhead isolation, dead letter queues, priority queues, React error boundaries, and graceful degradation.
- **Deployments & Migrations:** Validate in staging first; use zero-downtime / blue-green deployments with automated rollbacks, feature flags, and versioned expand-contract database migrations.
- **Observability & Recovery:** Emit structured JSON logs with request ID tracing; configure error tracking, uptime alerts, queue lag monitoring, synthetic checks, and health checks; run API contract tests, load tests, and chaos tests; automate daily backups, data archival, materialized views, and payment/order reconciliation; and define SLOs/error budgets, RTO/RPO targets, service discovery, and regular disaster drills.

### 5. Premium UX (`Make It Premium` & `Make It Look Good`)
- **Core States & Controls:** Provide dark mode, shared design tokens, optimistic UI, toast notifications, helpful empty states, clear inline form validation, tooltips on icon buttons, and explanations for why disabled buttons are locked.
- **User Safety & Workflows:** Warn on unsaved changes, provide undo actions, autosave drafts, expose version history, break long forms into multi-step flows, use progressive disclosure for advanced options, guide new users with onboarding, and support bulk select/actions.
- **Navigation & Personalization:** Include breadcrumbs, preserve scroll position on back navigation, make filter states deep-linkable, offer `Ctrl+K` command palettes and faceted search, support saved table views and customizable dashboards, provide a notification inbox with granular preferences, localize dates/currencies/languages, support offline mode, and show live cursors/presence in collaborative views.
