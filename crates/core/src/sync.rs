//! Đồng bộ theo hàng đợi, mỗi việc = một loại dữ liệu × một khoảng ngày = một lần gọi Garmin.
//! Mỗi lượt làm một số việc rồi trả về, để giao diện hiện tiến độ và dừng lúc nào cũng tiếp tục được.
use crate::db::{self, Row};
use crate::garmin::{self, now_ms, GarminError};
use crate::{fit, mappers as m, settings, St};
use chrono::{Duration as Days, NaiveDate};
use rusqlite::types::Value as Sql;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::time::Duration;

const WINDOW: i64 = 28; // steps/stress/sleep giới hạn 28–31 ngày mỗi lần gọi
const OVERLAP: i64 = 3; // tải lại vài ngày cuối vì giấc ngủ/HRV có thể được chỉnh sau
const PAGE: i64 = 100;
const MAX_ATTEMPTS: i64 = 5;
const REFRESH_MS: i64 = 30 * 60_000;
/// Desktop: báo khi quá lâu chưa đồng bộ được (và có lỗi). Máy chủ chạy mỗi giờ nên 6 giờ là đã hỏng nhiều lượt.
const STALE_DESKTOP_MS: i64 = 24 * 3_600_000;
const STALE_SERVER_MS: i64 = 6 * 3_600_000;
pub const DATASETS: [&str; 6] = ["activities", "summary", "sleep", "hrv", "vo2max", "weight"];
const NEED_FILE: &str = "hr > 0 AND hr_hist IS NULL AND hr_tries < 5";

pub fn add_days(d: &str, n: i64) -> String {
    NaiveDate::parse_from_str(d, "%Y-%m-%d").map(|x| (x + Days::days(n)).format("%Y-%m-%d").to_string()).unwrap_or_else(|_| d.to_string())
}

/// Chia [from, to] thành các khoảng tối đa WINDOW ngày, mới nhất trước.
pub fn windows(from: &str, to: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut end = to.to_string();
    while end.as_str() >= from {
        let start = add_days(&end, -(WINDOW - 1));
        out.push((if start.as_str() < from { from.to_string() } else { start }, end.clone()));
        end = add_days(&end, -WINDOW);
    }
    out
}

fn enqueue(c: &Connection, ws: &[(String, String)]) -> rusqlite::Result<()> {
    let mut st = c.prepare_cached(r#"INSERT INTO sync_jobs(dataset, start, "end") VALUES(?1, ?2, ?3)
        ON CONFLICT(dataset, start, "end") DO UPDATE SET status = 'pending', page = 0, attempts = 0, error = NULL"#)?;
    for (a, b) in ws { for d in DATASETS { st.execute(params![d, a, b])?; } }
    Ok(())
}

/// Tải lại toàn bộ từ một ngày (lấy thêm lịch sử).
pub fn backfill(st: &St, c: &Connection, from: &str) -> rusqlite::Result<()> {
    let tx = c.unchecked_transaction()?;
    enqueue(&tx, &windows(from, &st.today(&tx)))?;
    tx.commit()
}

/// Xếp hàng phần mới nhất, và lần đầu thì cả lịch sử.
fn plan(st: &St, c: &Connection, force: bool) -> rusqlite::Result<()> {
    let now = st.today(c);
    let last_day = db::get_meta(c, "planned_day");
    let last_at: i64 = db::get_meta(c, "planned_at").and_then(|v| v.parse().ok()).unwrap_or(0);
    if last_day.is_some() && !force && now_ms() - last_at < REFRESH_MS { return Ok(()); }
    let from = match &last_day {
        Some(d) => add_days(d, -OVERLAP),
        None => st.opt.history_from.clone().or_else(|| settings::read(c)["historyFrom"].as_str().map(str::to_string)).unwrap_or_else(|| add_days(&now, -730)),
    };
    let tx = c.unchecked_transaction()?;
    if force {
        tx.execute("UPDATE sync_jobs SET status = 'pending', attempts = 0 WHERE status = 'failed'", [])?;
        tx.execute("UPDATE activities SET hr_tries = 0 WHERE hr_hist IS NULL AND hr_tries > 0", [])?;
    }
    // Dọn việc đã xong của những ngày trước để bảng không phình.
    tx.execute("DELETE FROM sync_jobs WHERE status = 'done' AND updated_at < ?", [now_ms() - 7 * 86_400_000])?;
    enqueue(&tx, &windows(&from, &now))?;
    db::set_meta(&tx, "planned_day", &now)?;
    db::set_meta(&tx, "planned_at", &now_ms().to_string())?;
    db::set_meta(&tx, "zones_due", "1")?;
    tx.commit()
}

async fn run_job(st: &St, job: &Row) -> Result<(), GarminError> {
    let s = |k: &str| job[k].as_str().unwrap_or("").to_string();
    let (dataset, start, end, page) = (s("dataset"), s("start"), s("end"), job["page"].as_i64().unwrap_or(0));
    let range = || vec![("startDate", start.clone()), ("endDate", end.clone())];
    let (table, key, cols, rows, next, prune): (&str, &str, &[&str], Vec<Row>, i64, Option<Vec<Value>>) = match dataset.as_str() {
        "activities" => {
            let mut q = vec![("start", (page * PAGE).to_string()), ("limit", PAGE.to_string())];
            q.extend(range());
            let data = garmin::json(st, "/activitylist-service/activities/search/activities", &q).await?;
            let rows = m::activities(&data);
            let full = data.as_array().is_some_and(|a| a.len() as i64 >= PAGE);
            // Khoảng nằm gọn trong một trang: hoạt động không còn trên Garmin thì xóa ở đây.
            let prune = (page == 0 && !full && data.is_array()).then(|| rows.iter().map(|r| r["id"].clone()).collect());
            ("activities", "id", &m::ACTIVITY_COLS, rows, if full { page + 1 } else { -1 }, prune)
        }
        "summary" => ("daily", "day", &m::SUMMARY_COLS, m::summaries(&garmin::json(st, "/usersummary-service/v2/dailysummaries", &range()).await?), -1, None),
        "sleep" => ("daily", "day", &m::SLEEP_COLS, m::sleep(&garmin::json(st, "/sleep-service/sleep/dailySleepSummariesByDate", &range()).await?), -1, None),
        "hrv" => ("daily", "day", &m::HRV_COLS, m::hrv(&garmin::json(st, &format!("/hrv-service/hrv/daily/{start}/{end}"), &[]).await?), -1, None),
        "vo2max" => ("daily", "day", &m::VO2_COLS, m::vo2(&garmin::json(st, &format!("/metrics-service/metrics/maxmet/daily/{start}/{end}"), &[]).await?), -1, None),
        "weight" => ("daily", "day", &m::WEIGHT_COLS, m::weight(&garmin::json(st, &format!("/weight-service/weight/range/{start}/{end}"), &[]).await?), -1, None),
        _ => return Err(GarminError { status: 400, message: format!("Loại dữ liệu lạ: {dataset}"), retry_after: 0 }),
    };
    let c = st.conn();
    let write = || -> rusqlite::Result<Vec<i64>> {
        let tx = c.unchecked_transaction()?;
        if let Some(ids) = prune {
            tx.execute("DELETE FROM activities WHERE src IS NULL AND day BETWEEN ?1 AND ?2 AND id NOT IN (SELECT value FROM json_each(?3))",
                params![start, end, Value::Array(ids).to_string()])?;
        }
        if !rows.is_empty() { db::upsert(&tx, table, key, cols, &rows)?; }
        // Buổi từng nhập bằng file nay có trên Garmin: giữ bản của Garmin.
        let merged = if table == "activities" { crate::import::merge(&tx, &start, &end)? } else { Vec::new() };
        tx.execute(r#"UPDATE sync_jobs SET status = ?1, page = ?2, error = NULL, updated_at = ?3 WHERE dataset = ?4 AND start = ?5 AND "end" = ?6"#,
            params![if next < 0 { "done" } else { "pending" }, next.max(0), now_ms(), dataset, start, end])?;
        tx.commit()?;
        Ok(merged)
    };
    let merged = write().map_err(|e| GarminError { status: 500, message: format!("Lỗi ghi dữ liệu: {e}"), retry_after: 0 })?;
    for id in merged { crate::import::remove_file(st, id); }
    Ok(())
}

/// Tải file gốc của buổi, lưu lại để xem chi tiết khi không có mạng, và tính thời gian ở từng mức nhịp tim.
async fn run_file(st: &St, id: i64) -> Result<(), GarminError> {
    let buf = match garmin::activity_file(st, id).await {
        Ok(b) => Some(b),
        Err(e) if e.status == 404 => None,
        Err(e) => return Err(e),
    };
    let mut hist = String::new();
    if let Some(b) = &buf {
        let _ = crate::api::write_atomic(&st.dir.join("fit").join(format!("{id}.zip")), b);
        // File không đọc được (nhập từ GPX/TCX, hỏng) thì tải lại cũng vậy: ghi nhận là không có.
        hist = fit::unzip_fit(b).and_then(|f| fit::hr_histogram(&f)).unwrap_or_default();
    }
    let _ = st.conn().execute("UPDATE activities SET hr_hist = ?1 WHERE id = ?2", params![hist, id]);
    Ok(())
}

fn pending_count(c: &Connection) -> i64 {
    c.query_row(&format!("SELECT (SELECT count(*) FROM sync_jobs WHERE status = 'pending') + (SELECT count(*) FROM activities WHERE {NEED_FILE})"), [], |r| r.get(0)).unwrap_or(0)
}

enum Task { Zones, Job(Row), File(i64) }

pub async fn sync_step(st: &St, force: bool) -> Value {
    let Ok(_guard) = st.sync_lock.try_lock() else {
        return json!({ "done": 0, "pending": pending_count(&st.conn()), "error": null, "busy": true });
    };
    let tasks = {
        let c = st.conn();
        let paused: i64 = db::get_meta(&c, "paused_until").and_then(|v| v.parse().ok()).unwrap_or(0);
        if paused > now_ms() {
            return json!({ "done": 0, "pending": pending_count(&c), "error": format!("Garmin yêu cầu chậm lại, thử lại sau {} giây.", (paused - now_ms() + 999) / 1000) });
        }
        if let Err(e) = plan(st, &c, force) { return json!({ "done": 0, "pending": pending_count(&c), "error": e.to_string() }); }
        let jobs = db::rows(&c, r#"SELECT * FROM sync_jobs WHERE status = 'pending' ORDER BY "end" DESC, attempts, dataset LIMIT ?"#, &[Sql::Integer(st.opt.budget)]).unwrap_or_default();
        let mut tasks: Vec<Task> = Vec::new();
        if db::get_meta(&c, "zones_due").as_deref() == Some("1") { tasks.push(Task::Zones); }
        let left = st.opt.budget - jobs.len() as i64;
        tasks.extend(jobs.into_iter().map(Task::Job));
        // Danh sách buổi trước, file từng buổi sau, mới nhất trước.
        if left > 0 {
            let files = db::rows(&c, &format!("SELECT id FROM activities WHERE {NEED_FILE} ORDER BY hr_tries, start_local DESC LIMIT ?"), &[Sql::Integer(left)]).unwrap_or_default();
            tasks.extend(files.iter().filter_map(|r| r["id"].as_i64()).map(Task::File));
        }
        tasks
    };

    let (mut done, mut error) = (0, None::<String>);
    for (i, task) in tasks.into_iter().enumerate() {
        if i > 0 && st.opt.delay_ms > 0 { tokio::time::sleep(Duration::from_millis(st.opt.delay_ms)).await; }
        let result = match &task {
            Task::Zones => garmin::json(st, "/biometric-service/heartRateZones/v2", &[]).await.map(|z| {
                let c = st.conn();
                let _ = db::set_meta(&c, "zones", &(if z.is_null() { json!([]) } else { z }).to_string());
                let _ = db::set_meta(&c, "zones_due", "0");
            }),
            Task::Job(job) => run_job(st, job).await.map(|_| done += 1),
            Task::File(id) => run_file(st, *id).await.map(|_| done += 1),
        };
        let Err(e) = result else { continue };
        error = Some(e.message.clone());
        let c = st.conn();
        // Lỗi token, mất mạng hoặc bị giới hạn: dừng cả lượt, không tính là lỗi của việc này.
        if e.status == 401 || e.status == 429 || e.status == 0 {
            if e.status == 429 { let _ = db::set_meta(&c, "paused_until", &(now_ms() + e.retry_after as i64 * 1000).to_string()); }
            break;
        }
        match task {
            Task::Zones => { let _ = db::set_meta(&c, "zones_due", "0"); }
            Task::File(id) => { let _ = c.execute("UPDATE activities SET hr_tries = hr_tries + 1 WHERE id = ?", [id]); }
            Task::Job(job) => {
                let _ = c.execute(&format!(r#"UPDATE sync_jobs SET attempts = attempts + 1, error = ?1, updated_at = ?2,
                    status = CASE WHEN attempts + 1 >= {MAX_ATTEMPTS} THEN 'failed' ELSE 'pending' END
                    WHERE dataset = ?3 AND start = ?4 AND "end" = ?5"#),
                    params![e.message, now_ms(), job["dataset"].as_str(), job["start"].as_str(), job["end"].as_str()]);
            }
        }
    }
    let c = st.conn();
    if done > 0 { let _ = db::set_meta(&c, "last_sync", &now_ms().to_string()); }
    let _ = db::set_meta(&c, "last_error", error.as_deref().unwrap_or(""));
    json!({ "done": done, "pending": pending_count(&c), "error": error })
}

pub fn status(c: &Connection) -> Value {
    let jobs = db::rows(c, &format!(r#"SELECT dataset, sum(status='done') done, sum(status='pending') pending, sum(status='failed') failed,
        max(CASE WHEN status <> 'done' THEN error END) error FROM sync_jobs GROUP BY dataset
        UNION ALL SELECT 'hr_files', sum(hr_hist IS NOT NULL), sum(hr_hist IS NULL AND hr_tries < {MAX_ATTEMPTS}),
          sum(hr_hist IS NULL AND hr_tries >= {MAX_ATTEMPTS}), NULL FROM activities WHERE hr > 0 AND src IS NULL HAVING count(*) > 0"#), &[]).unwrap_or_default();
    let token = db::meta_json(c, "token", json!({}));
    json!({
        "jobs": jobs,
        "lastSync": db::get_meta(c, "last_sync").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0),
        "lastError": db::get_meta(c, "last_error").filter(|e| !e.is_empty()),
        "tokenExp": token["exp"].as_i64().unwrap_or(0),
    })
}

/// Báo trên giao diện khi đồng bộ bị dừng lâu.
pub fn health(st: &St, c: &Connection) -> Value {
    let last: i64 = db::get_meta(c, "last_sync").and_then(|v| v.parse().ok()).unwrap_or(0);
    let why = db::get_meta(c, "last_error").filter(|e| !e.is_empty()).map(|e| format!(" Lỗi gần nhất: {e}")).unwrap_or_default();
    let stale = if st.opt.server { STALE_SERVER_MS } else { STALE_DESKTOP_MS };
    let problem = if !st.opt.server && st.api_key(c).is_empty() {
        // Người chỉ dùng file FIT thì không cần key.
        (!crate::import::any(c)).then(|| "Chưa nhập Personal API key của Garmin.".to_string())
    } else if last == 0 {
        Some(format!("Chưa đồng bộ được lần nào.{why}"))
    } else if now_ms() - last > stale && (st.opt.server || !why.is_empty()) {
        Some(format!("Đã {} giờ chưa đồng bộ được với Garmin.{why}", (now_ms() - last) / 3_600_000))
    } else {
        let failed: i64 = c.query_row("SELECT count(*) FROM sync_jobs WHERE status = 'failed'", [], |r| r.get(0)).unwrap_or(0);
        (failed > 0).then(|| format!("{failed} phần dữ liệu tải thất bại nhiều lần. Mở trang Dữ liệu và bấm Đồng bộ ngay để thử lại."))
    };
    json!({ "lastSync": last, "problem": problem })
}

/// Tự đồng bộ theo chu kỳ trong cài đặt, khi app đang mở. Chạy hết hàng đợi rồi nghỉ.
pub async fn auto_loop(st: St) {
    let mut last_run = 0i64;
    loop {
        let (every, has_key) = {
            let c = st.conn();
            (settings::read(&c)["autoSync"].as_i64().unwrap_or(60), !st.api_key(&c).is_empty())
        };
        if every > 0 && now_ms() - last_run >= every * 60_000 {
            last_run = now_ms();
            for _ in 0..if has_key { 200 } else { 0 } {
                let r = sync_step(&st, false).await;
                if r["busy"] == true || !r["error"].is_null() || r["pending"].as_i64() == Some(0) || r["done"].as_i64() == Some(0) { break; }
            }
            let _ = crate::wx::backfill(&st).await;
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_are_contiguous_without_overlap() {
        let w = windows("2026-01-01", "2026-03-10");
        assert_eq!(w[0].1, "2026-03-10");
        assert_eq!(w.last().unwrap().0, "2026-01-01");
        for i in 1..w.len() {
            assert_eq!(add_days(&w[i].1, 1), w[i - 1].0);
        }
    }
}
