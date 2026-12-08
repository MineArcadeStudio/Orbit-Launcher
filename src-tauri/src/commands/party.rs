//! Party Chat (beta) commands: calls through Party Chat's server, voice through `core::party`.
//! Windows only for now; the frontend hides Party Chat elsewhere.

use base64::Engine;
use serde_json::Value;
use tauri::{AppHandle, State};

use crate::commands::auth::active_account;
use crate::error::{LauncherError, Result};
use crate::state::AppState;

fn enc(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

/// Party Chat's own server (calls, and the voice relay it points to). It takes the friends server's
/// sign-in and checks it with that server.
const PARTY_SERVER: &str = "https://party.minearcade.org";

fn party_server() -> String {
    // Debug builds only: a local test server.
    #[cfg(debug_assertions)]
    if let Ok(server) = std::env::var("ORBIT_PARTY_SERVER") {
        return server;
    }
    PARTY_SERVER.to_string()
}

/// Every request says it comes from the launcher, so the server knows which of your apps has the call's audio.
async fn call(state: &AppState, path: String) -> Result<Value> {
    call_with(state, path, None).await
}

async fn call_with(state: &AppState, path: String, body: Option<String>) -> Result<Value> {
    let account = active_account(state).await?;
    let path = format!("{path}{}device=launcher", if path.contains('?') { '&' } else { '?' });
    state.social.call_at(&state.http, &account, Some(&party_server()), &path, body).await
}

/// `{ party: { id, members: [{ uuid, name, slot, connected }], ringing: [{ uuid, name }] } | null,
///    voice: { host, port, slot, key, device } | null, groups: { id: newest message id }, invites: [{ party, from: { uuid, name }, members, expiresIn }] }`
#[tauri::command]
pub async fn party_poll(state: State<'_, AppState>) -> Result<Value> {
    call(&state, "/party/poll".into()).await
}

/// Calls a friend, or invites them to the party you're in.
#[tauri::command]
pub async fn party_call(state: State<'_, AppState>, to: String) -> Result<Value> {
    call(&state, format!("/party/call?to={}", enc(&to))).await
}

#[tauri::command]
pub async fn party_accept(state: State<'_, AppState>, party: String) -> Result<Value> {
    call(&state, format!("/party/accept?party={}", enc(&party))).await
}

#[tauri::command]
pub async fn party_decline(state: State<'_, AppState>, party: String) -> Result<Value> {
    call(&state, format!("/party/decline?party={}", enc(&party))).await
}

#[tauri::command]
pub async fn party_leave(state: State<'_, AppState>) -> Result<Value> {
    state.party_voice.stop().await;
    call(&state, "/party/leave".into()).await
}

/// Moves your side of the call to the launcher or the game (`to` = "launcher" | "game").
#[tauri::command]
pub async fn party_move(state: State<'_, AppState>, to: String) -> Result<Value> {
    if to != "launcher" && to != "game" {
        return Err(LauncherError::msg("Bad device"));
    }
    if to == "game" {
        state.party_voice.stop().await;
    }
    call(&state, format!("/party/move?to={to}")).await
}

/// Groups and GIFs on Party Chat's server: `path` like "/groups/send?group=..." and an optional JSON body.
/// Only those two parts of the server can be reached this way.
#[tauri::command]
pub async fn party_api(state: State<'_, AppState>, path: String, body: Option<Value>) -> Result<Value> {
    let allowed = (path.starts_with("/groups/") || path.starts_with("/gifs/"))
        && path.len() < 2048
        && path.chars().all(|c| c.is_ascii_alphanumeric() || "/?&=%-_.,+".contains(c));
    if !allowed {
        return Err(LauncherError::msg("Bad Party Chat request"));
    }
    call_with(&state, path, body.map(|b| b.to_string())).await
}

/// The server a running game is on, for Ask to join: sent only to the friend the player let in.
#[tauri::command]
pub async fn game_server_address(state: State<'_, AppState>) -> Result<Option<String>> {
    let running = state.running_games().await;
    let servers = state.game_servers.lock().map(|s| s.clone()).unwrap_or_default();
    Ok(running.iter().rev().find_map(|id| servers.get(id).cloned()))
}

/// Whether a game with Orbit Client is running, so the call dock can offer to move the call there.
#[tauri::command]
pub async fn party_game_running(state: State<'_, AppState>) -> Result<bool> {
    Ok(!party_launcher_audio(state).await?)
}

/// Whether the launcher should do the call's audio: not while a game with Orbit Client runs, since the game
/// takes the call over then (same account, same party).
#[tauri::command]
pub async fn party_launcher_audio(state: State<'_, AppState>) -> Result<bool> {
    let running = state.running_games().await;
    if running.is_empty() {
        return Ok(true);
    }
    let store = state.instances.read().await;
    Ok(!store.instances.iter().any(|i| running.contains(&i.id) && crate::commands::orbit::has_orbit_client(i)))
}

#[tauri::command]
pub async fn party_voice_start(app: AppHandle, state: State<'_, AppState>, host: String, port: u16, slot: u32, key: String) -> Result<()> {
    if !cfg!(windows) {
        return Err(LauncherError::msg("Party Chat is Windows-only in the beta"));
    }
    let key = base64::engine::general_purpose::STANDARD.decode(key.as_bytes()).map_err(|_| LauncherError::msg("Bad voice key"))?;
    state.party_voice.start(app, &host, port, slot, &key).await
}

#[tauri::command]
pub async fn party_voice_stop(state: State<'_, AppState>) -> Result<()> {
    state.party_voice.stop().await;
    Ok(())
}

/// One 20 ms Opus frame of your voice, encoded by the webview.
#[tauri::command]
pub async fn party_voice_send(state: State<'_, AppState>, seq: u16, data: Vec<u8>) -> Result<()> {
    state.party_voice.send(seq, &data).await
}
