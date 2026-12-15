//! Client cho Garmin Connect Personal API, gọi thẳng từ máy người dùng bằng key cá nhân của họ.
use crate::{db, St};
use base64::Engine;
use serde_json::{json, Value};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const GARMIN_URL: &str = "https://personal.connectapi.garmin.com";
const TOKEN_PATH: &str = "/personalapitoken-service/personal-api/personal-api-key/token";
/// Garmin giới hạn số lần xin token: lỗi thì đợi chừng này mới xin lại (trừ khi người dùng nhập key mới).
const TOKEN_RETRY_MS: i64 = 30 * 60_000;
/// Lỗi mạng khi xin token (yêu cầu chưa chắc tới Garmin): chờ ngắn hơn.
const NET_RETRY_MS: i64 = 2 * 60_000;
/// Token xin chưa tới chừng này mà bị từ chối thì không phải lỗi token.
const FRESH_MS: i64 = 10 * 60_000;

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
    let r = match st.http.post(format!("{}{TOKEN_PATH}", st.base))
        .header("Accept", "*/*").header("Authorization", format!("ApiKey {key}"))
        .timeout(Duration::from_secs(30)).send().await
    {
        Ok(r) => r,
        Err(e) => {
            // Mất mạng thì yêu cầu nhiều khả năng chưa tới Garmin: thử lại sau ít phút thay vì chờ 30 phút.
            let _ = db::set_meta(&st.conn(), "token_next_try", &(now_ms() + NET_RETRY_MS).to_string());
            return Err(GarminError::new(0, format!("Không kết nối được Garmin: {}", short_err(&e))));
        }
    };
    let status = r.status().as_u16();
    if !r.status().is_success() {
        let hint = if status == 401 || status == 403 { " Key sai hoặc đã hết hạn: hãy tạo key mới trên Garmin Connect." } else { "" };
        return Err(GarminError::new(401, format!("Garmin từ chối cấp token (HTTP {status}).{hint}")));
    }
    let token = r.text().await.map_err(|e| GarminError::new(0, short_err(&e)))?.trim().to_string();
    let exp = jwt_exp(&token);
    if exp * 1000 <= now_ms() { return Err(GarminError::new(401, "Garmin trả về token không hợp lệ")); }
    let c = st.conn();
    let _ = db::set_meta(&c, "token", &json!({ "token": token, "exp": exp, "at": now_ms() }).to_string());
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

async fn send(st: &St, path: &str, query: &[(&str, String)], accept: &str, token: &str) -> Result<reqwest::Response, GarminError> {
    st.http.get(format!("{}{path}", st.base)).query(query)
        .header("Accept", accept).header("Authorization", format!("Bearer {token}"))
        .timeout(Duration::from_secs(60)).send().await
        .map_err(|e| GarminError::new(0, format!("Không kết nối được Garmin: {}", short_err(&e))))
}

enum Renew { Retry(String), Fresh, Stop }

/// Token vừa dùng bị từ chối (401). Có key: dùng token yêu cầu khác vừa xin, hoặc xin token mới để thử lại một lần;
/// token mới xin (dưới 10 phút) mà vẫn bị từ chối thì lỗi nằm ở loại dữ liệu này, không xin thêm.
/// Không có key (token từ relay): xóa token để relay thấy và gửi token mới.
async fn renew(st: &St, used: &str) -> Renew {
    let _turn = st.token_lock.lock().await;
    let (saved, no_key) = { let c = st.conn(); (db::meta_json(&c, "token", json!({})), st.api_key(&c).is_empty()) };
    let same = saved["token"].as_str() == Some(used);
    if no_key {
        if same { let _ = db::del_meta(&st.conn(), "token"); }
        return Renew::Stop;
    }
    if !same {
        if let (Some(t), Some(exp)) = (saved["token"].as_str(), saved["exp"].as_i64()) {
            if exp * 1000 - now_ms() > 60_000 { return Renew::Retry(t.to_string()); }
        }
    } else if now_ms() - saved["at"].as_i64().unwrap_or(0) < FRESH_MS {
        return Renew::Fresh;
    }
    match request_token(st, false).await { Ok(t) => Renew::Retry(t), Err(_) => Renew::Stop }
}

pub async fn get(st: &St, path: &str, query: &[(&str, String)], accept: &str) -> Result<reqwest::Response, GarminError> {
    let token = token(st).await?;
    let mut r = send(st, path, query, accept, &token).await?;
    if r.status().as_u16() == 401 {
        let denied = || GarminError::new(403, "Garmin từ chối truy cập dữ liệu này (HTTP 401)");
        match renew(st, &token).await {
            // Token mới vẫn bị từ chối: tính là lỗi của việc này (thử lại vài lần rồi bỏ), không dừng cả lượt đồng bộ.
            Renew::Fresh => return Err(denied()),
            Renew::Retry(fresh) => {
                r = send(st, path, query, accept, &fresh).await?;
                if r.status().as_u16() == 401 { return Err(denied()); }
            }
            Renew::Stop => {}
        }
    }
    if r.status().is_success() { return Ok(r); }
    let status = r.status().as_u16();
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
