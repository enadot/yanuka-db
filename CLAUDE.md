# CLAUDE.md — agent map for אוצר שלמה (yanuka-db)

Read this first. It exists so you do not have to read the tree. Open a doc
only when the task touches its area; open `docs/DECISIONS.md` by section
(`grep -n "^## ADR" docs/DECISIONS.md`, then read that range), never whole.

## What it is

Offline-first Hebrew/RTL contacts database. Tauri v2 desktop (Windows) and
Android, React 19 frontend, SQLite in Rust. Optional self-hosted sync server.
User-facing text and the user are Hebrew; code and comments are English.

## Non-negotiables

- **Offline first.** Nothing local may wait for the network. TanStack Query
  runs with `networkMode: 'always'` (`apps/desktop/src/lib/query-client.ts`,
  ADR-041). Sync never holds the DB during a network call (ADR-039).
- **Privacy.** Contact data never goes to cloud AI/OCR. Semantic search and
  OCR are local models (ADR-036, ADR-037). Only network path: the user's own
  sync server.
- **Schema** lives only in `packages/database/migrations/sqlite/NNNN_*.sql`,
  forward-only (ADR-003, ADR-023). Add a new file; never edit an old one.
- **Hebrew normalizer exists twice** (TS `packages/search`, Rust
  `crates/yanuka-search`) and is conformance-tested — change both (ADR-006).
- **UI**: shadcn/ui only, in `packages/ui` (ADR-012/015); RTL rules ADR-013.
- **IPC parity**: every Tauri command has a `TauriRepository` method and a
  `MockRepository` twin; `ipc-parity.test.ts` enforces it.
- Never commit secrets (Android keystore stays in GitHub Secrets).

## Where things are

| Area                                   | Path                                                                                                                                          |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain types                           | `packages/types/src`                                                                                                                          |
| Repository interface + in-memory mock  | `packages/core/src/repository.ts`, `mock-repository.ts`, `contract-tests.ts`                                                                  |
| Import/export, category rules          | `packages/core/src`                                                                                                                           |
| Zod validation                         | `packages/validation/src`                                                                                                                     |
| Search (TS)                            | `packages/search/src`                                                                                                                         |
| Seed data (dev/e2e)                    | `packages/database/src/seed`                                                                                                                  |
| Screens                                | `apps/desktop/src/screens/*-screen.tsx`                                                                                                       |
| Components                             | `apps/desktop/src/components/{contact,search,sync,categories,layout}`                                                                         |
| Frontend↔Rust bridge                   | `apps/desktop/src/lib/tauri-repository.ts`, `repository.tsx`                                                                                  |
| Tauri commands/state                   | `apps/desktop/src-tauri/src/{commands,state,sync,backup,keys}.rs`                                                                             |
| DB engine (Rust)                       | `crates/yanuka-db/src` — `repository.rs`, `mutation.rs` (journal), `search.rs`, `semantic.rs`, `ocr.rs`, `merge.rs`, `encryption.rs`, `sync/` |
| Sync server                            | `server/yanuka-server/src` (hosting: `server/HOSTING.md`)                                                                                     |
| E2E (Playwright)                       | `apps/desktop/e2e` — `chromium` project; `mobile.spec.ts` runs on Pixel 7                                                                     |
| Release tooling                        | `scripts/set-version.mjs`, `.github/workflows/{ci,release}.yml`                                                                               |
| Windows installer (NSIS template fork) | `apps/desktop/src-tauri/windows/installer.nsi` (ADR-042); screenshots: `scripts/installer-preview`, `installer-preview.yml`                   |

## Docs index (open only when relevant)

PRODUCT (promises) · ARCHITECTURE · DATABASE · SEARCH · SYNC · SECURITY ·
ANDROID · VERSIONING (release flow) · DECISIONS (ADR-001…042) · CHANGELOG.

## Checks (what CI runs)

```bash
pnpm install --frozen-lockfile
pnpm turbo run lint typecheck test build
pnpm --filter @yanuka/desktop test:e2e      # after pnpm build
cargo fmt --all -- --check
cargo clippy -p yanuka-db -p yanuka-search --all-targets -- -D warnings
cargo test -p yanuka-db -p yanuka-search && cargo test -p yanuka-server
cargo check -p yanuka-desktop
```

Feature-gated Rust: `--features semantic | ocr | sqlcipher | http`.
Run only the checks for what you changed; CI runs the rest.

## Conventions

- Every change that users notice: a `CHANGELOG.md` line. Every design
  decision: a new ADR appended to `docs/DECISIONS.md` (Hebrew is fine).
- Version bump: `node scripts/set-version.mjs X.Y.Z && cargo update --workspace`.
- Releases: see `docs/VERSIONING.md`.

## Keep this file useful

Update it in the same commit when you add a package, a top-level folder, a
non-negotiable rule or a new check. Keep it under ~120 lines: a map, not a
manual.
