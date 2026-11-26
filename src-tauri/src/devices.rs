use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde::Serialize;

use crate::error::AppError;

/// What billy knows about a family of e-readers: the native cover size, whether
/// KEPUB conversion applies, and which formats the reader can actually open.
/// The frontend uses the same numbers as defaults, so a device that reports a
/// profile needs no configuration to be sent to correctly.
struct Profile {
    kind: &'static str,
    label: &'static str,
    /// Native screen size, used as the default cover size.
    cover: Option<(u32, u32)>,
    /// Kobo-only: KEPUB spans drive reading stats and faster pagination.
    kepub: bool,
    formats: &'static [&'static str],
}

const KOBO: Profile = Profile {
    kind: "kobo",
    label: "Kobo",
    cover: Some((1072, 1448)),
    kepub: true,
    formats: &["epub", "pdf", "kepub"],
};

const KINDLE: Profile = Profile {
    kind: "kindle",
    label: "Kindle",
    cover: Some((1236, 1648)),
    kepub: false,
    formats: &["epub", "pdf", "mobi", "azw3"],
};

/// Xteink X3/X4/X4 Pro. Stock "Licorice" firmware opens EPUB and TXT only;
/// PDFs and comics have to be pre-rendered to XTC/XTCH.
const XTEINK: Profile = Profile {
    kind: "xteink",
    label: "Xteink",
    cover: Some((480, 800)),
    kepub: false,
    formats: &["epub", "txt", "xtc", "xtch"],
};

const GENERIC: Profile = Profile {
    kind: "generic",
    label: "E-reader",
    cover: None,
    kepub: false,
    formats: &["epub", "pdf"],
};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    /// Volume name as shown in Finder.
    pub name: String,
    /// Absolute mount path, e.g. /Volumes/KOBOeReader.
    pub path: String,
    /// Device family: "kobo", "kindle", "xteink", or "generic".
    pub kind: String,
    /// Human-friendly label for menus.
    pub label: String,
    /// Native screen size, used as the default cover size on upload.
    pub cover_width: Option<u32>,
    pub cover_height: Option<u32>,
    /// Whether KEPUB conversion applies to this family.
    pub kepub: bool,
    /// Formats the reader can open, so the UI can warn before a wasted send.
    pub formats: Vec<String>,
}

/// Scan mounted volumes and identify e-readers.
pub fn detect() -> Result<Vec<Device>, AppError> {
    let mut out = Vec::new();
    let entries = std::fs::read_dir("/Volumes")?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == "Macintosh HD" {
            continue
        }
        let Some(profile) = classify(&path, &name) else {
            continue
        };

        out.push(Device {
            name: name.clone(),
            path: path.to_string_lossy().into_owned(),
            kind: profile.kind.to_string(),
            // A generic volume is better identified by its own name.
            label: if profile.kind == "generic" {
                name
            } else {
                profile.label.to_string()
            },
            cover_width: profile.cover.map(|(w, _)| w),
            cover_height: profile.cover.map(|(_, h)| h),
            kepub: profile.kepub,
            formats: profile.formats.iter().map(|f| f.to_string()).collect(),
        });
    }
    Ok(out)
}

/// Match a mounted volume against the known device families. Marker folders
/// win over the volume name, because cards are often relabelled.
fn classify(path: &Path, name: &str) -> Option<&'static Profile> {
    let lower = name.to_lowercase();

    if path.join(".kobo").is_dir() || lower.contains("kobo") {
        return Some(&KOBO)
    }
    if path.join("system").is_dir() && path.join("documents").is_dir() {
        return Some(&KINDLE)
    }
    if lower.contains("kindle") {
        return Some(&KINDLE)
    }
    if is_xteink(path, &lower) {
        return Some(&XTEINK)
    }
    if lower.contains("pocketbook") || lower.contains("nook") {
        return Some(&GENERIC)
    }
    // Last resort: a writable external volume that actually holds books is a
    // candidate reader, so a card with an unfamiliar label still shows up
    // instead of silently disappearing from the toolbar.
    if is_external_writable(path) && has_ebook_files(path, 2) {
        return Some(&GENERIC)
    }
    None
}

/// Xteink cards carry the stock "Licorice" firmware's folders (`XTData`,
/// `XTCache`, `XTApps`, `Books`) or CrossPoint's `.crosspoint` directory.
fn is_xteink(path: &Path, lower_name: &str) -> bool {
    lower_name.contains("xteink")
        || lower_name.contains("x4 pro")
        || lower_name.contains("x4pro")
        || path.join(".crosspoint").is_dir()
        || path.join("Pushed Books").is_dir()
        || path.join("XTData").is_dir()
        || path.join("XTCache").is_dir()
        || path.join("XTApps").is_dir()
}

/// Whether a volume holds at least one ebook file within `depth` levels.
/// Keeps the generic fallback from flagging every USB stick and disk image.
fn has_ebook_files(dir: &Path, depth: usize) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false
    };
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue
        }
        if path.is_dir() {
            if depth > 0 {
                subdirs.push(path);
            }
            continue
        }
        if let Some(ext) = path.extension() {
            let ext = ext.to_string_lossy().to_lowercase();
            if DEVICE_BOOK_EXTENSIONS.contains(&ext.as_str()) {
                return true
            }
        }
    }
    subdirs
        .iter()
        .any(|subdir| has_ebook_files(subdir, depth.saturating_sub(1)))
}

/// Whether `diskutil` reports a writable external volume. Cached per mount
/// path: `detect()` runs on a poll, and spawning `diskutil` every few seconds
/// for every mounted volume would be wasteful.
fn is_external_writable(path: &Path) -> bool {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, bool>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(hit) = cache.lock().unwrap().get(path) {
        return *hit
    }

    let verdict = std::process::Command::new("diskutil")
        .arg("info")
        .arg(path)
        .output()
        .ok()
        .map(|out| {
            let text = String::from_utf8_lossy(&out.stdout);
            let mut external = false;
            let mut writable = true;
            let mut virtual_disk = false;
            for line in text.lines() {
                let line = line.trim();
                if let Some(rest) = line.strip_prefix("Device Location:") {
                    external = rest.trim().eq_ignore_ascii_case("External");
                } else if let Some(rest) = line.strip_prefix("Removable Media:") {
                    external |= rest.trim().eq_ignore_ascii_case("Yes");
                } else if let Some(rest) = line.strip_prefix("Read-Only Volume:") {
                    writable = rest.trim().eq_ignore_ascii_case("No");
                } else if let Some(rest) = line.strip_prefix("Virtual:") {
                    virtual_disk = rest.trim().eq_ignore_ascii_case("Yes");
                }
            }
            external && writable && !virtual_disk
        })
        .unwrap_or(false);

    cache.lock().unwrap().insert(path.to_path_buf(), verdict);
    verdict
}

/// Where books go on a given device family. Kobo indexes epubs from the
/// root of its storage; Kindle requires its documents folder; the Xteink
/// shelf reads the flat `Books` folder and ignores files elsewhere on the
/// card.
pub fn target_dir(volume: &Path, kind: &str) -> PathBuf {
    match kind {
        "kindle" => volume.join("documents"),
        "xteink" => volume.join("Books"),
        _ => volume.to_path_buf(),
    }
}

/// Validate that a path is a mount point under /Volumes.
pub fn is_mounted_volume(path: &Path) -> bool {
    path.starts_with("/Volumes") && path.is_dir()
}

/// The folder name for an author's books on a device, Calibre-style
/// ("Last, First"). Reuses an existing folder when the author already has
/// one under either naming form, so billy's sends land in the same folders
/// a previous Calibre setup created.
pub fn author_folder_name(volume: &Path, author: &str) -> String {
    let direct = normalize_name(author);
    let reversed = to_author_sort(author);
    let reversed_norm = normalize_name(&reversed);

    if let Ok(entries) = std::fs::read_dir(volume) {
        for entry in entries.flatten() {
            if !entry.path().is_dir() {
                continue
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue
            }
            let normalized = normalize_name(&name);
            if normalized == direct || normalized == reversed_norm {
                return name
            }
        }
    }

    reversed
}

/// "First Last" → "Last, First", matching Calibre's author_sort convention.
pub fn to_author_sort(author: &str) -> String {
    let tokens: Vec<&str> = author.split_whitespace().collect();
    match tokens.len() {
        0 => "Unknown Author".to_string(),
        1 => tokens[0].to_string(),
        n => format!("{}, {}", tokens[n - 1], tokens[..n - 1].join(" ")),
    }
}

fn normalize_name(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_alphanumeric() {
                c.to_lowercase().next().unwrap_or(c)
            } else {
                ' '
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn author_folder_prefers_existing_folder() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-device");
        let adorno = base.join("Adorno, Theodor");
        fs::create_dir_all(&adorno).unwrap();

        assert_eq!(
            author_folder_name(&base, "Theodor Adorno"),
            "Adorno, Theodor"
        );
        assert_eq!(author_folder_name(&base, "Jane Doe"), "Doe, Jane");
        assert_eq!(author_folder_name(&base, "Plato"), "Plato");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn author_sort_reverses_names() {
        assert_eq!(to_author_sort("Ursula K. Le Guin"), "Guin, Ursula K. Le");
        assert_eq!(to_author_sort("Plato"), "Plato");
        assert_eq!(to_author_sort(""), "Unknown Author");
    }

    #[test]
    fn xteink_markers_are_recognized() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-xteink");
        fs::create_dir_all(base.join("Pushed Books")).unwrap();

        assert!(is_xteink(&base, "no name"));
        assert!(is_xteink(&base, "xteink x4 pro"));

        // A plain card with no markers is only an Xteink by name.
        let plain = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-plain-card");
        fs::create_dir_all(&plain).unwrap();
        assert!(!is_xteink(&plain, "sandisk"));

        // Licorice's firmware folders are markers too.
        let licorice = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-licorice");
        fs::create_dir_all(licorice.join("XTData")).unwrap();
        assert!(is_xteink(&licorice, "no name"));

        let _ = fs::remove_dir_all(&base);
        let _ = fs::remove_dir_all(&plain);
        let _ = fs::remove_dir_all(&licorice);
    }

    #[test]
    fn finds_books_a_few_levels_down() {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-has-books");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("Lovelace, Ada")).unwrap();
        assert!(!has_ebook_files(&base, 2));

        fs::write(base.join("Lovelace, Ada/Book.epub"), b"x").unwrap();
        assert!(has_ebook_files(&base, 2));

        // Depth is bounded, so a deep tree doesn't turn every volume into a
        // device.
        let deep = Path::new(env!("CARGO_MANIFEST_DIR")).join("target/test-has-books-deep");
        let _ = fs::remove_dir_all(&deep);
        fs::create_dir_all(deep.join("a/b/c/d")).unwrap();
        fs::write(deep.join("a/b/c/d/Book.epub"), b"x").unwrap();
        assert!(!has_ebook_files(&deep, 2));

        let _ = fs::remove_dir_all(&base);
        let _ = fs::remove_dir_all(&deep);
    }
}

/// Walk a mounted e-reader volume and collect normalized base names of the
/// ebook files on it (lowercased, extension and `.kepub` suffix stripped),
/// so the library can mark which books are already on the device. Handles
/// both flat files and Calibre's author-folder layout.
pub fn list_book_names(volume: &Path) -> Result<Vec<String>, AppError> {
    let mut out = Vec::new();
    walk_volume(volume, &mut out);
    Ok(out)
}

/// Extensions that count as a book on a device. Covers every family billy
/// knows about, so a card holding Xteink `.xtc` pages or Kindle `.azw3`
/// files still marks the matching library book as on-device.
const DEVICE_BOOK_EXTENSIONS: [&str; 11] = [
    "epub", "kepub", "pdf", "mobi", "azw", "azw3", "txt", "xtc", "xtch", "fb2", "cbz",
];

fn walk_volume(dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        // Hidden dirs (.kobo, .adobe) and macOS AppleDouble files.
        if name.starts_with('.') || name.starts_with("._") {
            continue
        }
        if path.is_dir() {
            walk_volume(&path, out);
            continue
        }
        let Some(ext) = path
            .extension()
            .map(|e| e.to_string_lossy().to_lowercase())
        else {
            continue
        };
        if !DEVICE_BOOK_EXTENSIONS.contains(&ext.as_str()) {
            continue
        }
        let stem = path
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_default();
        let stem = stem.strip_suffix(".kepub").unwrap_or(stem.as_str());
        out.push(stem.trim().to_lowercase());
    }
}
