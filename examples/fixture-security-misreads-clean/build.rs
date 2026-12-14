include!("build/registry_url.rs");

fn main() {
    println!("cargo:rustc-env=REGISTRY_URL={REGISTRY_URL}");
}
