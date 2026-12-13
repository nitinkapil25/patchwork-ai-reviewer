# Development rules

## Scope control

- Implement only the phase assigned by the roadmap.
- Do not combine later phases into an earlier phase.
- Do not add AI providers, GitHub SDK calls, or application modules before their roadmap phase.
- Do not add speculative abstractions without a concrete current requirement.

## Architecture boundaries

- The backend owns authorization and state transitions.
- GitHub, database, and AI providers are replaceable adapters behind interfaces.
- Agents return proposals; deterministic code validates and persists them.
- The frontend may not call GitHub or AI providers directly.
- Shared types must not contain infrastructure behavior.
- Database persistence uses MongoDB with Mongoose unless an approved architecture change supersedes it.
- GitHub comments may be published only after explicit, authorized, persisted user approval.

## Change quality

- Read existing code and tests before editing.
- Make complete, surgical changes.
- Follow existing repository patterns.
- Add focused tests for behavior introduced or fixed.
- Preserve public behavior unless the requirement explicitly changes it.
- Surface failures explicitly; do not silently fall back.
- Do not commit secrets or sensitive repository content.

## Git hygiene

- Keep commits focused and atomic.
- Prefer small pull requests aligned to one roadmap phase or capability.
- Never commit generated dependencies, build output, local environment files, or secrets.
- Resolve merge conflicts by preserving both intended behaviors when possible.
- Include a clear test plan in the pull request description.

## Validation

- Run the smallest relevant test command before expanding to broader suites.
- Type-check and lint code affected by a change.
- Verify measurable acceptance criteria, not only compilation.
- Review database migrations for forward and rollback safety.
- Review external API calls for idempotency, retry safety, and authorization.

## Security and privacy

- Treat pull request content as sensitive input.
- Minimize context sent to AI providers.
- Store and transmit secrets only through supported secret configuration.
- Log request IDs and operation metadata, not unredacted source or credentials.
- Verify webhook signatures and repository authorization before processing.

## Stop conditions

Stop and escalate before proceeding when a change:

- Crosses an architecture boundary
- Adds a new external system or major dependency
- Changes the database provider or schema strategy
- Requires a secret or credential
- Expands scope beyond the requested roadmap phase
