/// 웹뷰가 부를 수 있는 앱 명령 목록. 여기 있는 이름마다 `allow-<명령>` 권한이 생기고,
/// capabilities/default.json에서 main 창에 준 것만 호출할 수 있다 (등록하지 않은 명령은 거부).
const APP_COMMANDS: &[&str] = &[
    "app_info",
    "take_launch_files",
    "confirm_close",
    "http_fetch",
    "http_cancel",
    "open_file_dialog",
    "save_file_dialog",
    "pick_folder_dialog",
    "stat_file",
    "read_file",
    "write_file",
    "write_file_in_dir",
    "write_stream_open",
    "write_stream_chunk",
    "write_stream_finish",
    "write_stream_abort",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(APP_COMMANDS)))
        .expect("tauri-build 실패");
}
