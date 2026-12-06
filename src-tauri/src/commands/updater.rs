//! Launcher self-update, with a beta channel.
//!
//! Stable releases come from the Orbit-Launcher repo, beta builds from Orbit-Launcher-BETA. Both
//! are signed with the same key (`plugins.updater.pubkey` in tauri.conf.json), so a beta build
//! is checked exactly like a stable one. A beta tester gets whichever of the two is newer, so a
//! stable release that overtakes the beta still reaches them; someone who leaves the beta while
//! on a beta build (`0.6.11-beta.1`) is offered the current stable release even though its
//! version number is lower.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::error::{LauncherError, Result};
use crate::state::AppState;

pub const STABLE_FEED: &str = "https://github.com/MineArcadeStudio/Orbit-Launcher/releases/latest/download/latest.json";
pub const BETA_FEED: &str = "https://github.com/MineArcadeStudio/Orbit-Launcher-BETA/releases/latest/download/latest.json";

/// The update found by the last check, waiting for `updater_install`.
static PENDING: Mutex<Option<Update>> = Mutex::new(None);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub current_version: String,
    pub notes: Option<String>,
    /// From the beta repo.
    pub beta: bool,
    /// Older than this build: going back to stable after the beta.
    pub downgrade: bool,
}

fn fail(error: impl std::fmt::Display) -> LauncherError {
    LauncherError::msg(error.to_string())
}

fn parse(version: &str) -> Option<semver::Version> {
    semver::Version::parse(version.trim_start_matches('v')).ok()
}

/// Whether this build is a beta (its version has a pre-release part, like `0.6.11-beta.1`).
pub fn is_beta_build(version: &str) -> bool {
    parse(version).is_some_and(|v| !v.pre.is_empty())
}

async fn check_feed(app: &AppHandle, feed: &str, any_other_version: bool) -> Result<Option<Update>> {
    let url = feed.parse().map_err(fail)?;
    app.updater_builder()
        .endpoints(vec![url])
        .map_err(fail)?
        .version_comparator(move |current, remote| {
            if any_other_version { remote.version != current } else { remote.version > current }
        })
        .build()
        .map_err(fail)?
        .check()
        .await
        .or_else(|error| match error {
            // A release is being published: its update file is up but doesn't list this platform
            // yet (the builds for each platform finish one by one). Nothing to install yet.
            tauri_plugin_updater::Error::TargetsNotFound(_) | tauri_plugin_updater::Error::TargetNotFound(_) => {
                log::info!("updater: {feed} has no build for this platform yet");
                Ok(None)
            }
            error => Err(fail(error)),
        })
}

/// Of two possible updates, the newer one (a failed check counts as nothing found, unless
/// both failed).
fn newest(a: Result<Option<Update>>, b: Result<Option<Update>>) -> Result<Option<Update>> {
    match (a, b) {
        (Err(error), Err(_)) => Err(error),
        (Ok(found), Err(error)) | (Err(error), Ok(found)) => {
            log::warn!("updater: one feed failed: {error}");
            Ok(found)
        }
        (Ok(a), Ok(b)) => Ok(match (a, b) {
            (Some(a), Some(b)) => {
                if parse(&b.version) > parse(&a.version) { Some(b) } else { Some(a) }
            }
            (a, b) => a.or(b),
        }),
    }
}

#[tauri::command]
pub async fn updater_check(app: AppHandle, state: State<'_, AppState>) -> Result<Option<UpdateInfo>> {
    let beta_tester = state.settings.read().await.beta_tester;
    let current = app.package_info().version.to_string();
    let found = if beta_tester {
        newest(check_feed(&app, STABLE_FEED, false).await, check_feed(&app, BETA_FEED, false).await)?
    } else {
        // Leaving the beta: the stable release is the way back, newer or not.
        check_feed(&app, STABLE_FEED, is_beta_build(&current)).await?
    };
    let info = found.as_ref().map(|update| UpdateInfo {
        version: update.version.clone(),
        current_version: update.current_version.clone(),
        notes: update.body.clone(),
        beta: is_beta_build(&update.version),
        downgrade: parse(&update.version) < parse(&update.current_version),
    });
    *PENDING.lock().unwrap_or_else(|p| p.into_inner()) = found;
    Ok(info)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

/// Download and install the update the last check found. Progress goes out as
/// `updater://progress` events.
#[tauri::command]
pub async fn updater_install(app: AppHandle) -> Result<()> {
    let update = PENDING
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
        .ok_or_else(|| LauncherError::msg("Check for updates first."))?;
    let mut downloaded = 0u64;
    let events = app.clone();
    update
        .download_and_install(
            move |chunk, total| {
                downloaded += chunk as u64;
                let _ = events.emit("updater://progress", Progress { downloaded, total });
            },
            || {},
        )
        .await
        .map_err(fail)
}

/// Restart into the installed update.
#[tauri::command]
pub fn app_relaunch(app: AppHandle) {
    app.restart();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn beta_builds_are_told_apart() {
        assert!(is_beta_build("0.6.11-beta.1"));
        assert!(is_beta_build("v1.1.12-beta.2"));
        assert!(!is_beta_build("0.6.10"));
        assert!(!is_beta_build("nonsense"));
        // A stable release of the same number is newer than its betas.
        assert!(parse("0.6.11") > parse("0.6.11-beta.3"));
        assert!(parse("0.6.11-beta.10") > parse("0.6.11-beta.9"));
    }
}
