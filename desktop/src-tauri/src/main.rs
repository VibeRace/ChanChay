// Không mở cửa sổ console trên Windows ở bản phát hành.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    chanchay_lib::run()
}
