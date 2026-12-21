# ACSM, Adobe DRM, and conversion research

**Status: parked.** No ACSM, DRM-removal, or format-conversion code lives in
billy. This file records the research, the recommended separate-tool design,
and the interim workflow so the work can be picked up later without redoing
the investigation.

Interim workflow: convert an ACSM file you own with an external tool (for
example the hosted service at <https://www.acsm-converter.com>), then import
the resulting DRM-free EPUB into billy like any other book. Keep in mind that
the hosted service uploads the ACSM to a third party, and all DRM removal is
intended only for books you own and are legally allowed to read. A separate
standalone tool would keep that work off billy and local to the machine.

## What an ACSM actually is

An `.acsm` file is not an encrypted book. It is an Adobe Content Server
Message — a single-use fulfillment token that authorizes a device to request
the actual book from the bookstore/library's Adobe fulfillment service.

The full pipeline is:

1. Activate/register an Adobe device (anonymous activation works for many
   loans; some purchases are tied to an Adobe account).
2. Fulfill the ACSM token and download the Adobe-encrypted EPUB or PDF.
3. Remove the Adobe ADEPT DRM locally to get a normal EPUB/PDF.
4. Optionally convert the result to EPUB (for ACSM outputs this is usually
   unnecessary because the downloaded format is already EPUB or PDF).

Two operational facts matter more than they look:

- **The fulfillment token is single-use.** Killing a process after it has
  called `/Fulfill` but before the download finishes can permanently burn that
  ACSM; retries may come back as already fulfilled by another user/device.
- **Anonymous activation creates a reusable device.** Its credentials should
  be persisted with restrictive permissions, not regenerated on every import.

## Open-source landscape

| Project | What it does | Form / license | Fit |
| --- | --- | --- | --- |
| [chrisvariety/acsm-converter](https://github.com/chrisvariety/acsm-converter) | Converts `.acsm` to EPUB/PDF via libgourou, wrapped in a hosted web app | Python + Postgres + Docker, GPL-3.0 | Excellent reference; not a CLI/library |
| [libgourou](https://forge.soutade.fr/soutade/libgourou) | C++ implementation of Adobe ADEPT activation/fulfillment/decryption | C++, open source (verify exact license/version when picked up) | The actual engine to use in a helper |
| [noDRM/DeDRM_tools](https://github.com/noDRM/DeDRM_tools) | Removes Adobe ADEPT DRM from already-downloaded EPUB/PDF (`ineptepub.py`, `ineptpdf.py`, `adobekey.py`) | Python/Calibre plugin, GPL-3.0 | Reference for local DRM removal; requires ADE key extraction, not ACSM fulfillment |
| [Leseratte10/acsm-calibre-plugin](https://github.com/Leseratte10/acsm-calibre-plugin) (DeACSM) | Calibre plugin for Adobe activation and ACSM fulfillment, built on libgourou | Python/Calibre plugin, GPL-3.0 | Reference for activation/fulfillment behavior |
| [Calibre](https://github.com/kovidgoyal/calibre) (`ebook-convert`) | Converts MOBI/AZW3/PDF/HTML/etc. to EPUB | Large desktop app, GPL-3.0 | Optional external converter; not to be bundled |
| [KindleUnpack](https://github.com/kevinhendricks/KindleUnpack) | DRM-free AZW3/MOBI to EPUB | Python, open source | Optional conversion fallback |

There is no mature pure-Rust crate that does ACSM fulfillment or Adobe ADEPT
DRM removal. `zip`, `lopdf`, and the existing EPUB metadata parser can inspect
files, but not perform the activation protocol or decryption on their own.

## What `acsm-converter` does (verified from its source)

`chrisvariety/acsm-converter` is **not vendorable as a dependency**:

- It is a web service (Jinja templates + `scripts/server.py` + PostgreSQL),
  deployed with Docker. Postgres stores pending fulfillments/device caches.
- The libgourou source is **not included** in the repo; `vendor/README.md`
  says a local copy (libgourou 0.8.9-ish, commit `324c566`, plus uPDFParser and
  local patches) must be supplied at build time. Its patches add a few
  `acsmdownloader` options used by `server.py`.
- It is GPL-3.0. Copying its code into billy would bring GPL obligations into
  the app. It is better used as a reference, or the standalone helper itself
  can be GPL-3.0 under its own license.
- The hosted service's `llms.txt` asks automated clients not to submit files
  to its `/convert` endpoints; billy should never call the hosted service
  programmatically. The user can use it manually in a browser for now.

What is worth reusing is its **orchestration knowledge**:

- libgourou tools built from the C++ tree:
  `adept_activate`, `acsmdownloader`, `adept_remove`, `adept_loan_mgt`
  (plus uPDFParser; PDF decryption can also use libgourou's `pdf_ebx`-style
  code).
- Activation: `adept_activate --anonymous --output-dir <dir>` creates
  `device.xml`, `activation.xml`, and `devicesalt`.
- Fulfillment + download happen in one `acsmdownloader` process:
  `acsmdownloader --adept-directory <dir> --save-fulfillment <fulfillment.xml> <file.acsm>`.
  The fulfillment reply is written before the network download so a failed
  download can be retried without re-fulfilling.
- Decryption: `adept_remove` handles the downloaded EPUB/PDF locally (the
  hosted app also uses a WebAssembly PDF decrypt path built on uPDFParser).
- Their server maps Adobe/libgourou error codes (`E_ADEPT_*`, HTTP
  5xx, timeouts, rate limits) to actionable messages. Useful cases include:
  already fulfilled by another user/account, expired request/ACSM, missing
  license, provider/network timeout, and Adobe rate limiting.
- Safety choices: generous timeouts for activation/download/decrypt, graceful
  shutdown/drain so a process is not killed mid-fulfillment, serialized
  decryption (memory scales with book size), and credential caching keyed per
  user/provider.

One successful trial with an owned ACSM produced a regular EPUB; that file can
be imported into billy as-is. A fresh ACSM is needed for any future end-to-end
test, because the tested token's fulfillment is likely spent.

## Product decision: standalone helper, not a plugin

Keeping billy as a clean library manager + reader wins over:

- **A plugin inside billy:** drags optional DRM/activation dependencies,
  updates, security surface, and GPL licensing into the main app; a plugin
  framework is overkill for one use case.
- **Depending on Calibre:** exactly the heavyweight setup billy is trying to
  replace.
- **A thin companion CLI:** keeps billy unchanged, lets the helper fail/update
  independently, and keeps the hosted service out of the picture.

The recommended future shape is a separate repository/binary, working name
**`billy-tools`**, with its own GPL-3.0-compatible license:

- `billy-tools prepare <input> --out <dir>` — `.acsm`, Adobe-DRM EPUB/PDF, or
  pass-through clean EPUB/PDF → DRM-free EPUB/PDF in `--out`.
- `billy-tools convert <input> --to epub --out <dir>` — optional, delegates to
  an installed `ebook-convert` or KindleUnpack; never bundles Calibre.
- `billy-tools doctor` — reports activation state and available tools.
- Credentials live in `~/Library/Application Support/billy-tools` (0600),
  never in billy's config or database.

billy can later add a tiny optional setting that detects `billy-tools` and
offers to call it, but no billy code needs to know about ACSM, libgourou, or
DRM. The helper must validate outputs (EPUB zip opens, no
`META-INF/encryption.xml`/`rights.xml`) and clean temp directories on success
and failure.

## If this is picked up later

1. Build/validate libgourou (and uPDFParser) on macOS arm64; confirm
   `adept_activate`, `acsmdownloader`, `adept_remove`, and the PDF decrypt path
   with a fresh owned ACSM.
2. Scaffold `billy-tools` as a separate Rust CLI (or small wrapper) with
   `prepare`/`doctor`/optional `convert`, config dir, and clear exit codes.
3. Implement reusable anonymous activation and credential storage.
4. Implement the ACSM prepare pipeline with a unique temp workdir, saved
   fulfillment, generous timeouts, robust output-name detection, validation,
   and cleanup.
5. Handle the single-use token failure mode explicitly in errors and docs.
6. Support already-downloaded ADEPT EPUB/PDF using the appropriate local
   activation/decryption path; verify what libgourou requires for files not
   obtained through its own download.
7. Add optional external conversion; keep it clearly separated and report
   missing tools instead of bundling a converter.
8. Test with fixtures in unit tests and a manual end-to-end run against the
   scratch library (`~/billy-scratch-library`, never the real library), then
   import the resulting EPUB through billy and open it.

## Open decisions for later

- Separate repo (recommended) vs `tools/billy-tools` inside this repo with its
  own license.
- Anonymous activation only (matches the tested ACSM path) vs Adobe
  ID/account login for account-bound purchases.
- macOS arm64 first vs cross-platform releases from the start.
- Whether `convert` (PDF/MOBI/AZW3 → EPUB) belongs in `billy-tools` or stays
  out of scope; ACSM output itself does not need conversion to EPUB.

## References

- <https://github.com/chrisvariety/acsm-converter>
- <https://www.acsm-converter.com>
- <https://forge.soutade.fr/soutade/libgourou>
- <https://github.com/noDRM/DeDRM_tools>
- <https://github.com/Leseratte10/acsm-calibre-plugin>
- <https://github.com/kovidgoyal/calibre>
- <https://github.com/kevinhendricks/KindleUnpack>
- Epubor guide the user originally followed for Calibre setup:
  <https://www.epubor.com/how-to-download-acsm-files-with-calibre-acsm-plugin.html>
