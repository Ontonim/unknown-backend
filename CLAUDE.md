# CLAUDE.md

Rules for working in this repo (Node.js + TypeScript + Prisma backend). These apply to every task.

## 1. Ask before going outside the instructions

- Do only what the request asks. If a change outside that scope looks needed or useful (refactors, new dependencies, schema/migration changes, renaming, deleting files, touching unrelated modules, config or env changes), **stop and ask for permission first**. Explain what and why in one or two lines.
- If the request is ambiguous, ask instead of guessing.

## 2. Never run tests — the user runs them

- Do **not** run `npm test`, `e2e*`, `loadtest*`, `perf:*`, `test:*`, seed scripts, or any other test/load/seed script.
- Do not start the dev server or run migrations unless explicitly asked.
- When a change is done, tell the user which tests/commands they should run to verify it.

## 3. No N+1 queries

Every DB access must be written with query count in mind.

- Never call Prisma inside a loop (`for`, `map`, `forEach`, `Promise.all(items.map(...))` that issues one query per item).
- Fetch related data with `include` / `select` (nested relations) or one batched `findMany({ where: { id: { in: ids } } })`, then join in memory using a `Map` keyed by id (O(1) lookup).
- Use `createMany`, `updateMany`, `deleteMany` for bulk writes; use `groupBy` / `_count` / `aggregate` instead of counting row by row.
- Use `$transaction` when several writes must succeed or fail together.
- `select` only the fields needed; always paginate list endpoints (`take` / `skip` or cursor).
- When adding a `where` / `orderBy` on a column used often, check it has an index in `prisma/schema.prisma` — if not, ask before adding one (schema change).

## 4. Time complexity and algorithms

- Pick the approach with the best time complexity that fits; avoid O(n²) when O(n) or O(n log n) is possible.
- Use `Map` / `Set` for lookups and dedupe instead of nested loops or `array.find` / `includes` inside loops.
- Push filtering, sorting, aggregation, and pagination to the database instead of doing it in JS on full tables.
- For non-trivial algorithms, state the time (and, if relevant, space) complexity in a short comment or in the reply.

## 5. Best practices, always

- Strict TypeScript: no `any` unless unavoidable (and justified), explicit types on exported functions.
- Validate all external input at the boundary; never trust client data.
- Handle errors explicitly; no silent `catch`. Return consistent error responses.
- Money/balances: use Prisma `Decimal` (never JS floats) and wrap balance changes in transactions.
- No secrets in code or logs; config comes from env.
- Follow existing project structure, naming, and patterns; keep functions small and single-purpose.
- No dead code, no commented-out code, no unused imports.
- Keep changes minimal and focused on the task.
