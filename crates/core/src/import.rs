//! Nhập buổi tập từ file FIT người dùng tự chọn, cho đồng hồ không dùng Garmin Connect.
//! Đọc phần tổng kết (message `session`) thành dòng trong bảng `activities` như buổi đồng bộ, đánh dấu `src = 'fit'`.
use crate::api::{self, bad, ok, ApiError, ApiResult, Body};
use crate::db::{self, Row};
use crate::{fit, garmin, mappers, St};
use chrono::{DateTime, NaiveDateTime, TimeDelta};
use chrono_tz::Tz;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::io::Read;

/// Buổi chạy cả ngày ghi từng giây cũng chỉ vài MB; giữ thấp vì máy chủ có ít bộ nhớ.
const MAX_FILE: usize = 6 << 20;
/// Yêu cầu gửi file dạng base64 trong JSON.
pub const MAX_BODY: usize = MAX_FILE / 3 * 4 + 4096;
/// Mốc thời gian của FIT (31/12/1989) tính theo giây Unix.
const FIT_EPOCH: i64 = 631_065_600;
/// Mã buổi tự nhập = số này + giờ bắt đầu (giây Unix). Lớn hơn hẳn mã của Garmin, vẫn là số nguyên chính xác trong JS.
const ID_BASE: i64 = 8_000_000_000_000;
/// Hai buổi bắt đầu lệch không quá chừng này giây và dài gần bằng nhau thì là một.
const SAME_START: i64 = 120;
/// Nhanh hơn mức này (m/s) là nhảy GPS, không tính vào thành tích.
const JUMP: f64 = 12.0;
const BEST: [(&str, f64); 7] = [("b400", 400.0), ("b1000", 1000.0), ("b1609", 1609.344), ("b5000", 5000.0), ("b10000", 10_000.0), ("b21098", 21_097.5), ("b42195", 42_195.0)];

struct Rec { t: u32, hr: u8, dist: Option<f64> }

/// File người dùng chọn: .fit, .fit.gz (Strava xuất ra) hoặc .zip chứa đúng một file .fit.
fn unpack(buf: Vec<u8>) -> Result<Vec<u8>, String> {
    const KIND: &str = "Chỉ đọc được file FIT (.fit, .fit.gz hoặc .zip chứa file .fit)";
    if buf.get(8..12) == Some(b".FIT") { return Ok(buf); }
    if buf.starts_with(&[0x1f, 0x8b]) {
        let mut out = Vec::new();
        flate2::read::MultiGzDecoder::new(&buf[..]).take(fit::MAX_FIT_BYTES + 1).read_to_end(&mut out).map_err(|_| "File nén bị hỏng")?;
        if out.len() as u64 > fit::MAX_FIT_BYTES { return Err("File FIT quá lớn".into()); }
        return if out.get(8..12) == Some(b".FIT") { Ok(out) } else { Err(KIND.into()) };
    }
    if !buf.starts_with(b"PK") { return Err(KIND.into()); }
    let z = zip::ZipArchive::new(std::io::Cursor::new(&buf[..])).map_err(|_| "File ZIP bị hỏng")?;
    match z.file_names().filter(|n| n.to_lowercase().ends_with(".fit")).count() {
        0 => Err("Không thấy file .fit trong file ZIP".into()),
        1 => fit::unzip_fit(&buf),
        _ => Err("File ZIP chứa nhiều buổi. Hãy giải nén rồi chọn các file .fit bên trong.".into()),
    }
}

/// Loại hoạt động theo cách gọi của Garmin Connect; None nếu là quãng chuyển tiếp giữa hai môn.
fn kind(sport: u64, sub: u64) -> Option<&'static str> {
    Some(match (sport, sub) {
        (3, _) => return None,
        (1, 1) => "treadmill_running", (1, 2) => "street_running", (1, 3) => "trail_running", (1, 4) => "track_running",
        (1, 45) => "indoor_running", (1, 58) => "virtual_run", (1, 59) => "obstacle_run", (1, 67) => "ultra_run", (1, _) => "running",
        (2, 6) => "indoor_cycling", (2, 58) => "virtual_ride", (2, _) => "cycling",
        (5, 17) => "lap_swimming", (5, 18) => "open_water_swimming", (5, _) => "swimming",
        (11, _) => "walking", (15, _) => "rowing", (17, _) => "hiking",
        (_, 20) => "strength_training", (_, 26) => "indoor_cardio", (_, 43) => "yoga", (_, 62) => "breathwork",
        _ => "other",
    })
}

/// Thời gian ngắn nhất (giây, tính cả lúc dừng) để đi hết `m` mét.
fn best(rec: &[(f64, f64)], m: f64) -> Option<f64> {
    let (mut i, mut out) = (0, None::<f64>);
    for j in 1..rec.len() {
        let (dt, dd) = (rec[j].0 - rec[j - 1].0, rec[j].1 - rec[j - 1].1);
        // Vài đồng hồ ghi hai bản ghi trong cùng một giây: tính như cách nhau 1 giây.
        if dd < 0.0 || dd > JUMP * dt.max(1.0) { i = j; continue; }
        while i + 1 < j && rec[j].1 - rec[i + 1].1 >= m { i += 1; }
        let extra = rec[j].1 - rec[i].1 - m;
        if extra < 0.0 { continue; }
        // Bớt phần thừa ở đầu đoạn, coi như chạy đều giữa hai bản ghi.
        let (sd, st) = (rec[i + 1].1 - rec[i].1, rec[i + 1].0 - rec[i].0);
        let t = rec[j].0 - rec[i].0 - if sd > 0.0 { (extra / sd).min(1.0) * st } else { 0.0 };
        if out.is_none_or(|o| t < o) { out = Some(t); }
    }
    out
}

/// Các buổi trong file, kèm `hr_hist`. `tz` dùng khi file không ghi giờ địa phương.
fn parse(buf: &[u8], tz: Tz, now: i64) -> Result<Vec<Row>, String> {
    let (mut recs, mut sessions, mut offset, mut file_type) = (Vec::<Rec>::new(), Vec::new(), None::<i64>, None::<u64>);
    fit::messages(buf, &[0, 18, 20, 34], |m| match m.num {
        0 => file_type = file_type.or(m.get(0)),
        18 => sessions.push(m),
        20 => if let Some(t) = m.t { recs.push(Rec { t, hr: m.get(3).unwrap_or(0) as u8, dist: m.get(5).map(|x| x as f64 / 100.0) }) },
        _ => if let (Some(t), Some(l)) = (m.t, m.get(5)) {
            // Nhiều app ghi giờ UTC vào đây: lệch 0 thì coi như không có. Múi giờ luôn tròn 15 phút.
            let d = ((l as i64 - t as i64) as f64 / 900.0).round() as i64 * 900;
            if d != 0 && d.abs() <= 14 * 3600 { offset = Some(d); }
        },
    })?;
    if file_type.is_some_and(|t| t != 4) { return Err("Đây không phải file ghi buổi tập (có thể là giáo án, lộ trình hoặc cài đặt)".into()); }
    let mut out = Vec::new();
    for s in &sessions {
        let Some(kind) = kind(s.get(5).unwrap_or(0), s.get(6).unwrap_or(0)) else { continue };
        let sc = |id: u8, div: f64| s.get(id).map(|x| x as f64 / div);
        let elapsed = sc(7, 1000.0);
        let Some(duration) = sc(8, 1000.0).or(elapsed).filter(|&d| d > 0.0) else { continue };
        let long = elapsed.unwrap_or(duration).max(duration).ceil() as u32;
        let Some(start) = s.get(2).map(|x| x as u32).or_else(|| s.t.map(|t| t.saturating_sub(long))) else { continue };
        let unix = start as i64 + FIT_EPOCH;
        if unix < 946_684_800 || unix > now + 86_400 { return Err("Ngày giờ trong file không đúng (đồng hồ chưa được chỉnh giờ?)".into()); }
        let utc = DateTime::from_timestamp(unix, 0).ok_or("Ngày giờ trong file không đúng")?;
        let local: NaiveDateTime = match offset {
            Some(o) => utc.naive_utc() + TimeDelta::seconds(o),
            None => utc.with_timezone(&tz).naive_local(),
        };
        // File nhiều môn: mỗi buổi chỉ lấy bản ghi trong khoảng thời gian của nó.
        let own: Vec<&Rec> = recs.iter().filter(|r| sessions.len() == 1 || (r.t >= start && r.t <= start.saturating_add(long))).collect();
        let hist = fit::histogram(&own.iter().map(|r| (r.t, r.hr)).collect::<Vec<_>>());
        let beats: Vec<f64> = own.iter().filter(|r| r.hr > 0).map(|r| r.hr as f64).collect();
        let hr = sc(16, 1.0).filter(|&x| x > 0.0).or_else(|| (!beats.is_empty()).then(|| (beats.iter().sum::<f64>() / beats.len() as f64).round()));
        let hr_max = sc(17, 1.0).filter(|&x| x > 0.0).or_else(|| beats.iter().copied().reduce(f64::max));
        let track: Vec<(f64, f64)> = own.iter().filter_map(|r| r.dist.map(|d| (r.t as f64, d))).collect();
        let distance = sc(9, 100.0).or_else(|| Some(track.last()?.1 - track.first()?.1)).filter(|&d| d > 0.0);
        let speed = sc(124, 1000.0).or(sc(14, 1000.0)).filter(|&x| x > 0.0).or(distance.map(|d| d / duration));
        let on_foot = kind.contains("run") || matches!(kind, "walking" | "hiking");
        let mut r = Row::new();
        let mut put = |k: &str, v: Option<f64>| { r.insert(k.into(), v.map_or(Value::Null, Value::from)); };
        for (k, v) in [
            ("distance", distance), ("duration", Some(duration)), ("elapsed", elapsed), ("moving", sc(59, 1000.0)),
            ("elev_gain", sc(22, 1.0)), ("elev_loss", sc(23, 1.0)), ("speed", speed), ("hr", hr), ("hr_max", hr_max), ("kcal", sc(11, 1.0)),
            ("power", sc(20, 1.0)), ("norm_power", sc(34, 1.0)), ("te_aer", sc(24, 10.0)), ("te_ana", sc(137, 10.0)),
        ] { put(k, v); }
        if on_foot {
            // FIT đếm nhịp một chân; vài hãng ghi sẵn số bước mỗi phút.
            let spm = sc(18, 1.0).filter(|&x| x > 0.0).map(|c| if c > 120.0 { c } else { 2.0 * (c + sc(92, 128.0).unwrap_or(0.0)) });
            put("cadence", spm);
            // Đồng hồ không ghi độ dài sải (cm) thì suy ra từ tốc độ và nhịp bước, như Garmin Connect.
            put("stride", sc(134, 100.0).or_else(|| Some(speed? * 6000.0 / spm?)));
            put("gct", sc(91, 10.0));
            put("vosc", sc(89, 100.0));
            put("vratio", sc(132, 100.0));
        }
        if kind.contains("run") { for (k, m) in BEST { put(k, best(&track, m)); } }
        r.insert("id".into(), json!(ID_BASE + unix));
        r.insert("day".into(), json!(local.format("%Y-%m-%d").to_string()));
        r.insert("start_local".into(), json!(local.format("%Y-%m-%d %H:%M:%S").to_string()));
        r.insert("type".into(), json!(kind));
        r.insert("is_pr".into(), json!(0));
        r.insert("src".into(), json!("fit"));
        r.insert("hr_hist".into(), json!(hist));
        out.push(r);
    }
    if out.is_empty() { return Err("File không có phần tổng kết buổi tập nên không nhập được".into()); }
    Ok(out)
}

/// Buổi đã có trong máy (đồng bộ hoặc đã nhập) trùng với `r`.
fn existing(c: &Connection, r: &Row) -> rusqlite::Result<Option<i64>> {
    c.query_row("SELECT id FROM activities WHERE id = ?1 OR (abs(strftime('%s', start_local) - strftime('%s', ?2)) <= ?3
            AND abs(coalesce(duration, 0) - ?4) <= 0.2 * max(coalesce(duration, 0), ?4)) ORDER BY id = ?1 DESC LIMIT 1",
        params![r["id"].as_i64(), r["start_local"].as_str(), SAME_START, r["duration"].as_f64()], |x| x.get(0)).optional()
}

fn file(st: &St, id: i64) -> std::path::PathBuf { st.dir.join("fit").join(format!("{id}.zip")) }
pub fn remove_file(st: &St, id: i64) { let _ = std::fs::remove_file(file(st, id)); }

pub fn is_imported(c: &Connection, id: i64) -> bool {
    c.query_row("SELECT 1 FROM activities WHERE id = ? AND src = 'fit'", [id], |_| Ok(())).is_ok()
}
/// Đã nhập buổi nào chưa.
pub fn any(c: &Connection) -> bool {
    c.query_row("SELECT 1 FROM activities WHERE src = 'fit' LIMIT 1", [], |_| Ok(())).is_ok()
}

/// POST /api/import { data: base64 }: mỗi lần một file. Trả về số buổi thêm mới và số buổi đã có.
pub fn add(st: &St, b: &Value) -> ApiResult {
    let raw = b["data"].as_str().ok_or_else(|| bad("Thiếu nội dung file"))?;
    let buf = api::decode_base64(raw).map_err(|_| bad("Nội dung file không hợp lệ"))?;
    if buf.len() > MAX_FILE { return Err(ApiError(413, format!("File quá lớn (tối đa {} MB)", MAX_FILE >> 20))); }
    let buf = unpack(buf).map_err(|m| ApiError(400, m))?;
    let tz = st.tz(&st.conn());
    let rows = parse(&buf, tz, garmin::now_ms() / 1000).map_err(|m| ApiError(400, m))?;

    let c = st.conn();
    let mut fresh = Vec::new();
    for r in &rows { if existing(&c, r)?.is_none() { fresh.push(r.clone()); } }
    // File một buổi thì giữ lại để xem từng giây; file nhiều môn không tách được nên chỉ giữ số tổng kết.
    // Ghi file trước: nếu đĩa đầy thì báo lỗi, không để lại buổi thiếu chi tiết.
    if let (1, [r]) = (rows.len(), &fresh[..]) {
        api::write_atomic(&file(st, r["id"].as_i64().unwrap_or(0)), &buf).map_err(|e| ApiError(500, format!("Không lưu được file: {e}")))?;
    }
    let cols: Vec<&str> = mappers::ACTIVITY_COLS.iter().copied().chain(["src", "hr_hist"]).collect();
    let tx = c.unchecked_transaction()?;
    db::upsert(&tx, "activities", "id", &cols, &fresh)?;
    tx.commit()?;
    Ok(Body::Json(json!({ "added": fresh.len(), "existing": rows.len() - fresh.len(), "ids": fresh.iter().map(|r| r["id"].clone()).collect::<Vec<_>>() })))
}

/// DELETE /api/activities/:id: chỉ xóa được buổi tự nhập; buổi của Garmin sẽ quay lại ở lần đồng bộ sau.
pub fn remove(st: &St, id: i64) -> ApiResult {
    let c = st.conn();
    if !is_imported(&c, id) { return Err(bad("Chỉ xóa được buổi nhập từ file. Buổi của Garmin hãy xóa trên Garmin Connect.")); }
    let tx = c.unchecked_transaction()?;
    tx.execute("DELETE FROM activities WHERE id = ?", [id])?;
    let mut all = db::meta_json(&tx, "checkins", json!({}));
    if all.as_object_mut().is_some_and(|o| o.remove(&id.to_string()).is_some()) { db::set_meta(&tx, "checkins", &all.to_string())?; }
    tx.commit()?;
    remove_file(st, id);
    ok()
}

/// Bỏ buổi tự nhập khi chính buổi đó đã về từ Garmin, chuyển cảm nhận, ghi chú và giày sang. Trả về mã các buổi đã bỏ.
pub fn merge(c: &Connection, from: &str, to: &str) -> rusqlite::Result<Vec<i64>> {
    let mut st = c.prepare_cached("SELECT f.id, min(g.id) FROM activities f JOIN activities g ON g.src IS NULL AND g.day BETWEEN date(f.day, '-1 day') AND date(f.day, '+1 day')
            AND abs(strftime('%s', g.start_local) - strftime('%s', f.start_local)) <= ?3
            AND abs(coalesce(g.duration, 0) - coalesce(f.duration, 0)) <= 0.2 * max(coalesce(g.duration, 0), coalesce(f.duration, 0))
        WHERE f.src = 'fit' AND f.day BETWEEN date(?1, '-1 day') AND date(?2, '+1 day') GROUP BY f.id")?;
    let pairs: Vec<(i64, i64)> = st.query_map(params![from, to, SAME_START], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
    if pairs.is_empty() { return Ok(Vec::new()); }
    let mut all = db::meta_json(c, "checkins", json!({}));
    for (f, g) in &pairs {
        c.execute("DELETE FROM activities WHERE id = ?", [f])?;
        let Some(o) = all.as_object_mut() else { continue };
        if let Some(Value::Object(old)) = o.remove(&f.to_string()) {
            let cur = o.entry(g.to_string()).or_insert_with(|| json!({}));
            for (k, v) in old { if cur[&k].is_null() { cur[&k] = v; } }
        }
    }
    db::set_meta(c, "checkins", &all.to_string())?;
    Ok(pairs.into_iter().map(|p| p.0).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn best_interpolates_and_skips_gps_jumps() {
        // 5 m/s đều, ghi 10 giây một lần: 400 m hết đúng 80 giây, 420 m hết 84 giây.
        let even: Vec<(f64, f64)> = (0..=60).map(|i| (i as f64 * 10.0, i as f64 * 50.0)).collect();
        assert_eq!(best(&even, 400.0), Some(80.0));
        assert_eq!(best(&even, 420.0), Some(84.0));
        assert_eq!(best(&even, 5000.0), None);
        // GPS nhảy 1 km trong 10 giây: không thành kỷ lục.
        let jump: Vec<(f64, f64)> = even.iter().map(|&(t, d)| (t, if t > 300.0 { d + 1000.0 } else { d })).collect();
        assert_eq!(best(&jump, 1000.0), Some(200.0));
        assert_eq!(best(&[], 400.0), None);
        // Hai bản ghi cùng một giây không cắt đứt đoạn chạy.
        let mut twice = even.clone();
        twice.insert(31, (300.0, 1503.0));
        assert_eq!(best(&twice, 3000.0), Some(600.0));
    }

    #[test]
    fn unpack_rejects_other_files() {
        assert!(unpack(b"<gpx></gpx>".to_vec()).unwrap_err().contains("file FIT"));
        assert!(unpack(vec![0x1f, 0x8b, 1, 2, 3]).is_err());
        assert!(unpack(Vec::new()).is_err());
    }
}
