# AGENTS.md

Orientation for any coding agent working in this repo.

## Read first

1. `docs/STATUS.md` — what is verified, what is known broken (short).
2. `docs/ARCHITECTURE.md` — code map plus the rules that are easy to break
   (the IPC/asset-protocol ones cost a bug each).
3. `docs/ROADMAP.md` — shipped work and what's next.
4. `README.md` — user-facing behaviour, including the e-reader table.

## Ground rules

- **Never ship book bytes through the IPC bridge.** Read book files with
  `readBookFile()` in `src/lib/api.ts` (asset protocol `fetch`); the CSP
  `connect-src` must keep `asset: http://asset.localhost`.
- Keep new Tauri commands wrapped in `src/lib/api.ts`; components do not call
  `invoke` directly.
- Rust commands stay thin and use `run_blocking()`; logic belongs in a module.
- `progress.book_id` is a PRIMARY KEY. Opening a book overwrites a real reading
  position, so smoke-test the reader against a scratch library, not
  `~/Billy Library` (`pnpm tauri dev` defaults to `~/billy-scratch-library` via
  `config.dev.json`).

## Before saying a change is done

```bash
pnpm exec tsc -b && pnpm exec oxlint src && pnpm build
cd src-tauri && cargo check && cargo test
```

For anything touching the reader or the library, also run `pnpm tauri dev`
and open a real book — a passing build has never been enough here.

## Commits

Conventional Commits with a scope (`feat(app):`, `fix(reader):`), imperative
subject, and a body that explains the failure the change fixes.
