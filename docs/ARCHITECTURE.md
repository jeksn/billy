# billy architecture

A map of the codebase and the rules that are easy to break. Read this before
touching the reader, the IPC surface, or the library layout.

## Shape

Tauri v2 app: React 19 + Vite + Tailwind v4 + shadcn/ui in the webview, Rust
backend with SQLite (rusqlite, bundled). No server, no network calls.

```
src/                     React frontend
  App.tsx                shell: library state, grid/list, drag-drop import
  components/            reader-view (EPUB), pdf-reader-view,
                         reader-page-numbers (position pill),
                         reader-bookmarks (bookmark panel), book cards/sheets,
                         search, settings, devices
  lib/                   api.ts (all invoke wrappers), progress,
                         foliate-search-highlight, device-settings, pdf
                         (pdf.js setup), pdf-cover
src-tauri/src/
  lib.rs                 Tauri builder, shared state, all #[tauri::command]s
  library.rs             Library struct: import, layout, delete, metadata, send
  db.rs                  schema + queries (books, progress, bookmarks)
  formats.rs             EPUB/PDF metadata + cover extraction
  cover.rs               cover resize (per device profile), format sniffing
  kepub.rs               Kobo KEPUB conversion
  devices.rs             volume scan, device profiles, upload/eject
  calibre.rs             reads Calibre's metadata.db
  config.rs              ~/Library/Application Support/dev.billy/config.json
                         (prod) or config.dev.json (dev, defaults to
                         ~/billy-scratch-library; override with
                         BILLY_DEV_LIBRARY_PATH)
  error.rs               AppError (serialises to its Display string)
```

## On-disk data

- Library root: `~/Billy Library` (configurable in Settings; stored in
  `config.json`). Layout is Calibre-style:
  `Author/Title (id)/Title - Author.ext` + `cover.jpg` in the same folder.
- Database: `<library root>/billy.db` — it travels with the library.
  `pnpm tauri dev` reads/writes `config.dev.json` and defaults to
  `~/billy-scratch-library`, leaving the real config (`config.json`) and
  library alone; set `BILLY_DEV_LIBRARY_PATH` to point dev elsewhere.
  - `books(id TEXT PK, title, author, format, file_path, cover_path, year,
    file_size, imported_at)` — `file_path`/`cover_path` are **relative** to the
    library root.
  - `progress(book_id TEXT PK, cfi, percent, at)` — `at` is unix ms. Status is
    derived: no row or `percent <= 0` → unread, `>= 100` → completed.
  - `bookmarks(book_id, cfi, label, created_at, PRIMARY KEY(book_id, cfi))` —
    `cfi` is an EPUB CFI or `page:<n>` for PDFs. `Library::delete_book` removes
    a book's bookmarks with its row.
- `Library::open()` runs `migrate_legacy_layout()` on every start, moving books
  from the old flat `books/` + `covers/` layout.

## IPC surface

Frontend never touches the filesystem directly; everything goes through
commands in `lib.rs` (`get_app_state`, `set_library`, `get_books`,
`import_files`, `import_folder`, `import_from_calibre`, `delete_book`,
`update_book_metadata`, `open_book`, `get_progress`, `save_progress`,
`clear_progress`, `get_bookmarks`, `save_bookmark`, `delete_bookmark`,
`save_cover`, `get_devices`, `send_to_device`,
`list_device_books`, `eject_device`). All wrappers live in `src/lib/api.ts` —
add new commands there too, never inline `invoke` in components.

Long imports take a `Channel<ImportEvent>` and report progress as
`Progress | Imported | Skipped | Failed | Done`.

## Rules that were learned the hard way

1. **Never return raw bytes from a `#[tauri::command]`.** On macOS/iOS Tauri
   evaluates an `InvokeResponseBody::Raw` command result into the webview as a
   JSON array of numbers (`tauri/src/ipc/protocol.rs`), so `invoke()` resolves to
   `[80, 75, 3, 4, …]`, not an `ArrayBuffer`. `Vec<u8>` return values behave the
   same way.
2. **Don't stream a book payload over a `Channel` and expect it to be there when
   the command returns.** Payloads ≥ 1 KiB are parked in `ChannelDataIpcQueue`
   and fetched by a *second* async `invoke('plugin:__TAURI_CHANNEL__|fetch')`
   that Tauri evals into the page (`tauri/src/ipc/channel.rs`). The command's
   own response always wins that race, so the frontend saw zero chunks and
   foliate reported `File not found` (`view.js` throws that only for a 0-byte
   file). Channels are for progress events, not for file contents.
3. **Read book files over the asset protocol.**
   `readBookFile()` in `src/lib/api.ts` does
   `fetch(convertFileSrc(path))` → `File`. The library root is put in the asset
   scope in `open_initial_library()` / `set_library()`, and the CSP in
   `src-tauri/tauri.conf.json` must keep `asset: http://asset.localhost` in
   **`connect-src`** (that line is what makes fetching work; `img-src` only
   covers covers).
4. **foliate needs a `File`, not a `Blob`.** `makeBook()` destructures
   `{ name, type }` and calls `name.endsWith(...)`, so a nameless `Blob` throws
   `TypeError: undefined is not an object`. Keep the file name's extension.
5. **Book bytes live in the webview.** A fetched book is held in memory twice
   (blob + `File`), so fetch once per open and let it go when the reader closes.
6. Commands are `async fn`, and the blocking backend work inside them goes
   through `run_blocking()` — never block the UI thread, and never hold the
   `SharedState` mutex across an `.await`.
7. `progress.book_id` is a PRIMARY KEY, so opening a book in a smoke test
   overwrites the user's real position. Test on a scratch library; dev mode
   already defaults to `~/billy-scratch-library` via `config.dev.json`.

## Reader specifics (`src/components/reader-view.tsx`)

EPUB:

- `foliate-js` 1.0.1, imported as `foliate-js/view.js`, mounted as a
  `<foliate-view>` custom element sized `display:block; height:100%`.
- Flow (`paginated`/`scrolled`), theme (`default`/`paper`/`dark`) and font size
  persist in localStorage under `billy.reader.*`.
- Position comes back from the `relocate` event (`cfi` + `fraction`) and is
  saved through `save_progress`; `resumeCfi` is passed back in on open.
- Page numbers: the `relocate` detail carries `pageItem` (the book's
  publisher page list), `fraction` (book-wide) and `section` (current section
  index). The bottom pill shows the publisher's `Page <label>` when the book
  has a page list; otherwise pages are estimated Kindle-style from the book's
  text length and the current section's characters per page (smoothed across
  sections so the estimate does not jump every chapter) — reflowable EPUBs
  have no fixed pages, and the estimate shifts with font and window size like
  on those readers. Scrolled mode has no pages and shows a percentage.
  Display mode (off / on hover near the bottom edge / always) persists under
  `billy.reader.pageNumbers`, shared with the PDF reader; the toolbar button
  opens a dropdown with a checkmark on the active mode. Code lives in
  `src/hooks/use-page-number-mode.ts` and
  `src/components/reader-page-numbers.tsx`.
- Font size is injected as `html { font-size: X% !important }` plus a
  relative scale on the text elements (`p, li, div, … { font-size: 1em
  !important }`, headings in em). Load-bearing gotcha, verified with a
  computed-style probe: publisher stylesheets often set absolute keyword
  sizes on the text elements themselves (`p.indent { font-size: small }`),
  and WebKit computes those against the default size rather than the
  root's — so scaling only html/body left the Aa buttons appearing dead
  (html computed to 32px at 200% while the text never changed). sup/sub are
  deliberately left alone so footnotes keep the book's sizing.
- Search uses `view.search({ query })` from foliate; it yields `progress`,
  chapter groups (`{ label, subitems }`) and `'done'` while scanning sections
  lazily. Results appear in the left panel and clicking one calls `goTo(cfi)`.
  A click that lands while the scan is still running waits for the search task
  first — navigating mid-search otherwise loses the navigation and the first
  click appears dead.
- Match highlights: foliate draws search annotations as red outline boxes in
  a closed shadow root, so `ReaderView` overrides `view.addAnnotation` for
  `foliate-search:` values and passes `drawMatchHighlight`
  (`src/lib/foliate-search-highlight.ts`) to the overlayer's `add()`. The
  override must `await Promise.resolve()` before reading
  `renderer.getContents()`: on section load foliate dispatches
  `create-overlayer` before assigning the new renderer view, so a synchronous
  lookup finds the old section and silently drops the highlight (matches only
  show after navigating, never on the first load). Non-search annotations
  fall through to foliate's original method.
- Closing/leaving the search panel increments a run id, cancels the in-flight
  scan, calls `view.clearSearch()`, and waits for any previous search task
  before starting a new one — two concurrent `view.search()` calls on one
  view fight over the same annotation map.
- Bookmarks: `useBookmarks` loads/saves through `get_bookmarks`,
  `save_bookmark`, `delete_bookmark` (`src/hooks/use-bookmarks.ts`). The
  current location comes from `relocate` (`detail.cfi`, labelled by
  `detail.tocItem?.label ?? fraction%`); `BookmarksPanel` adds, lists, jumps
  and removes. The toolbar bookmark icon is filled when the current position
  is bookmarked.

PDF (`src/components/pdf-reader-view.tsx`):

- App routes `format === 'pdf'` to `PdfReaderView`; other formats still use the
  system opener. `src/lib/pdf.ts` owns the pdf.js worker setup shared with the
  cover renderer.
- Continuous scroll with one canvas per page, rendered by an
  `IntersectionObserver` (`rootMargin: 800px`) and cleared when far out of view.
  Pages are fitted to the window with a user zoom multiplier remembered per
  book (`billy.reader.pdfZoom.<bookId>`, seeded from the old global key on
  first open).
- Position is stored as `page:<n>` in `progress.cfi`, with
  `percent = page / numPages * 100`, so cards and the continue-reading row work
  the same as for EPUB.
- The same bottom position pill as the EPUB reader shows `Page <n> of <total>`
  (real page numbers here); the header keeps its own `n / total` readout
  between the prev/next buttons.
- Bookmarks use the same panel/hook as EPUB with `page:<n>` as the CFI and
  `Page <n>` as the label; jumping parses the page number and calls
  `goToPage`. Click-outside and Escape close the panel before the reader.
- PDF in-book search and a text layer/outline are not implemented yet.

## Device layer (`src-tauri/src/devices.rs`)

Volume scan against a profile table (Kobo / Kindle / Xteink / generic) with
per-family native cover size, KEPUB flag, accepted formats and upload folder
(`Books/` for Xteink, `documents/` for Kindle, volume root for the rest).
Optional Calibre-style `Last, First/` author folders, which Xteink cannot see
because its shelf only lists files directly inside `Books/` — the Settings UI
warns about that combination.

## Frontend conventions

- Path alias `@/` → `src/`; `cn` is a package providing `cn()`.
- Cmd+K opens `src/components/search-palette.tsx`. `App.tsx` owns the filter
  state and derives the filtered book list; the palette renders those results
  inside the dialog over the standard dimmed, blurred dialog backdrop, which
  is fine because the background is not the result surface. Filter menus close
  after selection and return focus to the search input so keyboard flow
  continues.
- shadcn/ui components live in `src/components/ui/` and are not edited by hand
  without reason.
- App shell is `h-svh` with `overflow-hidden`; the library scrolls inside
  `<main className="min-h-0 flex-1 overflow-y-auto overscroll-none">`.
  `html, body` are `overscroll-none` with body `overflow-hidden`, so the
  header/footer stay pinned and the WebView never rubber-bands past them.
- Settings uses `src/components/settings-dialog.tsx` (the same top-anchored
  `Dialog` pattern and blurred backdrop as the Cmd+K palette), not a side
  `Sheet`. The `Sheet` is still used for the book details sidebar.
- `usePersistentState` wraps localStorage for view preferences.
- Toasts via `sonner`; errors say what failed.
