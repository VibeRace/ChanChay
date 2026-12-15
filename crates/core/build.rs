fn main() {
    // Giao diện (public) và lược đồ (migrations) được nhúng vào lúc build: đổi file ở đó thì build lại.
    println!("cargo:rerun-if-changed=../../public");
    println!("cargo:rerun-if-changed=../../migrations");
}
