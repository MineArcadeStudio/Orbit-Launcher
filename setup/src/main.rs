//! Orbit Setup: installs Orbit Launcher, or applies a launcher update, behind an animated window
//! (ui/). The launcher's own NSIS installer does the work underneath, run silently, so the install
//! is exactly what the NSIS installer would do (per-user, %LOCALAPPDATA%\Orbit Launcher, Start menu
//! entry, Windows Settings > Apps uninstall entry).
//!
//! Install: `Orbit-Launcher-Setup.exe` (the NSIS installer is inside it, see build.rs), or
//!          `orbit-setup.exe --installer <setup.exe>`.
//! Update:  `orbit-setup.exe --update <setup.exe> --from <version> --to <version> --wait-pid <pid>`,
//!          started by the launcher, which then quits. The launcher opens again when it's done.
//! `--demo` (debug builds) walks through the screens without installing anything.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

const PRODUCT: &str = "Orbit Launcher";
const MAIN_EXE: &str = "orbit-launcher.exe";
const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Orbit Launcher";
const PRODUCT_KEY: &str = r"Software\orbitlauncher\Orbit Launcher";

#[cfg(payload)]
const PAYLOAD: Option<&[u8]> = Some(include_bytes!(env!("ORBIT_SETUP_PAYLOAD_PATH")));
#[cfg(not(payload))]
const PAYLOAD: Option<&[u8]> = None;
/// The launcher version inside PAYLOAD.
const PAYLOAD_VERSION: Option<&str> = option_env!("ORBIT_SETUP_VERSION");

#[derive(Debug, Default, Clone)]
struct Args {
    update: Option<PathBuf>,
    installer: Option<PathBuf>,
    from: Option<String>,
    to: Option<String>,
    wait_pid: Option<u32>,
    demo: bool,
}

impl Args {
    fn parse() -> Args {
        let mut args = Args::default();
        let mut it = std::env::args().skip(1);
        while let Some(arg) = it.next() {
            match arg.as_str() {
                "--update" => args.update = it.next().map(PathBuf::from),
                "--installer" => args.installer = it.next().map(PathBuf::from),
                "--from" => args.from = it.next(),
                "--to" => args.to = it.next(),
                "--wait-pid" => args.wait_pid = it.next().and_then(|p| p.parse().ok()),
                "--demo" if cfg!(debug_assertions) => args.demo = true,
                _ => {}
            }
        }
        args
    }

    fn is_update(&self) -> bool {
        self.update.is_some()
    }
}

struct Setup {
    args: Args,
    /// Where the launcher ended up, once installed.
    installed_dir: Mutex<Option<PathBuf>>,
    running: Mutex<bool>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Installed {
    version: Option<String>,
    dir: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    mode: &'static str,
    /// The version this run installs.
    version: Option<String>,
    from: Option<String>,
    installed: Option<Installed>,
    install_dir: String,
    /// Whether there's an installer to run at all.
    ready: bool,
    demo: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Stage {
    stage: &'static str,
}

fn default_dir() -> PathBuf {
    dirs::data_local_dir().unwrap_or_else(std::env::temp_dir).join(PRODUCT)
}

#[cfg(windows)]
fn installed() -> Option<Installed> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let dir: String = hkcu.open_subkey(PRODUCT_KEY).ok()?.get_value("").ok()?;
    let dir = dir.trim_matches('"').to_string();
    if !Path::new(&dir).join(MAIN_EXE).exists() {
        return None;
    }
    // The launcher file's own version first: the uninstall entry can be out of date.
    let version = file_version(&Path::new(&dir).join(MAIN_EXE))
        .or_else(|| hkcu.open_subkey(UNINSTALL_KEY).ok().and_then(|k| k.get_value::<String, _>("DisplayVersion").ok()));
    Some(Installed { version, dir })
}

/// The ProductVersion string in an exe's version resource (like `0.6.11-beta.2`).
#[cfg(windows)]
fn file_version(path: &Path) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{GetFileVersionInfoSizeW, GetFileVersionInfoW, VerQueryValueW};
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        let size = GetFileVersionInfoSizeW(wide.as_ptr(), std::ptr::null_mut());
        if size == 0 {
            return None;
        }
        let mut data = vec![0u8; size as usize];
        if GetFileVersionInfoW(wide.as_ptr(), 0, size, data.as_mut_ptr().cast()) == 0 {
            return None;
        }
        // The first language/code page in the translation table.
        let mut ptr: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len = 0u32;
        let key: Vec<u16> = "\\VarFileInfo\\Translation".encode_utf16().chain(Some(0)).collect();
        if VerQueryValueW(data.as_ptr().cast(), key.as_ptr(), &mut ptr, &mut len) == 0 || len < 4 {
            return None;
        }
        let lang = *(ptr as *const u16);
        let page = *(ptr as *const u16).add(1);
        let key: Vec<u16> = format!("\\StringFileInfo\\{lang:04x}{page:04x}\\ProductVersion").encode_utf16().chain(Some(0)).collect();
        if VerQueryValueW(data.as_ptr().cast(), key.as_ptr(), &mut ptr, &mut len) == 0 || len == 0 {
            return None;
        }
        let text = std::slice::from_raw_parts(ptr as *const u16, len as usize);
        let text = String::from_utf16_lossy(text).trim_end_matches('\0').trim().to_string();
        (!text.is_empty()).then_some(text)
    }
}

#[cfg(not(windows))]
fn installed() -> Option<Installed> {
    let _ = (UNINSTALL_KEY, PRODUCT_KEY);
    None
}

#[tauri::command]
fn setup_info(state: State<'_, Setup>) -> Info {
    let args = &state.args;
    let installed = installed();
    let install_dir = installed.as_ref().map(|i| PathBuf::from(&i.dir)).unwrap_or_else(default_dir);
    Info {
        mode: if args.is_update() { "update" } else { "install" },
        version: if args.is_update() { args.to.clone() } else { PAYLOAD_VERSION.map(str::to_string).or(args.to.clone()) },
        from: args.from.clone().or_else(|| installed.as_ref().and_then(|i| i.version.clone())),
        installed,
        install_dir: install_dir.display().to_string(),
        ready: args.demo || args.update.is_some() || args.installer.is_some() || PAYLOAD.is_some(),
        demo: args.demo,
    }
}

/// Wait (up to 20 s) for the launcher that handed over the update to quit.
#[cfg(windows)]
fn wait_for_exit(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE};
    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if !handle.is_null() {
            WaitForSingleObject(handle, 20_000);
            CloseHandle(handle);
        }
    }
}

#[cfg(not(windows))]
fn wait_for_exit(_pid: u32) {}

#[cfg(windows)]
fn hidden(cmd: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(0x0800_0000) // CREATE_NO_WINDOW
}

#[cfg(not(windows))]
fn hidden(cmd: &mut Command) -> &mut Command {
    cmd
}

fn emit(app: &AppHandle, stage: &'static str) {
    log::info!("setup: {stage}");
    let _ = app.emit("setup://stage", Stage { stage });
}

/// The NSIS installer to run, written out of the payload if this is the full installer.
fn installer_path(args: &Args, temp: &Path) -> Result<PathBuf, String> {
    if let Some(path) = args.update.as_ref().or(args.installer.as_ref()) {
        return if path.exists() { Ok(path.clone()) } else { Err(format!("The installer is missing ({}).", path.display())) };
    }
    let bytes = PAYLOAD.ok_or("This copy of Orbit Setup has no installer inside it. Download Orbit-Launcher-Setup.exe again.")?;
    std::fs::create_dir_all(temp).map_err(|e| format!("Couldn't make a temporary folder: {e}"))?;
    let path = temp.join("Orbit Launcher installer.exe");
    std::fs::write(&path, bytes).map_err(|e| format!("Couldn't unpack the installer: {e}"))?;
    Ok(path)
}

fn install(app: &AppHandle, args: &Args, desktop_shortcut: bool) -> Result<PathBuf, String> {
    let update = args.is_update();
    emit(app, "prepare");
    if let Some(pid) = args.wait_pid {
        wait_for_exit(pid);
    }
    let temp = std::env::temp_dir().join(format!("orbit-setup-{}", std::process::id()));
    let installer = installer_path(args, &temp)?;
    // Give the "getting ready" step a moment on screen; it's otherwise instant.
    std::thread::sleep(Duration::from_millis(700));

    emit(app, "install");
    let had_desktop_shortcut = desktop_link().is_some_and(|l| l.exists());
    let mut cmd = Command::new(&installer);
    cmd.arg("/S");
    if update {
        cmd.arg("/UPDATE");
    }
    let status = hidden(&mut cmd).status().map_err(|e| format!("Couldn't start the installer: {e}"))?;
    if !status.success() {
        return Err(match status.code() {
            Some(1) => "The install was cancelled.".into(),
            Some(2) => "The installer stopped partway. Close Orbit Launcher if it's open and try again.".into(),
            code => format!("The installer failed (code {}).", code.unwrap_or(-1)),
        });
    }

    emit(app, "shortcuts");
    // The silent installer always adds the desktop shortcut on a fresh install; take it away again
    // if it wasn't wanted (and wasn't there before).
    if !update && !desktop_shortcut && !had_desktop_shortcut {
        if let Some(link) = desktop_link() {
            let _ = std::fs::remove_file(link);
        }
    }
    std::thread::sleep(Duration::from_millis(500));

    emit(app, "finish");
    let _ = std::fs::remove_dir_all(&temp);
    if update {
        // The launcher left its downloaded update in a folder of its own.
        if let Some(dir) = args.update.as_ref().and_then(|p| p.parent()) {
            if dir.file_name().is_some_and(|n| n.to_string_lossy().starts_with("orbit-update-")) {
                let _ = std::fs::remove_file(args.update.as_ref().unwrap());
            }
        }
    }
    std::thread::sleep(Duration::from_millis(600));
    let dir = installed().map(|i| PathBuf::from(i.dir)).unwrap_or_else(default_dir);
    if !dir.join(MAIN_EXE).exists() {
        return Err("The installer finished, but Orbit Launcher isn't where it should be.".into());
    }
    Ok(dir)
}

fn desktop_link() -> Option<PathBuf> {
    dirs::desktop_dir().map(|d| d.join(format!("{PRODUCT}.lnk")))
}

/// Walks through the stages without installing anything (`--demo`, debug builds).
fn demo(app: &AppHandle) -> Result<PathBuf, String> {
    for (stage, ms) in [("prepare", 1200), ("install", 4200), ("shortcuts", 900), ("finish", 900)] {
        emit(app, stage);
        std::thread::sleep(Duration::from_millis(ms));
    }
    if std::env::var("ORBIT_SETUP_DEMO_FAIL").is_ok() {
        return Err("The installer stopped partway. Close Orbit Launcher if it's open and try again.".into());
    }
    Ok(default_dir())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Done {
    dir: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Failed {
    message: String,
}

#[tauri::command]
fn setup_run(app: AppHandle, state: State<'_, Setup>, desktop_shortcut: bool) {
    {
        let mut running = state.running.lock().unwrap_or_else(|p| p.into_inner());
        if *running {
            return;
        }
        *running = true;
    }
    let args = state.args.clone();
    std::thread::spawn(move || {
        let result = if args.demo { demo(&app) } else { install(&app, &args, desktop_shortcut) };
        let state = app.state::<Setup>();
        *state.running.lock().unwrap_or_else(|p| p.into_inner()) = false;
        match result {
            Ok(dir) => {
                *state.installed_dir.lock().unwrap_or_else(|p| p.into_inner()) = Some(dir.clone());
                let _ = app.emit("setup://done", Done { dir: dir.display().to_string() });
            }
            Err(message) => {
                log::warn!("setup failed: {message}");
                let _ = app.emit("setup://error", Failed { message });
            }
        }
    });
}

/// Open the installed launcher.
#[tauri::command]
fn setup_launch(state: State<'_, Setup>) -> Result<(), String> {
    if state.args.demo {
        return Ok(());
    }
    let dir = state
        .installed_dir
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone()
        .or_else(|| installed().map(|i| PathBuf::from(i.dir)))
        .ok_or("Orbit Launcher isn't installed.")?;
    // WebView2 settings meant for Setup's own window (a profile folder, debugging) mustn't follow the
    // launcher, which keeps its own.
    Command::new(dir.join(MAIN_EXE))
        .current_dir(&dir)
        .env_remove("WEBVIEW2_USER_DATA_FOLDER")
        .env_remove("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS")
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Couldn't open Orbit Launcher: {e}"))
}

#[tauri::command]
fn setup_quit(app: AppHandle, state: State<'_, Setup>) {
    if !*state.running.lock().unwrap_or_else(|p| p.into_inner()) {
        app.exit(0);
    }
}

/// No WebView2 to draw the window with (a very old or stripped-down Windows): run the NSIS installer
/// with its own window instead, which also installs WebView2.
fn fallback_without_webview(args: &Args) -> bool {
    if tauri::webview_version().is_ok() {
        return false;
    }
    let temp = std::env::temp_dir().join(format!("orbit-setup-{}", std::process::id()));
    if let Ok(path) = installer_path(args, &temp) {
        let mut cmd = Command::new(path);
        if args.is_update() {
            cmd.args(["/P", "/UPDATE", "/R"]);
        }
        let _ = cmd.status();
    }
    let _ = std::fs::remove_dir_all(&temp);
    true
}

fn main() {
    let args = Args::parse();
    if fallback_without_webview(&args) {
        return;
    }
    let update = args.is_update();
    tauri::Builder::default()
        .manage(Setup { args, installed_dir: Mutex::new(None), running: Mutex::new(false) })
        .invoke_handler(tauri::generate_handler![setup_info, setup_run, setup_launch, setup_quit])
        .setup(move |app| {
            // Hidden until the page has painted its first frame (ui/setup.js shows it), so there's
            // no white flash before the animation.
            WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("index.html".into()))
                .title(if update { "Updating Orbit Launcher" } else { "Orbit Launcher Setup" })
                .inner_size(880.0, 540.0)
                .resizable(false)
                .maximizable(false)
                .decorations(false)
                .shadow(true)
                .center()
                .visible(false)
                .background_color(tauri::window::Color(11, 13, 16, 255))
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Orbit Setup couldn't start");
}
