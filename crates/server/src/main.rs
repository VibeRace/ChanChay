//! Máy chủ Chán Chạy cho VPS: cùng lõi với app desktop, thêm đăng nhập, relay, Telegram và sao lưu.
//! Đọc cấu hình từ biến môi trường giống bản Node trước đây (/etc/running-lab.env).
mod js;
mod notify;
mod relay;
mod web;

use chrono_tz::Tz;
use runlab_core::{db, sync, wx, Core, Options, St};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

pub struct Config {
    pub password: String,
    pub session_secret: String,
    pub relay_secret: String,
    pub cookie_secure: bool,
    pub trust_proxy: bool,
    pub timezone: Tz,
    pub telegram_token: String,
    pub telegram_chat: String,
    pub telegram_api: String,
    pub meteo_api: String,
}

pub struct Srv {
    pub core: St,
    pub cfg: Config,
    pub assets: web::Assets,
    pub db_path: PathBuf,
}

fn env(k: &str, d: &str) -> String {
    std::env::var(k).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()).unwrap_or_else(|| d.to_string())
}

/// Dữ liệu sức khỏe nằm sau các giá trị này: thiếu thì không chạy, không có mặc định.
fn read_config() -> Result<(Config, Options, String, PathBuf), String> {
    let cfg = Config {
        password: env("APP_PASSWORD", ""),
        session_secret: env("SESSION_SECRET", ""),
        relay_secret: env("RELAY_SECRET", ""),
        cookie_secure: env("COOKIE_SECURE", "1") != "0",
        trust_proxy: env("TRUST_PROXY", "") == "1",
        timezone: env("TIMEZONE", "Asia/Ho_Chi_Minh").parse().map_err(|_| "TIMEZONE không hợp lệ".to_string())?,
        telegram_token: env("TELEGRAM_BOT_TOKEN", ""),
        telegram_chat: env("TELEGRAM_CHAT_ID", ""),
        telegram_api: env("TELEGRAM_API", "https://api.telegram.org").trim_end_matches('/').to_string(),
        meteo_api: env("METEO_API", wx::METEO_URL).trim_end_matches('/').to_string(),
    };
    if cfg.password.chars().count() < 10 { return Err("APP_PASSWORD phải có ít nhất 10 ký tự".into()); }
    if cfg.session_secret.len() < 32 { return Err("SESSION_SECRET phải có ít nhất 32 ký tự (openssl rand -hex 32)".into()); }
    if !cfg.relay_secret.is_empty() && cfg.relay_secret.len() < 32 { return Err("RELAY_SECRET phải có ít nhất 32 ký tự".into()); }
    let backfill = env("BACKFILL_FROM", "");
    if !backfill.is_empty() && !runlab_core::api::is_day(&backfill) { return Err("BACKFILL_FROM phải có dạng YYYY-MM-DD".into()); }
    let opt = Options {
        api_key: Some(env("GARMIN_API_KEY", "")),
        timezone: Some(cfg.timezone),
        history_from: (!backfill.is_empty()).then_some(backfill),
        budget: env("SYNC_BUDGET", "12").parse().unwrap_or(12),
        delay_ms: env("SYNC_DELAY_MS", "1000").parse().unwrap_or(1000),
        server: true,
        meteo_api: Some(cfg.meteo_api.clone()),
        geocode_api: Some(env("GEOCODE_API", wx::GEOCODE_URL)),
        archive_api: Some(env("ARCHIVE_API", wx::ARCHIVE_URL)),
    };
    Ok((cfg, opt, env("GARMIN_BASE_URL", ""), PathBuf::from(env("DB_PATH", "data/running.db"))))
}

/// Chụp cơ sở dữ liệu vào `dir/YYYY-MM-DD.db` (an toàn khi app đang ghi), kiểm tra rồi mới đổi tên.
/// Token Garmin không nằm trong bản sao. Trả về đường dẫn, hoặc None nếu hôm nay đã có.
fn backup(db_path: &Path, dir: &Path, day: &str, keep: usize) -> Result<Option<PathBuf>, String> {
    let out = dir.join(format!("{day}.db"));
    let tmp = dir.join(format!(".{day}.tmp"));
    if out.exists() { return Ok(None); }
    let e = |e: rusqlite::Error| e.to_string();
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    { use std::os::unix::fs::PermissionsExt; let _ = std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)); }
    let _ = std::fs::remove_file(&tmp);
    let src = rusqlite::Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(e)?;
    src.execute("VACUUM INTO ?", [tmp.to_string_lossy()]).map_err(e)?;
    drop(src);
    let copy = rusqlite::Connection::open(&tmp).map_err(e)?;
    copy.execute_batch("PRAGMA secure_delete = ON; DELETE FROM meta WHERE k IN ('token', 'api_key')").map_err(e)?;
    let check: String = copy.query_row("PRAGMA integrity_check", [], |r| r.get(0)).map_err(e)?;
    drop(copy);
    if check != "ok" { return Err(format!("Bản sao lưu bị hỏng: {check}")); }
    std::fs::rename(&tmp, &out).map_err(|e| e.to_string())?;
    let mut old: Vec<_> = std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten()
        .map(|f| f.file_name().to_string_lossy().to_string())
        .filter(|n| n.len() == 13 && n.ends_with(".db") && runlab_core::api::is_day(&n[..10])).collect();
    old.sort();
    let n = old.len().saturating_sub(keep);
    for f in &old[..n] { let _ = std::fs::remove_file(dir.join(f)); }
    Ok(Some(out))
}

/// Mỗi giờ: đồng bộ tới khi hết việc, sao lưu mỗi ngày một bản, cảnh báo nếu đồng bộ hỏng.
/// Mỗi việc độc lập: một việc lỗi không chặn việc khác.
async fn hourly(s: &Srv) {
    for _ in 0..500 {
        let r = sync::sync_step(&s.core, false).await;
        if let Some(e) = r["error"].as_str() { eprintln!("sync: {e}"); }
        // Lỗi lẻ (504, mạng) không dừng cả lượt; hết token hay bị giới hạn thì lượt kế tiếp sẽ có done = 0.
        if r["busy"] == true || r["pending"].as_i64() == Some(0) || r["done"].as_i64() == Some(0) { break; }
    }
    let day = s.core.today(&s.core.conn());
    let db_path = s.db_path.clone();
    let dir = db_path.parent().unwrap_or(Path::new(".")).join("backups");
    let bak = tokio::task::spawn_blocking(move || backup(&db_path, &dir, &day, 14)).await
        .unwrap_or_else(|e| Err(format!("backup task: {e}")));
    match bak {
        Ok(Some(f)) => eprintln!("backup: {}", f.display()),
        Ok(None) => {}
        Err(e) => eprintln!("backup: {e}"),
    }
    match notify::alert_if_needed(s).await { Ok(true) => eprintln!("alert: đã gửi"), Err(e) => eprintln!("alert: {e}"), _ => {} }
    match wx::backfill(&s.core).await { Ok(0) => {} Ok(n) => eprintln!("weather: {n} buổi"), Err(e) => eprintln!("weather: {e}") }
}

/// Mỗi phút xem đã tới giờ nhắc, bản tin, tổng kết tuần hay có buổi chạy mới cần hỏi cảm nhận chưa.
async fn minutely(s: &Srv) {
    for (name, r) in [
        ("remind", notify::remind_if_due(s).await),
        ("brief", notify::brief_if_due(s).await),
        ("weekly", notify::weekly_if_due(s).await),
        ("checkin", notify::ask_checkins(s).await),
    ] {
        match r { Ok(true) => eprintln!("{name}: đã gửi"), Err(e) => eprintln!("{name}: {e}"), _ => {} }
    }
}

#[cfg(debug_assertions)]
pub async fn test_run(s: &Srv, b: &serde_json::Value) -> serde_json::Value {
    use serde_json::json;
    let r = match b["job"].as_str().unwrap_or("") {
        "remind" => notify::remind_if_due(s).await,
        "brief" => notify::brief_if_due(s).await,
        "weekly" => notify::weekly_if_due(s).await,
        "checkin" => notify::ask_checkins(s).await,
        "alert" => notify::alert_if_needed(s).await,
        "update" => notify::handle(s, &b["update"]).await.map(|_| true),
        "hourly" => { hourly(s).await; Ok(true) }
        "weather" => return match wx::backfill(&s.core).await { Ok(n) => json!({ "filled": n }), Err(e) => json!({ "error": e }) },
        _ => Err("việc lạ".into()),
    };
    match r { Ok(v) => json!({ "sent": v }), Err(e) => json!({ "error": e }) }
}

#[tokio::main]
async fn main() {
    if std::env::args().nth(1).as_deref() == Some("relay") {
        let force = std::env::args().any(|a| a == "--force");
        if let Err(e) = relay::run(force).await { eprintln!("relay: {e}"); std::process::exit(1); }
        return;
    }
    let (cfg, opt, base, db_path) = match read_config() {
        Ok(x) => x,
        Err(e) => { eprintln!("Cấu hình: {e}"); std::process::exit(1); }
    };
    if let Some(dir) = db_path.parent().filter(|d| !d.as_os_str().is_empty()) { let _ = std::fs::create_dir_all(dir); }
    let conn = db::open(&db_path).unwrap_or_else(|e| { eprintln!("Không mở được {}: {e}", db_path.display()); std::process::exit(1) });
    let dir = db_path.parent().filter(|d| !d.as_os_str().is_empty()).map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
    let core = Core::new(conn, dir, Some(base), opt).expect("không tạo được HTTP client");
    let assets = web::Assets::load(env("ASSET_CACHE", "1") != "0");
    let s = Arc::new(Srv { core, cfg, assets, db_path });

    if env("AUTO_SYNC", "1") != "0" {
        let h = s.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(3)).await;
            loop { hourly(&h).await; tokio::time::sleep(Duration::from_secs(3600)).await; }
        });
        let m = s.clone();
        tokio::spawn(async move {
            let mut tick = tokio::time::interval(Duration::from_secs(60));
            tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop { tick.tick().await; minutely(&m).await; }
        });
        // Nhận nút bấm và lệnh từ Telegram. Lỗi (mất mạng, bot bị đổi token) thì đợi rồi thử lại.
        if notify::enabled(&s) {
            let t = s.clone();
            tokio::spawn(async move {
                loop {
                    if let Err(e) = notify::poll(&t, 50).await { eprintln!("telegram poll: {e}"); tokio::time::sleep(Duration::from_secs(30)).await; }
                }
            });
        }
    }

    let addr: SocketAddr = format!("{}:{}", env("HOST", "127.0.0.1"), env("PORT", "8787")).parse().expect("HOST/PORT không hợp lệ");
    let listener = tokio::net::TcpListener::bind(addr).await.unwrap_or_else(|e| { eprintln!("Không mở được cổng {addr}: {e}"); std::process::exit(1) });
    eprintln!("running-lab: http://{addr}");
    let app = axum::Router::new().fallback(web::handler).with_state(s);
    let stop = async { let _ = tokio::signal::ctrl_c().await; };
    #[cfg(unix)]
    let stop = async {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("signal");
        tokio::select! { _ = stop => {}, _ = term.recv() => {} }
    };
    axum::serve(listener, app.into_make_service_with_connect_info::<SocketAddr>()).with_graceful_shutdown(stop).await.expect("máy chủ dừng do lỗi");
}
