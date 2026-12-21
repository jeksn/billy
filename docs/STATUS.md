# billy status

Where the project stands right now: what is verified, what is wired up but
unproven, and what is known to be broken. Update this file when that changes —
it is the first thing a new agent (or future you) should read.

Last updated: Settings is a top-anchored dialog matching the Cmd+K command
palette, the library home separates Continue reading into its own panel and
shows an explicit In progress marker in the grid/list (percentages stay on
Continue reading cards), and active filters expose a Clear button in the
header. Dev mode now uses its own config and the scratch library.
ACSM/Adobe DRM and conversion research is recorded and parked in
`docs/ACSM_DRM_RESEARCH.md`.

## Verified working (end to end, on this machine)

Checked by running `pnpm tauri dev` against the real library at
`~/Billy Library` (103 books):

- The library opens: `get_books` returns the whole catalogue and a book can be
  opened from it. Cover images ride the same asset-protocol path
  (`convertFileSrc`), but cover rendering itself was not visually confirmed in
  the run that verified the reader.
- **Book files read over the asset protocol.** A dev-build probe exercised
  `readBookFile()` against the real library and got a 1,186,986-byte EPUB back
  as `application/epub+zip` through `convertFileSrc` (no IPC channel, no
  empty-file race).
- **In-app EPUB reader opens books.** Verified with "A Christmas Carol"
  (548 610 bytes) and "By Night in Chile" (365 869 bytes, non-ASCII path):
  file fetched, `foliate-view.open()` resolved, TOC populated, `goTo()` ran,
  and a `progress` row with a CFI was written — i.e. reading, pagination and
  progress saving all fire.
- **In-app PDF reader opens books.** `PdfReaderView` fetches the file over the
  asset protocol, renders pages with pdf.js as they scroll into view, and
  stores the position as `page:<n>` in the existing `progress.cfi` column
  (percentage still drives the card status). Smoke-tested in headless Chromium
  against a real 7.9 MB, 441-page PDF: pages rendered and the saved page 2 was
  restored.
- **The installed bundle reads books too.** Verified at `tauri://localhost`
  (the origin a bundled build uses, not the Vite dev server) and again through
  the built `/Applications/billy.app`: opening "A Christmas Carol" rendered the
  book and wrote a CFI progress row.
- **Page numbers in both readers.** Verified in `pnpm tauri dev` against a
  scratch library (The Dispossessed EPUB, Let's Go PDF): bottom-center pill
  with off / on hover at the bottom edge / always, chosen from a toolbar
  dropdown with a checkmark on the active mode. EPUB shows the publisher
  page list when present, else Kindle-style estimated pages (smoothed
  characters-per-page); scrolled mode shows a percentage. PDF shows
  `Page N of M`.
- **EPUB font-size buttons work.** Verified on The Dispossessed, whose
  publisher CSS sets absolute keyword sizes on the paragraphs themselves —
  the case that originally made the buttons look dead (see the font-size
  note in `docs/ARCHITECTURE.md`). The toolbar also shows the current size
  as a percentage now.
- **Search inside EPUBs.** Verified in a headless-Chromium harness driving the
  Vite app against the scratch library's copy of The Dispossessed (real
  875 KB EPUB, Tauri bridge stubbed, asset fetches served from disk):
  "Shevek" returned 844 matches grouped by chapter with excerpts; clicking the
  first and last results moved the saved CFI to different chapters; amber
  selection-style highlights were drawn on the visible matches (70 rects in
  the first chapter, 18 in the last); closing the search panel cleared all
  highlights. Highlights on a freshly loaded section only appeared after
  fixing a microtask-ordering bug in the annotation override (see
  `docs/ARCHITECTURE.md`).
- **Bookmarks in both readers.** The panel lists saved bookmarks, adds the
  current position with its chapter label (EPUB) or `Page N` (PDF) and lets
  you jump to or remove one. Verified in the same harness: defined in
  `billy.db`, added from the panel, shown in the list, and PDF page:1 taken
  and listed; Rust tests cover bookmark upsert, ordering, per-book scoping,
  and deletion with the book.
- **Cmd+K command palette.** Verified in the headless-Chromium harness against
  the scratch library: the dialog shows matching book rows inside the palette
  (cover, author, progress, format, device marker) over a dimmed, blurred
  library backdrop; typing
  filters live; `↑`/`↓` move the selection; Enter opens the details sheet and
  `⌘Enter` opens the reader; Format/Status/Author/Year/Device menus and
  removable filter chips update results; Backspace on an empty query removes the
  last chip; no-match state shows a clear action; Escape closes.
- **Library home, settings dialog, and dev scratch library.** Verified in the
  headless-Chromium harness: the Continue reading section is a bordered panel;
  Continue reading cards show percentages (11%, 62%, 3%) while library cards
  and list rows show an `In progress` marker; active filters add a header
  `Clear` button that restores the library; Settings opens as the top-anchored
  scrollable dialog with blurred backdrop. Running `pnpm tauri dev` wrote
  `~/Library/Application Support/dev.billy/config.dev.json` pointing at
  `~/billy-scratch-library` while production `config.json` remained
  `~/Billy Library`. The scratch library now has 10 books covering EPUB/PDF,
  unread/in-progress/completed, multiple authors/years, and non-ASCII titles.
- **Overscroll/scroll containment.** Verified at a 650px-tall viewport: the
  document does not scroll (`window.scrollY` stays 0), `<main>` is the only
  scroller, the header/footer stay pinned, and extra wheel input stops at the
  main bounds; `html`, `body`, and `<main>` compute `overscroll-behavior-y:
  none`.
- PDF bytes are readable by the frontend (`readBook()` returned 19 116 467
  bytes for a 19 MB PDF), which is what the PDF cover renderer needs.

Static checks that must stay green:

```bash
pnpm exec tsc -b            # types
pnpm exec oxlint src        # lint (6 pre-existing react-hooks warnings, 0 errors)
pnpm build                  # vite production build
cd src-tauri && cargo check && cargo test   # 29 Rust tests
```

## Known gaps and bugs

- PDF viewer is canvas-first: no text selection, in-document search, or
  outline/TOC yet. It renders pages lazily and drops bitmaps that scroll far
  out of view, so very large PDFs stay usable.
- EPUB search lists every match grouped by chapter and jumps on click; it has
  no next/previous-match stepping and rescans the whole book on each query.
  Bookmarks are listed in creation order and cannot be renamed.
- No in-app ACSM/Adobe DRM handling or ebook-to-EPUB conversion; parked in
  [ACSM_DRM_RESEARCH.md](ACSM_DRM_RESEARCH.md). Interim: convert an owned ACSM
  externally (e.g. acsm-converter.com) to EPUB, then import the EPUB.
- "On device" state is re-scanned from the volume every time; not persisted in
  `billy.db`.
- Eject is macOS-only (`diskutil eject`, from the device chip); no Windows/Linux
  path.
- Kindle/MTP, Kindle format conversion, Windows/Linux: untouched. Only Kobo
  Clara 2E and Xteink X4 Pro have been tested on hardware (see README).
- No automated tests for the frontend; Rust tests cover cover sizing, device
  profiles, format parsing, kepub, and library layout.

## If books suddenly "file not found" again

Check *which* binary you are running before debugging paths. On 2026-12-13 a
report of "file not found" with files clearly present turned out to be a
stale `/Applications/billy.app` from Nov 26 — it predated the asset-protocol
move, still shipped the old `read_book` channel command, and its embedded CSP
had no `asset:` in `connect-src`. Tell them apart with:

```bash
strings -a /Applications/billy.app/Contents/MacOS/billy | grep -c read_book      # 0 = current
strings -a /Applications/billy.app/Contents/MacOS/billy | grep -o "connect-src[^;]*;"
```

`pnpm tauri dev` never runs the installed app, so a fix can look broken if
the .app was launched instead. Rebuild and reinstall after reader changes:

```bash
pnpm tauri build && ditto src-tauri/target/release/bundle/macos/billy.app /Applications/billy.app
```

## Data incident to be aware of

While fixing the reader, a test run overwrote and then deleted the reading
progress row for **By Night in Chile** (`43c85bb0-6ad1-4f21-9d38-0cf96aed0b4f`)
in `~/Billy Library/billy.db`. Its CFI/percent/at are gone; the book shows as
unread. No WAL/journal copy and no local APFS snapshot survives, so the only
recovery is the Time Machine disk named `BACKUP` (needs the user's hands) or
manually re-finding the page. Do not treat that row as a bug.

Lesson for future work: `progress.book_id` is a PRIMARY KEY, so any test that
opens a book **overwrites** a real reading position, and cleaning up with a
`DELETE` throws it away. When smoke-testing the reader, work on the scratch
library: `pnpm tauri dev` uses `~/Library/Application Support/dev.billy/config.dev.json`
(default `~/billy-scratch-library`, or `BILLY_DEV_LIBRARY_PATH`) instead of
the real config (`config.json`).

## Conventions in use

- Commits: Conventional Commits, present tense, scoped
  (`feat(app):`, `fix(reader):`, `style(reader):`, `assets:`). Bodies explain
  *why*, including the failure that motivated the change.
- UI copy is sentence case, no exclamation marks; errors say what failed and
  what the user can do.
- Rust module per concern; commands live in `lib.rs` and stay thin, the work
  belongs in a module (`library.rs`, `devices.rs`, `cover.rs`, …).
