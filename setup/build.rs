// ORBIT_SETUP_PAYLOAD = path of the launcher's NSIS installer to carry inside Orbit-Launcher-Setup.exe
// (release.yml sets it on the second build). Without it this builds the payload-free orbit-setup.exe
// that ships next to the launcher and applies updates.
fn main() {
    println!("cargo::rustc-check-cfg=cfg(payload)");
    println!("cargo:rerun-if-env-changed=ORBIT_SETUP_PAYLOAD");
    println!("cargo:rerun-if-env-changed=ORBIT_SETUP_VERSION");
    if let Ok(path) = std::env::var("ORBIT_SETUP_PAYLOAD") {
        if !path.is_empty() {
            let path = std::fs::canonicalize(&path).unwrap_or_else(|e| panic!("ORBIT_SETUP_PAYLOAD {path}: {e}"));
            println!("cargo:rerun-if-changed={}", path.display());
            println!("cargo:rustc-env=ORBIT_SETUP_PAYLOAD_PATH={}", path.display());
            println!("cargo:rustc-cfg=payload");
        }
    }
    tauri_build::build()
}
