# Development roadmap

## Phase 0 — Project Foundation & Architecture

- Establish repository structure and workspace boundaries
- Document architecture and responsibilities
- Define coding and development rules
- Establish deterministic and AI boundaries
- Create the initial roadmap

Exit criteria: maintainers can identify each component's responsibility and start implementation in a later phase.

## Phase 1 — Backend foundation and database foundation

- Establish the Express, TypeScript, configuration, logging, error, validation, and health foundation
- Define review, pull request, finding, agent attempt, and publication domain contracts
- Configure MongoDB with Mongoose
- Define schemas, identifiers, indexes, state transitions, and approval records
- Add persistence and migration tests
- Define API error and audit conventions

No GitHub or AI behavior in this phase beyond the foundation boundaries.

## Phase 2 — GitHub App integration

- Implement GitHub App credentials and authentication
- Implement installation lifecycle persistence
- Implement webhook signature verification and delivery deduplication
- Implement integration status and installation status endpoints
- Use least-privilege GitHub App access

No repository listing, pull-request access, diff, review, or AI behavior in this phase.

## Phase 3 — GitHub repository discovery

- Implement repository discovery for active GitHub App installations
- Implement installation-scoped repository listing and metadata
- Implement pagination and bounded filtering
- Implement GitHub API error normalization

No pull-request retrieval, diff processing, review, or AI behavior in this phase.

## Phase 4 — Pull Request discovery

- Implement Pull Request listing and metadata retrieval for accessible repositories
- Validate installation and repository access before Pull Request API calls
- Support GitHub-side state filtering, sorting, and bounded pagination
- Normalize Pull Request responses and API errors

No diff retrieval, diff parsing, review, or AI behavior in this phase.

## Phase 5 — Pull Request diff retrieval

- Retrieve paginated changed-file metadata and raw patches through Octokit
- Enforce bounded file counts, patch sizes, and response sizes
- Represent unavailable, truncated, and omitted patches explicitly
- Report GitHub's changed-file endpoint limit without claiming completeness

No diff parsing, line mapping, AI, or pull-request review orchestration in this phase.

## Phase 6 — Diff parsing and line mapping

- Parse GitHub's bounded per-file unified patches into structured hunks and lines
- Map original-side and new-side line numbers without inventing unavailable positions
- Mark commentable diff sides only when the mapping is valid
- Preserve file metadata and report unavailable, truncated, malformed, and resource-limited patches

No context extraction, AI, or pull-request review orchestration in this phase.

## Phase 7 — AI Code Analyzer Agent

- Add a replaceable LLM provider interface and bounded OpenAI-compatible adapter
- Analyze code-quality and maintainability concerns from structured Phase 6 diffs
- Validate structured findings and ground each one in a changed, mapped line
- Expose one explicit API operation with honest partial/failure status

No Bug Detection or Security Analysis agent, multi-agent orchestration, persistence, comment publishing, or code execution in this phase.

## Phase 8 — Bug Detection Agent

- Detect evidence-based functional correctness risks in changed code
- Reuse the Phase 7 provider, structured PR/diff input, common finding schema, and deterministic line grounding
- Add bug-specific categories, prompt, output validation, and duplicate suppression
- Report invalid findings and incomplete diffs without claiming semantic validation

No Security Analysis Agent, multi-agent orchestration, publishing, persistence, or code execution in this phase.

## Phase 9 — Security Analysis Agent

- Detect concrete security vulnerabilities introduced by changed code
- Reuse the Phase 7–8 provider, bounded review input, shared finding fields, and deterministic line grounding
- Add security-specific categories, impact/remediation fields, and cautious CWE identifiers
- Deduplicate equivalent proposals and report incomplete diffs and rejection counts honestly

No consolidation agent, multi-agent orchestration, publishing, persistence, or code execution in this phase.

## Phase 10 — Multi-Agent Review Orchestration & Finding Consolidation

- Add a unified review endpoint that prepares the validated PR and parsed diff once
- Execute Code Analyzer, Bug Detection, and Security Analysis sequentially with bounded existing provider timeouts and retries
- Isolate agent failures and preserve successful partial results with independent status metadata
- Deterministically consolidate equivalent cross-agent findings while preserving source findings and provenance
- Return overall status, counts, diff completeness, timing, and sanitized failures

No persistence, LLM-based consolidation, parallel agent execution, GitHub publishing, code execution, or repository modification in this phase.

## Phase 11 — AI Pull Request Reviewer Frontend

- Implement the responsive React and TypeScript dashboard using the existing Tailwind stack
- Display GitHub App connection and installation status
- Browse and filter repositories and Pull Requests through the backend APIs
- Run the unified review API and show complete, partial, failed, and empty-result states
- Inspect, search, filter, and navigate consolidated finding details and provenance

No direct GitHub API calls, comment publishing, review history, code execution, or automatic fixes in this phase.

## Phase 12 — Real-Time Review Progress Using Socket.IO

- Attach Socket.IO to the existing Express HTTP server and reuse its CORS origin policy
- Emit typed, sanitized events from the existing sequential review orchestration lifecycle
- Provide server-generated execution IDs and capability-authorized review subscriptions
- Buffer in-memory progress events briefly for subscription setup and reconnect replay
- Display actual agent and consolidation progress in the frontend without polling

No user identity/authentication system, durable event store, review history, GitHub publishing, code execution, or automatic fixes are added in this phase.

## Phase 13 — Hardening

The original roadmap name for Phase 13 is **Hardening**. The subsequently approved implementation scope for Phase 13 was **Review History**. Recording that delivered scope does not rename the original phase or imply that its original hardening objectives are complete.

### Agreed Review History scope — implemented

- [x] Automatically persist complete, partial, and all-agents-failed terminal review snapshots with a strict, versioned Mongoose model and unique review-ID index
- [x] Generate record-scoped history capabilities on the backend, store only their SHA-256 hashes in MongoDB, and require capabilities for summary, retrieval, and deletion
- [x] Preserve the existing review REST response body and keep history capabilities separate from Phase 12 Socket.IO credentials and behavior
- [x] Store browser references in IndexedDB; list authorized summaries in bounded batches; reopen saved snapshots without rerunning agents
- [x] Require explicit confirmation for permanent deletion and update the UI only after backend confirmation

Verification status: backend tests and typecheck pass; actual MongoDB persistence, unique-index, concurrent-save, authorization, and delete checks passed against a disposable MongoDB 8.2.3 database. Frontend typecheck passes. Frontend tests and production bundling remain blocked because Windows Application Control denies Rollup's native module; Phase 13 is implemented but not fully verified.

### Original Hardening objectives — still open

- Add broader end-to-end tests
- Add security, performance, and rate-limit controls
- Add observability and operational runbooks
- Complete deployment and environment documentation

## Multi-user foundation — Phase 1 implemented

- Add Patchwork users backed by immutable GitHub user IDs
- Add GitHub App user authorization sign-in with one-time state and callback validation
- Store only hashes of opaque server-side session identifiers, enforce expiry, and invalidate sessions on logout
- Add authenticated current-user/logout endpoints, cookie-backed frontend state, CSRF validation, and production credentialed-CORS requirements

Phase 2 installation linking is implemented for personal accounts. Users start an authenticated, one-time state-bound GitHub App installation flow; the callback verifies the installation through the GitHub App API and checks its immutable account ID against the signed-in GitHub user before saving an explicit Patchwork ownership link. Existing installations require this same user-initiated linking flow and are never claimed from webhook data. Repository, Pull Request, diff, review, and progress access require the explicit link plus both the Patchwork owner ID and matching GitHub user ID. Organization and bot installations fail closed; organization membership authorization remains out of scope.
