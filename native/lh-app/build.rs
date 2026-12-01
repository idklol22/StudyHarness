fn main() {
    slint_build::compile("ui/app.slint").expect("compile Slint shell");
    println!("cargo:rerun-if-changed=ui/theme.slint");
    println!("cargo:rerun-if-changed=ui/controls.slint");
    println!("cargo:rerun-if-changed=ui/today.slint");
    println!("cargo:rerun-if-changed=ui/settings.slint");
    println!("cargo:rerun-if-changed=ui/study.slint");
    println!("cargo:rerun-if-changed=ui/workspace.slint");
    println!("cargo:rerun-if-changed=ui/notes.slint");
    println!("cargo:rerun-if-changed=ui/pdf.slint");
}
