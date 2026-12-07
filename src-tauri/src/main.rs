// 릴리스 빌드에서 콘솔 창을 띄우지 않는다 (지우지 말 것)
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    pdf_studio_lib::run();
}
