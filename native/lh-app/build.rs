fn main() {
    slint_build::compile("ui/app.slint").expect("compile Slint shell");
    println!("cargo:rerun-if-changed=ui/theme.slint");
    println!("cargo:rerun-if-changed=ui/study.slint");
}
