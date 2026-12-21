use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::error::AppError;

#[derive(Debug, Serialize, Deserialize)]
pub struct Config {
    pub library_path: Option<String>,
}

const DEV_LIBRARY_DIR: &str = "billy-scratch-library";

/// `pnpm tauri dev` uses a separate config file so local testing never reads or
/// overwrites the real library's config. Production keeps `config.json`.
fn config_file_name(dev: bool) -> &'static str {
    if dev {
        "config.dev.json"
    } else {
        "config.json"
    }
}

fn config_path(app: &AppHandle) -> Result<std::path::PathBuf, AppError> {
    let dir = app.path().app_data_dir()?;
    migrate_legacy_dir(&dir)?;
    Ok(dir.join(config_file_name(tauri::is_dev())))
}

/// The bundle identifier used to be `dev.billy.app`, which macOS warns about
/// because `.app` collides with the bundle extension, so app data lived under
/// `Application Support/dev.billy.app`. Copy the config to the new directory
/// once so a configured library path survives the rename. WebKit's local
/// storage (reader display preferences) starts fresh under the new identifier.
fn migrate_legacy_dir(dir: &Path) -> Result<(), AppError> {
    if dir.file_name().and_then(|name| name.to_str()) == Some("dev.billy.app") {
        return Ok(());
    }
    let config = dir.join("config.json");
    if config.exists() {
        return Ok(());
    }
    let Some(parent) = dir.parent() else {
        return Ok(());
    };
    let legacy = parent.join("dev.billy.app").join("config.json");
    if !legacy.exists() {
        return Ok(());
    }
    fs::create_dir_all(dir)?;
    fs::copy(&legacy, &config)?;
    Ok(())
}

/// Default library location: `~/Billy Library` for the app, or
/// `~/billy-scratch-library` in development (override with
/// `BILLY_DEV_LIBRARY_PATH`) so `pnpm tauri dev` never touches the real one.
pub fn default_library_path(app: &AppHandle) -> Result<std::path::PathBuf, AppError> {
    let home = app.path().home_dir()?;
    if tauri::is_dev() {
        if let Some(path) = std::env::var_os("BILLY_DEV_LIBRARY_PATH") {
            if !path.is_empty() {
                return Ok(std::path::PathBuf::from(path));
            }
        }
        return Ok(home.join(DEV_LIBRARY_DIR));
    }
    Ok(home.join("Billy Library"))
}

pub fn load(app: &AppHandle) -> Result<Config, AppError> {
    let path = config_path(app)?;
    if !path.exists() {
        return Ok(Config {
            library_path: None,
        });
    }
    let raw = fs::read_to_string(path)?;
    Ok(serde_json::from_str(&raw)?)
}

pub fn save(app: &AppHandle, config: &Config) -> Result<(), AppError> {
    let path = config_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let raw = serde_json::to_string_pretty(config)?;
    fs::write(path, raw)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_base(name: &str) -> std::path::PathBuf {
        let base = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(name);
        let _ = fs::remove_dir_all(&base);
        base
    }

    #[test]
    fn dev_and_release_use_separate_config_files() {
        assert_eq!(config_file_name(true), "config.dev.json");
        assert_eq!(config_file_name(false), "config.json");
    }

    #[test]
    fn copies_config_from_the_old_bundle_identifier_dir() {
        let base = test_base("test-config-migration");
        let legacy = base.join("dev.billy.app");
        let current = base.join("dev.billy");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(
            legacy.join("config.json"),
            r#"{"library_path":"/tmp/lib"}"#,
        )
        .unwrap();

        migrate_legacy_dir(&current).unwrap();
        assert_eq!(
            fs::read_to_string(current.join("config.json")).unwrap(),
            r#"{"library_path":"/tmp/lib"}"#
        );
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn existing_config_is_not_overwritten_by_the_legacy_copy() {
        let base = test_base("test-config-migration-existing");
        let legacy = base.join("dev.billy.app");
        let current = base.join("dev.billy");
        fs::create_dir_all(&legacy).unwrap();
        fs::create_dir_all(&current).unwrap();
        fs::write(legacy.join("config.json"), r#"{"library_path":"/old"}"#).unwrap();
        fs::write(current.join("config.json"), r#"{"library_path":"/new"}"#).unwrap();

        migrate_legacy_dir(&current).unwrap();
        assert_eq!(
            fs::read_to_string(current.join("config.json")).unwrap(),
            r#"{"library_path":"/new"}"#
        );
        let _ = fs::remove_dir_all(&base);
    }
}
