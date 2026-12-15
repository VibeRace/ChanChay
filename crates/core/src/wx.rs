//! Thời tiết lúc chạy và tìm tọa độ nơi ở qua Open-Meteo, dùng chung cho cả máy chủ VPS và app Desktop.
//! Nhiệt độ và điểm sương được lấy ở giữa mỗi buổi chạy theo nơi ở đã đặt (không lưu GPS nên buổi khi đi xa sẽ lệch).
//! Mỗi năm một lần gọi Open-Meteo; 60 ngày gần nhất lấy từ API dự báo vì kho lưu trữ chậm vài ngày.
use crate::{db, garmin::now_ms, St};
use chrono::{Duration as Days, NaiveDate, NaiveDateTime};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

pub const METEO_URL: &str = "https://api.open-meteo.com";
pub const GEOCODE_URL: &str = "https://geocoding-api.open-meteo.com";
pub const ARCHIVE_URL: &str = "https://archive-api.open-meteo.com";
const RETRY_MS: i64 = 24 * 3600 * 1000;

struct Run { id: i64, day: String, mid: String }

fn round2(x: f64) -> f64 { (x * 100.0).round() / 100.0 }

/// Chuẩn hóa tên địa danh tiếng Việt/Anh để so sánh trùng (vd: "Hà Nội" và "Hanoi" hay "Thành phố Hà Nội").
fn place_key(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        let c = match ch {
            'á'|'à'|'ả'|'ã'|'ạ'|'ă'|'ắ'|'ằ'|'ẳ'|'ẵ'|'ặ'|'â'|'ấ'|'ầ'|'ẩ'|'ẫ'|'ậ'|'Á'|'À'|'Ả'|'Ã'|'Ạ'|'Ă'|'Ắ'|'Ằ'|'Ẳ'|'Ẵ'|'Ặ'|'Â'|'Ấ'|'Ầ'|'Ẩ'|'Ẫ'|'Ậ' => 'a',
            'é'|'è'|'ẻ'|'ẽ'|'ẹ'|'ê'|'ế'|'ề'|'ể'|'ễ'|'ệ'|'É'|'È'|'Ẻ'|'Ẽ'|'Ẹ'|'Ê'|'Ế'|'Ề'|'Ể'|'Ễ'|'Ệ' => 'e',
            'í'|'ì'|'ỉ'|'ĩ'|'ị'|'Í'|'Ì'|'Ỉ'|'Ĩ'|'Ị' => 'i',
            'ó'|'ò'|'ỏ'|'õ'|'ọ'|'ô'|'ố'|'ồ'|'ổ'|'ỗ'|'ộ'|'ơ'|'ớ'|'ờ'|'ở'|'ỡ'|'ợ'|'Ó'|'Ò'|'Ỏ'|'Õ'|'Ọ'|'Ô'|'Ố'|'Ồ'|'Ổ'|'Ỗ'|'Ộ'|'Ơ'|'Ớ'|'Ờ'|'Ở'|'Ỡ'|'Ợ' => 'o',
            'ú'|'ù'|'ủ'|'ũ'|'ụ'|'ư'|'ứ'|'ừ'|'ử'|'ữ'|'ự'|'Ú'|'Ù'|'Ủ'|'Ũ'|'Ụ'|'Ư'|'Ứ'|'Ừ'|'Ử'|'Ữ'|'Ự' => 'u',
            'ý'|'ỳ'|'ỷ'|'ỹ'|'ỵ'|'Ý'|'Ỳ'|'Ỷ'|'Ỹ'|'Ỵ' => 'y',
            'đ'|'Đ' => 'd',
            c if c.is_whitespace() => continue,
            c => c.to_ascii_lowercase(),
        };
        out.push(c);
    }
    for prefix in ["thanhpho", "tinh", "city", "province"] { out = out.replace(prefix, ""); }
    out
}

/// Tìm tọa độ từ tên nơi ở. Chỉ tên này được gửi tới Open-Meteo; tọa độ làm tròn 2 số lẻ (~1 km).
/// Ok(Value::Null): không tìm thấy; Err(()): lỗi mạng.
pub async fn geocode(st: &St, name: &str) -> Result<Value, ()> {
    let q = [("name", name), ("count", "1"), ("language", "vi"), ("format", "json")];
    let r = st.http.get(format!("{}/v1/search", st.geocode_api)).query(&q).timeout(Duration::from_secs(10)).send().await.map_err(|_| ())?;
    if !r.status().is_success() { return Err(()); }
    let j: Value = r.json().await.map_err(|_| ())?;
    let Some(p) = j["results"].as_array().and_then(|a| a.first()) else { return Ok(Value::Null) };
    let (Some(pname), Some(lat), Some(lon)) = (p["name"].as_str(), p["latitude"].as_f64(), p["longitude"].as_f64()) else { return Ok(Value::Null) };
    let admin = p["admin1"].as_str().filter(|a| !a.is_empty() && place_key(a) != place_key(pname));
    let full = match admin { Some(a) => format!("{pname}, {a}"), None => pname.to_string() };
    Ok(json!({ "name": full, "lat": round2(lat), "lon": round2(lon) }))
}

pub async fn backfill(st: &St) -> Result<usize, String> {
    let (rows, today, place, tz_name) = {
        let c = st.conn();
        let place = db::meta_json(&c, "prefs", json!({}))["place"].clone();
        if !place.is_object() { return Ok(0); }
        // Đổi nơi ở thì số cũ không còn đúng.
        let key = format!("{},{}", place["lat"], place["lon"]);
        if db::get_meta(&c, "wx_place").as_deref() != Some(key.as_str()) {
            c.execute("UPDATE activities SET wx_temp = NULL, wx_dew = NULL", []).map_err(|e| e.to_string())?;
            db::set_meta(&c, "wx_place", &key).map_err(|e| e.to_string())?;
            db::set_meta(&c, "wx_next", "0").map_err(|e| e.to_string())?;
        }
        if db::get_meta(&c, "wx_next").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0) > now_ms() { return Ok(0); }
        let today = st.today(&c);
        let tz_name = st.tz(&c).name().to_string();
        let mut s = c.prepare("SELECT id, day, start_local, coalesce(duration, 0) FROM activities WHERE wx_temp IS NULL AND start_local IS NOT NULL AND day <= ?1")
            .map_err(|e| e.to_string())?;
        let rows: Vec<Run> = s.query_map([&today], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, f64>(3)?)))
            .map_err(|e| e.to_string())?
            .filter_map(Result::ok)
            .filter_map(|(id, day, start, dur)| {
                let s19 = start.get(..19)?;
                let t = NaiveDateTime::parse_from_str(s19, "%Y-%m-%d %H:%M:%S")
                    .or_else(|_| NaiveDateTime::parse_from_str(s19, "%Y-%m-%dT%H:%M:%S")).ok()?
                    + Days::seconds((dur / 2.0) as i64);
                Some(Run { id, day, mid: t.format("%Y-%m-%dT%H:00").to_string() })
            })
            .collect();
        (rows, today, place, tz_name)
    };
    if rows.is_empty() { return Ok(0); }
    let recent_from = NaiveDate::parse_from_str(&today, "%Y-%m-%d").map(|d| (d - Days::days(60)).to_string()).unwrap_or_default();
    // Nhóm: một nhóm cho 60 ngày gần nhất, còn lại mỗi năm một nhóm.
    let mut groups: BTreeMap<String, Vec<&Run>> = BTreeMap::new();
    for r in &rows {
        let k = if r.day >= recent_from { "recent".to_string() } else { r.day[..4].to_string() };
        groups.entry(k).or_default().push(r);
    }
    let mut filled = 0;
    let mut failed = None;
    for (k, runs) in groups {
        let from = runs.iter().map(|r| r.day.as_str()).min().unwrap_or(&today);
        let to = runs.iter().map(|r| r.mid[..10].to_string()).max().unwrap_or_default();
        let base = if k == "recent" { format!("{}/v1/forecast", st.meteo_api) } else { format!("{}/v1/archive", st.archive_api) };
        let q = [
            ("latitude", place["lat"].to_string()), ("longitude", place["lon"].to_string()),
            ("hourly", "temperature_2m,dew_point_2m".into()), ("timezone", tz_name.clone()),
            ("start_date", from.to_string()), ("end_date", to),
        ];
        let res = st.http.get(&base).query(&q).timeout(Duration::from_secs(30)).send().await;
        let h = match res {
            Ok(r) if r.status().is_success() => r.json::<Value>().await.map(|j| j["hourly"].clone()).map_err(|e| e.to_string()),
            Ok(r) => Err(format!("Open-Meteo HTTP {}", r.status().as_u16())),
            Err(_) => Err("không gọi được Open-Meteo".to_string()),
        };
        let h = match h { Ok(h) => h, Err(e) => { failed = Some(e); continue; } };
        let at: HashMap<&str, usize> = h["time"].as_array().map(|t| t.iter().enumerate().filter_map(|(i, v)| Some((v.as_str()?, i))).collect()).unwrap_or_default();
        let c = st.conn();
        for r in runs {
            let Some(&i) = at.get(r.mid.as_str()) else { continue };
            let (t, d) = (h["temperature_2m"][i].as_f64(), h["dew_point_2m"][i].as_f64());
            if let (Some(t), Some(d)) = (t, d) {
                if c.execute("UPDATE activities SET wx_temp = ?1, wx_dew = ?2 WHERE id = ?3", rusqlite::params![t, d, r.id]).is_ok() { filled += 1; }
            }
        }
    }
    // Không điền thêm được buổi nào (kho lưu trữ chưa có số, hoặc lỗi) thì một ngày sau mới thử lại.
    if filled == 0 {
        let _ = db::set_meta(&st.conn(), "wx_next", &(now_ms() + RETRY_MS).to_string());
        if let Some(e) = failed { return Err(e); }
    }
    Ok(filled)
}
