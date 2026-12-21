# billy

A lean ebook library manager for EPUB and PDF, built with Tauri v2, React, and Tailwind/shadcn. A Calibre-style library without the bloat.

## What it does

- Stores your books in `~/Billy Library` (Calibre-style layout: `Author/Title (id)/Title - Author.epub` + `cover.jpg`), self-contained and easy to back up
- Imports files or whole folders, extracting title, author, publication year, and cover from EPUB metadata
- Imports from an existing Calibre library using its `metadata.db` (books are copied, Calibre is never touched)
- Search from a Cmd+K command palette with live book results, keyboard navigation, and author/format/status/year/on-device filters
- In-app readers for EPUB (foliate-js) and PDF (pdf.js), with reading position
  saved to the library database, page numbers shown on hover or always,
  per-book bookmarks, and search inside EPUBs
- Book details sidebar with reveal-in-folder
- Sends books to a connected e-reader, matching Calibre's conventions

## Sending to a device

Plug a reader in and it appears in the toolbar; books already on it are
marked in the grid, and the device filter in the search dialog
(`on`/`not on`) narrows the library down to what you still need to copy.
Sending tells you where the file landed, with a reveal-in-folder action.

Each family decides *where* its shelf looks for books, and the cover is
resized to the reader's own screen on the way out:

| Family | Lands in | Cover | KEPUB | Opens |
|--------|----------|-------|-------|-------|
| Kobo | volume root | 1072 × 1448 | yes | EPUB, PDF |
| Xteink X3/X4/X4 Pro | `Books/` | 480 × 800 | no | EPUB, TXT, XTC |
| Kindle | `documents/` | 1236 × 1648 | no | EPUB, PDF, MOBI, AZW3 |
| Other | volume root | untouched | no | EPUB, PDF |

Covers are rewritten because e-ink readers draw the cover at its own pixel
size — a 2:3 publisher cover leaves bars on a 3:5 panel. Author folders
(`Last, First/`, like Calibre) can be turned on and nest inside the folder
above.

The Xteink shelf only lists files sitting **directly** in `Books/`, so it
defaults to flat uploads there; turning author folders on for an Xteink
hides those books from the device (billy warns about this in Settings →
Devices). Settings also overrides the cover size and fit (fill / stretch /
fit) and KEPUB conversion per family.

## Tested devices

billy's device support was verified against these two readers, both plugged
in on macOS 26.3 (Tahoe, Apple silicon):

| Device | Firmware | Tested on |
|--------|----------|-----------|
| Kobo Clara 2E | Kobo stock firmware | detection, listing the card's books, sending to the volume root |
| Xteink X4 Pro | stock "Licorice" firmware | detection, listing the card's books, sending into `Books/` flat, 480 × 800 cover rewrite |

Every other family (Kindle, other Kobo and Xteink models, generic readers)
and every other OS (Windows, Linux) runs off the same profile data but has
**not** been tested — treat those paths as best-effort, and open an issue
with the device, firmware, and OS if something misbehaves.

## Development

```bash
pnpm install
pnpm tauri dev
```

`pnpm tauri dev` uses a separate `config.dev.json` and defaults to
`~/billy-scratch-library` instead of `~/Billy Library`, so development never
opens or changes your real library. Set `BILLY_DEV_LIBRARY_PATH` to point dev
at a different scratch folder.

Build a release binary:

```bash
pnpm tauri build
```

Rust tests:

```bash
cd src-tauri && cargo test
```

## Layout

- `src/` — React frontend (Vite, Tailwind v4, shadcn/ui)
- `src-tauri/` — Rust backend (SQLite via rusqlite, EPUB/PDF metadata extraction)
- `docs/` — [roadmap](docs/ROADMAP.md), [status](docs/STATUS.md),
  [architecture notes](docs/ARCHITECTURE.md), and
  [parked ACSM/DRM research](docs/ACSM_DRM_RESEARCH.md)
