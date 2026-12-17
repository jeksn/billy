use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use uuid::Uuid;

use crate::cover::{self, CoverOutcome, CoverSpec, Fit};
use crate::db;
use crate::error::AppError;
use crate::formats;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Book {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
    pub format: String,
    /// Absolute path to the cover image, served to the frontend via the asset protocol.
    pub cover: Option<String>,
    /// Absolute path to the book file itself.
    pub path: String,
    pub year: Option<i64>,
    pub file_size: u64,
    pub imported_at: String,
}

#[derive(Clone, Serialize)]
#[serde(tag = "event", content = "data")]
pub enum ImportEvent {
    Progress {
        current: u32,
        total: u32,
        file: String,
    },
    Imported {
        book: Book,
    },
    Skipped {
        file: String,
        reason: String,
    },
    Failed {
        file: String,
        error: String,
    },
    Done {
        imported: u32,
        skipped: u32,
        failed: u32,
    },
}

pub enum ImportOneError {
    Skipped(String),
    Failed(String),
}

pub struct Library {
    pub root: PathBuf,
    conn: Connection,
}

const SUPPORTED: [&str; 2] = ["epub", "pdf"];
const UNKNOWN_AUTHOR: &str = "Unknown Author";

/// Per-device upload options, resolved by the frontend from the device's
/// profile and the user's overrides.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendOptions {
    /// Convert EPUBs to KEPUB. Only meaningful for Kobos.
    pub kepub: bool,
    /// File books into Calibre-style "Last, First" author folders.
    pub author_folders: bool,
    /// Target cover size; `None` leaves the cover untouched.
    pub cover_width: Option<u32>,
    pub cover_height: Option<u32>,
    /// "crop", "stretch", or "fit".
    #[serde(default)]
    pub cover_fit: String,
}

impl SendOptions {
    fn cover_spec(&self, format: &str) -> Option<CoverSpec> {
        if format != "epub" {
            return None
        }
        let width = self.cover_width?;
        let height = self.cover_height?;
        if width == 0 || height == 0 {
            return None
        }
        Some(CoverSpec {
            width,
            height,
            fit: Fit::parse(&self.cover_fit),
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendResult {
    pub path: String,
    /// Something the user should know about this send, if anything.
    pub warning: Option<String>,
}

/// Write `source` to `target`, resizing the cover when a spec is given.
/// Falls back to a plain copy whenever the cover can't be rewritten, so a
/// send never fails over a cosmetic problem.
fn write_book(
    source: &Path,
    target: &Path,
    cover: Option<CoverSpec>,
) -> Result<CoverOutcome, AppError> {
    if let Some(spec) = cover {
        let outcome = cover::rewrite(source, target, spec)?;
        if matches!(outcome, CoverOutcome::Rewritten) {
            return Ok(outcome)
        }
        fs::copy(source, target)?;
        return Ok(outcome)
    }
    fs::copy(source, target)?;
    Ok(CoverOutcome::NoCover)
}

fn note_cover(outcome: &CoverOutcome, warning: &mut Option<String>) {
    let CoverOutcome::Skipped(reason) = outcome else {
        return
    };
    let message = format!("Cover left as-is: {reason}");
    *warning = Some(match warning.take() {
        Some(existing) => format!("{existing} {message}"),
        None => message,
    });
}

/// Warn when the reader can't open the format at all, so a send that will
/// never show up on the device isn't a silent success.
fn format_warning(kind: &str, format: &str) -> Option<String> {
    let supported: &[&str] = match kind {
        "xteink" => &["epub", "txt", "xtc", "xtch"],
        "kobo" => &["epub", "pdf"],
        "kindle" => &["epub", "pdf", "mobi", "azw3"],
        _ => return None,
    };
    if supported.contains(&format) {
        return None
    }
    Some(match kind {
        "xteink" => format!(
            "Xteink readers open EPUB and TXT only — this {format} was copied but won't appear on the shelf."
        ),
        _ => format!("{kind} readers may not open {format} files."),
    })
}

impl Library {
    pub fn open(root: PathBuf) -> Result<Self, AppError> {
        if !root.is_dir() {
            return Err(AppError::msg("the library path is not a folder"));
        }
        let conn = Connection::open(root.join("billy.db"))?;
        db::migrate(&conn)?;
        let library = Library { root, conn };
        library.migrate_legacy_layout()?;
        Ok(library)
    }

    pub fn count(&self) -> Result<u32, AppError> {
        db::count_books(&self.conn)
    }

    /// Delete a book: remove its file, cover, and (now-empty) folder, then
    /// the database row. Missing files are tolerated so a delete always
    /// removes the row.
    pub fn delete_book(&self, id: &str) -> Result<(), AppError> {
        let row = db::get_book(&self.conn, id)?
            .ok_or_else(|| AppError::msg("book not found"))?;

        let file = self.root.join(&row.file_path);
        if file.exists() {
            fs::remove_file(&file)?;
        }

        let old_dir = file.parent().map(|p| p.to_path_buf());
        if let Some(cover) = row.cover_path.as_deref() {
            let cover_path = self.root.join(cover);
            if cover_path.exists() {
                fs::remove_file(&cover_path)?;
            }
        }
        if let Some(dir) = old_dir {
            // Only removes the folder if this book was its last file.
            let _ = fs::remove_dir(dir);
        }

        db::delete_book(&self.conn, id)?;
        db::delete_progress(&self.conn, id)?;
        db::delete_bookmarks(&self.conn, id)?;
        Ok(())
    }

    pub fn get_progress(&self) -> Result<Vec<db::ProgressRow>, AppError> {
        db::get_progress(&self.conn)
    }

    pub fn save_progress(
        &self,
        book_id: &str,
        cfi: Option<&str>,
        percent: i64,
        at: i64,
    ) -> Result<(), AppError> {
        db::upsert_progress(&self.conn, book_id, cfi, percent, at)
    }

    pub fn clear_progress(&self, book_id: &str) -> Result<(), AppError> {
        db::delete_progress(&self.conn, book_id)
    }

    pub fn list_bookmarks(&self, book_id: &str) -> Result<Vec<db::BookmarkRow>, AppError> {
        db::list_bookmarks(&self.conn, book_id)
    }

    pub fn save_bookmark(
        &self,
        book_id: &str,
        cfi: &str,
        label: &str,
        created_at: i64,
    ) -> Result<(), AppError> {
        db::upsert_bookmark(&self.conn, book_id, cfi, label, created_at)
    }

    pub fn delete_bookmark(&self, book_id: &str, cfi: &str) -> Result<(), AppError> {
        db::delete_bookmark(&self.conn, book_id, cfi)
    }

    /// Write a rendered cover image into the book's folder and point the
    /// database row at it. Any previous cover file is removed.
    pub fn save_cover(&self, book_id: &str, bytes: &[u8]) -> Result<(), AppError> {
        let row = db::get_book(&self.conn, book_id)?
            .ok_or_else(|| AppError::msg("book not found"))?;
        let dir_rel = row
            .file_path
            .rsplit_once('/')
            .map(|(dir, _)| dir.to_string())
            .ok_or_else(|| AppError::msg("book file path has no folder"))?;
        let rel = format!("{dir_rel}/cover.png");
        if let Some(old) = row.cover_path.as_deref() {
            if old != rel {
                let _ = fs::remove_file(self.root.join(old));
            }
        }
        fs::write(self.root.join(&rel), bytes)?;
        db::update_book_paths(&self.conn, book_id, &row.file_path, Some(&rel))?;
        Ok(())
    }

    /// Copy a book file onto a mounted e-reader volume.
    ///
    /// The per-device options decide the shape of the copy: EPUBs sent to a
    /// Kobo can be converted to KEPUB on the way, books can be filed into
    /// per-author folders (Calibre-style) instead of the volume root, and the
    /// cover image can be resized to the reader's screen so it fills it.
    pub fn send_to_device(
        &self,
        book_id: &str,
        volume: &Path,
        kind: &str,
        options: &SendOptions,
    ) -> Result<SendResult, AppError> {
        let row = db::get_book(&self.conn, book_id)?;
        let row = row.ok_or_else(|| AppError::msg("book not found"))?;
        let source = self.root.join(&row.file_path);
        if !source.exists() {
            return Err(AppError::msg("book file is missing from the library"));
        }

        // The device family decides where its shelf looks for books — the
        // Xteink only reads `Books/`, Kindle only `documents/`, Kobo the
        // volume root. Author folders, when enabled, live inside that.
        let base_dir = crate::devices::target_dir(volume, kind);
        fs::create_dir_all(&base_dir)?;
        let target_dir = if options.author_folders {
            let author = row.author.as_deref().unwrap_or("Unknown Author");
            let folder = crate::devices::author_folder_name(&base_dir, author);
            base_dir.join(sanitize_component(&folder))
        } else {
            base_dir
        };
        fs::create_dir_all(&target_dir)?;

        let base = row
            .file_path
            .rsplit('/')
            .next()
            .unwrap_or("book.epub")
            .to_string();

        let cover = options.cover_spec(row.format.as_str());
        let mut warning = format_warning(kind, &row.format);

        let target = if options.kepub && kind == "kobo" && row.format == "epub" {
            let stem = base.strip_suffix(".epub").unwrap_or(&base);
            let target = target_dir.join(format!("{stem}.kepub.epub"));
            // Convert into a scratch file first: the cover rewrite reads the
            // whole EPUB, so it needs a finished KEPUB to work from.
            let scratch = std::env::temp_dir().join(format!("billy-{}.epub", Uuid::new_v4()));
            crate::kepub::convert_epub(&source, &scratch)?;
            let outcome = write_book(&scratch, &target, cover);
            let _ = fs::remove_file(&scratch);
            let outcome = outcome?;
            note_cover(&outcome, &mut warning);
            target
        } else {
            let target = target_dir.join(&base);
            let outcome = write_book(&source, &target, cover)?;
            note_cover(&outcome, &mut warning);
            target
        };

        Ok(SendResult {
            path: target.to_string_lossy().into_owned(),
            warning,
        })
    }

    /// Update title/author/year, moving the book's folder and file to match
    /// the new metadata.
    pub fn update_metadata(
        &self,
        id: &str,
        title: &str,
        author: Option<&str>,
        year: Option<i64>,
    ) -> Result<Book, AppError> {
        let row = db::get_book(&self.conn, id)?
            .ok_or_else(|| AppError::msg("book not found"))?;
        let title = title.trim();
        if title.is_empty() {
            return Err(AppError::msg("title cannot be empty"));
        }
        let author = author.map(str::trim).filter(|a| !a.is_empty());

        let old_dir_rel = row
            .file_path
            .rsplit_once('/')
            .map(|(dir, _)| dir.to_string())
            .unwrap_or_default();
        let new_dir_rel = book_dir_rel(id, title, author);
        let new_file_rel =
            format!("{}/{}", new_dir_rel, file_name_rel(title, author, &row.format));

        let mut file_rel = row.file_path.clone();
        let mut cover_rel = row.cover_path.clone();

        if new_file_rel != row.file_path {
            fs::create_dir_all(self.root.join(&new_dir_rel))?;
            fs::rename(
                self.root.join(&row.file_path),
                self.root.join(&new_file_rel),
            )?;
            if let Some(cover) = row.cover_path.as_deref() {
                let cover_ext = cover.rsplit('.').next().unwrap_or("jpg");
                let new_cover = format!("{new_dir_rel}/cover.{cover_ext}");
                let old_cover = self.root.join(cover);
                if old_cover.exists() {
                    fs::rename(&old_cover, self.root.join(&new_cover))?;
                }
                cover_rel = Some(new_cover);
            }
            if old_dir_rel != new_dir_rel {
                let _ = fs::remove_dir(self.root.join(&old_dir_rel));
            }
            file_rel = new_file_rel;
        }

        db::update_book_metadata(
            &self.conn,
            id,
            title,
            author,
            year,
            &file_rel,
            cover_rel.as_deref(),
        )?;

        let updated = db::get_book(&self.conn, id)?
            .ok_or_else(|| AppError::msg("book disappeared during update"))?;
        Ok(self.row_to_book(updated))
    }

    pub fn list_books(&self) -> Result<Vec<Book>, AppError> {
        Ok(db::list_books(&self.conn)?
            .into_iter()
            .map(|row| self.row_to_book(row))
            .collect())
    }

    fn row_to_book(&self, row: db::BookRow) -> Book {
        Book {
            id: row.id,
            title: row.title,
            author: row.author,
            format: row.format,
            cover: row
                .cover_path
                .map(|p| self.root.join(p).to_string_lossy().into_owned()),
            path: self
                .root
                .join(&row.file_path)
                .to_string_lossy()
                .into_owned(),
            year: row.year,
            file_size: row.file_size,
            imported_at: row.imported_at,
        }
    }

    pub fn import_files(&self, paths: Vec<PathBuf>, on_event: &Channel<ImportEvent>) {
        let total = paths.len() as u32;
        let mut imported = 0;
        let mut skipped = 0;
        let mut failed = 0;

        for (i, path) in paths.iter().enumerate() {
            let file = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.to_string_lossy().into_owned());
            let _ = on_event.send(ImportEvent::Progress {
                current: i as u32 + 1,
                total,
                file: file.clone(),
            });

            match self.import_one(path) {
                Ok(book) => {
                    imported += 1;
                    let _ = on_event.send(ImportEvent::Imported { book });
                }
                Err(ImportOneError::Skipped(reason)) => {
                    skipped += 1;
                    let _ = on_event.send(ImportEvent::Skipped { file, reason });
                }
                Err(ImportOneError::Failed(error)) => {
                    failed += 1;
                    let _ = on_event.send(ImportEvent::Failed { file, error });
                }
            }
        }

        let _ = on_event.send(ImportEvent::Done {
            imported,
            skipped,
            failed,
        });
    }

    fn import_one(&self, path: &Path) -> Result<Book, ImportOneError> {
        let ext = path
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .ok_or_else(|| ImportOneError::Skipped("file has no extension".into()))?;

        if !SUPPORTED.contains(&ext.as_str()) {
            return Err(ImportOneError::Skipped(format!(
                "unsupported format: {ext}"
            )));
        }

        let meta = formats::extract(path, &ext)
            .map_err(|e| ImportOneError::Failed(e.to_string()))?;

        let title = meta
            .title
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| {
                path.file_stem()
                    .map(|s| s.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "Untitled".into())
            });
        let author = meta
            .author
            .map(|a| a.trim().to_string())
            .filter(|a| !a.is_empty());

        let cover = meta
            .cover
            .as_deref()
            .zip(meta.cover_ext.as_deref());
        self.store_book(
            path,
            &title,
            author.as_deref(),
            &ext,
            cover,
            meta.year,
            false,
        )
    }

    /// Shared import path: duplicate check, copy into the library layout,
    /// cover write, DB insert. Used by file imports and the Calibre importer.
    ///
    /// When the book already exists, `year` is backfilled onto the existing
    /// row if it is missing one, then the import is reported as skipped.
    fn store_book(
        &self,
        source: &Path,
        title: &str,
        author: Option<&str>,
        format: &str,
        cover: Option<(&[u8], &str)>,
        year: Option<i64>,
        completed: bool,
    ) -> Result<Book, ImportOneError> {
        let failed = |e: std::io::Error| ImportOneError::Failed(e.to_string());

        if let Some(duplicate_id) = db::find_duplicate(&self.conn, title, author, format)
            .map_err(|e| ImportOneError::Failed(e.to_string()))?
        {
            if let Some(year) = year {
                db::update_book_year(&self.conn, &duplicate_id, year)
                    .map_err(|e| ImportOneError::Failed(e.to_string()))?;
            }
            // Backfill completed status onto an existing book that has none.
            if completed {
                let existing = db::get_progress_for(&self.conn, &duplicate_id)
                    .map_err(|e| ImportOneError::Failed(e.to_string()))?;
                if existing.is_none() {
                    db::upsert_progress(
                        &self.conn,
                        &duplicate_id,
                        None,
                        100,
                        crate::now_ms(),
                    )
                    .map_err(|e| ImportOneError::Failed(e.to_string()))?;
                }
            }
            return Err(ImportOneError::Skipped(
                "already in the library".into(),
            ));
        }

        let id = Uuid::new_v4().to_string();
        let file_size = fs::metadata(source).map(|m| m.len()).map_err(failed)?;

        let dir_rel = book_dir_rel(&id, title, author);
        let file_rel = format!("{}/{}", dir_rel, file_name_rel(title, author, format));
        fs::create_dir_all(self.root.join(&dir_rel)).map_err(failed)?;

        fs::copy(source, self.root.join(&file_rel)).map_err(failed)?;

        let cover_path = cover.and_then(|(bytes, ext)| {
            let rel = format!("{dir_rel}/cover.{ext}");
            fs::write(self.root.join(&rel), bytes).is_ok().then_some(rel)
        });

        let new_book = db::NewBook {
            id: id.clone(),
            title: title.to_string(),
            author: author.map(String::from),
            format: format.to_string(),
            file_path: file_rel,
            cover_path,
            year,
            file_size,
        };
        db::insert_book(&self.conn, &new_book)
            .map_err(|e| ImportOneError::Failed(e.to_string()))?;
        if completed {
            db::upsert_progress(&self.conn, &id, None, 100, crate::now_ms())
                .map_err(|e| ImportOneError::Failed(e.to_string()))?;
        }

        Ok(Book {
            id,
            title: title.to_string(),
            author: author.map(String::from),
            format: format.to_string(),
            cover: None,
            path: self
                .root
                .join(&new_book.file_path)
                .to_string_lossy()
                .into_owned(),
            year,
            file_size,
            imported_at: String::new(),
        })
    }

    pub fn import_calibre(
        &self,
        calibre_root: &Path,
        books: Vec<crate::calibre::CalibreBook>,
        on_event: &Channel<ImportEvent>,
    ) {
        let total = books.len() as u32;
        let mut imported = 0;
        let mut skipped = 0;
        let mut failed = 0;

        for (i, book) in books.iter().enumerate() {
            let label = format!("{} ({})", book.title, book.format);
            let _ = on_event.send(ImportEvent::Progress {
                current: i as u32 + 1,
                total,
                file: label.clone(),
            });

            match self.import_calibre_one(calibre_root, book) {
                Ok(book) => {
                    imported += 1;
                    let _ = on_event.send(ImportEvent::Imported { book });
                }
                Err(ImportOneError::Skipped(reason)) => {
                    skipped += 1;
                    let _ = on_event.send(ImportEvent::Skipped {
                        file: label,
                        reason,
                    });
                }
                Err(ImportOneError::Failed(error)) => {
                    failed += 1;
                    let _ = on_event.send(ImportEvent::Failed {
                        file: label,
                        error,
                    });
                }
            }
        }

        let _ = on_event.send(ImportEvent::Done {
            imported,
            skipped,
            failed,
        });
    }

    fn import_calibre_one(
        &self,
        calibre_root: &Path,
        entry: &crate::calibre::CalibreBook,
    ) -> Result<Book, ImportOneError> {
        let source = calibre_root
            .join(&entry.dir)
            .join(format!("{}.{}", entry.file_stem, entry.format));
        if !source.exists() {
            return Err(ImportOneError::Failed(
                "book file missing in the Calibre library".into(),
            ));
        }

        let author = entry
            .author
            .as_deref()
            .map(str::trim)
            .filter(|a| !a.is_empty());

        let cover = calibre_cover(calibre_root, entry, &source);
        let cover_ref = cover
            .as_ref()
            .map(|(bytes, ext)| (bytes.as_slice(), ext.as_str()));

        self.store_book(
            &source,
            &entry.title,
            author,
            &entry.format,
            cover_ref,
            entry.year,
            entry.completed,
        )
    }

    /// Move books from the old flat layout (`books/<id>.<ext>` +
    /// `covers/<id>.<ext>`) into the per-book folder layout. Runs on every
    /// open; rows already migrated are skipped because their paths no longer
    /// start with `books/` or `covers/`.
    fn migrate_legacy_layout(&self) -> Result<(), AppError> {
        let rows = db::list_books(&self.conn)?;
        for row in rows {
            let legacy_book = row.file_path.starts_with("books/");
            let legacy_cover = row
                .cover_path
                .as_deref()
                .is_some_and(|p| p.starts_with("covers/"));
            if !legacy_book && !legacy_cover {
                continue;
            }

            let dir_rel = book_dir_rel(&row.id, &row.title, row.author.as_deref());
            fs::create_dir_all(self.root.join(&dir_rel))?;

            let mut new_file_path = row.file_path.clone();
            if legacy_book {
                let src = self.root.join(&row.file_path);
                if src.exists() {
                    let ext = row
                        .file_path
                        .rsplit('.')
                        .next()
                        .unwrap_or(&row.format)
                        .to_string();
                    let dest_rel =
                        format!("{}/{}", dir_rel, file_name_rel(&row.title, row.author.as_deref(), &ext));
                    fs::rename(&src, self.root.join(&dest_rel))?;
                    new_file_path = dest_rel;
                }
            }

            let mut new_cover_path = row.cover_path.clone();
            if let (true, Some(cover_rel)) = (legacy_cover, row.cover_path.as_deref()) {
                let src = self.root.join(cover_rel);
                if src.exists() {
                    let cover_ext = cover_rel.rsplit('.').next().unwrap_or("jpg");
                    let dest_rel = format!("{}/cover.{cover_ext}", dir_rel);
                    fs::rename(&src, self.root.join(&dest_rel))?;
                    new_cover_path = Some(dest_rel);
                }
            }

            db::update_book_paths(
                &self.conn,
                &row.id,
                &new_file_path,
                new_cover_path.as_deref(),
            )?;
        }
        // Remove the now-empty legacy folders; only succeeds when empty.
        let _ = fs::remove_dir(self.root.join("books"));
        let _ = fs::remove_dir(self.root.join("covers"));
        Ok(())
    }
}

/// Cover for a Calibre book: prefer Calibre's own `cover.jpg`; fall back to
/// extracting the cover from the EPUB itself.
fn calibre_cover(
    calibre_root: &Path,
    entry: &crate::calibre::CalibreBook,
    source: &Path,
) -> Option<(Vec<u8>, String)> {
    if entry.has_cover {
        let cover = calibre_root.join(&entry.dir).join("cover.jpg");
        if let Ok(bytes) = fs::read(cover) {
            return Some((bytes, "jpg".to_string()));
        }
    }
    if entry.format == "epub" {
        if let Ok(meta) = formats::extract(source, "epub") {
            if let (Some(bytes), Some(ext)) = (meta.cover, meta.cover_ext) {
                return Some((bytes, ext));
            }
        }
    }
    None
}

/// Calibre-style relative folder for one book: `Author/Title (short-id)`.
fn book_dir_rel(id: &str, title: &str, author: Option<&str>) -> String {
    let author = match author {
        Some(a) => sanitize_component(a),
        None => UNKNOWN_AUTHOR.to_string(),
    };
    let short_id: String = id.chars().take(8).collect();
    format!("{}/{} ({})", author, sanitize_component(title), short_id)
}

/// Calibre-style file name: `Title - Author.ext` (or `Title.ext`).
fn file_name_rel(title: &str, author: Option<&str>, ext: &str) -> String {
    let title = sanitize_component(title);
    match author {
        Some(a) => format!("{} - {}.{}", title, sanitize_component(a), ext),
        None => format!("{title}.{ext}"),
    }
}

/// Make a string safe to use as a single filesystem path component on all
/// desktop platforms: strip separators and reserved characters, collapse
/// whitespace, trim trailing dots/spaces, cap the length.
pub(crate) fn sanitize_component(input: &str) -> String {
    let mut out: String = input
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => ' ',
            other => other,
        })
        .collect();
    out = out.split_whitespace().collect::<Vec<_>>().join(" ");
    out = out.trim().trim_end_matches('.').to_string();
    if out.is_empty() {
        out = "Untitled".into();
    }
    if out.chars().count() > 100 {
        out = out.chars().take(100).collect();
    }
    out
}

/// Recursively collect EPUB and PDF files inside `dir`.
pub fn collect_supported_files(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            out.extend(collect_supported_files(&path));
        } else if let Some(ext) = path
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
        {
            if SUPPORTED.contains(&ext.as_str()) {
                out.push(path);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bookmarks_survive_updates_and_go_with_the_book() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-bookmarks");
        let _ = fs::remove_dir_all(&base);
        let (lib, id) = test_library(&base);

        lib.save_bookmark(&id, "epubcfi(/6/4!/4/2)", "Chapter One", 100)
            .unwrap();
        lib.save_bookmark(&id, "epubcfi(/6/6!/4/2)", "Chapter Two", 200)
            .unwrap();
        // The same position updates in place instead of duplicating.
        lib.save_bookmark(&id, "epubcfi(/6/4!/4/2)", "Chapter One, revisited", 300)
            .unwrap();

        let list = lib.list_bookmarks(&id).unwrap();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].cfi, "epubcfi(/6/6!/4/2)");
        assert_eq!(list[1].label, "Chapter One, revisited");
        assert_eq!(list[1].created_at, 300);
        // Bookmarks belong to one book only.
        assert!(lib.list_bookmarks("another-book").unwrap().is_empty());

        lib.delete_bookmark(&id, "epubcfi(/6/4!/4/2)").unwrap();
        assert_eq!(lib.list_bookmarks(&id).unwrap().len(), 1);

        lib.delete_book(&id).unwrap();
        assert!(lib.list_bookmarks(&id).unwrap().is_empty());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn book_serializes_with_camel_case_keys() {
        let book = Book {
            id: "id".into(),
            title: "Title".into(),
            author: Some("Author".into()),
            format: "epub".into(),
            cover: Some("/covers/x.jpg".into()),
            path: "/library/Author/Title (id)/Title - Author.epub".into(),
            year: Some(1999),
            file_size: 42,
            imported_at: "2026-10-26".into(),
        };
        let json = serde_json::to_value(&book).unwrap();
        assert!(json.get("fileSize").is_some(), "expected fileSize, got: {json}");
        assert!(json.get("importedAt").is_some(), "expected importedAt, got: {json}");
        assert!(json.get("file_size").is_none());
    }

    #[test]
    fn book_paths_are_calibre_style() {
        let dir = book_dir_rel(
            "39075f15-5c48-49b5-9f1c-6e252288c1f2",
            "The Great Test",
            Some("Ada Lovelace"),
        );
        assert_eq!(dir, "Ada Lovelace/The Great Test (39075f15)");

        let name = file_name_rel("The Great Test", Some("Ada Lovelace"), "epub");
        assert_eq!(name, "The Great Test - Ada Lovelace.epub");

        let name_no_author = file_name_rel("The Great Test", None, "pdf");
        assert_eq!(name_no_author, "The Great Test.pdf");

        let dir_no_author = book_dir_rel("abcdef12-0000", "Dune", None);
        assert_eq!(dir_no_author, "Unknown Author/Dune (abcdef12)");
    }

    #[test]
    fn sanitize_strips_unsafe_characters() {
        assert_eq!(sanitize_component("A/B: C*? \"<>|D.."), "A B C D");
        assert_eq!(sanitize_component("   "), "Untitled");
        let long = "x".repeat(300);
        assert_eq!(sanitize_component(&long).chars().count(), 100);
    }

    /// A minimal EPUB whose cover is a solid-colour PNG of `w`×`h`.
    fn write_test_epub(path: &Path, w: u32, h: u32) {
        use std::io::Write as _;
        use zip::write::SimpleFileOptions;
        use zip::{CompressionMethod, ZipWriter};

        let file = fs::File::create(path).unwrap();
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default();

        writer
            .start_file(
                "mimetype",
                options.compression_method(CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(b"application/epub+zip").unwrap();
        writer.start_file("META-INF/container.xml", options).unwrap();
        writer
            .write_all(
                br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#,
            )
            .unwrap();
        writer.start_file("OEBPS/content.opf", options).unwrap();
        writer
            .write_all(
                br#"<package><metadata/><manifest>
                     <item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>
                   </manifest></package>"#,
            )
            .unwrap();

        let image = image::RgbImage::from_pixel(w, h, image::Rgb([1, 2, 3]));
        let mut png = Vec::new();
        image
            .write_to(
                &mut std::io::Cursor::new(&mut png),
                image::ImageFormat::Png,
            )
            .unwrap();
        writer.start_file("OEBPS/cover.png", options).unwrap();
        writer.write_all(&png).unwrap();
        writer.finish().unwrap();
    }

    fn cover_size(path: &Path) -> (u32, u32) {
        use std::io::Read as _;
        let mut archive = zip::ZipArchive::new(fs::File::open(path).unwrap()).unwrap();
        let mut bytes = Vec::new();
        archive
            .by_name("OEBPS/cover.png")
            .unwrap()
            .read_to_end(&mut bytes)
            .unwrap();
        let image = image::load_from_memory(&bytes).unwrap();
        (image.width(), image.height())
    }

    /// Build a one-book library on disk and return it with the book's id.
    fn test_library(base: &Path) -> (Library, String) {
        let root = base.join("library");
        fs::create_dir_all(&root).unwrap();
        let lib = Library::open(root.clone()).unwrap();

        let rel = "Ada Lovelace/The Great Test (abc12345)/The Great Test - Ada Lovelace.epub";
        let file = root.join(rel);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        write_test_epub(&file, 600, 900);

        db::insert_book(
            &lib.conn,
            &db::NewBook {
                id: "abc12345".into(),
                title: "The Great Test".into(),
                author: Some("Ada Lovelace".into()),
                format: "epub".into(),
                file_path: rel.into(),
                cover_path: None,
                year: None,
                file_size: 1,
            },
        )
        .unwrap();

        (lib, "abc12345".to_string())
    }

    #[test]
    fn send_resizes_cover_and_files_by_author() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-send-cover");
        let _ = fs::remove_dir_all(&base);
        let device = base.join("device");
        fs::create_dir_all(&device).unwrap();
        let (lib, id) = test_library(&base);

        let result = lib
            .send_to_device(
                &id,
                &device,
                "xteink",
                &SendOptions {
                    kepub: false,
                    author_folders: true,
                    cover_width: Some(480),
                    cover_height: Some(800),
                    cover_fit: "fit".into(),
                },
            )
            .unwrap();

        assert!(result.warning.is_none(), "got: {:?}", result.warning);
        let target = PathBuf::from(&result.path);
        // Author folders live inside the device's own book folder.
        assert_eq!(
            target,
            device.join("Books/Lovelace, Ada/The Great Test - Ada Lovelace.epub")
        );
        // 2:3 letterboxed into 3:5 → 480×720.
        assert_eq!(cover_size(&target), (480, 720));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn send_lands_flat_in_the_xteink_books_folder() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-send-flat");
        let _ = fs::remove_dir_all(&base);
        let device = base.join("device");
        fs::create_dir_all(&device).unwrap();
        let (lib, id) = test_library(&base);

        let result = lib
            .send_to_device(
                &id,
                &device,
                "xteink",
                &SendOptions {
                    kepub: false,
                    author_folders: false,
                    cover_width: None,
                    cover_height: None,
                    cover_fit: "fit".into(),
                },
            )
            .unwrap();

        assert_eq!(
            PathBuf::from(&result.path),
            device.join("Books/The Great Test - Ada Lovelace.epub")
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn kobo_books_stay_at_the_volume_root() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-send-kobo");
        let _ = fs::remove_dir_all(&base);
        let device = base.join("device");
        fs::create_dir_all(&device).unwrap();
        let (lib, id) = test_library(&base);

        let result = lib
            .send_to_device(
                &id,
                &device,
                "kobo",
                &SendOptions {
                    kepub: false,
                    author_folders: true,
                    cover_width: None,
                    cover_height: None,
                    cover_fit: "fit".into(),
                },
            )
            .unwrap();

        assert_eq!(
            PathBuf::from(&result.path),
            device.join("Lovelace, Ada/The Great Test - Ada Lovelace.epub")
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn send_without_cover_options_copies_untouched() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-send-plain");
        let _ = fs::remove_dir_all(&base);
        let device = base.join("device");
        fs::create_dir_all(&device).unwrap();
        let (lib, id) = test_library(&base);

        let result = lib
            .send_to_device(
                &id,
                &device,
                "xteink",
                &SendOptions {
                    kepub: false,
                    author_folders: false,
                    cover_width: None,
                    cover_height: None,
                    cover_fit: "fit".into(),
                },
            )
            .unwrap();

        let target = PathBuf::from(&result.path);
        assert_eq!(target, device.join("Books/The Great Test - Ada Lovelace.epub"));
        assert_eq!(cover_size(&target), (600, 900));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn kepub_is_ignored_for_non_kobo_devices() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-send-kepub");
        let _ = fs::remove_dir_all(&base);
        let device = base.join("device");
        fs::create_dir_all(&device).unwrap();
        let (lib, id) = test_library(&base);

        let result = lib
            .send_to_device(
                &id,
                &device,
                "xteink",
                &SendOptions {
                    kepub: true,
                    author_folders: false,
                    cover_width: None,
                    cover_height: None,
                    cover_fit: "fit".into(),
                },
            )
            .unwrap();

        // No `.kepub.epub` suffix: the Xteink gets a plain EPUB.
        assert!(result.path.ends_with("The Great Test - Ada Lovelace.epub"));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn warns_when_the_reader_cannot_open_the_format() {
        assert!(format_warning("xteink", "pdf").is_some());
        assert!(format_warning("xteink", "epub").is_none());
        assert!(format_warning("kobo", "pdf").is_none());
        assert!(format_warning("generic", "pdf").is_none());
    }
}
