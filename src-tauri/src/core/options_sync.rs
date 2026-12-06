//! Game settings sync: one shared copy of Minecraft's `options.txt` (video, sound, controls, chat,
//! accessibility...) that follows the player into every instance, like the Modrinth App's option.
//!
//! - Before an instance starts, the shared settings are written into its `options.txt`
//!   ([`apply`]): keys the shared copy has replace the instance's, everything else is kept.
//! - When the game closes, what the player changed there is taken back into the shared copy
//!   ([`collect`]), so the next instance starts with it.
//!
//! Key bindings are stored differently before 1.13 (numbers instead of `key.keyboard.w`), so 1.8 to 1.12
//! instances share their own copy ("legacy") and never mix with newer ones ("modern"). A few keys are
//! never shared: the file's data version (each game writes its own) and the resource pack lists (each
//! instance has its own packs).
//!
//! The shared copies live in `<launcher data>/shared-options/<pool>.txt`, next to a small json with the
//! game version and data version they last came from.

use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::core::paths::AppPaths;

/// Keys that belong to one instance and are never copied between them.
const NOT_SHARED: &[&str] = &["version", "resourcePacks", "incompatibleResourcePacks"];

/// Which shared copy an instance uses, or None when its options can't be shared (alpha, beta,
/// April Fools versions and other odd ids).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Pool {
    /// 1.0 to 1.12.2: key bindings are LWJGL 2 key numbers.
    Legacy,
    /// 1.13 and newer (and the 26.x and later numbering): key bindings are names.
    Modern,
}

impl Pool {
    fn name(self) -> &'static str {
        match self {
            Pool::Legacy => "legacy",
            Pool::Modern => "modern",
        }
    }
}

/// The pool for a Minecraft version id ("1.8.9", "1.21.11", "26.2", "24w14a", "1.20.5-pre1").
pub fn pool_for(game_version: &str) -> Option<Pool> {
    let id = game_version.trim();
    // Snapshots: 17w43a is the first one with named key bindings.
    if let Some((year, rest)) = id.split_once('w') {
        if let (Ok(year), true) = (year.parse::<u32>(), rest.len() >= 2 && rest.chars().take(2).all(|c| c.is_ascii_digit())) {
            let week: u32 = rest[..2].parse().unwrap_or(0);
            return Some(if (year, week) >= (17, 43) { Pool::Modern } else { Pool::Legacy });
        }
    }
    let release = id.split(['-', ' ', '_']).next().unwrap_or(id);
    let mut parts = release.split('.');
    let major: u32 = parts.next()?.parse().ok()?;
    let minor: u32 = parts.next().map(|m| m.parse().ok()).unwrap_or(Some(0))?;
    match major {
        1 if minor >= 13 => Some(Pool::Modern),
        1 => Some(Pool::Legacy),
        // The year-based numbering (26.1, 26.2, ...) is newer than every 1.x.
        m if m >= 20 => Some(Pool::Modern),
        _ => None,
    }
}

/// Where the shared copy came from last: the data version is written into instances that have no
/// options yet, so the game reads the values in the right format.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SourceInfo {
    pub game_version: String,
    pub instance_name: String,
    pub updated: String,
}

/// An `options.txt`, in file order, as `key -> value` (the first `:` splits; values may contain `:`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Options {
    entries: Vec<(String, String)>,
}

impl Options {
    pub fn parse(text: &str) -> Self {
        let mut entries: Vec<(String, String)> = Vec::new();
        for line in text.lines() {
            let line = line.trim_end_matches('\r');
            let Some((key, value)) = line.split_once(':') else { continue };
            if key.is_empty() {
                continue;
            }
            match entries.iter_mut().find(|(k, _)| k == key) {
                Some(entry) => entry.1 = value.to_string(),
                None => entries.push((key.to_string(), value.to_string())),
            }
        }
        Options { entries }
    }

    pub fn read(path: &Path) -> Self {
        std::fs::read_to_string(path).map(|text| Self::parse(&text)).unwrap_or_default()
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.entries.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }

    pub fn set(&mut self, key: &str, value: &str) {
        match self.entries.iter_mut().find(|(k, _)| k == key) {
            Some(entry) => entry.1 = value.to_string(),
            None => self.entries.push((key.to_string(), value.to_string())),
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn to_text(&self) -> String {
        let mut out = String::new();
        for (key, value) in &self.entries {
            out.push_str(key);
            out.push(':');
            out.push_str(value);
            out.push('\n');
        }
        out
    }

    /// The instance's options with the shared ones laid over them: shared values win, the instance's
    /// own keys (pack lists, data version, keys the shared copy doesn't have) are kept.
    pub fn with_shared(&self, shared: &Options) -> Options {
        let mut merged = self.clone();
        for (key, value) in &shared.entries {
            if !NOT_SHARED.contains(&key.as_str()) {
                merged.set(key, value);
            }
        }
        merged
    }

    /// Takes what a game saved into the shared copy (every key but the per-instance ones). Keys only
    /// another version knows stay, so going back and forth between versions loses nothing.
    pub fn take_from(&mut self, instance: &Options) {
        for (key, value) in &instance.entries {
            if !NOT_SHARED.contains(&key.as_str()) {
                self.set(key, value);
            }
        }
    }
}

fn shared_dir(paths: &AppPaths) -> PathBuf {
    paths.root.join("shared-options")
}

fn shared_file(paths: &AppPaths, pool: Pool) -> PathBuf {
    shared_dir(paths).join(format!("{}.txt", pool.name()))
}

fn info_file(paths: &AppPaths, pool: Pool) -> PathBuf {
    shared_dir(paths).join(format!("{}.json", pool.name()))
}

pub fn read_shared(paths: &AppPaths, pool: Pool) -> Options {
    Options::read(&shared_file(paths, pool))
}

pub fn read_info(paths: &AppPaths, pool: Pool) -> Option<SourceInfo> {
    serde_json::from_slice(&std::fs::read(info_file(paths, pool)).ok()?).ok()
}

/// Writes via a temporary file, so a crash never leaves half a file.
fn write_atomic(path: &Path, text: &str) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path)
}

/// The data version a Minecraft client jar was built with (`world_version` in its `version.json`,
/// 1.14 and newer), for instances that have no `options.txt` yet.
pub fn data_version(client_jar: &Path) -> Option<u32> {
    let file = std::fs::File::open(client_jar).ok()?;
    let mut archive = zip::ZipArchive::new(file).ok()?;
    let mut entry = archive.by_name("version.json").ok()?;
    let mut text = String::new();
    entry.by_ref().take(64 * 1024).read_to_string(&mut text).ok()?;
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    json.get("world_version").and_then(|v| v.as_u64()).map(|v| v as u32)
}

/// Before a game starts: puts the shared settings into this instance's `options.txt`. Returns how many
/// settings were shared, or None when nothing was written (no shared settings yet, or an old version).
pub fn apply(paths: &AppPaths, game_dir: &Path, game_version: &str) -> std::io::Result<Option<usize>> {
    let Some(pool) = pool_for(game_version) else { return Ok(None) };
    let shared = read_shared(paths, pool);
    if shared.is_empty() {
        return Ok(None);
    }
    let path = game_dir.join("options.txt");
    let mut instance = Options::read(&path);
    if instance.get("version").is_none() {
        // A new instance: the game must know which format the values are in, or it would "upgrade"
        // them as if they came from a very old version. Use its own data version when we can read it.
        let jar = paths.versions_dir().join(game_version).join(format!("{game_version}.jar"));
        if let Some(version) = data_version(&jar) {
            instance.set("version", &version.to_string());
        } else if pool == Pool::Modern {
            // No version.json (1.13.x, or the jar isn't downloaded yet): sharing could garble values.
            return Ok(None);
        }
    }
    let merged = instance.with_shared(&shared);
    write_atomic(&path, &merged.to_text())?;
    Ok(Some(shared.len()))
}

/// After a game closes: takes the settings it saved back into the shared copy.
pub fn collect(paths: &AppPaths, game_dir: &Path, game_version: &str, instance_name: &str) -> std::io::Result<bool> {
    let Some(pool) = pool_for(game_version) else { return Ok(false) };
    let saved = Options::read(&game_dir.join("options.txt"));
    if saved.is_empty() {
        return Ok(false);
    }
    let mut shared = read_shared(paths, pool);
    shared.take_from(&saved);
    write_atomic(&shared_file(paths, pool), &shared.to_text())?;
    let info = SourceInfo {
        game_version: game_version.to_string(),
        instance_name: instance_name.to_string(),
        updated: chrono::Utc::now().to_rfc3339(),
    };
    write_atomic(&info_file(paths, pool), &serde_json::to_string_pretty(&info).unwrap_or_default())?;
    Ok(true)
}

/// Starts the shared settings over from one instance (Settings > "Copy settings from"): replaces the
/// shared copy for that instance's kind of version instead of merging into it.
pub fn seed_from(paths: &AppPaths, game_dir: &Path, game_version: &str, instance_name: &str) -> std::io::Result<bool> {
    let Some(pool) = pool_for(game_version) else { return Ok(false) };
    let saved = Options::read(&game_dir.join("options.txt"));
    if saved.is_empty() {
        return Ok(false);
    }
    let mut shared = Options::default();
    shared.take_from(&saved);
    write_atomic(&shared_file(paths, pool), &shared.to_text())?;
    let info = SourceInfo {
        game_version: game_version.to_string(),
        instance_name: instance_name.to_string(),
        updated: chrono::Utc::now().to_rfc3339(),
    };
    write_atomic(&info_file(paths, pool), &serde_json::to_string_pretty(&info).unwrap_or_default())?;
    Ok(true)
}

/// What the settings page shows: for each kind of version, how many settings are shared and where from.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolStatus {
    pub pool: &'static str,
    pub settings: usize,
    pub source: Option<SourceInfo>,
}

pub fn status(paths: &AppPaths) -> Vec<PoolStatus> {
    [Pool::Modern, Pool::Legacy]
        .into_iter()
        .map(|pool| PoolStatus { pool: pool.name(), settings: read_shared(paths, pool).len(), source: read_info(paths, pool) })
        .collect()
}

/// Forgets the shared settings (Settings > "Clear"). Instances keep their own `options.txt`.
pub fn clear(paths: &AppPaths) -> std::io::Result<()> {
    let dir = shared_dir(paths);
    if dir.is_dir() {
        std::fs::remove_dir_all(dir)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths(dir: &Path) -> AppPaths {
        AppPaths::new(dir.to_path_buf())
    }

    #[test]
    fn versions_pick_the_right_pool() {
        assert_eq!(pool_for("1.8.9"), Some(Pool::Legacy));
        assert_eq!(pool_for("1.12.2"), Some(Pool::Legacy));
        assert_eq!(pool_for("1.13"), Some(Pool::Modern));
        assert_eq!(pool_for("1.21.11"), Some(Pool::Modern));
        assert_eq!(pool_for("1.20.5-pre1"), Some(Pool::Modern));
        assert_eq!(pool_for("26.2"), Some(Pool::Modern));
        assert_eq!(pool_for("17w43a"), Some(Pool::Modern));
        assert_eq!(pool_for("17w42a"), Some(Pool::Legacy));
        assert_eq!(pool_for("24w14a"), Some(Pool::Modern));
        assert_eq!(pool_for("b1.7.3"), None);
        assert_eq!(pool_for("a1.2.6"), None);
    }

    #[test]
    fn parsing_keeps_order_and_colons_in_values() {
        let o = Options::parse("version:4325\nlastServer:play.example.net:25565\nfov:0.25\n\nbroken line\n");
        assert_eq!(o.get("lastServer"), Some("play.example.net:25565"));
        assert_eq!(o.to_text(), "version:4325\nlastServer:play.example.net:25565\nfov:0.25\n");
    }

    #[test]
    fn shared_values_win_but_per_instance_keys_stay() {
        let instance = Options::parse("version:3465\nfov:0.0\nresourcePacks:[\"vanilla\",\"file/Faithful\"]\nmodOnlyKey:1\n");
        let shared = Options::parse("version:4325\nfov:0.5\nresourcePacks:[\"vanilla\"]\nguiScale:3\n");
        let merged = instance.with_shared(&shared);
        assert_eq!(merged.get("fov"), Some("0.5"));
        assert_eq!(merged.get("guiScale"), Some("3"));
        assert_eq!(merged.get("version"), Some("3465"), "each game keeps its own data version");
        assert_eq!(merged.get("resourcePacks"), Some("[\"vanilla\",\"file/Faithful\"]"), "packs are per instance");
        assert_eq!(merged.get("modOnlyKey"), Some("1"));
    }

    #[test]
    fn a_round_trip_through_two_instances() {
        let dir = std::env::temp_dir().join(format!("orbit-options-sync-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let paths = paths(&dir);
        let a = dir.join("a");
        let b = dir.join("b");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        std::fs::write(a.join("options.txt"), "version:4325\nfov:0.75\nkey_key.jump:key.keyboard.space\nresourcePacks:[\"file/A\"]\n").unwrap();
        std::fs::write(b.join("options.txt"), "version:3465\nfov:0.0\nresourcePacks:[\"file/B\"]\n").unwrap();

        // Nothing shared yet: launching changes nothing.
        assert_eq!(apply(&paths, &b, "1.20.1").unwrap(), None);
        // A closes: its settings become the shared ones.
        assert!(collect(&paths, &a, "1.21.11", "A").unwrap());
        assert_eq!(read_info(&paths, Pool::Modern).unwrap().instance_name, "A");
        // B starts: it gets A's settings, keeping its own data version and packs.
        assert_eq!(apply(&paths, &b, "1.20.1").unwrap(), Some(2), "fov and the jump key; not the data version or packs");
        let b_now = Options::read(&b.join("options.txt"));
        assert_eq!(b_now.get("fov"), Some("0.75"));
        assert_eq!(b_now.get("key_key.jump"), Some("key.keyboard.space"));
        assert_eq!(b_now.get("version"), Some("3465"));
        assert_eq!(b_now.get("resourcePacks"), Some("[\"file/B\"]"));
        // A 1.8.9 instance uses its own copy: untouched by the modern one.
        let legacy = dir.join("legacy");
        std::fs::create_dir_all(&legacy).unwrap();
        std::fs::write(legacy.join("options.txt"), "fov:0.1\nkey_key.jump:57\n").unwrap();
        assert_eq!(apply(&paths, &legacy, "1.8.9").unwrap(), None);
        assert_eq!(Options::read(&legacy.join("options.txt")).get("key_key.jump"), Some("57"));
        // Seeding from B starts the modern copy over.
        std::fs::write(b.join("options.txt"), "version:3465\nfov:-1.0\n").unwrap();
        assert!(seed_from(&paths, &b, "1.20.1", "B").unwrap());
        assert_eq!(read_shared(&paths, Pool::Modern).to_text(), "fov:-1.0\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_new_modern_instance_without_a_known_data_version_is_left_alone() {
        let dir = std::env::temp_dir().join(format!("orbit-options-new-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let paths = paths(&dir);
        let src = dir.join("src");
        let fresh = dir.join("fresh");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::create_dir_all(&fresh).unwrap();
        std::fs::write(src.join("options.txt"), "version:4325\nfov:0.75\n").unwrap();
        collect(&paths, &src, "1.21.11", "Src").unwrap();
        // No client jar for 1.21.4 in this test: no data version, so the new instance isn't touched.
        assert_eq!(apply(&paths, &fresh, "1.21.4").unwrap(), None);
        assert!(!fresh.join("options.txt").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
