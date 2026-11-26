use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;

use image::imageops::FilterType;
use image::{DynamicImage, ImageFormat};
use quick_xml::events::Event;
use quick_xml::Reader;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::error::AppError;
use crate::formats;

/// How a cover that doesn't match the screen ratio is made to fill it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fit {
    /// Scale to cover the screen, then trim the overflow. No distortion.
    Crop,
    /// Scale to exactly the screen size, distorting the proportions.
    Stretch,
    /// Scale to fit inside the screen, leaving blank bars.
    Fit,
}

impl Fit {
    pub fn parse(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "stretch" => Fit::Stretch,
            "fit" => Fit::Fit,
            _ => Fit::Crop,
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct CoverSpec {
    pub width: u32,
    pub height: u32,
    pub fit: Fit,
}

/// What happened to the cover, so the caller can tell the user.
#[derive(Debug, Clone)]
pub enum CoverOutcome {
    /// The cover was resized and written into the target file.
    Rewritten,
    /// The book has no cover image; the caller should copy it unchanged.
    NoCover,
    /// A cover exists but could not be processed; the caller should copy the
    /// book unchanged and surface the reason.
    Skipped(String),
}

/// Rewrite the cover image inside an EPUB so it matches a device's screen.
///
/// E-ink readers draw the cover at its own pixel size, so a 2:3 publisher
/// cover leaves bars on a 3:5 panel (and a small cover stays small). Baking
/// the device's dimensions into the file is what makes the cover fill the
/// screen — the same thing Calibre's "Resize cover" does by hand.
///
/// The cover keeps its original file name and format (JPEG stays JPEG, PNG
/// stays PNG) so the OPF manifest and cover page need no rewriting.
pub fn rewrite(source: &Path, target: &Path, spec: CoverSpec) -> Result<CoverOutcome, AppError> {
    let file = File::open(source)?;
    let mut archive = ZipArchive::new(file)?;

    let Some(container) = read_entry(&mut archive, "META-INF/container.xml") else {
        return Ok(CoverOutcome::NoCover)
    };
    let container = String::from_utf8_lossy(&container).into_owned();
    let Some(opf_path) = formats::parse_container(&container) else {
        return Ok(CoverOutcome::NoCover)
    };
    let Some(opf) = read_entry(&mut archive, &opf_path) else {
        return Ok(CoverOutcome::NoCover)
    };
    let opf = String::from_utf8_lossy(&opf).into_owned();
    let Some(href) = formats::cover_href(&opf) else {
        return Ok(CoverOutcome::NoCover)
    };

    let declared = formats::resolve_opf_path(&opf_path, &formats::percent_decode(&href));
    let Some((entry_name, bytes)) = read_cover(&mut archive, &declared) else {
        return Ok(CoverOutcome::NoCover)
    };

    let image = match image::load_from_memory(&bytes) {
        Ok(image) => image,
        Err(error) => {
            return Ok(CoverOutcome::Skipped(format!(
                "could not read the cover image ({error})"
            )))
        }
    };

    let resized = fit(&image, spec);
    let encoded = match encode(&resized, &entry_name) {
        Ok(bytes) => bytes,
        Err(error) => {
            return Ok(CoverOutcome::Skipped(format!(
                "could not re-encode the cover ({error})"
            )))
        }
    };

    write_zip(&mut archive, target, &entry_name, &encoded)?;
    Ok(CoverOutcome::Rewritten)
}

fn fit(image: &DynamicImage, spec: CoverSpec) -> DynamicImage {
    let width = spec.width.max(1);
    let height = spec.height.max(1);
    match spec.fit {
        Fit::Stretch => image.resize_exact(width, height, FilterType::Lanczos3),
        Fit::Fit => image.resize(width, height, FilterType::Lanczos3),
        Fit::Crop => image.resize_to_fill(width, height, FilterType::Lanczos3),
    }
}

/// Encode in the format the entry name promises, so the OPF's media-type and
/// the cover page's `<img src>` stay valid.
fn encode(image: &DynamicImage, entry_name: &str) -> Result<Vec<u8>, AppError> {
    let lower = entry_name.to_ascii_lowercase();
    let mut out = Vec::new();
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        let rgb = image.to_rgb8();
        let mut encoder = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 88);
        encoder
            .encode_image(&rgb)
            .map_err(|e| AppError::msg(format!("JPEG encode failed: {e}")))?;
    } else {
        image
            .write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Png)
            .map_err(|e| AppError::msg(format!("PNG encode failed: {e}")))?;
    }
    Ok(out)
}

/// Resolve the cover to a raster entry. EPUBs often wrap the real image in an
/// SVG (`<svg><image xlink:href="cover.jpg"/></svg>`), which no e-ink reader
/// can resize, so unwrap it and work on the image underneath.
fn read_cover(archive: &mut ZipArchive<File>, declared: &str) -> Option<(String, Vec<u8>)> {
    let name = actual_name(archive, declared)?;
    let bytes = read_entry(archive, &name)?;
    if !name.to_ascii_lowercase().ends_with(".svg") {
        return Some((name, bytes))
    }

    let svg = String::from_utf8_lossy(&bytes).into_owned();
    let href = svg_image_href(&svg)?;
    let inner = formats::resolve_opf_path(&name, &formats::percent_decode(&href));
    let inner_name = actual_name(archive, &inner)?;
    let inner_bytes = read_entry(archive, &inner_name)?;
    Some((inner_name, inner_bytes))
}

/// The `href` of the first `<image>` element in an SVG wrapper.
fn svg_image_href(svg: &str) -> Option<String> {
    let mut reader = Reader::from_str(svg);
    loop {
        match reader.read_event() {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if local_name(e.name().as_ref()) == "image" {
                    for attr in e.attributes().flatten() {
                        let key = attr.key.as_ref();
                        if key == "href" || key.ends_with(":href") {
                            return Some(attr.value.to_string())
                        }
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => return None,
            _ => {}
        }
    }
}

fn local_name(name: &str) -> &str {
    match name.find(':') {
        Some(i) => &name[i + 1..],
        None => name,
    }
}

/// The archive's own spelling of an entry name, so the rewritten file keeps
/// the exact path the OPF points at.
fn actual_name(archive: &ZipArchive<File>, name: &str) -> Option<String> {
    let mut fallback = None;
    for candidate in archive.file_names().filter_map(|n| n.ok()) {
        if candidate == name {
            return Some(candidate.into_owned())
        }
        if fallback.is_none() && candidate.eq_ignore_ascii_case(name) {
            fallback = Some(candidate.into_owned())
        }
    }
    fallback
}

fn read_entry(archive: &mut ZipArchive<File>, name: &str) -> Option<Vec<u8>> {
    let name = actual_name(archive, name)?;
    let mut entry = archive.by_name(&name).ok()?;
    let mut buf = Vec::new();
    entry.read_to_end(&mut buf).ok()?;
    Some(buf)
}

/// Rebuild the EPUB with the resized cover in place. Everything else is
/// copied through untouched, and `mimetype` stays first and uncompressed.
fn write_zip(
    archive: &mut ZipArchive<File>,
    target: &Path,
    cover_name: &str,
    cover_bytes: &[u8],
) -> Result<(), AppError> {
    let out = File::create(target)?;
    let mut writer = ZipWriter::new(out);
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let deflated = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    if let Some(bytes) = read_entry(archive, "mimetype") {
        writer.start_file("mimetype", stored)?;
        writer.write_all(&bytes)?;
    }

    let names: Vec<String> = archive
        .file_names()
        .filter_map(|n| n.ok().map(|s| s.into_owned()))
        .collect();

    for name in names {
        if name == "mimetype" || name.ends_with('/') {
            continue
        }
        writer.start_file(&name, deflated)?;
        if name == cover_name {
            writer.write_all(cover_bytes)?;
        } else {
            let mut entry = archive.by_name(&name)?;
            std::io::copy(&mut entry, &mut writer)?;
        }
    }

    writer.finish()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A scratch directory for fixtures. Created on demand: `target/` is not
    /// guaranteed to exist, and a missing directory made these tests fail
    /// with a bare ENOENT instead of testing the cover logic.
    fn scratch_dir() -> std::path::PathBuf {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("target/cover-tests");
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Build a minimal EPUB whose cover is a solid-colour PNG of `w`×`h`.
    fn make_epub(path: &Path, w: u32, h: u32) {
        let file = File::create(path).unwrap();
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
                br#"<?xml version="1.0"?>
                <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
                  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
                </container>"#,
            )
            .unwrap();

        writer.start_file("OEBPS/content.opf", options).unwrap();
        writer
            .write_all(
                br#"<?xml version="1.0"?>
                <package xmlns="http://www.idpf.org/2007/opf" version="3.0">
                  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata>
                  <manifest>
                    <item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>
                  </manifest>
                </package>"#,
            )
            .unwrap();

        let image = image::RgbImage::from_pixel(w, h, image::Rgb([10, 20, 30]));
        let mut png = Vec::new();
        image
            .write_to(&mut std::io::Cursor::new(&mut png), ImageFormat::Png)
            .unwrap();
        writer.start_file("OEBPS/cover.png", options).unwrap();
        writer.write_all(&png).unwrap();
        writer.finish().unwrap();
    }

    fn cover_dimensions(path: &Path) -> (u32, u32) {
        let mut archive = ZipArchive::new(File::open(path).unwrap()).unwrap();
        let mut bytes = Vec::new();
        archive
            .by_name("OEBPS/cover.png")
            .unwrap()
            .read_to_end(&mut bytes)
            .unwrap();
        let image = image::load_from_memory(&bytes).unwrap();
        (image.width(), image.height())
    }

    #[test]
    fn fit_letterboxes_inside_the_screen() {
        let dir = scratch_dir();
        let source = dir.join("test-cover-fit-in.epub");
        let target = dir.join("test-cover-fit-out.epub");
        make_epub(&source, 600, 900);

        let outcome = rewrite(
            &source,
            &target,
            CoverSpec {
                width: 480,
                height: 800,
                fit: Fit::Fit,
            },
        )
        .unwrap();
        assert!(matches!(outcome, CoverOutcome::Rewritten));
        // 2:3 fitted into 3:5 → 480 wide, 720 tall.
        assert_eq!(cover_dimensions(&target), (480, 720));

        let _ = std::fs::remove_file(&source);
        let _ = std::fs::remove_file(&target);
    }

    #[test]
    fn crop_fills_the_screen_exactly() {
        let dir = scratch_dir();
        let source = dir.join("test-cover-crop-in.epub");
        let target = dir.join("test-cover-crop-out.epub");
        make_epub(&source, 600, 900);

        rewrite(
            &source,
            &target,
            CoverSpec {
                width: 480,
                height: 800,
                fit: Fit::Crop,
            },
        )
        .unwrap();
        assert_eq!(cover_dimensions(&target), (480, 800));

        let _ = std::fs::remove_file(&source);
        let _ = std::fs::remove_file(&target);
    }

    #[test]
    fn stretch_distorts_to_the_screen() {
        let dir = scratch_dir();
        let source = dir.join("test-cover-stretch-in.epub");
        let target = dir.join("test-cover-stretch-out.epub");
        make_epub(&source, 600, 900);

        rewrite(
            &source,
            &target,
            CoverSpec {
                width: 480,
                height: 800,
                fit: Fit::Stretch,
            },
        )
        .unwrap();
        assert_eq!(cover_dimensions(&target), (480, 800));

        let _ = std::fs::remove_file(&source);
        let _ = std::fs::remove_file(&target);
    }

    #[test]
    fn keeps_mimetype_first_and_stored() {
        let dir = scratch_dir();
        let source = dir.join("test-cover-mime-in.epub");
        let target = dir.join("test-cover-mime-out.epub");
        make_epub(&source, 600, 900);

        rewrite(
            &source,
            &target,
            CoverSpec {
                width: 480,
                height: 800,
                fit: Fit::Fit,
            },
        )
        .unwrap();

        let mut archive = ZipArchive::new(File::open(&target).unwrap()).unwrap();
        let first = archive.by_index(0).unwrap();
        assert_eq!(first.name().unwrap(), "mimetype");
        assert_eq!(first.compression(), CompressionMethod::Stored);

        let _ = std::fs::remove_file(&source);
        let _ = std::fs::remove_file(&target);
    }

    #[test]
    fn reports_books_without_a_cover() {
        let dir = scratch_dir();
        let source = dir.join("test-cover-none-in.epub");
        let target = dir.join("test-cover-none-out.epub");

        let file = File::create(&source).unwrap();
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
                br#"<container><rootfiles><rootfile full-path="content.opf"/></rootfiles></container>"#,
            )
            .unwrap();
        writer.start_file("content.opf", options).unwrap();
        writer
            .write_all(br#"<package><metadata/><manifest/></package>"#)
            .unwrap();
        writer.finish().unwrap();

        let outcome = rewrite(
            &source,
            &target,
            CoverSpec {
                width: 480,
                height: 800,
                fit: Fit::Fit,
            },
        )
        .unwrap();
        assert!(matches!(outcome, CoverOutcome::NoCover));
        assert!(!target.exists());

        let _ = std::fs::remove_file(&source);
    }

    /// Store EPUBs often wrap the real cover in an SVG. The reader can't
    /// resize that, so the raster image underneath is what gets rewritten.
    #[test]
    fn unwraps_svg_cover_wrappers() {
        let dir = scratch_dir();
        let source = dir.join("test-cover-svg-in.epub");
        let target = dir.join("test-cover-svg-out.epub");

        let file = File::create(&source).unwrap();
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
                     <item id="cover" href="cover.svg" media-type="image/svg+xml" properties="cover-image"/>
                     <item id="img" href="images/cover.jpg" media-type="image/jpeg"/>
                   </manifest></package>"#,
            )
            .unwrap();
        writer.start_file("OEBPS/cover.svg", options).unwrap();
        writer
            .write_all(
                br#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 600 900"><image width="600" height="900" xlink:href="images/cover.jpg"/></svg>"#,
            )
            .unwrap();

        let image = image::RgbImage::from_pixel(600, 900, image::Rgb([9, 9, 9]));
        let mut jpeg = Vec::new();
        image
            .write_to(&mut std::io::Cursor::new(&mut jpeg), ImageFormat::Jpeg)
            .unwrap();
        writer.start_file("OEBPS/images/cover.jpg", options).unwrap();
        writer.write_all(&jpeg).unwrap();
        writer.finish().unwrap();

        let outcome = rewrite(
            &source,
            &target,
            CoverSpec {
                width: 480,
                height: 800,
                fit: Fit::Fit,
            },
        )
        .unwrap();
        assert!(matches!(outcome, CoverOutcome::Rewritten));

        let mut archive = ZipArchive::new(File::open(&target).unwrap()).unwrap();
        let mut bytes = Vec::new();
        archive
            .by_name("OEBPS/images/cover.jpg")
            .unwrap()
            .read_to_end(&mut bytes)
            .unwrap();
        let resized = image::load_from_memory(&bytes).unwrap();
        assert_eq!((resized.width(), resized.height()), (480, 720));
        // The wrapper itself is left alone.
        assert!(archive.by_name("OEBPS/cover.svg").is_ok());

        let _ = std::fs::remove_file(&source);
        let _ = std::fs::remove_file(&target);
    }

    /// Real EPUBs carry zero-length directory entries; they must not end up
    /// as files in the rebuilt archive.
    #[test]
    fn drops_directory_entries() {
        let dir = scratch_dir();
        let source = dir.join("test-cover-dirs-in.epub");
        let target = dir.join("test-cover-dirs-out.epub");
        make_epub(&source, 600, 900);

        // Rebuild the fixture with a directory entry added.
        let mut archive = ZipArchive::new(File::open(&source).unwrap()).unwrap();
        let with_dirs = dir.join("test-cover-dirs-mid.epub");
        let mut writer = ZipWriter::new(File::create(&with_dirs).unwrap());
        let options = SimpleFileOptions::default();
        writer.add_directory("META-INF/", options).unwrap();
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).unwrap();
            let name = entry.name().unwrap().into_owned();
            let mut bytes = Vec::new();
            entry.read_to_end(&mut bytes).unwrap();
            writer.start_file(name, options).unwrap();
            writer.write_all(&bytes).unwrap();
        }
        writer.finish().unwrap();

        rewrite(
            &with_dirs,
            &target,
            CoverSpec {
                width: 480,
                height: 800,
                fit: Fit::Fit,
            },
        )
        .unwrap();

        let archive = ZipArchive::new(File::open(&target).unwrap()).unwrap();
        assert!(
            archive.file_names().all(|n| !n.unwrap().ends_with('/')),
            "directory entries leaked into the output"
        );

        let _ = std::fs::remove_file(&source);
        let _ = std::fs::remove_file(&with_dirs);
        let _ = std::fs::remove_file(&target);
    }
}
