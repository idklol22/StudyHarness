fn main() {
    // `tauri.conf.json` bundles the curated Next payload (`scripts/build-server.mjs`
    // output) from `.next/standalone`. A fresh checkout has no build output, and
    // tauri-build refuses a missing resource path. Create the empty directory
    // when absent so `cargo check` works before `npm run build`; the Rust shell
    // independently refuses to launch without the real payload.
    let standalone = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join(".next")
        .join("standalone");
    if !standalone.exists() {
        let _ = std::fs::create_dir_all(&standalone);
    }

    tauri_build::build()
}
