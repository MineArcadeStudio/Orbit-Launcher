//! "Get logs": one zip with what's needed to look into a problem, safe to post in Discord.
//!
//! It holds the launcher's own logs, and for an instance its newest game logs, crash reports
//! and Java crash files, plus `report.txt` (versions, system, the instance's loader and mods).
//! Before anything is written, sign-in tokens and keys are replaced with `<removed>`, and the
//! home folder (which has the Windows user name in it) with `~`.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use regex::Regex;

use crate::core::instance::{game_dir, Instance};
use crate::core::paths::AppPaths;
use crate::error::Result;

/// The most of any one file that goes in: its end, where the problem usually is.
const MAX_FILE_BYTES: usize = 4_000_000;

pub struct ReportInput<'a> {
    pub launcher_version: &'a str,
    pub beta_tester: bool,
    pub instance: Option<&'a Instance>,
}

/// Text with sign-in tokens, keys and the home folder taken out.
pub fn redact(text: &str, home: Option<&Path>) -> String {
    static PATTERNS: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    let patterns = PATTERNS.get_or_init(|| {
        [
            // Minecraft's launch arguments and JSON: `--accessToken eyJ...`, `"accessToken":"..."`.
            (r#"(?i)(--(?:accessToken|session|uuid|xuid|clientId)\s+)\S+"#, "${1}<removed>"),
            (
                r#"(?i)((?:access|refresh|client|id|auth|xbl|xsts|session|minecraft)[_-]?token|password|passwd|secret|api[_-]?key|session[_-]?id)(["']?\s*[:=]\s*["']?)[^\s"',&}]+"#,
                "${1}${2}<removed>",
            ),
            (r#"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+"#, "${1}<removed>"),
            // JWTs (Microsoft and Minecraft tokens) wherever they turn up.
            (r#"eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+"#, "<removed>"),
            // Panel and other API keys.
            (r#"\b(?:ptl[ac]|gh[pousr]|github_pat)_[A-Za-z0-9_]{10,}"#, "<removed>"),
            // Minecraft's `Session ID is token:<token>:<uuid>`.
            (r#"token:[A-Za-z0-9._-]{20,}"#, "token:<removed>"),
        ]
        .into_iter()
        .map(|(pattern, with)| (Regex::new(pattern).expect("valid pattern"), with))
        .collect()
    });
    let mut out = text.to_string();
    if let Some(home) = home.map(|h| h.to_string_lossy().to_string()).filter(|h| h.len() > 3) {
        // Both slash directions: Java prints Windows paths either way.
        for spelling in [home.clone(), home.replace('\\', "/"), home.replace('\\', "\\\\")] {
            let pattern = format!("(?i){}", regex::escape(&spelling));
            if let Ok(re) = Regex::new(&pattern) {
                out = re.replace_all(&out, "~").into_owned();
            }
        }
    }
    for (re, with) in patterns {
        out = re.replace_all(&out, *with).into_owned();
    }
    out
}

/// The end of a file, as text (a cut in the middle of a line starts at the next line).
fn read_tail(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let start = bytes.len().saturating_sub(MAX_FILE_BYTES);
    let mut text = String::from_utf8_lossy(&bytes[start..]).into_owned();
    if start > 0 {
        if let Some(cut) = text.find('\n') {
            text = format!("[... the start of this file was left out ...]\n{}", &text[cut + 1..]);
        }
    }
    Some(text)
}

/// The newest `count` files in `dir` whose names pass `keep`, newest first.
fn newest(dir: &Path, count: usize, keep: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter(|e| keep(&e.file_name().to_string_lossy()))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0));
    files.into_iter().take(count).map(|(_, path)| path).collect()
}

fn summary(input: &ReportInput, paths: &AppPaths) -> String {
    let mut text = String::new();
    let mut line = |s: String| {
        text.push_str(&s);
        text.push('\n');
    };
    line("Orbit Launcher problem report".into());
    line(format!("Made: {}", chrono::Utc::now().format("%Y-%m-%d %H:%M UTC")));
    line(format!("Launcher: {}{}", input.launcher_version, if input.beta_tester { " (beta tester)" } else { "" }));
    line(format!("System: {} {} ({})", std::env::consts::OS, os_version(), std::env::consts::ARCH));
    if let Some(instance) = input.instance {
        line(String::new());
        line(format!("Instance: {}", instance.name));
        line(format!(
            "Minecraft {} with {}{}",
            instance.game_version,
            instance.loader.as_str(),
            instance.loader_version.as_deref().map(|v| format!(" {v}")).unwrap_or_default()
        ));
        line(format!(
            "Memory: {}-{} MB{}",
            instance.settings.memory_min,
            instance.settings.memory_max,
            instance.settings.java_path.as_deref().map(|_| ", custom Java").unwrap_or("")
        ));
        let dir = game_dir(paths, instance);
        for folder in ["mods", "resourcepacks", "shaderpacks"] {
            let mut names: Vec<String> = std::fs::read_dir(dir.join(folder))
                .into_iter()
                .flatten()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().to_string())
                .collect();
            names.sort_by_key(|n| n.to_lowercase());
            line(String::new());
            line(format!("{folder} ({}):", names.len()));
            for name in names {
                line(format!("  {name}"));
            }
        }
    }
    text
}

fn os_version() -> String {
    #[cfg(windows)]
    {
        // `ver` prints e.g. "Microsoft Windows [Version 10.0.26200.1234]".
        use std::os::windows::process::CommandExt;
        if let Ok(out) = std::process::Command::new("cmd").args(["/C", "ver"]).creation_flags(0x0800_0000).output() {
            let text = String::from_utf8_lossy(&out.stdout);
            if let Some(v) = text.split("Version").nth(1) {
                return v.trim().trim_end_matches(']').trim().to_string();
            }
        }
    }
    String::new()
}

/// Write the report zip to `target`. Returns the names of the files inside.
pub fn build(paths: &AppPaths, input: &ReportInput, target: &Path) -> Result<Vec<String>> {
    let home = dirs::home_dir();
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for log in newest(&paths.root.join("logs"), 4, |n| n.ends_with(".log")) {
        let name = log.file_name().unwrap_or_default().to_string_lossy().to_string();
        files.push((format!("launcher/{name}"), log));
    }
    if let Some(instance) = input.instance {
        let dir = game_dir(paths, instance);
        for log in newest(&dir.join("logs"), 2, |n| n.ends_with(".log")) {
            let name = log.file_name().unwrap_or_default().to_string_lossy().to_string();
            files.push((format!("game/logs/{name}"), log));
        }
        for report in newest(&dir.join("crash-reports"), 3, |n| n.ends_with(".txt")) {
            let name = report.file_name().unwrap_or_default().to_string_lossy().to_string();
            files.push((format!("game/crash-reports/{name}"), report));
        }
        // Java's own crash files (the game closed with no crash report).
        for report in newest(&dir, 2, |n| n.starts_with("hs_err_pid") && n.ends_with(".log")) {
            let name = report.file_name().unwrap_or_default().to_string_lossy().to_string();
            files.push((format!("game/{name}"), report));
        }
    }

    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut writer = zip::ZipWriter::new(std::fs::File::create(target)?);
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    let mut names = vec!["report.txt".to_string()];
    writer.start_file("report.txt", options)?;
    writer.write_all(redact(&summary(input, paths), home.as_deref()).as_bytes())?;
    for (name, path) in files {
        let Some(text) = read_tail(&path) else { continue };
        writer.start_file(name.as_str(), options)?;
        writer.write_all(redact(&text, home.as_deref()).as_bytes())?;
        names.push(name);
    }
    writer.finish()?;
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_keys_and_the_home_folder_are_removed() {
        let home = Path::new(r"C:\Users\Alex");
        let log = concat!(
            "Launching with --username Steve --accessToken eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc --uuid 1234\n",
            r#"{"access_token":"EwAoA8l6BAAU123","refresh_token": "M.R3_BAY.abc"}"#, "\n",
            "Authorization: Bearer abc.def-ghi\n",
            "Session ID is token:eyJraWQiOiJhYmMiLCJhbGc:1234abcd\n",
            "key ptla_6XieXP94oJ6abcdefghij and ghp_abcdefghijklmnopqrstuvwxyz\n",
            r"Loading C:\Users\Alex\AppData\Roaming\x.jar and C:/Users/alex/Downloads", "\n",
            "Setting user: Steve\n",
        );
        let out = redact(log, Some(home));
        for secret in ["eyJ", "EwAoA8l6", "M.R3_BAY", "abc.def-ghi", "ptla_", "ghp_", "Alex", "alex"] {
            assert!(!out.contains(secret), "{secret} left in:\n{out}");
        }
        assert!(out.contains("--accessToken <removed>"));
        assert!(out.contains(r"~\AppData\Roaming\x.jar"));
        assert!(out.contains("~/Downloads"));
        assert!(out.contains("Setting user: Steve"), "player names stay");
        assert!(out.contains("--username Steve"));
    }

    #[test]
    fn a_report_has_the_summary_and_the_logs() {
        let root = std::env::temp_dir().join(format!("orbit-report-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let paths = AppPaths::new(root.clone());
        std::fs::create_dir_all(root.join("logs")).unwrap();
        std::fs::write(root.join("logs/launcher.log"), "started\nBearer secret123\n").unwrap();
        let mut instance = Instance::new("Test Pack", "1.21.1", crate::core::instance::LoaderKind::Fabric);
        instance.id = "Test-Pack".into();
        let dir = game_dir(&paths, &instance);
        std::fs::create_dir_all(dir.join("logs")).unwrap();
        std::fs::create_dir_all(dir.join("crash-reports")).unwrap();
        std::fs::create_dir_all(dir.join("mods")).unwrap();
        std::fs::write(dir.join("logs/latest.log"), "game log").unwrap();
        std::fs::write(dir.join("crash-reports/crash-1.txt"), "boom").unwrap();
        std::fs::write(dir.join("mods/sodium.jar"), "").unwrap();

        let target = root.join("out/report.zip");
        let input = ReportInput { launcher_version: "0.6.10", beta_tester: true, instance: Some(&instance) };
        let names = build(&paths, &input, &target).unwrap();
        assert_eq!(names, vec!["report.txt", "launcher/launcher.log", "game/logs/latest.log", "game/crash-reports/crash-1.txt"]);

        let mut zip = zip::ZipArchive::new(std::fs::File::open(&target).unwrap()).unwrap();
        let mut text = String::new();
        std::io::Read::read_to_string(&mut zip.by_name("report.txt").unwrap(), &mut text).unwrap();
        assert!(text.contains("0.6.10 (beta tester)") && text.contains("sodium.jar") && text.contains("Test Pack"));
        let mut log = String::new();
        std::io::Read::read_to_string(&mut zip.by_name("launcher/launcher.log").unwrap(), &mut log).unwrap();
        assert!(!log.contains("secret123"));
        let _ = std::fs::remove_dir_all(&root);
    }
}
