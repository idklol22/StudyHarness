//! No download at build time: an offline `cargo test` must always work.
//! A bundled DLL is discovered at runtime (see `src/engine.rs`); this script
//! only makes the build notice a newly added/removed DLL and tells the owner
//! how to supply one when it is absent.

use std::path::Path;

fn main() {
    println!("cargo:rerun-if-changed=bin/pdfium.dll");
    if cfg!(windows) && !Path::new("bin/pdfium.dll").is_file() {
        println!(
            "cargo:warning=lh-pdf: no bundled pdfium.dll — the viewer will show 'PDF engine missing'. \
             See native/lh-pdf/README.md and scripts/fetch-pdfium.ps1."
        );
    }
}
