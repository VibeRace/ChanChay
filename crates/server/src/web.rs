//! HTTP: giao diện (nhúng sẵn, JS/CSS dưới /v/<mã nội dung>/ để trình duyệt giữ lâu), đăng nhập, relay, và /api/*.
//! Phiên đăng nhập, header bảo mật và đường dẫn giữ đúng như bản Node trước đây, nên đổi máy chủ không ai bị đăng xuất.
use crate::{notify, Srv};
use axum::body::{to_bytes, Body as AxBody};
use axum::extract::{ConnectInfo, State};
use axum::response::Response as AxResponse;
use hmac::{Hmac, KeyInit, Mac};
use http::{header, HeaderMap, Method, Response, StatusCode};
use runlab_core::api::{self, bad, ok, ApiError, ApiResult, Body};
use runlab_core::{db, garmin, garmin::now_ms, PUBLIC};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::net::SocketAddr;
use std::sync::Arc;

const COOKIE: &str = "rl_session";
const MAX_AGE: i64 = 30 * 86_400;
const MAX_TRIES: i64 = 8;
const TRY_WINDOW_MS: i64 = 15 * 60_000;

// ---------- Tài nguyên tĩnh ----------

pub struct Assets {
    /// Tiền tố /v/<12 ký tự mã nội dung>, rỗng khi ASSET_CACHE=0.
    pub base: String,
    pub html: String,
    pub headers: Vec<(String, String)>,
}

fn walk(dir: &runlab_core::include_dir::Dir<'static>, out: &mut Vec<&'static runlab_core::include_dir::File<'static>>) {
    for e in dir.entries() {
        match e {
            runlab_core::include_dir::DirEntry::Dir(d) => walk(d, out),
            runlab_core::include_dir::DirEntry::File(f) => out.push(f),
        }
    }
}

impl Assets {
    pub fn load(cache: bool) -> Assets {
        let mut files = Vec::new();
        walk(&PUBLIC, &mut files);
        files.sort_by_key(|f| f.path());
        let mut h = Sha256::new();
        for f in &files { h.update(f.path().to_string_lossy().as_bytes()); h.update(f.contents()); }
        let base = if cache { format!("/v/{}", &hex::encode(h.finalize())[..12]) } else { String::new() };
        let html = PUBLIC.get_file("index.html").and_then(|f| f.contents_utf8()).unwrap_or("")
            .replace("=\"/js/", &format!("=\"{base}/js/")).replace("=\"/app.css", &format!("=\"{base}/app.css"));
        // Dùng chung bộ header bảo mật với bản web (public/_headers).
        let headers = PUBLIC.get_file("_headers").and_then(|f| f.contents_utf8()).unwrap_or("").lines()
            .filter(|l| l.starts_with(char::is_whitespace) && l.contains(':'))
            .filter_map(|l| l.trim().split_once(':').map(|(k, v)| (k.trim().to_string(), v.trim().to_string())))
            .collect();
        Assets { base, html, headers }
    }
}

fn plain(status: StatusCode, text: &str) -> Response<Vec<u8>> {
    Response::builder().status(status).header(header::CONTENT_TYPE, "text/plain; charset=utf-8").body(text.as_bytes().to_vec()).unwrap()
}

fn asset(s: &Srv, method: &Method, path: &str) -> Response<Vec<u8>> {
    if method != Method::GET && method != Method::HEAD { return plain(StatusCode::NOT_FOUND, "Not found"); }
    let a = &s.assets;
    if path == "/" {
        return Response::builder().header(header::CONTENT_TYPE, "text/html; charset=UTF-8").header(header::CACHE_CONTROL, "private, no-cache")
            .body(a.html.clone().into_bytes()).unwrap();
    }
    if path == "/index.html" { return Response::builder().status(StatusCode::FOUND).header(header::LOCATION, "/").body(Vec::new()).unwrap(); }
    let (name, cache) = match path.strip_prefix(&format!("{}/", a.base)).filter(|_| !a.base.is_empty()) {
        Some(rest) => (rest, "public, max-age=31536000, immutable"),
        None => (path.trim_start_matches('/'), "private, no-cache"),
    };
    let Some(f) = PUBLIC.get_file(name).filter(|_| name != "_headers" && !name.contains("..")) else { return plain(StatusCode::NOT_FOUND, "Not found") };
    Response::builder().header(header::CONTENT_TYPE, api::content_type(name)).header(header::CACHE_CONTROL, cache)
        .body(f.contents().to_vec()).unwrap()
}

// ---------- Đăng nhập ----------

type HmacSha256 = Hmac<Sha256>;
fn mac(key: &str, msg: &str) -> Vec<u8> {
    let mut m = <HmacSha256 as KeyInit>::new_from_slice(key.as_bytes()).expect("HMAC nhận khóa mọi độ dài");
    m.update(msg.as_bytes());
    m.finalize().into_bytes().to_vec()
}

/// So sánh không lộ thời gian: so hai HMAC cùng độ dài.
pub fn safe_equal(secret: &str, a: &str, b: &str) -> bool {
    let (x, y) = (mac(secret, a), mac(secret, b));
    x.iter().zip(&y).fold(0u8, |d, (p, q)| d | (p ^ q)) == 0
}

// Mật khẩu nằm trong khóa ký, nên đổi mật khẩu là mọi phiên cũ mất hiệu lực.
fn session_sig(s: &Srv, exp: &str) -> String {
    hex::encode(mac(&format!("{}\0{}", s.cfg.session_secret, s.cfg.password), &format!("session:{exp}")))
}

fn verify_session(s: &Srv, headers: &HeaderMap) -> bool {
    let cookie = headers.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';')).filter_map(|p| p.trim().split_once('=')).find(|(k, _)| *k == COOKIE).map(|(_, v)| v.to_string());
    let Some((exp, sig)) = cookie.as_deref().and_then(|c| c.split_once('.')) else { return false };
    let Ok(at) = exp.parse::<i64>() else { return false };
    at * 1000 > now_ms() && safe_equal(&s.cfg.session_secret, sig, &session_sig(s, exp))
}

fn cookie(s: &Srv, value: &str, max_age: i64) -> String {
    let secure = if s.cfg.cookie_secure { "; Secure" } else { "" };
    if max_age > 0 { format!("{COOKIE}={value}; Max-Age={max_age}; Path=/; HttpOnly{secure}; SameSite=Strict") }
    else { format!("{COOKIE}=; Max-Age=0; Path=/; HttpOnly{secure}; SameSite=Strict") }
}

/// Đếm trước khi kiểm tra mật khẩu, để nhiều yêu cầu đồng thời không lách được giới hạn.
fn allow_attempt(s: &Srv, ip: &str) -> bool {
    let now = now_ms();
    let c = s.core.conn();
    let n: i64 = c.query_row("INSERT INTO login_attempts(ip, n, reset_at) VALUES(?1, 1, ?2)
        ON CONFLICT(ip) DO UPDATE SET
          n = CASE WHEN reset_at < ?3 THEN 1 ELSE n + 1 END,
          reset_at = CASE WHEN reset_at < ?3 THEN excluded.reset_at ELSE reset_at END
        RETURNING n", rusqlite::params![ip, now + TRY_WINDOW_MS, now], |r| r.get(0)).unwrap_or(i64::MAX);
    n <= MAX_TRIES
}

// ---------- Định tuyến ----------

pub async fn handler(State(s): State<Arc<Srv>>, ConnectInfo(peer): ConnectInfo<SocketAddr>, req: http::Request<AxBody>) -> AxResponse {
    let (parts, body) = req.into_parts();
    let path = parts.uri.path().to_string();
    let mut res = if path.starts_with("/api/") {
        // Chỉ người đã đăng nhập mới được gửi file lớn.
        let limit = if path == "/api/import" && verify_session(&s, &parts.headers) { api::MAX_IMPORT_BODY } else { 1 << 20 };
        match to_bytes(body, limit).await {
            Ok(bytes) => api_request(&s, &parts, &bytes, peer).await,
            Err(_) => api::respond(Err(ApiError(413, "Yêu cầu quá lớn".into()))),
        }
    } else {
        asset(&s, &parts.method, &path)
    };
    let h = res.headers_mut();
    for (k, v) in &s.assets.headers {
        if let (Ok(k), Ok(v)) = (header::HeaderName::from_bytes(k.as_bytes()), header::HeaderValue::from_str(v)) { h.insert(k, v); }
    }
    res.map(AxBody::from)
}

async fn api_request(s: &Srv, parts: &http::request::Parts, bytes: &[u8], peer: SocketAddr) -> Response<Vec<u8>> {
    let (method, path, headers) = (parts.method.as_str(), parts.uri.path(), &parts.headers);
    let body: Value = if bytes.is_empty() {
        Value::Null
    } else {
        match serde_json::from_slice(bytes) {
            Ok(v) => v,
            Err(_) => return api::respond(Err(bad("Dữ liệu JSON không hợp lệ"))),
        }
    };
    let force = parts.uri.query().is_some_and(|q| q.split('&').any(|p| p == "force=1"));

    // Cho script triển khai biết bản mới đã chạy và đọc được cơ sở dữ liệu. Không lộ thông tin gì.
    if path == "/api/healthz" && method == "GET" {
        let okdb = s.core.conn().query_row("SELECT count(*) FROM (SELECT 1 FROM activities LIMIT 1)", [], |r| r.get::<_, i64>(0)).is_ok();
        return api::respond(if okdb { ok() } else { Err(ApiError(500, "Lỗi máy chủ".into())) });
    }

    // Relay: máy ở nhà gửi token lên, xác thực bằng RELAY_SECRET.
    if path.starts_with("/api/relay/") {
        let given = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).unwrap_or("");
        let given = given.strip_prefix("Bearer ").unwrap_or(given);
        if s.cfg.relay_secret.is_empty() || !safe_equal(&s.cfg.session_secret, given, &s.cfg.relay_secret) {
            return api::respond(Err(ApiError(401, "Không có quyền".into())));
        }
        return api::respond(match (method, path) {
            ("GET", "/api/relay/status") => Ok(Body::Json(json!({ "tokenExp": garmin::token_exp(&s.core) }))),
            ("POST", "/api/relay/token") => match body["token"].as_str().filter(|t| t.len() <= 16_384) {
                None => Err(bad("Thiếu token")),
                Some(t) => garmin::save_token(&s.core, t).map(|exp| Body::Json(json!({ "tokenExp": exp }))).map_err(|e| ApiError(400, e.message)),
            },
            _ => Err(api::not_found()),
        });
    }

    // Chống giả mạo yêu cầu từ trang khác: yêu cầu ghi phải đến từ chính trang này.
    if !matches!(method, "GET" | "HEAD" | "OPTIONS") {
        let host = headers.get(header::HOST).and_then(|v| v.to_str().ok()).unwrap_or("");
        let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
        if let Some(o) = origin {
            if o.split_once("://").map(|(_, h)| h) != Some(host) { return api::respond(Err(ApiError(403, "Yêu cầu bị từ chối".into()))); }
        } else if headers.get("sec-fetch-site").and_then(|v| v.to_str().ok()) == Some("cross-site") {
            return api::respond(Err(ApiError(403, "Yêu cầu bị từ chối".into())));
        }
    }

    if path == "/api/login" && method == "POST" {
        let ip = if s.cfg.trust_proxy {
            headers.get_all("x-forwarded-for").iter().next_back()
                .and_then(|v| v.to_str().ok()).and_then(|v| v.split(',').next_back()).map(|v| v.trim().to_string())
        } else { None }.unwrap_or_else(|| peer.ip().to_string());
        if !allow_attempt(s, &ip) { return api::respond(Err(ApiError(429, "Thử quá nhiều lần. Đợi 15 phút rồi thử lại.".into()))); }
        if !body["password"].as_str().is_some_and(|p| safe_equal(&s.cfg.session_secret, p, &s.cfg.password)) {
            return api::respond(Err(ApiError(401, "Sai mật khẩu".into())));
        }
        let _ = s.core.conn().execute("DELETE FROM login_attempts WHERE ip = ?1 OR reset_at < ?2", rusqlite::params![ip, now_ms()]);
        let exp = (now_ms() / 1000 + MAX_AGE).to_string();
        let mut r = api::respond(ok());
        r.headers_mut().insert(header::SET_COOKIE, cookie(s, &format!("{exp}.{}", session_sig(s, &exp)), MAX_AGE).parse().unwrap());
        return r;
    }

    // Chỉ bản debug, và chỉ khi RUNLAB_TEST=1: chạy ngay một việc nền để kiểm thử.
    #[cfg(debug_assertions)]
    if path == "/api/_test/run" && method == "POST" && std::env::var("RUNLAB_TEST").as_deref() == Ok("1") {
        return api::respond(Ok(Body::Json(crate::test_run(s, &body).await)));
    }

    // Từ đây trở xuống phải đăng nhập.
    if !verify_session(s, headers) { return api::respond(Err(ApiError(401, "Chưa đăng nhập".into()))); }
    if path == "/api/logout" && method == "POST" {
        let mut r = api::respond(ok());
        r.headers_mut().insert(header::SET_COOKIE, cookie(s, "", 0).parse().unwrap());
        return r;
    }
    // /api/data hỗ trợ ETag + 304 Not Modified để lần mở lại app không phải tải lại toàn bộ lịch sử khi chưa có số mới.
    if path == "/api/data" && method == "GET" {
        return match api::data(&s.core, json!({ "brief": 6, "weightFloor": null, "place": null, "hrMax": null, "hrRest": null })) {
            Err(e) => api::respond(Err(e)),
            Ok(mut v) => {
                v["telegram"] = json!(notify::enabled(s));
                let bytes = v.to_string().into_bytes();
                let tag = format!("\"{}\"", &hex::encode(Sha256::digest(&bytes))[..16]);
                let matched = headers.get(header::IF_NONE_MATCH).and_then(|x| x.to_str().ok())
                    .is_some_and(|x| x.split(',').any(|p| p.trim().trim_start_matches("W/") == tag));
                if matched {
                    Response::builder().status(StatusCode::NOT_MODIFIED)
                        .header(header::ETAG, tag).header(header::CACHE_CONTROL, "private, no-cache")
                        .body(Vec::new()).unwrap()
                } else {
                    Response::builder().status(StatusCode::OK)
                        .header(header::CONTENT_TYPE, "application/json")
                        .header(header::ETAG, tag).header(header::CACHE_CONTROL, "private, no-cache")
                        .body(bytes).unwrap()
                }
            }
        };
    }
    let r = match own(s, method, path, &body).await {
        Some(r) => r,
        None => api::route(&s.core, method, path, force, &body).await.unwrap_or_else(|| Err(api::not_found())),
    };
    api::respond(r)
}

async fn own(s: &Srv, method: &str, path: &str, b: &Value) -> Option<ApiResult> {
    Some(match (method, path) {
        ("PUT", "/api/prefs") => prefs(s, b).await,
        // Soạn bản tin ngay để xem trước; gửi qua Telegram nếu đã kết nối.
        ("POST", "/api/brief") => {
            let day = s.core.today(&s.core.conn());
            match notify::brief_text(s, &day).await {
                Err(e) => Err(ApiError(500, e)),
                Ok((text, _)) => {
                    let sent = notify::enabled(s);
                    if sent { if let Err(e) = notify::send(s, &text, Value::Null).await { return Some(Err(ApiError(502, e))); } }
                    Ok(Body::Json(json!({ "text": text, "sent": sent })))
                }
            }
        }
        _ => return None,
    })
}

/// Cài đặt bản tin sáng và cân nặng. Tên nơi ở được đổi sang tọa độ qua Open-Meteo; chỉ gọi khi tên thay đổi.
async fn prefs(s: &Srv, b: &Value) -> ApiResult {
    let cur = notify::prefs(&s.core.conn());
    let mut next = cur.clone();
    if let Some(v) = b.get("brief") {
        if !(v.is_null() || v.as_i64().is_some_and(|x| (0..=23).contains(&x))) { return Err(bad("Giờ bản tin không hợp lệ")); }
        next["brief"] = v.clone();
    }
    if let Some(v) = b.get("weightFloor") {
        if !(v.is_null() || v.as_f64().is_some_and(|x| (30.0..=150.0).contains(&x))) { return Err(bad("Mức cân nặng phải từ 30 đến 150 kg")); }
        next["weightFloor"] = v.clone();
    }
    if let Some(v) = b.get("hrMax") {
        if !(v.is_null() || v.as_i64().is_some_and(|x| (120..=230).contains(&x))) { return Err(bad("Nhịp tim tối đa phải từ 120 đến 230")); }
        next["hrMax"] = v.clone();
    }
    if let Some(v) = b.get("hrRest") {
        if !(v.is_null() || v.as_i64().is_some_and(|x| (30..=100).contains(&x))) { return Err(bad("Nhịp tim nghỉ phải từ 30 đến 100")); }
        next["hrRest"] = v.clone();
    }
    if let (Some(mx), Some(rs)) = (next["hrMax"].as_i64(), next["hrRest"].as_i64()) {
        if mx - rs < 60 { return Err(bad("Nhịp tối đa phải cao hơn nhịp nghỉ ít nhất 60")); }
    }
    if let Some(v) = b.get("place") {
        match v {
            Value::Null => next["place"] = Value::Null,
            Value::String(p) if p.is_empty() => next["place"] = Value::Null,
            Value::String(p) if p.chars().count() <= 80 => {
                if cur["place"]["name"].as_str() != Some(p.as_str()) {
                    match runlab_core::wx::geocode(&s.core, p).await {
                        Err(()) => return Err(ApiError(502, "Không kết nối được dịch vụ bản đồ, thử lại sau".into())),
                        Ok(Value::Null) => return Err(bad("Không tìm thấy nơi này. Thử tên thành phố hoặc quận, huyện.")),
                        Ok(place) => next["place"] = place,
                    }
                }
            }
            _ => return Err(bad("Tên nơi ở không hợp lệ")),
        }
    }
    db::set_meta(&s.core.conn(), "prefs", &next.to_string())?;
    Ok(Body::Json(next))
}
