# Patchwork — GitHub PR Review

Patchwork reviews GitHub pull requests with three specialized AI agents and presents their validated findings in one workspace. It is a backend-led TypeScript monorepo: the browser handles presentation, while the backend owns authentication, GitHub access, review orchestration, persistence, and authorization.

## Product capabilities

- GitHub sign-in and explicit linking of a personal GitHub App installation to the signed-in Patchwork user.
- Installation-scoped repository and pull request browsing, including bounded changed-file retrieval and unified-diff parsing.
- Three independent review agents and a deterministic unified review:
  - **Code Analyzer** — maintainability, readability, and code-quality concerns.
  - **Bug Detection** — evidence-grounded logic errors, runtime issues, and regressions.
  - **Security Analysis** — evidence-grounded vulnerabilities and unsafe code patterns.
- Validated findings tied to changed lines, with partial/failure status when the diff or an agent is incomplete.
- Authenticated live progress updates through Socket.IO.
- Review history snapshots, with owner-bound capabilities for reading and deletion.
- GitHub webhooks with signature verification, delivery-ID idempotency, retryable failure recovery, leases, and retention.
- Request limits and per-user/process review concurrency limits.

Findings are proposals. Patchwork does not publish review comments, execute pull-request code, or apply code changes. Organization and bot installations are denied by the current ownership model.

## Architecture and stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS, Socket.IO client.
- **Backend:** Node.js 20+, Express 5, TypeScript, Socket.IO, Zod.
- **Persistence:** MongoDB through Mongoose.
- **GitHub:** GitHub App authentication and Octokit.
- **AI:** configurable Gemini or OpenAI-compatible provider; bounded Gemini-to-Groq fallback on temporary Gemini availability errors.
- **Package management:** npm workspaces.

The backend validates authentication, installation ownership, repository/pull-request access, payload schemas, changed-line references, webhook signatures, and review capabilities. Agents receive bounded normalized pull-request diffs and cannot call GitHub or mutate application state directly.

```text
apps/
  backend/       Express API, GitHub App, auth, AI agents, MongoDB, webhooks, Socket.IO
  frontend/      React public landing page and authenticated workspace
packages/
  shared/        Cross-workspace review-progress contracts
docs/
  ARCHITECTURE.md
  ROADMAP.md
  DEVELOPMENT_RULES.md
  CODING_CONVENTIONS.md
```

## Local development

Requirements: Node.js 20 or newer, npm, and a reachable MongoDB instance.

```powershell
npm ci
Copy-Item apps/backend/.env.example apps/backend/.env
```

Set the required local GitHub App, MongoDB, CSRF, and AI-provider configuration in `apps/backend/.env`. Do not commit that file. The frontend Vite server proxies `/api` and Socket.IO to the local backend by default.

Run in separate terminals from the repository root:

```powershell
npm run dev:backend
npm run dev:frontend
```

The frontend is served at `http://localhost:5173`; the backend defaults to port `3000`. Backend health is available at `/api/v1/health`.

## Environment variables

The backend validates configuration at startup. Descriptions below identify purpose, not secret values. Keep credentials in backend-only secret configuration; never put them in `VITE_*` variables.

### Backend runtime, database, and browser security

| Variable | Purpose |
|---|---|
| `NODE_ENV` | Runtime mode; use `production` on Render. |
| `PORT` | HTTP port; Render supplies this at runtime. |
| `TRUST_PROXY_HOPS` | Number of explicitly trusted reverse-proxy hops for Express client IP/protocol handling. Default `0`; set to `1` for Render's documented proxy setup and verify if the hosting topology changes. |
| `MONGODB_URI` | MongoDB connection URI. Use a production database and an application-scoped database user. |
| `MONGODB_SERVER_SELECTION_TIMEOUT_MS` | MongoDB server selection timeout. |
| `MONGODB_DNS_SERVERS` | Optional comma-separated DNS server IPs for MongoDB SRV/TXT lookups. |
| `CORS_ORIGINS` | Comma-separated exact browser origins allowed to call the API. Production requires HTTPS origins and disallows `*`. |
| `FRONTEND_URL` | Canonical frontend origin used for authentication and installation callback redirects. |
| `AUTH_SESSION_TTL_SECONDS` | Absolute Patchwork session lifetime. |
| `AUTH_OAUTH_STATE_TTL_SECONDS` | Expiration for one-time OAuth and installation-link state. |
| `AUTH_CSRF_SECRET` | Backend-only secret used to bind CSRF tokens to sessions; required in production. |

### Abuse protection and logging

| Variable | Purpose |
|---|---|
| `RATE_LIMIT_WINDOW_MS` | Fixed-window duration for API request limits. |
| `RATE_LIMIT_AUTH_REQUESTS` | Authentication request budget per window. |
| `RATE_LIMIT_GITHUB_REQUESTS` | GitHub and installation request budget per window. |
| `RATE_LIMIT_REVIEW_REQUESTS` | AI/review request budget per window. |
| `RATE_LIMIT_OTHER_REQUESTS` | Other API request budget per window. |
| `RATE_LIMIT_MAX_BUCKETS` | Maximum in-memory request-limit buckets. |
| `REVIEW_MAX_CONCURRENT_PER_USER` | Concurrent review limit per authenticated Patchwork user. |
| `REVIEW_MAX_CONCURRENT_GLOBAL` | Concurrent review limit for this backend process. |
| `REVIEW_EXECUTION_TIMEOUT_MS` | Maximum review request execution time. |
| `LOG_LEVEL` | Pino log level. |

### GitHub App and webhook

| Variable | Purpose |
|---|---|
| `GITHUB_APP_ID` | GitHub App identifier; required in production. |
| `GITHUB_APP_PRIVATE_KEY` | GitHub App private key; backend secret, required in production. Use an unencrypted RSA PEM (PKCS#1 or PKCS#8, at least 2048 bits); newlines may be encoded as `\\n`. |
| `GITHUB_WEBHOOK_SECRET` | Secret configured for GitHub webhook signatures; required in production. |
| `GITHUB_WEBHOOK_DELIVERY_RETENTION_DAYS` | TTL retention for terminal webhook delivery records. |
| `GITHUB_WEBHOOK_PROCESSING_LEASE_SECONDS` | Claim lease duration for webhook processing. |
| `GITHUB_APP_SLUG` | GitHub App slug used to start installation. |
| `GITHUB_APP_SETUP_URL` | Exact backend installation callback URL configured as the GitHub App Setup URL. |
| `GITHUB_APP_CLIENT_ID` | GitHub App OAuth client ID; required in production. |
| `GITHUB_APP_CLIENT_SECRET` | GitHub App OAuth client secret; backend secret, required in production. |
| `GITHUB_APP_CALLBACK_URL` | Exact backend user-authorization callback URL configured in GitHub App settings; HTTPS required in production. |
| `GITHUB_API_BASE_URL` | GitHub API base URL; use the GitHub Enterprise API endpoint only when applicable. |
| `GITHUB_PR_FILES_MAX_PER_REQUEST` | Maximum changed files fetched in one review request. |
| `GITHUB_PR_FILE_PATCH_MAX_BYTES` | Maximum size of one patch. |
| `GITHUB_PR_TOTAL_PATCH_MAX_BYTES` | Aggregate patch-size limit. |
| `GITHUB_PR_FILES_RESPONSE_MAX_BYTES` | Maximum serialized changed-file response size. |

### AI provider and review bounds

| Variable | Purpose |
|---|---|
| `AI_PROVIDER` | Provider selection: `gemini` or `openai-compatible`. |
| `GEMINI_API_KEY` | Gemini credential; required when Gemini is selected. |
| `GROQ_API_KEY` | Optional Groq credential used for bounded Gemini availability fallback. |
| `GROQ_BASE_URL` | Groq API endpoint; validation restricts it to the official HTTPS endpoint. |
| `GROQ_MODEL` | Groq fallback model. |
| `AI_API_KEY` | Credential for the OpenAI-compatible provider. |
| `AI_BASE_URL` | OpenAI-compatible API base URL. |
| `AI_MODEL` | Explicit model override; otherwise selected provider defaults apply. |
| `AI_TIMEOUT_MS` | Per-provider request timeout. |
| `AI_MAX_RETRIES` | Bounded retries for classified transient provider failures. |
| `AI_ANALYSIS_MAX_INPUT_BYTES` | Maximum normalized review input sent to an agent. |
| `AI_MAX_OUTPUT_TOKENS` | Provider output token limit. |
| `AI_MAX_RESPONSE_BYTES` | Maximum accepted provider response size. |

### Frontend build-time configuration

| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` | API base URL including `/api/v1`; use an absolute HTTPS backend URL for a separately hosted Render Static Site. It is embedded in browser assets and must not contain secrets. |

Defaults and validation bounds are maintained in `apps/backend/src/config/env.ts` and the `.env.example` files.

## GitHub App setup

Create a GitHub App and configure:

1. **User authorization callback URL:** `https://<backend-host>/api/v1/auth/github/callback`.
2. **Setup URL:** `https://<backend-host>/api/v1/github/installations/callback`.
3. **Webhook URL:** `https://<backend-host>/api/v1/github/webhooks`; set a strong webhook secret.
4. Subscribe to `installation` and `installation_repositories` events.
5. Grant only the repository metadata and pull-request read permissions needed to list repositories, pull requests, and changed files. Review the current API use before adding any permission.
6. Set the corresponding backend environment variables. The callback URLs must match the configured values exactly.

For the Render backend, set `TRUST_PROXY_HOPS=1` so Express rate limits use the client address forwarded by Render's proxy. Keep the default `0` for direct/local connections. Only trust the hop count matching the actual hosting proxy chain; do not trust arbitrary forwarded headers.

Only explicitly linked personal installations are authorized by the current product. Webhooks can update installation metadata and selected repository IDs but never create Patchwork ownership links.

## API capability map

All routes below are under `/api/v1` unless noted. Authenticated GitHub, review, and history routes enforce Patchwork-user and installation ownership.

- **Health:** `GET /health` reports API and MongoDB connectivity.
- **Authentication:** `/auth/github`, `/auth/github/callback`, `/auth/me`, and `/auth/logout` implement GitHub sign-in, session lookup, and logout/CSRF protection.
- **GitHub installation:** `GET /github/status`, `GET /github/installations`, `GET /github/installations/:installationId`, `POST /github/installations/connect`, and the installation callback.
- **Webhooks:** `POST /github/webhooks` verifies signatures against the raw request body. Delivery state is claimed atomically by GitHub delivery ID. Transient failure is retryable; processing uses an expiring lease; terminal records use the configured TTL.
- **Repositories:** `GET /github/installations/:installationId/repositories` supports bounded pagination, search, and visibility filtering. Filtering may scan upstream GitHub pages sequentially, up to the configured scan bound, and is not cached.
- **Pull requests:** installation/repository-scoped list and detail routes expose pull-request metadata. `/pulls/:pullNumber/files` returns bounded changed-file patches; `/pulls/:pullNumber/diff` returns parsed lines and valid comment-side mappings. Incomplete/truncated inputs are explicitly reported.
- **Individual agents:** `POST /reviews/installations/:installationId/repositories/:owner/:repo/pulls/:pullNumber/agents/code-analyzer`, with the agent name `bug-detection` or `security-analysis` for the other specialists.
- **Unified review/progress:** the same review path ending in `/review` runs the three agents sequentially. A prepare/subscription flow returns a short-lived, user-bound progress capability before the review is started; REST remains the final result source.
- **History:** `POST /reviews/history/summaries` accepts bounded `{ reviewId, capability }` batches; `GET /reviews/history/:reviewId` and `DELETE /reviews/history/:reviewId` require both the authenticated owner and the record capability.

Changed-file retrieval is bounded by the `GITHUB_PR_*` environment limits. Repository and PR filters are applied in the backend because the upstream installation APIs do not support every UI filter. The provider adapter bounds input, output, retries, and timeouts. Gemini is the default provider; temporary Gemini availability errors may fall back to the configured Groq API. OpenAI-compatible mode is opt-in.

## Tests and production builds

From the repository root:

```powershell
npm test
npm run typecheck
npm run lint
npm run build
```

Backend and frontend can also be checked separately with `npm test --workspace=@ai-pr-reviewer/backend`, `npm test --workspace=@ai-pr-reviewer/frontend`, and corresponding `typecheck`/`build` workspace commands. There is a disposable-database webhook integration suite:

```powershell
$env:WEBHOOK_MONGODB_TEST_URI = '<loopback MongoDB connection URI>'
npm run test:mongodb --workspace=@ai-pr-reviewer/backend
```

That suite creates and drops only its randomly named integration-test database and refuses non-loopback hosts. Do not point it at a development or production database. The repository currently has no configured lint tool/scripts; `npm run lint` is not a substitute for a lint run until that tooling is added.

## Render deployment

No `render.yaml` is currently provided. Deploy a separate Render **Web Service** for the API and **Static Site** for the frontend. Use an external production MongoDB service (for example, MongoDB Atlas); Render local filesystems are not the database.

### API Web Service

- **Root directory:** repository root.
- **Runtime:** Node.
- **Build command:** `npm ci && npm run build --workspace=@ai-pr-reviewer/backend`.
- **Start command:** `npm run start --workspace=@ai-pr-reviewer/backend`.
- **Health check path:** `/api/v1/health`.
- **Instance count:** one instance; disable autoscaling until request limits, concurrency control, and Socket.IO progress state use shared infrastructure.
- **Environment:** set `NODE_ENV`, Render `PORT`, `MONGODB_URI`, `FRONTEND_URL`, exact `CORS_ORIGINS`, all required GitHub App values, `AUTH_CSRF_SECRET`, and the selected AI-provider key. Add optional limits/model settings only when required.

The health endpoint reports degraded/503 while MongoDB is disconnected. Render must route WebSocket upgrades to this same API service for Socket.IO progress.

### Frontend Static Site

- **Root directory:** repository root.
- **Build command:** `npm ci && npm run build --workspace=@ai-pr-reviewer/frontend`.
- **Publish directory:** `apps/frontend/dist`.
- **Environment:** set `VITE_API_BASE_URL` to `https://<backend-host>/api/v1` before the static build.
- **Rewrite:** route client-side paths such as `/app` to `/index.html` with status 200.

After creating both services, put the exact Static Site origin in backend `FRONTEND_URL` and `CORS_ORIGINS`. Configure the GitHub App callback, setup, and webhook URLs using the final API hostname, then verify sign-in, installation linking, repository access, and webhook delivery. Do not expose backend secrets as frontend build variables.

### Production operations and limits

- Use a production MongoDB database with TLS, a dedicated least-privilege database user, network access restricted to the deployment, automated backups, and a tested restore procedure. Ensure application-required indexes exist before accepting traffic. Current startup explicitly creates webhook delivery indexes; other models declare their indexes in Mongoose schemas, so verify their production index creation and migration plan before launch.
- Render environment variables are secrets/configuration; do not copy a local `.env` file into the repository or service image. Rotate any credential that was ever committed or disclosed.
- Rate-limit buckets, review concurrency slots, prepared review state, and Socket.IO progress are process-local and reset on restart. Keep one API instance. Multi-instance deployment requires shared rate limiting, distributed concurrency/leases, and cross-instance progress delivery.
- Reviews run during HTTP requests; there is no durable background queue. Long reviews depend on the API instance remaining available until the request completes. Configure provider timeouts and operational limits conservatively.
- Configure Render alerting/log drains and MongoDB monitoring/backups. The health endpoint is a basic database-aware check, not full observability.

## Current product limits

- No GitHub review/comment publishing, code execution, or automatic fixes.
- No organization or bot installation authorization.
- No durable background job queue; no multi-instance coordination for in-memory controls/progress.
- No automatic migration framework or deployment rollback pipeline is included.
- AI finding grounding validates schemas, changed-line locations, and evidence correspondence; it does not prove that a proposed issue is semantically correct.
- Free-tier AI provider quotas, privacy terms, and model availability are provider-account concerns; configure appropriate consent, cost controls, and provider terms before public launch.

## Additional engineering notes

- [Architecture](docs/ARCHITECTURE.md)
- [Roadmap and verification notes](docs/ROADMAP.md)
- [Development rules](docs/DEVELOPMENT_RULES.md)
- [Coding conventions](docs/CODING_CONVENTIONS.md)
