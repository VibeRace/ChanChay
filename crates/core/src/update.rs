//! Báo có bản mới cho app desktop: mỗi ngày nhiều nhất một lần hỏi GitHub số phiên bản mới nhất. Chỉ báo, không tự tải hay cài.
//! Yêu cầu không kèm dữ liệu nào của người dùng; tắt được trong Cài đặt (`checkUpdate`).
use crate::api::ApiError;
use crate::{db, garmin::now_ms, settings, St};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::time::Duration;

pub const API: &str = "https://api.github.com/repos/VibeRace/ChanChay/releases/latest";
/// Trang tải cố định; không bao giờ mở địa chỉ lấy từ câu trả lời của GitHub.
pub const PAGE: &str = "https://viberace.github.io/ChanChay/#tai-ve";
const HOUR: i64 = 3_600_000;

/// "0.1.2", "v0.1.2" hoặc tag "desktop-v0.1.2"; dạng khác (bản thử, chữ lạ) thì bỏ qua.
fn parse(s: &str) -> Option<[u32; 3]> {
    let s = s.strip_prefix("desktop-").unwrap_or(s);
    let mut parts = s.strip_prefix('v').unwrap_or(s).split('.');
    let mut next = || parts.next().filter(|p| !p.is_empty() && p.len() <= 5 && p.bytes().all(|c| c.is_ascii_digit()))?.parse().ok();
    let v = [next()?, next()?, next()?];
    parts.next().is_none().then_some(v)
}

/// `latest`: bản mới hơn bản đang chạy (null nếu không có). `show`: có nên hiện ở đầu trang không.
pub fn state(c: &Connection, current: &str) -> Value {
    let m = db::meta_json(c, "update", json!({}));
    let latest = m["latest"].as_str().filter(|l| parse(l) > parse(current) && parse(current).is_some());
    let on = settings::read(c)["checkUpdate"] != json!(false);
    json!({ "current": current, "latest": latest, "checked": m["checked"], "show": on && latest.is_some() && m["skip"].as_str() != latest })
}

/// Không báo lại bản này ở đầu trang; bản sau vẫn báo.
pub fn skip(c: &Connection, current: &str) -> rusqlite::Result<Value> {
    let mut m = db::meta_json(c, "update", json!({}));
    m["skip"] = m["latest"].clone();
    db::set_meta(c, "update", &m.to_string())?;
    Ok(state(c, current))
}

/// Hỏi GitHub nếu đã đến lúc; `force` là người dùng bấm "Kiểm tra ngay". Tự hỏi mà hỏng thì im lặng, một giờ sau thử lại.
pub async fn check(st: &St, url: &str, current: &str, force: bool) -> Result<Value, ApiError> {
    let now = now_ms();
    {
        let c = st.conn();
        let next = db::meta_json(&c, "update", json!({}))["next"].as_i64().unwrap_or(0);
        let on = settings::read(&c)["checkUpdate"] != json!(false);
        // Hẹn xa hơn một ngày là do đồng hồ máy từng chạy sai: hỏi lại luôn.
        let due = now >= next || next > now + 24 * HOUR;
        if !force && !(on && due) { return Ok(state(&c, current)); }
    }
    let found = latest(st, url).await;
    let c = st.conn();
    let mut m = db::meta_json(&c, "update", json!({}));
    m["next"] = json!(now + if found.is_some() { 24 * HOUR } else { HOUR });
    if let Some(v) = &found { m["latest"] = json!(v); m["checked"] = json!(now); }
    db::set_meta(&c, "update", &m.to_string())?;
    if force && found.is_none() { return Err(ApiError(502, "Không hỏi được GitHub, thử lại sau.".into())); }
    Ok(state(&c, current))
}

async fn latest(st: &St, url: &str) -> Option<String> {
    let r = st.http.get(url).header("Accept", "application/vnd.github+json").timeout(Duration::from_secs(10)).send().await.ok()?;
    if !r.status().is_success() { return None; }
    let j: Value = r.json().await.ok()?;
    parse(j["tag_name"].as_str()?).map(|[a, b, c]| format!("{a}.{b}.{c}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Core, Options};
    use std::io::{Read, Write};
    use std::sync::{atomic::{AtomicUsize, Ordering}, Arc, Mutex};

    #[test]
    fn versions() {
        assert_eq!(parse("desktop-v0.1.10"), Some([0, 1, 10]));
        assert!(parse("0.1.10") > parse("v0.1.9"));
        for bad in ["", "0.1", "0.1.2.3", "0.1.2-beta", "desktop-v", "0..1", "0.1.+2", "<b>1</b>.0.0"] { assert_eq!(parse(bad), None, "{bad}"); }
    }

    fn core(name: &str) -> St {
        let dir = std::env::temp_dir().join(format!("chanchay-update-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("t.db");
        let _ = std::fs::remove_file(&file);
        let opt = Options { api_key: None, timezone: None, history_from: None, budget: 1, delay_ms: 0, server: false, meteo_api: None, geocode_api: None, archive_api: None };
        Core::new(db::open(&file).unwrap(), dir, None, opt).unwrap()
    }

    /// GitHub giả: trả (mã, nội dung) hiện tại và đếm số lần bị hỏi.
    fn github() -> (String, Arc<Mutex<(u16, String)>>, Arc<AtomicUsize>) {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/latest", l.local_addr().unwrap());
        let (reply, hits) = (Arc::new(Mutex::new((200, String::new()))), Arc::new(AtomicUsize::new(0)));
        let (r, n) = (reply.clone(), hits.clone());
        std::thread::spawn(move || for mut s in l.incoming().flatten() {
            let mut buf = [0; 4096];
            let _ = s.read(&mut buf);
            n.fetch_add(1, Ordering::SeqCst);
            let (code, body) = r.lock().unwrap().clone();
            let _ = write!(s, "HTTP/1.1 {code} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        });
        (url, reply, hits)
    }

    #[tokio::test]
    async fn asks_daily_reports_and_skips() {
        let (st, (url, reply, hits)) = (core("daily"), github());
        let set = |code, tag: &str| *reply.lock().unwrap() = (code, json!({ "tag_name": tag, "html_url": "https://evil.example" }).to_string());
        let asked = || hits.load(Ordering::SeqCst);
        // Tới giờ hỏi lại.
        let later = || { let c = st.conn(); let mut m = db::meta_json(&c, "update", json!({})); m["next"] = json!(0); db::set_meta(&c, "update", &m.to_string()).unwrap(); };

        set(200, "desktop-v0.1.1");
        let s = check(&st, &url, "0.1.1", false).await.unwrap();
        assert_eq!((&s["latest"], &s["show"], asked()), (&Value::Null, &json!(false), 1));
        set(200, "desktop-v0.1.2");
        check(&st, &url, "0.1.1", false).await.unwrap();
        assert_eq!(asked(), 1, "trong ngày không hỏi lại");
        later();
        let s = check(&st, &url, "0.1.1", false).await.unwrap();
        assert_eq!((&s["latest"], &s["show"]), (&json!("0.1.2"), &json!(true)));
        assert_eq!(state(&st.conn(), "0.1.2")["latest"], Value::Null, "cập nhật xong thì hết báo");

        let s = skip(&st.conn(), "0.1.1").unwrap();
        assert_eq!((&s["latest"], &s["show"]), (&json!("0.1.2"), &json!(false)));
        set(200, "desktop-v0.2.0");
        assert_eq!(check(&st, &url, "0.1.1", true).await.unwrap()["show"], json!(true), "bản sau vẫn báo");
        assert_eq!(asked(), 3);
    }

    #[tokio::test]
    async fn quiet_on_failure_and_when_off() {
        let (st, (url, reply, hits)) = (core("off"), github());
        for (code, body) in [(403, "{}"), (200, "không phải JSON"), (200, r#"{"tag_name":"nightly"}"#)] {
            *reply.lock().unwrap() = (code, body.into());
            assert!(check(&st, &url, "0.1.1", true).await.is_err());
        }
        assert_eq!(hits.load(Ordering::SeqCst), 3);
        assert_eq!(check(&st, &url, "0.1.1", false).await.unwrap()["show"], json!(false));
        assert_eq!(hits.load(Ordering::SeqCst), 3, "vừa hỏng thì chưa thử lại");

        settings::update(&st.conn(), &json!({ "checkUpdate": false })).unwrap();
        db::del_meta(&st.conn(), "update").unwrap();
        *reply.lock().unwrap() = (200, r#"{"tag_name":"desktop-v9.0.0"}"#.into());
        check(&st, &url, "0.1.1", false).await.unwrap();
        assert_eq!(hits.load(Ordering::SeqCst), 3, "đã tắt thì không hỏi");
        let s = check(&st, &url, "0.1.1", true).await.unwrap();
        assert_eq!((&s["latest"], &s["show"]), (&json!("9.0.0"), &json!(false)), "bấm tay vẫn hỏi, nhưng không hiện ở đầu trang");
        assert!(settings::update(&st.conn(), &json!({ "checkUpdate": 1 })).is_err());
    }
}
