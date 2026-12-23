//! Tuỳ biến của người dùng, lưu trong bảng meta (khóa `settings`). Key Garmin lưu riêng (`api_key`) và không bao giờ gửi lại giao diện.
use crate::db;
use chrono_tz::Tz;
use rusqlite::Connection;
use serde_json::{json, Value};

pub const PAGES: [&str; 6] = ["tong-quan", "giao-an", "tai", "phong-do", "hoi-phuc", "hoat-dong"];
const AUTO_SYNC: [i64; 5] = [0, 30, 60, 180, 360];

fn system_tz() -> String {
    iana_time_zone::get_timezone().ok().filter(|t| t.parse::<Tz>().is_ok()).unwrap_or_else(|| "Asia/Ho_Chi_Minh".into())
}

fn defaults() -> Value {
    json!({ "timezone": system_tz(), "historyFrom": null, "hrMax": null, "hrRest": null, "autoSync": 60,
            "theme": "auto", "startPage": "tong-quan", "hiddenPages": [], "checkUpdate": true })
}

pub fn read(c: &Connection) -> Value {
    let mut s = defaults();
    if let (Some(o), Value::Object(saved)) = (s.as_object_mut(), db::meta_json(c, "settings", json!({}))) {
        for (k, v) in saved { if o.contains_key(&k) { o.insert(k, v); } }
    }
    s
}

/// Cài đặt gửi cho giao diện: không có key, chỉ có cho biết đã nhập chưa và 4 ký tự cuối để nhận ra.
pub fn public(c: &Connection) -> Value {
    let mut s = read(c);
    let key = db::get_meta(c, "api_key").unwrap_or_default();
    s["hasKey"] = json!(!key.is_empty());
    let n = key.chars().count();
    s["keyHint"] = json!(if n > 8 { key.chars().skip(n - 4).collect::<String>() } else { String::new() });
    let prefs = db::meta_json(c, "prefs", json!({}));
    s["weightFloor"] = prefs["weightFloor"].clone();
    s["place"] = prefs["place"].clone();
    s
}

pub fn tz(c: &Connection) -> Tz {
    read(c)["timezone"].as_str().and_then(|t| t.parse().ok()).unwrap_or(chrono_tz::Asia::Ho_Chi_Minh)
}
pub fn today(c: &Connection) -> String {
    crate::garmin::now().with_timezone(&tz(c)).format("%Y-%m-%d").to_string()
}

fn is_day(s: &str) -> bool {
    chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok() && s.len() == 10
}

/// Chỉ đổi những trường có trong `b`. Trả về lỗi để hiện ngay cạnh ô nhập.
pub fn update(c: &Connection, b: &Value) -> Result<(), String> {
    let mut s = read(c);
    let int_in = |v: &Value, lo: i64, hi: i64| v.is_null() || v.as_i64().is_some_and(|x| (lo..=hi).contains(&x));
    if let Some(v) = b.get("timezone") {
        if !v.as_str().is_some_and(|t| t.parse::<Tz>().is_ok()) { return Err("Múi giờ không hợp lệ".into()); }
        s["timezone"] = v.clone();
    }
    if let Some(v) = b.get("historyFrom") {
        if !(v.is_null() || v.as_str().is_some_and(|d| is_day(d) && d >= "2000-01-01")) { return Err("Ngày bắt đầu lấy lịch sử không hợp lệ".into()); }
        s["historyFrom"] = v.clone();
    }
    if let Some(v) = b.get("hrMax") {
        if !int_in(v, 120, 230) { return Err("Nhịp tim tối đa phải từ 120 đến 230".into()); }
        s["hrMax"] = v.clone();
    }
    if let Some(v) = b.get("hrRest") {
        if !int_in(v, 30, 100) { return Err("Nhịp tim nghỉ phải từ 30 đến 100".into()); }
        s["hrRest"] = v.clone();
    }
    if let (Some(mx), Some(rs)) = (s["hrMax"].as_i64(), s["hrRest"].as_i64()) {
        if mx - rs < 60 { return Err("Nhịp tối đa phải cao hơn nhịp nghỉ ít nhất 60".into()); }
    }
    if let Some(v) = b.get("autoSync") {
        if !v.as_i64().is_some_and(|x| AUTO_SYNC.contains(&x)) { return Err("Chu kỳ đồng bộ không hợp lệ".into()); }
        s["autoSync"] = v.clone();
    }
    if let Some(v) = b.get("theme") {
        if !v.as_str().is_some_and(|t| ["auto", "light", "dark"].contains(&t)) { return Err("Giao diện không hợp lệ".into()); }
        s["theme"] = v.clone();
    }
    if let Some(v) = b.get("checkUpdate") {
        if !v.is_boolean() { return Err("Lựa chọn báo bản mới không hợp lệ".into()); }
        s["checkUpdate"] = v.clone();
    }
    if let Some(v) = b.get("startPage") {
        if !v.as_str().is_some_and(|p| PAGES.contains(&p)) { return Err("Trang mở đầu không hợp lệ".into()); }
        s["startPage"] = v.clone();
    }
    if let Some(v) = b.get("hiddenPages") {
        let ok = v.as_array().is_some_and(|a| a.len() < PAGES.len() && a.iter().all(|p| p.as_str().is_some_and(|p| PAGES.contains(&p))));
        if !ok { return Err("Danh sách trang ẩn không hợp lệ".into()); }
        s["hiddenPages"] = v.clone();
    }
    if s["hiddenPages"].as_array().is_some_and(|a| a.iter().any(|p| p == &s["startPage"])) {
        return Err("Trang mở đầu đang bị ẩn".into());
    }
    if let Some(v) = b.get("weightFloor") {
        if !(v.is_null() || v.as_f64().is_some_and(|x| (30.0..=150.0).contains(&x))) { return Err("Mức cân nặng phải từ 30 đến 150 kg".into()); }
        let mut p = db::meta_json(c, "prefs", json!({}));
        p["weightFloor"] = v.clone();
        db::set_meta(c, "prefs", &p.to_string()).map_err(|e| e.to_string())?;
    }
    if let Some(v) = b.get("apiKey") {
        let k = v.as_str().unwrap_or("").trim();
        if k.is_empty() || k.len() > 4096 || k.chars().any(|ch| ch.is_whitespace() || ch.is_control()) {
            return Err("Key Garmin không hợp lệ".into());
        }
        db::set_meta(c, "api_key", k).map_err(|e| e.to_string())?;
        // Key mới: bỏ token cũ và cho xin token ngay, không đợi.
        let _ = db::del_meta(c, "token");
        let _ = db::del_meta(c, "token_next_try");
        let _ = db::del_meta(c, "paused_until");
    }
    db::set_meta(c, "settings", &s.to_string()).map_err(|e| e.to_string())
}
