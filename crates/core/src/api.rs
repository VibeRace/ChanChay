//! Các yêu cầu /api/* dùng chung cho app desktop và máy chủ. Mỗi bên tự lo phần riêng
//! (desktop: cài đặt, sao lưu; máy chủ: đăng nhập, relay, Telegram) rồi chuyển phần còn lại vào `route`.
use crate::garmin::{self, GarminError};
use crate::{db, import, sync, St};
use base64::Engine;
use chrono::{Datelike, NaiveDate, Weekday};
use http::{header, Response};
use rusqlite::Connection;
use serde_json::{json, Value};

pub use crate::import::MAX_BODY as MAX_IMPORT_BODY;

const RPE: [i64; 4] = [3, 5, 7, 9];
const PAIN: [i64; 3] = [0, 1, 2];

#[derive(Debug)]
pub struct ApiError(pub u16, pub String);
impl From<GarminError> for ApiError {
    fn from(e: GarminError) -> Self { ApiError(if e.status == 404 { 404 } else { 502 }, e.message) }
}
impl From<rusqlite::Error> for ApiError {
    fn from(e: rusqlite::Error) -> Self { ApiError(500, format!("Lỗi cơ sở dữ liệu: {e}")) }
}
pub fn bad(msg: &str) -> ApiError { ApiError(400, msg.to_string()) }
pub fn not_found() -> ApiError { ApiError(404, "Không tìm thấy".into()) }

pub enum Body {
    Json(Value),
    /// Nội dung, kiểu, Cache-Control.
    Bytes(Vec<u8>, &'static str, &'static str),
    /// Tệp tải về: nội dung, kiểu, tên tệp (gắn Content-Disposition: attachment).
    Attachment(Vec<u8>, &'static str, &'static str),
}
pub type ApiResult = Result<Body, ApiError>;
pub fn ok() -> ApiResult { Ok(Body::Json(json!({ "ok": true }))) }

/// Trả lời JSON; lỗi thành {"error": "..."} kèm mã HTTP.
pub fn respond(r: ApiResult) -> Response<Vec<u8>> {
    let (status, ct, cache, disp, bytes) = match r {
        Ok(Body::Json(v)) => (200, "application/json", "no-store", None, v.to_string().into_bytes()),
        Ok(Body::Bytes(b, ct, cache)) => (200, ct, cache, None, b),
        Ok(Body::Attachment(b, ct, name)) => (200, ct, "no-store", Some(format!("attachment; filename=\"{name}\"")), b),
        Err(ApiError(s, m)) => (s, "application/json", "no-store", None, json!({ "error": m }).to_string().into_bytes()),
    };
    let mut b = Response::builder().status(status).header(header::CONTENT_TYPE, ct).header(header::CACHE_CONTROL, cache);
    if let Some(d) = disp { b = b.header(header::CONTENT_DISPOSITION, d); }
    b.body(bytes).unwrap_or_else(|_| Response::new(Vec::new()))
}

pub fn content_type(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "ico" => "image/x-icon",
        "webmanifest" => "application/manifest+json",
        "json" => "application/json",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

pub fn is_day(s: &str) -> bool { s.len() == 10 && NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok() }
fn is_id(s: &str) -> bool { !s.is_empty() && s.len() <= 18 && s.bytes().all(|c| c.is_ascii_digit()) }

/// Giải mã base64 chuẩn (dùng cho ảnh PNG xuất từ Canvas trên app Desktop).
pub fn decode_base64(s: &str) -> Result<Vec<u8>, ()> {
    base64::engine::general_purpose::STANDARD.decode(s.trim()).map_err(|_| ())
}

/// Ghi file nguyên tử (ghi file tạm cùng thư mục rồi đổi tên) để không bao giờ để lại file ghi dở.
pub fn write_atomic(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() { std::fs::create_dir_all(dir)?; }
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path).inspect_err(|_| { let _ = std::fs::remove_file(&tmp); })
}

/// Yêu cầu dùng chung; None nếu không phải của phần này (bên gọi trả 404).
pub async fn route(st: &St, method: &str, path: &str, force: bool, b: &Value) -> Option<ApiResult> {
    Some(match (method, path) {
        ("PUT", "/api/plan") => save_plan(st, b),
        ("DELETE", "/api/plan") => db::del_meta(&st.conn(), "plan").map_err(Into::into).and_then(|_| ok()),
        ("POST", "/api/plan/pause") | ("POST", "/api/plan/resume") => {
            let c = st.conn();
            let day = st.today(&c);
            let r = if path.ends_with("pause") { pause_plan(&c, &day) } else { resume_plan(&c, &day) };
            match r {
                Ok("none") => Err(bad("Chưa có giáo án")),
                Ok(r) => Ok(Body::Json(json!({ "ok": true, "result": r }))),
                Err(e) => Err(e.into()),
            }
        }
        ("PUT", "/api/checkin") => checkin(st, b),
        ("PUT", "/api/shoes") => save_shoes(st, b),
        ("POST", "/api/import") => import::add(st, b),
        ("DELETE", p) if p.strip_prefix("/api/activities/").is_some_and(is_id) => import::remove(st, p["/api/activities/".len()..].parse().unwrap_or(0)),
        ("GET", "/api/export.csv") => export_csv(st),
        ("GET", "/api/sync") => Ok(Body::Json(sync::status(&st.conn()))),
        ("POST", "/api/sync") => Ok(Body::Json(sync::sync_step(st, force).await)),
        ("POST", "/api/backfill") => {
            let c = st.conn();
            let today = st.today(&c);
            match b["from"].as_str().filter(|d| is_day(d) && *d >= "2000-01-01" && *d <= today.as_str()) {
                None => Err(bad("Ngày không hợp lệ")),
                Some(from) => sync::backfill(st, &c, from).map_err(Into::into).and_then(|_| ok()),
            }
        }
        ("GET", p) if p.starts_with("/api/activities/") && p.ends_with("/file") => {
            let id = &p["/api/activities/".len()..p.len() - "/file".len()];
            if !is_id(id) { return Some(Err(not_found())); }
            activity_file(st, id).await
        }
        _ => return None,
    })
}

/// Phần chung của /api/data; mỗi bên thêm trường riêng.
pub fn data(st: &St, prefs_default: Value) -> Result<Value, ApiError> {
    let c = st.conn();
    let mut prefs = prefs_default;
    if let Value::Object(p) = db::meta_json(&c, "prefs", json!({})) { for (k, v) in p { prefs[k] = v; } }
    Ok(json!({
        "today": st.today(&c),
        "demo": st.demo(),
        "health": sync::health(st, &c),
        "activities": db::packed(&c, "SELECT * FROM activities ORDER BY start_local")?,
        "daily": db::packed(&c, "SELECT * FROM daily ORDER BY day")?,
        "zones": db::meta_json(&c, "zones", json!([])),
        "plan": db::meta_json(&c, "plan", Value::Null),
        "checkins": db::meta_json(&c, "checkins", json!({})),
        "shoes": db::meta_json(&c, "shoes", json!([])),
        "prefs": prefs,
    }))
}

/// File gốc của buổi (zip chứa FIT). Đã tải thì lấy trên đĩa, không thì tải từ Garmin rồi giữ lại.
async fn activity_file(st: &St, id: &str) -> ApiResult {
    let saved = st.dir.join("fit").join(format!("{id}.zip"));
    let cache = "private, max-age=604800";
    if let Ok(bytes) = std::fs::read(&saved) { return Ok(Body::Bytes(bytes, "application/zip", cache)); }
    // Buổi tự nhập không có trên Garmin nên không hỏi Garmin.
    if import::is_imported(&st.conn(), id.parse().unwrap_or(0)) { return Err(ApiError(404, "Không có dữ liệu từng giây cho buổi này".into())); }
    let bytes = garmin::activity_file(st, id.parse().unwrap_or(0)).await?;
    let _ = write_atomic(&saved, &bytes);
    Ok(Body::Bytes(bytes, "application/zip", cache))
}

/// Chỉ lưu ngày bắt đầu (thứ Hai), các thứ trong tuần, giờ nhắc, số tuần mỗi mức, trần nhịp tim và các lần tạm dừng;
/// nội dung buổi do giao diện tính.
fn save_plan(st: &St, b: &Value) -> ApiResult {
    let c = st.conn();
    let old = db::meta_json(&c, "plan", Value::Null);
    let today = NaiveDate::parse_from_str(&st.today(&c), "%Y-%m-%d").unwrap_or_else(|_| garmin::now().date_naive());
    let start = b["start"].as_str().unwrap_or("");
    let same_start = old["start"].as_str() == Some(start);
    let ok_start = is_day(start) && NaiveDate::parse_from_str(start, "%Y-%m-%d").is_ok_and(|d| {
        d.weekday() == Weekday::Mon && (same_start || (d - today).num_days().abs() < 400)
    });
    let days: Vec<i64> = b["days"].as_array().map(|a| a.iter().filter_map(|x| x.as_i64()).collect()).unwrap_or_default();
    let ok_days = b["days"].as_array().is_some_and(|a| a.len() == days.len()) && (2..=4).contains(&days.len())
        && days.iter().all(|d| (0..=6).contains(d)) && days.windows(2).all(|w| w[1] > w[0]);
    let remind = b.get("remind").cloned().unwrap_or(Value::Null);
    let per = b.get("perLevel").cloned().unwrap_or(json!(1));
    let cap = b.get("cap").cloned().unwrap_or(Value::Null);
    let ok_remind = remind.is_null() || remind.as_i64().is_some_and(|x| (0..=23).contains(&x));
    let ok_per = per == json!(1) || per == json!(2);
    let ok_cap = cap.is_null() || cap.as_i64().is_some_and(|x| (100..=190).contains(&x));
    if !ok_start || !ok_days || !ok_remind || !ok_per || !ok_cap { return Err(bad("Giáo án không hợp lệ")); }
    // Giữ các lần tạm dừng khi chỉ đổi cài đặt; bắt đầu lại (ngày bắt đầu khác) thì xóa.
    let pauses = if same_start { old["pauses"].clone() } else { Value::Null };
    let mut p = json!({ "start": start, "days": days, "remind": remind });
    if per != json!(1) { p["perLevel"] = per; }
    if !cap.is_null() { p["cap"] = cap; }
    if pauses.as_array().is_some_and(|a| !a.is_empty()) { p["pauses"] = pauses; }
    db::set_meta(&c, "plan", &p.to_string())?;
    ok()
}

/// Kết quả: none (chưa có giáo án), already (đang dừng rồi), paused.
pub fn pause_plan(c: &Connection, day: &str) -> rusqlite::Result<&'static str> {
    let mut plan = db::meta_json(c, "plan", Value::Null);
    if plan.is_null() { return Ok("none"); }
    let mut pauses = plan["pauses"].as_array().cloned().unwrap_or_default();
    if pauses.iter().any(|p| p["to"].is_null()) { return Ok("already"); }
    pauses.push(json!({ "from": day }));
    plan["pauses"] = json!(pauses);
    db::set_meta(c, "plan", &plan.to_string())?;
    Ok("paused")
}

/// Kết quả: none, notPaused, resumed. Dừng rồi tiếp tục ngay trong ngày thì coi như chưa dừng.
pub fn resume_plan(c: &Connection, day: &str) -> rusqlite::Result<&'static str> {
    let mut plan = db::meta_json(c, "plan", Value::Null);
    if plan.is_null() { return Ok("none"); }
    let mut pauses = plan["pauses"].as_array().cloned().unwrap_or_default();
    let Some(i) = pauses.iter().position(|p| p["to"].is_null()) else { return Ok("notPaused") };
    if pauses[i]["from"].as_str().unwrap_or("") >= day { pauses.remove(i); } else { pauses[i]["to"] = json!(day); }
    plan["pauses"] = json!(pauses);
    db::set_meta(c, "plan", &plan.to_string())?;
    Ok("resumed")
}

/// Ghi cảm nhận, ghi chú và/hoặc giày của buổi tập, trả về bản ghi đã gộp.
pub fn save_checkin(c: &Connection, id: &str, rpe: Option<i64>, pain: Option<i64>, note: Option<&str>, shoe: Option<&str>) -> rusqlite::Result<Value> {
    let mut all = db::meta_json(c, "checkins", json!({}));
    if !all.is_object() { all = json!({}); }
    let mut cur = all.get(id).cloned().filter(|v| v.is_object()).unwrap_or_else(|| json!({}));
    if let Some(r) = rpe { cur["rpe"] = json!(r); }
    if let Some(p) = pain { cur["pain"] = json!(p); }
    if let Some(n) = note {
        let trimmed = n.trim();
        if trimmed.is_empty() {
            if let Some(obj) = cur.as_object_mut() { obj.remove("note"); }
        } else {
            cur["note"] = json!(trimmed);
        }
    }
    if let Some(sh) = shoe {
        let trimmed = sh.trim();
        if trimmed.is_empty() {
            if let Some(obj) = cur.as_object_mut() { obj.remove("shoe"); }
        } else {
            cur["shoe"] = json!(trimmed);
        }
    }
    cur["at"] = json!(garmin::now_ms());
    all[id] = cur.clone();
    db::set_meta(c, "checkins", &all.to_string())?;
    Ok(cur)
}

fn checkin(st: &St, b: &Value) -> ApiResult {
    let id = b["id"].as_str().filter(|s| is_id(s)).ok_or_else(|| bad("Cảm nhận không hợp lệ"))?;
    let pick = |k: &str, allowed: &[i64]| -> Result<Option<i64>, ApiError> {
        match b.get(k) {
            None | Some(Value::Null) => Ok(None),
            Some(v) => v.as_i64().filter(|x| allowed.contains(x)).map(Some).ok_or_else(|| bad("Cảm nhận không hợp lệ")),
        }
    };
    let (rpe, pain) = (pick("rpe", &RPE)?, pick("pain", &PAIN)?);
    let note = match b.get("note") {
        None => None,
        Some(Value::Null) => Some(""),
        Some(Value::String(s)) if s.chars().count() <= 280 => Some(s.as_str()),
        _ => return Err(bad("Ghi chú tối đa 280 ký tự")),
    };
    let shoe = match b.get("shoe") {
        None => None,
        Some(Value::Null) => Some(""),
        Some(Value::String(s)) if s.chars().count() <= 40 => Some(s.as_str()),
        _ => return Err(bad("Mã giày không hợp lệ")),
    };
    if rpe.is_none() && pain.is_none() && note.is_none() && shoe.is_none() { return Err(bad("Cảm nhận không hợp lệ")); }
    Ok(Body::Json(save_checkin(&st.conn(), id, rpe, pain, note, shoe)?))
}

/// Lưu danh sách giày chạy (tối đa 30 đôi): [{ id, name, from, limit, retired, to? }].
/// `to` là ngày cho nghỉ; giày đã nghỉ mà chưa có ngày này thì lấy hôm nay, dùng lại thì bỏ.
fn save_shoes(st: &St, b: &Value) -> ApiResult {
    let Some(arr) = b.as_array().filter(|a| a.len() <= 30) else { return Err(bad("Danh sách giày không hợp lệ")) };
    let today = st.today(&st.conn());
    let mut clean = Vec::with_capacity(arr.len());
    for item in arr {
        let id = item["id"].as_str().map(str::trim).filter(|s| !s.is_empty() && s.len() <= 40 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'))
            .ok_or_else(|| bad("Mã giày không hợp lệ"))?;
        let name = item["name"].as_str().map(str::trim).filter(|s| !s.is_empty() && s.chars().count() <= 80)
            .ok_or_else(|| bad("Tên giày không hợp lệ"))?;
        let from = item["from"].as_str().filter(|d| is_day(d) && *d >= "2000-01-01")
            .ok_or_else(|| bad("Ngày bắt đầu dùng giày không hợp lệ"))?;
        let limit = match item.get("limit") {
            None | Some(Value::Null) => Value::Null,
            Some(v) => match v.as_i64().filter(|x| (100..=2000).contains(x)) {
                Some(x) => json!(x),
                None => return Err(bad("Giới hạn km giày phải từ 100 đến 2000")),
            },
        };
        let retired = item["retired"].as_bool().unwrap_or(false);
        let mut shoe = json!({ "id": id, "name": name, "from": from, "limit": limit, "retired": retired });
        if retired {
            shoe["to"] = match item.get("to") {
                None | Some(Value::Null) => json!(today),
                Some(v) => json!(v.as_str().filter(|d| is_day(d)).ok_or_else(|| bad("Ngày cho giày nghỉ không hợp lệ"))?),
            };
        }
        clean.push(shoe);
    }
    let val = Value::Array(clean);
    db::set_meta(&st.conn(), "shoes", &val.to_string())?;
    Ok(Body::Json(val))
}

fn csv_cell(v: &str) -> String {
    if v.contains([',', '"', '\n', '\r']) { format!("\"{}\"", v.replace('"', "\"\"")) } else { v.to_string() }
}

/// Tạo nội dung CSV chuẩn UTF-8 (có BOM cho Excel) cho toàn bộ lịch sử hoạt động kèm cảm nhận & ghi chú.
pub fn csv_bytes(st: &St) -> Result<Vec<u8>, ApiError> {
    let c = st.conn();
    let checkins = db::meta_json(&c, "checkins", json!({}));
    let rows = db::rows(&c, "SELECT id, day, start_local, name, type, distance, duration, speed, hr, hr_max, elev_gain, load, wx_temp, wx_dew FROM activities ORDER BY start_local DESC", &[])?;
    let mut out = String::from("\u{FEFF}id,day,start_local,name,type,distance_m,duration_s,speed_ms,hr,hr_max,elev_gain_m,load,wx_temp_c,wx_dew_c,rpe,pain,note\n");
    let f = |v: &Value| match v {
        Value::Null => String::new(),
        Value::String(s) => csv_cell(s),
        other => other.to_string(),
    };
    for r in &rows {
        let id_s = r["id"].to_string();
        let ci = checkins.get(&id_s);
        let cols = [
            f(&r["id"]), f(&r["day"]), f(&r["start_local"]), f(&r["name"]), f(&r["type"]),
            f(&r["distance"]), f(&r["duration"]), f(&r["speed"]), f(&r["hr"]), f(&r["hr_max"]),
            f(&r["elev_gain"]), f(&r["load"]), f(&r["wx_temp"]), f(&r["wx_dew"]),
            ci.map(|x| f(&x["rpe"])).unwrap_or_default(),
            ci.map(|x| f(&x["pain"])).unwrap_or_default(),
            ci.map(|x| f(&x["note"])).unwrap_or_default(),
        ];
        out.push_str(&cols.join(","));
        out.push('\n');
    }
    Ok(out.into_bytes())
}

/// Xuất toàn bộ lịch sử hoạt động (kèm cảm nhận & ghi chú) ra CSV chuẩn UTF-8 (có BOM cho Excel).
fn export_csv(st: &St) -> ApiResult {
    Ok(Body::Attachment(csv_bytes(st)?, "text/csv; charset=utf-8", "chanchay.csv"))
}
