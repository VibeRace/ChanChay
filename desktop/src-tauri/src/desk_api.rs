//! Giao thức runlab:// phục vụ giao diện (nhúng sẵn) và /api/*. Phần riêng của desktop (cài đặt, sao lưu,
//! mở thư mục) ở đây; phần còn lại dùng chung với máy chủ (runlab_core::api).
use crate::{apply_theme, Desk};
use runlab_core::api::{self, bad, ok, ApiError, ApiResult, Body};
use runlab_core::{db, garmin, settings, sync, update, wx, PUBLIC};
use serde_json::{json, Value};
use tauri::http::{header, Request, Response, StatusCode};

const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'";

pub async fn handle(d: &Desk, req: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = req.uri().path().to_string();
    if !path.starts_with("/api/") { return asset(&path); }
    let method = req.method().as_str().to_string();
    let force = req.uri().query().is_some_and(|q| q.split('&').any(|p| p == "force=1"));
    let body: Value = if req.body().is_empty() {
        Value::Null
    } else {
        match serde_json::from_slice(req.body()) {
            Ok(v) => v,
            Err(_) => return api::respond(Err(bad("Dữ liệu JSON không hợp lệ"))),
        }
    };
    let r = match own(d, &method, &path, &body).await {
        Some(r) => r,
        None => api::route(&d.core, &method, &path, force, &body).await.unwrap_or_else(|| Err(api::not_found())),
    };
    api::respond(r)
}

fn asset(path: &str) -> Response<Vec<u8>> {
    let name = match path.trim_start_matches('/') { "" => "index.html", p => p };
    // Service worker và tệp cấu hình máy chủ chỉ dành cho bản web.
    let file = (!matches!(name, "sw.js" | "_headers")).then(|| PUBLIC.get_file(name)).flatten();
    let Some(f) = file else {
        return Response::builder().status(StatusCode::NOT_FOUND).body(b"Not found".to_vec()).unwrap();
    };
    let ct = api::content_type(name);
    let mut r = Response::builder().header(header::CONTENT_TYPE, ct).header("X-Content-Type-Options", "nosniff");
    if ct.starts_with("text/html") { r = r.header("Content-Security-Policy", CSP); }
    r.body(f.contents().to_vec()).unwrap()
}

async fn own(d: &Desk, method: &str, path: &str, b: &Value) -> Option<ApiResult> {
    let st = &d.core;
    Some(match (method, path) {
        ("GET", "/api/data") => data(d),
        ("GET", "/api/settings") => Ok(Body::Json(settings::public(&st.conn()))),
        ("PUT", "/api/settings") => save_settings(d, b).await,
        ("POST", "/api/settings/test") => match garmin::request_token(st, true).await {
            Ok(_) => Ok(Body::Json(json!({ "ok": true, "tokenExp": garmin::token_exp(st) }))),
            Err(e) => Err(e.into()),
        },
        ("POST", "/api/export") => export(d),
        ("POST", "/api/export-csv") => export_csv(d),
        ("POST", "/api/export-png") => export_png(d, b),
        ("POST", "/api/update") => check_update(d, b["force"] == json!(true)).await,
        ("POST", "/api/update/skip") => update::skip(&st.conn(), &version(d)).map(Body::Json).map_err(Into::into),
        ("POST", "/api/update/open") => { open_url(update::PAGE); ok() }
        ("POST", "/api/open-folder") => { open_folder(&st.dir); ok() }
        ("POST", "/api/logout") => ok(),
        _ => return None,
    })
}

fn data(d: &Desk) -> ApiResult {
    let mut v = api::data(&d.core, json!({ "brief": null, "weightFloor": null, "place": null }))?;
    v["desktop"] = json!(true);
    v["telegram"] = json!(false);
    v["settings"] = settings::public(&d.core.conn());
    Ok(Body::Json(v))
}

fn version(d: &Desk) -> String { d.app.package_info().version.to_string() }

/// Bản debug: UPDATE_API trỏ tới máy chủ giả lập khi thử.
async fn check_update(d: &Desk, force: bool) -> ApiResult {
    let url = std::env::var("UPDATE_API").ok().filter(|_| cfg!(debug_assertions)).unwrap_or_else(|| update::API.into());
    update::check(&d.core, &url, &version(d), force).await.map(Body::Json)
}

async fn save_settings(d: &Desk, b: &Value) -> ApiResult {
    let st = &d.core;
    // Tìm tọa độ nơi ở qua Open-Meteo nếu người dùng đổi nơi ở (chỉ gửi tên thành phố/quận).
    let mut new_place: Option<Value> = None;
    if let Some(v) = b.get("place") {
        let cur = db::meta_json(&st.conn(), "prefs", json!({}))["place"].clone();
        match v {
            Value::Null => new_place = Some(Value::Null),
            Value::String(p) if p.trim().is_empty() => new_place = Some(Value::Null),
            Value::String(p) if p.chars().count() <= 80 => {
                let p = p.trim();
                if cur["name"].as_str() != Some(p) {
                    match wx::geocode(st, p).await {
                        Err(()) => return Err(ApiError(502, "Không kết nối được dịch vụ bản đồ, thử lại sau".into())),
                        Ok(Value::Null) => return Err(bad("Không tìm thấy nơi này. Thử tên thành phố hoặc quận, huyện.")),
                        Ok(place) => new_place = Some(place),
                    }
                }
            }
            _ => return Err(bad("Tên nơi ở không hợp lệ")),
        }
    }
    let trigger_wx = {
        let c = st.conn();
        let before = settings::read(&c)["historyFrom"].clone();
        settings::update(&c, b).map_err(|m| ApiError(400, m))?;
        let mut trigger_wx = false;
        if let Some(place) = new_place {
            let mut prefs = db::meta_json(&c, "prefs", json!({}));
            if !prefs.is_object() { prefs = json!({}); }
            trigger_wx = place.is_object();
            prefs["place"] = place;
            db::set_meta(&c, "prefs", &prefs.to_string())?;
        }
        // Lấy lịch sử xa hơn: xếp hàng tải phần còn thiếu.
        if let Some(from) = b["historyFrom"].as_str().filter(|_| b["historyFrom"] != before) {
            if db::get_meta(&c, "planned_day").is_some() { sync::backfill(st, &c, from)?; }
        }
        trigger_wx
    };
    if trigger_wx {
        let st = st.clone();
        tauri::async_runtime::spawn(async move { let _ = wx::backfill(&st).await; });
    }
    apply_theme(d);
    Ok(Body::Json(settings::public(&st.conn())))
}

/// Bản sao lưu đầy đủ, đặt trong thư mục Tải về.
/// Chụp và xóa key/token ngay trong thư mục dữ liệu (quyền 0700) trước khi đưa sang Tải về để không lộ key tạm thời.
fn export(d: &Desk) -> ApiResult {
    use tauri::Manager;
    let st = &d.core;
    let dir = d.app.path().download_dir().unwrap_or_else(|_| st.dir.clone());
    let name = format!("ChanChay-{}.db", chrono::Local::now().format("%Y%m%d-%H%M"));
    let tmp = st.dir.join(format!(".export-{}.tmp", std::process::id()));
    let file = dir.join(&name);
    let _ = std::fs::remove_file(&tmp);
    st.conn().execute("VACUUM INTO ?", [tmp.to_string_lossy()])?;
    let clean = (|| -> Result<(), ApiError> {
        let copy = rusqlite::Connection::open(&tmp)?;
        copy.execute_batch("PRAGMA secure_delete = ON")?;
        copy.execute("DELETE FROM meta WHERE k IN ('api_key', 'token', 'token_next_try', 'lock')", [])?;
        copy.execute_batch("VACUUM")?;
        drop(copy);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
        }
        if file.exists() { let _ = std::fs::remove_file(&file); }
        if std::fs::rename(&tmp, &file).is_err() {
            std::fs::copy(&tmp, &file).map_err(|e| ApiError(500, format!("Không tạo được bản sao: {e}")))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600));
            }
            let _ = std::fs::remove_file(&tmp);
        }
        Ok(())
    })();
    if let Err(e) = clean {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    Ok(Body::Json(json!({ "path": file.to_string_lossy() })))
}

/// Xuất CSV toàn bộ lịch sử hoạt động trực tiếp vào thư mục Tải về (tránh WKWebView điều hướng khi dùng <a download>).
fn export_csv(d: &Desk) -> ApiResult {
    use tauri::Manager;
    let bytes = api::csv_bytes(&d.core)?;
    let dir = d.app.path().download_dir().unwrap_or_else(|_| d.core.dir.clone());
    let file = dir.join(format!("ChanChay-{}.csv", chrono::Local::now().format("%Y%m%d-%H%M")));
    api::write_atomic(&file, &bytes).map_err(|e| ApiError(500, format!("Không lưu được file CSV: {e}")))?;
    Ok(Body::Json(json!({ "path": file.to_string_lossy() })))
}

/// Lưu ảnh thẻ PNG (base64 trong JSON) trực tiếp vào thư mục Tải về trên Desktop.
/// Gửi bằng chuỗi JSON thay vì Blob để tránh lỗi WKWebView trên macOS làm rỗng body với giao thức runlab://.
fn export_png(d: &Desk, b: &Value) -> ApiResult {
    use tauri::Manager;
    let raw = b["data"].as_str().ok_or_else(|| bad("Thiếu dữ liệu ảnh"))?;
    let raw = raw.strip_prefix("data:image/png;base64,").unwrap_or(raw);
    let bytes = api::decode_base64(raw).map_err(|_| bad("Dữ liệu ảnh không hợp lệ"))?;
    if bytes.len() < 8 || bytes.len() > 8 * 1024 * 1024 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
        return Err(bad("Ảnh PNG không hợp lệ"));
    }
    let raw_name = b["filename"].as_str().unwrap_or("chanchay-hom-nay.png");
    let ok_name = !raw_name.is_empty() && raw_name.len() <= 64 && raw_name.ends_with(".png")
        && raw_name.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
        && !raw_name.contains("..");
    let name = if ok_name { raw_name } else { "chanchay-hom-nay.png" };
    let dir = d.app.path().download_dir().unwrap_or_else(|_| d.core.dir.clone());
    let file = dir.join(name);
    if api::write_atomic(&file, &bytes).is_ok() {
        return Ok(Body::Json(json!({ "path": file.to_string_lossy() })));
    }
    let fallback = d.core.dir.join(name);
    api::write_atomic(&fallback, &bytes).map_err(|e| ApiError(500, format!("Không lưu được ảnh: {e}")))?;
    Ok(Body::Json(json!({ "path": fallback.to_string_lossy() })))
}

fn open_folder(dir: &std::path::Path) {
    let cmd = if cfg!(target_os = "macos") { "open" } else if cfg!(windows) { "explorer" } else { "xdg-open" };
    let _ = std::process::Command::new(cmd).arg(dir).spawn();
}

/// Mở trang web bằng trình duyệt mặc định. Chỉ dùng với địa chỉ cố định trong mã nguồn.
fn open_url(url: &str) {
    let mut cmd = if cfg!(windows) {
        let mut c = std::process::Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    } else {
        std::process::Command::new(if cfg!(target_os = "macos") { "open" } else { "xdg-open" })
    };
    let _ = cmd.arg(url).spawn();
}
