# Coding conventions

## Languages and modules

- Use TypeScript for backend, frontend, and shared workspace code.
- Use strict compiler settings.
- Prefer named exports for reusable modules and a default export only when the framework requires it.
- Keep modules small and aligned to one responsibility.
- Use explicit interfaces for external systems and data crossing process boundaries.

## Naming

- Use `PascalCase` for classes and exported type/interface names.
- Use `camelCase` for variables, functions, and object properties.
- Use `UPPER_SNAKE_CASE` for environment keys and stable constants.
- Use descriptive domain names: `ReviewRun`, `FindingProposal`, `ValidatedFinding`, and `DiffContext`.
- Use lowercase kebab-case for file and package names unless framework conventions require otherwise.

## Formatting

- Use two spaces for indentation.
- Use semicolons.
- Use single quotes in TypeScript.
- Keep line length reasonable and prioritize readable control flow.
- Let repository formatters decide exact whitespace.

## Functions and types

- Prefer pure functions for parsing and validation.
- Accept dependencies explicitly instead of constructing providers inside domain modules.
- Return discriminated unions or typed results for expected failures.
- Do not use `any`; use `unknown` and narrow values at boundaries.
- Validate untrusted input at API, webhook, database, and provider boundaries.
- Keep mutable state at the orchestration and persistence edges.

## Errors

- Use domain-specific errors for expected conditions.
- Include stable error codes and safe public messages.
- Log implementation details only on the server.
- Preserve original causes when wrapping errors.
- Never catch an error solely to return success.

## Tests

- Use the existing framework for unit and integration tests once implementation starts.
- Name tests for behavior and expected outcome.
- Cover validation, line mapping, authorization, idempotency, and failure paths.
- Keep AI-provider tests deterministic by replacing provider adapters with controlled implementations.
- Do not test implementation details when public behavior is available.

## Configuration

- Read environment configuration once at application startup.
- Provide `.env.example` when environment variables are introduced.
- Never log secret values.
- Keep development configuration separate from production configuration.
