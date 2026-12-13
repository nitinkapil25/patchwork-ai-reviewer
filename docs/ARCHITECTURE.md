# Architecture overview

## System shape

The system is a backend-led monorepo. The backend is the trust boundary and owns every state transition. The frontend presents state and submits commands. GitHub, AI providers, and persistence are adapters behind application interfaces.

## Technology

- Backend: Node.js with Express and TypeScript
- Frontend: React with TypeScript and Tailwind CSS
- Database: MongoDB with Mongoose
- GitHub integration: GitHub App
- Package management: npm workspaces


```text
GitHub
  |
  v
GitHub Integration (deterministic adapter)
  |
  v
Diff / Context Engine ---> normalized review context
  |
  v
Workflow Orchestrator <---- Review state database
  |
  +--> Agent interface: bug analysis
  +--> Agent interface: security analysis
  +--> Agent interface: consolidation
  |
  v
Validation Layer
  |
  v
Database Persistence ---> GitHub Review Publisher
  |
  v
Frontend
```

## Component responsibilities

### GitHub integration

- Authenticate GitHub App installations and verify webhook signatures
- Enforce installation and repository authorization
- Call GitHub REST or GraphQL APIs
- Normalize webhook and API payloads
- Fetch pull request metadata, diffs, files, comments, and repository context
- Publish findings as reviews or review comments

GitHub integration is deterministic. It must expose narrow application interfaces and must not interpret code findings or call AI agents.

### Diff and context engine

- Retrieve and parse unified diffs
- Represent added, removed, and unchanged lines
- Map changed lines to final-file and original-file positions
- Split files and hunks deterministically
- Extract bounded surrounding source context
- Preserve file rename, binary, and deletion semantics
- Produce immutable review inputs for agents

Phase 6 parses the bounded per-file patches retrieved in Phase 5. It retains file-level failures and partial data, and exposes comment sides only for lines with valid mappings. Context extraction and agent inputs remain later work.

### Agents

Agents are optional, replaceable reasoning components. They receive structured review context and return structured proposals.

Agent responsibilities are limited to:

- Code analysis
- Bug reasoning
- Security reasoning

Agents do not decide workflow status, consolidate results, mutate the database, call GitHub APIs, or publish comments. Review orchestration and finding consolidation are deterministic backend responsibilities.

The Phase 7 Code Analyzer is a single specialized agent for code quality and maintainability. It receives a bounded, structured representation of the Phase 6 parsed diff, not a GitHub client or repository checkout. Its LLM provider is an adapter behind the `LlmProvider` interface. Deterministic application code validates model output and verifies every finding against a changed, mapped diff line before returning it. This phase does not add multi-agent orchestration or persistence.

The Phase 8 Bug Detection Agent uses the same provider, normalized review input, strict common finding fields, and deterministic line-grounding utility. Its categories and prompt are specific to functional correctness. Evidence matching verifies the finding's location and quote, not the semantic truth of the bug claim; semantic correctness remains an AI proposal and is not guaranteed by deterministic validation.

The Phase 9 Security Analysis Agent remains a separate specialized agent with its own prompt, security categories, impact/remediation fields, and CWE format validation. It reuses the provider, normalized review input, and deterministic grounding utility. Grounding and CWE syntax checks cannot prove exploitability or that a CWE mapping is semantically correct; findings remain untrusted proposals.

### Orchestrator

The Phase 10 review endpoint reuses the existing active-installation, repository, Pull Request, pagination, and parsed-diff flow. It prepares one normalized review input and passes that same input to the Code Analyzer, Bug Detection, and Security Analysis agents in a fixed, bounded sequential order. Sequential execution avoids multiplying concurrent provider requests; each agent continues to enforce its existing input/output limits, timeout, and bounded retry policy.

Agent failures are isolated and converted to allowlisted error codes; successful and partial findings remain available. A review is `complete` only when all agents complete and the diff is complete, `partial` when any agent or diff is partial, and `failed` only when every agent fails. Successful empty results remain distinct from failure.

Consolidation accepts only findings returned by each agent's strict execution schema. It merges only cross-agent findings with the same file, changed line, comment side, category, normalized title, and sufficiently similar descriptions. Each group preserves the original findings, evidence, and agent provenance; no finding IDs or evidence are rewritten. Counts include accepted agent reports, consolidated groups, duplicates, invalid findings, severities, and agents.

This phase does not persist review results, make a consolidation LLM call, publish GitHub comments, execute code, or modify repositories.

### Real-time review progress

Phase 12 attaches Socket.IO to the same Node HTTP server as Express. The transport is initialized independently of orchestration and uses the configured `CORS_ORIGINS`; it does not create another listener. The orchestrator reports lifecycle transitions through a typed server-side progress service while preserving the original sequential agent order and the existing REST response.

The browser first requests a short-lived review registration. That request performs the normal active-installation, repository, Pull Request, and diff validation, then returns a server-generated execution ID and a 256-bit opaque capability. The frontend connects and subscribes using the capability before it starts the review. The existing review POST accepts the capability in headers, consumes the prepared context without refetching GitHub data, and returns the same final review representation as before. This prepare → subscribe → run sequence prevents missing early lifecycle events while keeping REST as the source of truth.

The backend stores only a hash of each capability, binds it to one validated Patchwork user and installation/repository/Pull Request execution, and grants membership only to the server-derived room for that execution. Socket handshakes authenticate the HttpOnly Patchwork session cookie; the session user must match the registration owner as well as present the capability. A guessed execution ID or a capability alone is insufficient. Event payloads contain IDs, statuses, timestamps, finding counts, and allowlisted error codes; they exclude provider errors, prompts, credentials, and source content. Bounded in-memory event buffers support replay after subscription or reconnect, and client event IDs prevent duplicate UI rendering. Events and prepared contexts expire; they are not durable and are lost on process restart. Disconnecting a browser does not cancel review execution.

Review progress registrations and claims are bound to the authenticated Patchwork user ID. Replaying a valid access token from another account does not authorize either the REST claim or Socket.IO room subscription.

### Patchwork user authentication and sessions

Patchwork signs users in through the GitHub App user authorization flow. The backend creates a cryptographically random OAuth `state`, stores only its SHA-256 hash with an expiry, and sets a short-lived HttpOnly/SameSite=Lax state cookie. The callback validates the cookie and state, atomically consumes the one-time database record, exchanges the authorization code server-side, fetches the GitHub user identity, and upserts a Patchwork user keyed by immutable GitHub user ID. Provider access tokens are transient and are neither returned to the browser nor persisted.

Sessions use opaque 256-bit identifiers. MongoDB stores only the SHA-256 session-token hash, user reference, and absolute expiry; a TTL index cleans expired sessions, while every lookup also checks expiry directly. The browser receives the raw identifier only in an HttpOnly cookie. Cookies are Secure in production, use SameSite=Lax, and are cleared on logout. The HMAC-bound CSRF token is derived from the session identifier with a backend-only secret and returned by the authenticated current-user endpoint; unsafe logout requests require it and an allowed Origin.

GitHub repository/review API routes require an authenticated Patchwork session and an explicit installation link. The installation lookup requires both the Patchwork owner ID and the matching immutable GitHub user ID, and it only permits `User` accounts. The authenticated Connect GitHub flow stores a short-lived state hash bound to that Patchwork user; after GitHub returns, the backend verifies installation details through the GitHub App API and checks the account ID before recording the link. Webhooks can update installation metadata and selected repository IDs but never establish ownership. Existing installations stay inaccessible until a user completes this flow. Organization and bot installations remain denied; organization membership authorization is later work. Health checks and the signature-verified GitHub webhook endpoint remain public. CORS must use explicit frontend origins for production.

### Review history (agreed Phase 13 scope)

The original roadmap labels Phase 13 “Hardening.” The later approved implementation scope for Phase 13 was Review History: save terminal review snapshots, reopen them without rerunning agents, and permanently delete them. This is an additional agreed scope, not a renaming or completion of the original hardening checklist.

The `ReviewHistoryModel` uses a strict, versioned Mongoose schema, validates the stored execution against the orchestration contract, limits each document to 8 MiB, and declares a unique `reviewId` index. Each record also stores the immutable Patchwork user ID taken from the authenticated session. The database stores a 64-character SHA-256 capability hash, never the raw history capability. The owner ID and hash are excluded from normal API responses. Review IDs are lookup keys, not authorization credentials.

`ReviewHistoryService` generates a 256-bit capability with Node.js cryptographic randomness, hashes it before persistence, and compares hashes in constant time. Reads, summary queries, and deletes require both the matching authenticated owner ID and capability. Its unique-index/idempotency handling makes repeated saves of the same snapshot with the same capability safe under concurrent requests. Complete, partial, and all-agents-failed terminal results are saved before the review REST response. A persistence failure returns an explicit error and does not issue a usable capability. The original review response body remains unchanged; after persistence the raw capability is returned in the `x-review-history-capability` response header.

History access is record-scoped:

- `POST /api/v1/reviews/history/summaries` accepts batches of at most 50 `{ reviewId, capability }` references and returns only summaries owned by the authenticated user with matching capabilities. References belonging to other users are omitted.
- `GET /api/v1/reviews/history/:reviewId` and `DELETE /api/v1/reviews/history/:reviewId` require both the authenticated owner and record capability in `x-review-history-capability`.
- There is no installation-ID-only history listing. Possessing another user's capability does not grant access.
- The history capability is separate from the Phase 12 Socket.IO progress capability. Both are now additionally bound to the authenticated Patchwork user.

The frontend stores `{ reviewId, capability }` references in IndexedDB, not localStorage or URLs. It fetches summaries through bounded authorized batches and reopens the saved execution snapshot without calling the review agents. Deletion requires confirmation and the UI removes a record only after the backend confirms deletion. The API client requires HTTPS for history-capability traffic, except on loopback.

IndexedDB provides persistence across reloads in the same browser origin; it is not encryption and does not protect capabilities from same-origin script access, including an XSS compromise. The local store can contain references from multiple accounts, but the backend filters every operation by authenticated owner. Records created before owner IDs were added cannot be safely attributed and are denied until an explicit, trusted migration assigns ownership; no owner is inferred from a capability or installation.

### Validation layer

- Enforce output schemas
- Reject malformed or unsupported findings
- Verify mapped line ranges against the changed file
- Confirm findings belong to the correct repository and pull request
- Reconcile duplicate findings
- Apply severity and confidence policy
- Enforce final comment limits and safety rules
- Record rejected findings and validation reasons

Validation is deterministic and never delegated to an AI agent.

### Database

- Persist review runs and state transitions
- Persist webhook and idempotency data
- Persist pull request snapshots and normalized diff data
- Persist agent attempts and structured outputs
- Persist validated findings and publish outcomes
- Record audit data and errors
- Store GitHub App installation, repository, pull request, and publication metadata
- Use Mongoose schemas and models as the MongoDB persistence boundary
- Preserve append-oriented audit events where state history must not be overwritten

Database writes occur only from deterministic application services. MongoDB with Mongoose is the approved initial database.

Review records, findings, agent attempts, and approval decisions may use document structures that evolve independently. Persist repository and finding identifiers explicitly so that validation, deduplication, authorization, and audit queries remain reliable.

### Frontend

- The React dashboard displays GitHub installation state, browses repositories and Pull Requests, initiates the unified review API, and presents consolidated findings and execution status.
- The agreed Phase 13 Review History view lists authorized saved-review summaries, paginates the loaded results, reopens stored snapshots without rerunning agents, and supports confirmed permanent deletion.
- A centralized typed API client calls the backend only and validates response shapes. The frontend does not contain authorization decisions, GitHub credentials, diff parsing, or AI logic.
- The UI does not publish comments, execute code, or apply fixes. Publishing remains unavailable until a later phase implements backend validation and explicit authorized approval.

## Deterministic versus AI boundaries

| Deterministic code | AI agents |
|---|---|
| GitHub API calls | Code interpretation |
| Authentication and authorization | Bug hypothesis generation |
| Webhook verification and deduplication | Security hypothesis generation |
| Diff parsing and line mapping | Evidence summarization |
| Context selection and size limits | Consolidation proposals |
| Workflow orchestration and progress events | Suggested severity rationale |
| Output schema parsing | No direct state mutation |
| Validation, filtering, deduplication | No direct publishing |
| Database persistence | No direct GitHub calls |

Phases 7, 8, and 9 add isolated code-quality, functional-correctness, and security reasoning to the agent side of this boundary. Provider configuration, request limits, parsing, finding schemas, path/line validation, API errors, and execution status remain deterministic.

## Data flow

1. A signed webhook or manual command enters the backend.
2. The application verifies identity and deduplicates the event.
3. The orchestrator creates or resumes a review run.
4. Deterministic services fetch and normalize pull request context.
5. The orchestrator sends bounded context to agent interfaces.
6. Agent outputs become proposals, not findings.
7. The validation layer applies schema, line, scope, severity, and deduplication rules.
8. The database persists validated findings and audit state.
9. The frontend presents the validated findings for explicit user approval.
10. An authorized approval is persisted before the review publisher posts comments through GitHub integration.
11. The frontend reads run, finding, approval, and publication state from the backend API.

## Isolation and failure behavior

- External calls are behind interfaces and are retriable only when explicitly classified safe.
- Agent failures do not bypass validation or publish partial unchecked output.
- AI agents never publish GitHub comments or approve their own findings.
- Publishing requires an explicit, authorized, persisted user approval.
- Rejected or unapproved findings remain visible as review proposals and are never published automatically.
- Webhook retries must be idempotent.
- Review state transitions must be explicit and auditable.
- Secrets remain in server-side environment configuration or a secret manager.
- Sensitive repository content must not be written to logs or shared UI state.

The direct Code Analyzer, Bug Detection, and Security Analysis endpoints run deterministic installation, repository, Pull Request, and diff checks before invoking the isolated agent. Findings remain proposals; these paths do not persist them or publish GitHub comments.
