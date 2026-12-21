# billy roadmap

Working file for what's built, what's next, and research notes for bigger
features. Check items off as they ship.

Companion docs: [STATUS.md](STATUS.md) for what is verified today and what is
known broken, [ARCHITECTURE.md](ARCHITECTURE.md) for the code map and the
non-obvious rules, and [ACSM_DRM_RESEARCH.md](ACSM_DRM_RESEARCH.md) for the
parked ACSM/Adobe DRM and conversion research.

## Done

- [x] Library storage in `~/Billy Library`, Calibre-style per-book folders
      (`Author/Title (id)/Title - Author.ext` + `cover.jpg`)
- [x] Import files/folders: EPUB (title, author, year, cover) and PDF
      (title, author)
- [x] Import from Calibre (`metadata.db`, covers, pubdate backfill on rerun)
- [x] Grid + list views, grid density, sort (author/title/recent/year)
- [x] Command palette (Cmd+K): live book results inside the palette (cover,
      author, progress, format, on-device marker), keyboard navigation
      (`↑`/`↓`, Enter for details, `⌘Enter` to read), compact filter menus and
      removable active-filter chips for author/format/status/year/device over a
      dimmed, blurred library backdrop
- [x] Book details sidebar with reveal-in-folder
- [x] Settings dialog: theme (system/light/dark), layout, sort, library
      (top-anchored modal matching the Cmd+K palette)
- [x] Continue reading panel with its own background, percentage on Continue
      reading cards, explicit In progress badge in the library/list, and a
      header Clear button when filters are active
- [x] Native-feeling chrome: overlay titlebar, drag region, dark mode
- [x] In-app EPUB reader (foliate-js): paginated, TOC, font size, position
      restore, immersive full-window layout
- [x] Reading progress in billy.db (travels with the library folder),
      continue-reading panel, card/list indicators, completed status
- [x] Calibre migration: read status from a boolean custom column
      (#read / #finished / #done / #completed) carried over as completed;
      first-run "Migrate from Calibre" offer when ~/Calibre Library exists

## Phase 1 — Library management

- [x] Delete books (remove row + files, confirm dialog)
- [x] Edit book metadata (title, author, year; rename folder/file to match)
- [x] Open with system reader (opener plugin, one command + permission)

## Phase 2 — Reading

- [x] In-app EPUB reader — foliate-js (npm 1.0.1), paginated, TOC sidebar,
      font-size controls, keyboard nav, per-book position saved to `billy.db`
- [x] Reader reads book files over the asset protocol (`fetch` +
      `convertFileSrc`) instead of shipping bytes through an IPC `Channel`,
      which resolved before the data arrived and opened an empty file
      ("File not found")
- [x] Replace the details-sheet "Open" button with the in-app reader (EPUB
      and PDF open in-app as "Read"; other formats still hand off to the
      system)
- [x] PDF cover rendering from page 1 (pdf.js in the webview, saved via a
      `save_cover` command — no native PDF dependency; auto-backfills PDFs
      without covers)
- [x] Reader polish: scrolled mode toggle, reading theme (default/paper/dark
      with matching chrome)
- [x] Page numbers in both readers: bottom-center pill with off / on hover at
      the bottom edge / always, chosen from a reader-toolbar dropdown (EPUB
      shows the publisher page list when present, else Kindle-style estimated
      pages; scrolled mode shows a percentage)
- [x] Reader polish: bookmarks and search within book
  - Bookmarks in both readers: positions saved in `billy.db` (`bookmarks`
    table), left-side panel to add the current page, jump to a saved location,
    or remove it.
  - Search inside EPUBs: book-wide search via `foliate-js`, results grouped by
    chapter with excerpts, click to jump, match highlights drawn as
    selection-style amber rectangles; highlights clear when the panel closes.

### PDF reader

- [x] Read PDFs in the app with pdf.js: continuous scroll, lazy per-page
      canvas rendering, page navigation, zoom, and position restore
      (`page:<n>` in `progress.cfi`)
- [ ] PDF text layer (selection), in-document search, and outline/TOC
- [x] PDF reader: remember zoom per book rather than globally
- [x] PDF bookmarks (page:<n> positions, same panel as EPUB)

## Phase 3 — Send to e-reader

- [x] Detect connected e-readers (volume scan with per-family markers)
- [x] Copy selected book to device via context menu ("Send to Kobo")
- [x] On-device highlighting (scan + fuzzy title match, handles Calibre's
      title-sorted on-device names)
- [x] KEPUB conversion for Kobos (Rust kepubifier: Kobo spans injected into
      content documents, `.kepub.epub` output; toggle in settings)
- [x] Safe eject from within billy (device chip → `diskutil eject`)
- [ ] "On device" tracking persisted in billy.db (currently re-scanned)
- [ ] MTP support via `mtp-rs` for USB-C Kindles
- [ ] Kindle format conversion (AZW3/MOBI — big, separate item)

## Parked

- [ ] In-app ACSM import, Adobe DRM removal, and ebook-to-EPUB conversion —
      research and design parked in
      [ACSM_DRM_RESEARCH.md](ACSM_DRM_RESEARCH.md). Interim workflow: convert
      owned ACSM files externally (e.g. the hosted
      <https://www.acsm-converter.com> service) to EPUB and import the EPUB
      into billy. The research points at a separate standalone helper rather
      than bloating billy or depending on Calibre.

---

## Research: send to e-reader

### How Calibre does it

Calibre's device layer (`src/calibre/devices/`) has two driver families:

- **usbms** — USB mass storage devices. The e-reader mounts as a filesystem
  volume; Calibre scans for known volume names/USB IDs and copies books into
  device-specific folders (e.g. Kindle `documents/`), plus writes metadata
  sidecars/caches so the device can index them.
- **mtp** — Media Transfer Protocol devices. Used for Android-ish devices.
  Since firmware 5.16.3 on the Kindle Scribe (and rolling out across USB-C
  Kindles), newer Kindles present MTP instead of mass storage. Calibre talks
  MTP via libmtp.

### Device landscape (macOS)

| Device class | Connection | For billy |
| --- | --- | --- |
| Kobo, PocketBook, older Kindles | Mounts as a volume (`/Volumes/KOBOeReader`, `/Volumes/Kindle`) | Easy: scan `/Volumes`, match known volume names, copy files |
| Newer USB-C Kindles (Scribe etc.) | MTP, does not mount | Needs an MTP implementation in Rust |
| Android with an e-reader app | MTP | Same MTP path, later |

Note: macOS Finder does not speak MTP natively (Android File Transfer is a
third-party helper app), so billy would need its own MTP stack for these
devices — which is fine in Tauri since we're not going through Finder.

### Rust MTP options

- **`mtp-rs`** — pure-Rust, async MTP/PTP. No C dependencies, claims up to 4x
  faster than libmtp, documented against Android phones and e-book readers.
  Best fit for the Tauri backend if it proves stable. (Caveat: the author
  notes it is heavily AI-assisted code; validate against a real device.)
- **`libmtp-rs`** — safe wrapper over battle-tested C `libmtp` (20+ years
  old). Requires linking the C library (homebrew dep on macOS, complicates
  bundling).
- Recommended: prototype with `mtp-rs`; fall back to `libmtp-rs` only if
  device support is flaky. USB backend on macOS is IOKit/usb — `nusb` (pure
  Rust USB) is what `mtp-rs` builds on.

### Format reality check

- Kobo/PocketBook read EPUB natively — copy works as-is.
- Kindle via USB wants AZW3/MOBI (EPUB over USB is not indexed). Amazon's
  Send-to-Kindle email service does accept EPUB. Without a conversion
  pipeline, "send to Kindle" is out of initial scope; conversion (Calibre's
  ebook-convert or a Rust transcoder) would be its own roadmap item.
- First milestone: Kobo-class devices (plain volume copy), which is where
  USB mass storage makes everything easy.

### Suggested implementation order

1. Volume scanner: list mounted volumes, match against a table of known
   e-reader volume names (extensible in settings), show "Send to <device>"
   when one is connected.
2. Copy + eject (diskutil or unmount via std APIs) with progress events
   through the existing channel pattern.
3. MTP support via `mtp-rs` for USB-C Kindles.
4. "On device" tracking + device management UI.
5. Kindle format conversion (big, separate item).
