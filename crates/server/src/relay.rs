//! Chạy trên máy ở nhà: `runlab-server relay [--force]`.
//! Đổi Garmin API key lấy token 24 giờ rồi gửi lên server; key không rời máy này.
//! Chỉ xin token mới khi token trên server còn dưới 12 giờ (giống scripts/relay.mjs).
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn home() -> PathBuf {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).unwrap_or_default()
}

fn load_env() -> HashMap<String, String> {
    let mut map: HashMap<String, String> = std::env::vars().collect();
    let path = std::env::var_os("RELAY_ENV").map(PathBuf::from)
        .unwrap_or_else(|| home().join(".config/running-lab/relay.env"));
    if let Ok(text) = std::fs::read_to_string(path) {
        for line in text.lines() {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') { continue; }
            if let Some((k, v)) = line.split_once('=') {
                let (k, v) = (k.trim(), v.trim());
                if !k.is_empty() && k.chars().all(|c| c.is_ascii_uppercase() || c == '_') {
                    map.entry(k.to_string()).or_insert_with(|| v.to_string());
                }
            }
        }
    }
    map
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub async fn run(force: bool) -> Result<(), String> {
    let env = load_env();
    let app_url = env.get("APP_URL").map(String::as_str).unwrap_or("").trim().trim_end_matches('/');
    let secret = env.get("RELAY_SECRET").map(String::as_str).unwrap_or("").trim();
    if app_url.is_empty() || secret.is_empty() { return Err("Thiếu APP_URL hoặc RELAY_SECRET".into()); }
    // So đúng tên máy: chỉ "http://localhost/..." được, "http://localhost.vidu.com" thì không.
    let url = reqwest::Url::parse(app_url).map_err(|_| "APP_URL không hợp lệ".to_string())?;
    let local = url.scheme() == "http" && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() != "https" && !local {
        return Err("APP_URL phải là https:// vì token được gửi qua đây".into());
    }

    let http = Client::builder().user_agent(concat!("chanchay-relay/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(30)).build().map_err(|e| e.to_string())?;
    let auth = format!("Bearer {secret}");

    let st = http.get(format!("{app_url}/api/relay/status")).header("Authorization", &auth)
        .send().await.map_err(|e| format!("Không kết nối được server: {e}"))?;
    if !st.status().is_success() {
        return Err(format!("Server từ chối relay (HTTP {}), kiểm tra RELAY_SECRET", st.status().as_u16()));
    }
    let exp = st.json::<Value>().await.map_err(|e| e.to_string())?["tokenExp"].as_i64().unwrap_or(0);
    let left_ms = exp * 1000 - now_ms();
    if left_ms > 12 * 3_600_000 && !force {
        println!("Token trên server còn {:.1} giờ, chưa cần làm mới.", left_ms as f64 / 3_600_000.0);
        return Ok(());
    }

    let key = match env.get("GARMIN_API_KEY").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(k) => k,
        None => std::fs::read_to_string(home().join(".config/garmin/connect-personal-api-key"))
            .map(|s| s.trim().to_string()).map_err(|_| "Không tìm thấy Garmin API key".to_string())?,
    };
    let base = env.get("GARMIN_BASE_URL").map(String::as_str).filter(|s| !s.trim().is_empty())
        .unwrap_or(runlab_core::garmin::GARMIN_URL).trim_end_matches('/');
    let r = http.post(format!("{base}/personalapitoken-service/personal-api/personal-api-key/token"))
        .header("Accept", "*/*").header("Authorization", format!("ApiKey {key}"))
        .send().await.map_err(|e| format!("Không gọi được Garmin: {e}"))?;
    if !r.status().is_success() {
        let s = r.status().as_u16();
        let hint = if s == 401 { ": key sai hoặc hết hạn" } else { "" };
        return Err(format!("Garmin không cấp token (HTTP {s}){hint}"));
    }
    let token = r.text().await.map_err(|e| e.to_string())?.trim().to_string();
    let up = http.post(format!("{app_url}/api/relay/token")).header("Authorization", &auth)
        .json(&json!({ "token": token })).send().await.map_err(|e| format!("Không gửi được token lên server: {e}"))?;
    if !up.status().is_success() {
        return Err(format!("Server không nhận token (HTTP {})", up.status().as_u16()));
    }
    let new_exp = up.json::<Value>().await.map_err(|e| e.to_string())?["tokenExp"].as_i64().unwrap_or(0);
    println!("Đã gửi token mới (exp: {new_exp}).");
    Ok(())
}
