//! Client cho Garmin Connect Personal API, gọi thẳng từ máy người dùng bằng key cá nhân của họ.
use crate::{db, St};
use base64::Engine;
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const GARMIN_URL: &str = "https://personal.connectapi.garmin.com";
const TOKEN_PATH: &str = "/personalapitoken-service/personal-api/personal-api-key/token";
/// Garmin giới hạn số lần xin token: lỗi thì đợi chừng này mới xin lại (trừ khi người dùng nhập key mới).
const TOKEN_RETRY_MS: i64 = 30 * 60_000;

#[derive(Debug)]
pub struct GarminError {
    pub status: u16,
    pub message: String,
    pub retry_after: u64,
}
impl GarminError {
    fn new(status: u16, message: impl Into<String>) -> Self {
        Self { status, message: message.into(), retry_after: 0 }
    }
}

pub fn now_ms() -> i64 {
    // Chỉ bản debug: kiểm thử đặt giờ giả bằng một tệp chứa số mili giây (RUNLAB_FAKE_NOW_FILE).
    #[cfg(debug_assertions)]
    if let Some(t) = std::env::var_os("RUNLAB_FAKE_NOW_FILE").and_then(|f| std::fs::read_to_string(f).ok()).and_then(|s| s.trim().parse().ok()) {
        return t;
    }
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Giờ hiện tại (theo đồng hồ giả khi kiểm thử).
pub fn now() -> chrono::DateTime<chrono::Utc> {
    chrono::DateTime::from_timestamp_millis(now_ms()).unwrap_or_default()
}

/// Giây hết hạn (claim `exp`) của JWT; 0 nếu không đọc được.
pub fn jwt_exp(token: &str) -> i64 {
    let Some(part) = token.split('.').nth(1) else { return 0 };
    let Ok(bytes) = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(part.trim_end_matches('=')) else { return 0 };
    serde_json::from_slice::<Value>(&bytes).ok().and_then(|v| v["exp"].as_f64()).map(|x| x as i64).unwrap_or(0)
}

pub fn token_exp(st: &St) -> i64 {
    db::meta_json(&st.conn(), "token", json!({}))["exp"].as_i64().unwrap_or(0)
}

/// Token còn hạn ít nhất 10 phút thì dùng lại, không thì xin token mới bằng key.
async fn token(st: &St) -> Result<String, GarminError> {
    let _turn = st.token_lock.lock().await;
    let (saved, no_key) = { let c = st.conn(); (db::meta_json(&c, "token", json!({})), st.api_key(&c).is_empty()) };
    if let (Some(t), Some(exp)) = (saved["token"].as_str(), saved["exp"].as_i64()) {
        let left = exp * 1000 - now_ms();
        // Không có key (máy chủ nhận token từ relay ở nhà): dùng tới khi hết hạn hẳn.
        if left > 10 * 60_000 || (no_key && left > 0) { return Ok(t.to_string()); }
        // Xin sớm trước khi hết hạn; Garmin lỗi thì vẫn dùng token cũ còn hạn.
        if left > 60_000 { return Ok(request_token(st, false).await.unwrap_or_else(|_| t.to_string())); }
    }
    request_token(st, false).await
}

/// `fresh`: người dùng bấm Kiểm tra kết nối, bỏ qua thời gian chờ sau lần lỗi trước.
pub async fn request_token(st: &St, fresh: bool) -> Result<String, GarminError> {
    let _turn = if fresh { Some(st.token_lock.lock().await) } else { None };
    let key = {
        let c = st.conn();
        let next: i64 = db::get_meta(&c, "token_next_try").and_then(|v| v.parse().ok()).unwrap_or(0);
        let key = st.api_key(&c);
        if key.is_empty() {
            return Err(GarminError::new(401, if st.opt.server { "Chưa có token Garmin còn hạn. Hãy chạy relay trên máy ở nhà, hoặc đặt GARMIN_API_KEY." }
                else { "Chưa nhập Personal API key của Garmin. Mở trang Cài đặt để nhập." }));
        }
        if !fresh && next > now_ms() {
            return Err(GarminError::new(401, "Lần xin token gần nhất thất bại, app sẽ tự thử lại sau ít phút."));
        }
        let _ = db::set_meta(&c, "token_next_try", &(now_ms() + TOKEN_RETRY_MS).to_string());
        key
    };
    let r = st.http.post(format!("{}{TOKEN_PATH}", st.base))
        .header("Accept", "*/*").header("Authorization", format!("ApiKey {key}"))
        .timeout(Duration::from_secs(30)).send().await
        .map_err(|e| GarminError::new(0, format!("Không kết nối được Garmin: {}", short_err(&e))))?;
    let status = r.status().as_u16();
    if !r.status().is_success() {
        let hint = if status == 401 || status == 403 { " Key sai hoặc đã hết hạn: hãy tạo key mới trên Garmin Connect." } else { "" };
        return Err(GarminError::new(401, format!("Garmin từ chối cấp token (HTTP {status}).{hint}")));
    }
    let token = r.text().await.map_err(|e| GarminError::new(0, short_err(&e)))?.trim().to_string();
    let exp = jwt_exp(&token);
    if exp * 1000 <= now_ms() { return Err(GarminError::new(401, "Garmin trả về token không hợp lệ")); }
    let c = st.conn();
    let _ = db::set_meta(&c, "token", &json!({ "token": token, "exp": exp }).to_string());
    let _ = db::set_meta(&c, "token_next_try", "0");
    Ok(token)
}

/// Token do relay ở nhà gửi lên (máy chủ không có key).
pub fn save_token(st: &St, token: &str) -> Result<i64, GarminError> {
    let exp = jwt_exp(token);
    if exp * 1000 <= now_ms() { return Err(GarminError::new(400, "Token không hợp lệ hoặc đã hết hạn")); }
    let _ = db::set_meta(&st.conn(), "token", &json!({ "token": token, "exp": exp }).to_string());
    Ok(exp)
}

fn short_err(e: &reqwest::Error) -> String {
    if e.is_timeout() { "quá thời gian chờ".into() } else if e.is_connect() { "không có mạng hoặc bị chặn".into() } else { e.to_string() }
}

pub async fn get(st: &St, path: &str, query: &[(&str, String)], accept: &str) -> Result<reqwest::Response, GarminError> {
    let token = token(st).await?;
    let r = st.http.get(format!("{}{path}", st.base)).query(query)
        .header("Accept", accept).header("Authorization", format!("Bearer {token}"))
        .timeout(Duration::from_secs(60)).send().await
        .map_err(|e| GarminError::new(0, format!("Không kết nối được Garmin: {}", short_err(&e))))?;
    if r.status().is_success() { return Ok(r); }
    let status = r.status().as_u16();
    if status == 401 { let _ = db::del_meta(&st.conn(), "token"); }
    let retry = r.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok()).filter(|&v| v > 0).unwrap_or(60);
    Err(GarminError { status, message: format!("Garmin trả về HTTP {status}"), retry_after: retry })
}

pub async fn json(st: &St, path: &str, query: &[(&str, String)]) -> Result<Value, GarminError> {
    let text = get(st, path, query, "application/json").await?.text().await.map_err(|e| GarminError::new(0, short_err(&e)))?;
    if text.trim().is_empty() { return Ok(Value::Null); }
    serde_json::from_str(&text).map_err(|e| GarminError::new(502, format!("Garmin trả dữ liệu không đọc được: {e}")))
}

/// File gốc của một buổi (zip chứa FIT). Garmin trả 406 nếu thiếu application/x-zip-compressed.
pub async fn activity_file(st: &St, id: i64) -> Result<Vec<u8>, GarminError> {
    let r = get(st, &format!("/download-service/files/activity/{id}"), &[], "application/zip, application/x-zip-compressed, application/octet-stream").await?;
    r.bytes().await.map(|b| b.to_vec()).map_err(|e| GarminError::new(0, short_err(&e)))
}
