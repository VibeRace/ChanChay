//! Chán Chạy cho máy tính: mỗi người dùng key Garmin cá nhân của mình, dữ liệu nằm trên máy, không cần máy chủ.
mod desk_api;
#[cfg(debug_assertions)]
mod debug_http;

use runlab_core::{db, settings, sync, Core, Options, St};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// Lõi dùng chung và cửa sổ app (để đổi màu sáng/tối, tìm thư mục Tải về).
#[derive(Clone)]
pub struct Desk {
    pub core: St,
    pub app: AppHandle,
}

/// Sáng/tối theo cài đặt; "auto" theo hệ điều hành. Giao diện đổi theo nhờ prefers-color-scheme.
pub fn apply_theme(d: &Desk) {
    let theme = settings::read(&d.core.conn())["theme"].as_str().unwrap_or("auto").to_string();
    if let Some(w) = d.app.get_webview_window("main") {
        let _ = w.set_theme(match theme.as_str() {
            "light" => Some(tauri::Theme::Light),
            "dark" => Some(tauri::Theme::Dark),
            _ => None,
        });
    }
}

pub fn run() {
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("runlab", |ctx, req, responder| {
            let d = ctx.app_handle().state::<Desk>().inner().clone();
            tauri::async_runtime::spawn(async move { responder.respond(desk_api::handle(&d, req).await) });
        })
        .setup(|app| {
            let dir = std::env::var_os("RUNLAB_DATA_DIR").map(PathBuf::from).unwrap_or(app.path().app_data_dir()?);
            // Chuyển tự động thư mục dữ liệu từ tên cũ (app.nhatkychay.desktop) sang tên mới nếu chưa có.
            if !dir.exists() {
                if let Some(old) = dir.parent().map(|p| p.join("app.nhatkychay.desktop")).filter(|p| p.exists()) {
                    let _ = std::fs::rename(old, &dir);
                }
            }
            std::fs::create_dir_all(&dir)?;
            let file = dir.join("running.db");
            let conn = db::open(&file)?;
            #[cfg(unix)]
            {
                // Dữ liệu sức khỏe và key Garmin: chỉ tài khoản người dùng đọc được.
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
                let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600));
            }
            let opt = Options {
                api_key: None, timezone: None, history_from: None, budget: 20, delay_ms: 300, server: false,
                meteo_api: std::env::var("METEO_API").ok(),
                geocode_api: std::env::var("GEOCODE_API").ok(),
                archive_api: std::env::var("ARCHIVE_API").ok(),
            };
            let core = Core::new(conn, dir, std::env::var("GARMIN_BASE_URL").ok(), opt)?;
            let d = Desk { core: core.clone(), app: app.handle().clone() };
            app.manage(d.clone());

            // Windows (WebView2) dùng http://<giao thức>.localhost cho giao thức riêng.
            let url = if cfg!(windows) { "http://runlab.localhost/" } else { "runlab://localhost/" };
            WebviewWindowBuilder::new(app, "main", WebviewUrl::CustomProtocol(url.parse()?))
                .title("Chán Chạy")
                .inner_size(1200.0, 820.0)
                .min_inner_size(380.0, 560.0)
                // Bản debug: RUNLAB_HIDDEN=1 để chạy thử tự động mà không mở cửa sổ.
                .visible(!(cfg!(debug_assertions) && std::env::var_os("RUNLAB_HIDDEN").is_some()))
                .build()?;
            apply_theme(&d);
            tauri::async_runtime::spawn(sync::auto_loop(core));
            #[cfg(debug_assertions)]
            if let Some(port) = std::env::var("RUNLAB_DEBUG_PORT").ok().and_then(|p| p.parse().ok()) {
                debug_http::serve(d, port);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("không khởi động được ứng dụng");
}
