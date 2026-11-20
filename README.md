# billy

A lean ebook library manager for EPUB and PDF, built with Tauri v2, React, and Tailwind/shadcn. A Calibre-style library without the bloat.

## What it does

- Stores your books in `~/Billy Library` (Calibre-style layout: `Author/Title (id)/Title - Author.epub` + `cover.jpg`), self-contained and easy to back up
- Imports files or whole folders, extracting title, author, publication year, and cover from EPUB metadata
- Imports from an existing Calibre library using its `metadata.db` (books are copied, Calibre is never touched)
- Search with author, format, and year filters (Cmd+K)
- Book details sidebar with reveal-in-folder
- Sends books to a connected e-reader, matching Calibre's conventions

## Sending to a device

Plug a reader in and it appears in the toolbar; books already on it are
marked in the grid. Sending copies the file into a Calibre-style
`Last, First/` author folder and applies the reader's own profile:

| Family | Cover size | KEPUB | Opens |
|--------|-----------|-------|-------|
| Kobo | 1072 × 1448 | yes | EPUB, PDF |
| Xteink X3/X4/X4 Pro | 480 × 800 | no | EPUB, TXT, XTC |
| Kindle | 1236 × 1648 | no | EPUB, PDF, MOBI, AZW3 |
| Other | untouched | no | EPUB, PDF |

The cover image inside the EPUB is resized to the reader's screen on the way
out, because e-ink readers draw the cover at its own pixel size — a 2:3
publisher cover leaves bars on a 3:5 panel. Settings → Devices overrides the
size, the fit (fill / stretch / fit), KEPUB conversion, and the folder layout
per family.

## Development

```bash
npm install
npm run tauri dev
```

Build a release binary:

```bash
npm run tauri build
```

Rust tests:

```bash
cd src-tauri && cargo test
```

## Layout

- `src/` — React frontend (Vite, Tailwind v4, shadcn/ui)
- `src-tauri/` — Rust backend (SQLite via rusqlite, EPUB/PDF metadata extraction)
