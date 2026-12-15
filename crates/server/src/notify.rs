//! Telegram: nhắc buổi chạy, bản tin sáng, hỏi cảm nhận sau buổi, cảnh báo đồng bộ hỏng, và nhận lệnh.
//! Câu chữ và phép tính nằm trong js/notify.js; ở đây đọc dữ liệu, gọi mạng và gửi tin.
//! Chỉ nghe đúng cuộc trò chuyện đã kết nối (TELEGRAM_CHAT_ID); tin từ người khác bị bỏ qua.
use crate::{js, Srv};
use chrono::{Datelike, Timelike, Weekday};
use runlab_core::{api, db, sync, garmin::now_ms};
use rusqlite::types::Value as Sql;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::OnceLock;
use std::time::Duration;

const REMIND_MS: i64 = 24 * 3_600_000;

pub fn enabled(s: &Srv) -> bool { !s.cfg.telegram_token.is_empty() && !s.cfg.telegram_chat.is_empty() }

/// Gọi một phương thức của Bot API. Không ghi URL vào nhật ký vì có chứa token của bot.
pub async fn tg(s: &Srv, method: &str, body: Value) -> Result<Value, String> {
    let wait = if method == "getUpdates" { body["timeout"].as_u64().unwrap_or(0) + 15 } else { 15 };
    let r = s.core.http.post(format!("{}/bot{}/{method}", s.cfg.telegram_api, s.cfg.telegram_token))
        .json(&body).timeout(Duration::from_secs(wait)).send().await
        .map_err(|e| format!("Telegram {method}: {}", if e.is_timeout() { "quá thời gian chờ".into() } else { e.without_url().to_string() }))?;
    let status = r.status();
    let j: Value = r.json().await.unwrap_or(Value::Null);
    if !status.is_success() {
        let why = j["description"].as_str().map(|d| format!(" ({d})")).unwrap_or_default();
        return Err(format!("Telegram {method}: HTTP {}{why}", status.as_u16()));
    }
    Ok(j["result"].clone())
}

pub async fn send(s: &Srv, text: &str, extra: Value) -> Result<Value, String> {
    let mut body = json!({ "chat_id": s.cfg.telegram_chat, "text": text });
    if let Value::Object(e) = extra { for (k, v) in e { body[k] = v; } }
    tg(s, "sendMessage", body).await
}

fn hour(s: &Srv) -> u32 { runlab_core::garmin::now().with_timezone(&s.cfg.timezone).hour() }
fn weekday(s: &Srv) -> Weekday { runlab_core::garmin::now().with_timezone(&s.cfg.timezone).weekday() }
fn today(s: &Srv) -> String { s.core.today(&s.core.conn()) }

pub fn prefs(c: &rusqlite::Connection) -> Value {
    let mut p = json!({ "brief": 6, "weightFloor": null, "place": null, "hrMax": null, "hrRest": null });
    if let Value::Object(saved) = db::meta_json(c, "prefs", json!({})) { for (k, v) in saved { p[k] = v; } }
    p
}

/// Số liệu thô cho js/notify.js, giống những gì trình duyệt nhận được.
fn raw(s: &Srv, day: &str) -> Result<Value, String> {
    let c = s.core.conn();
    let plan = db::meta_json(&c, "plan", Value::Null);
    let month = sync::add_days(day, -30);
    let since = plan["start"].as_str().filter(|p| *p < month.as_str()).unwrap_or(&month).to_string();
    let e = |e: rusqlite::Error| e.to_string();
    let acts = db::rows(&c, "SELECT id, day, type, duration, distance, hr, hr_hist FROM activities WHERE day >= ? ORDER BY start_local", &[Sql::Text(since)]).map_err(e)?;
    let daily = db::rows(&c, "SELECT day, rhr, sleep_s, steps, weight FROM daily ORDER BY day", &[]).map_err(e)?;
    Ok(json!({
        "plan": plan, "acts": acts, "daily": daily, "day": day,
        "zones": db::meta_json(&c, "zones", json!([])),
        "checkins": db::meta_json(&c, "checkins", json!({})),
        "prefs": prefs(&c),
    }))
}

/// Đọc hằng số một lần rồi giữ lại: tránh dựng QuickJS mỗi phút chỉ để lấy giờ nhắc và khung giờ.
fn consts() -> &'static Value {
    static CACHE: OnceLock<Value> = OnceLock::new();
    CACHE.get_or_init(|| js::call("consts", &[]).unwrap_or(Value::Null))
}

/// Nhắc buổi chạy của hôm nay: mỗi ngày một lần trong khung giờ, gửi hỏng thì lần gọi sau thử lại.
pub async fn remind_if_due(s: &Srv) -> Result<bool, String> {
    if !enabled(s) { return Ok(false); }
    let k = consts();
    let (plan, reminded) = { let c = s.core.conn(); (db::meta_json(&c, "plan", Value::Null), db::get_meta(&c, "reminded_day")) };
    if plan.is_null() { return Ok(false); }
    let at = if plan.get("remind").is_some() { plan["remind"].clone() } else { k["REMIND_AT"].clone() };
    let Some(at) = at.as_u64() else { return Ok(false) };
    let (h, day, win) = (hour(s) as u64, today(s), k["WINDOW"].as_u64().unwrap_or(3));
    if h < at || h >= at + win || reminded.as_deref() == Some(day.as_str()) { return Ok(false); }
    let text = js::call_async("reminder", vec![raw(s, &day)?]).await?;
    let Some(text) = text.as_str() else { return Ok(false) };
    send(s, text, Value::Null).await?;
    let _ = db::set_meta(&s.core.conn(), "reminded_day", &day);
    Ok(true)
}

/// Dự báo cho nơi ở đã chọn; lỗi thì bản tin ghi là không lấy được.
async fn weather(s: &Srv, place: &Value) -> Value {
    if !place.is_object() { return Value::Null; }
    let q = [
        ("latitude", place["lat"].to_string()), ("longitude", place["lon"].to_string()),
        ("hourly", "apparent_temperature,relative_humidity_2m,precipitation_probability".into()),
        ("timezone", s.cfg.timezone.name().to_string()), ("forecast_days", "1".into()),
    ];
    let r = s.core.http.get(format!("{}/v1/forecast", s.cfg.meteo_api)).query(&q).timeout(Duration::from_secs(10)).send().await;
    let hourly = match r { Ok(r) if r.status().is_success() => r.json::<Value>().await.ok().map(|j| j["hourly"].clone()), _ => None };
    match hourly.filter(|h| h.is_object()) {
        Some(h) => js::call_async("weatherLines", vec![place.clone(), h]).await.unwrap_or(json!("error")),
        None => json!("error"),
    }
}

/// Nội dung bản tin sáng, có báo cân nặng hay không, và nút bấm kèm theo (nếu nên nghỉ ngày có buổi chạy).
pub async fn brief_full(s: &Srv, day: &str) -> Result<(String, bool, Value), String> {
    let r = raw(s, day)?;
    let w = weather(s, &r["prefs"]["place"]).await;
    let noted = db::get_meta(&s.core.conn(), "weight_noted");
    let b = js::call_async("brief", vec![r, w, json!(noted)]).await?;
    Ok((b["text"].as_str().unwrap_or("").to_string(), b["weight"] == true, b["markup"].clone()))
}

pub async fn brief_text(s: &Srv, day: &str) -> Result<(String, bool), String> {
    let (text, weight, _) = brief_full(s, day).await?;
    Ok((text, weight))
}

/// Mỗi ngày một lần trong khung giờ đã chọn. Lấy số mới từ Garmin trước để có số liệu đêm qua.
pub async fn brief_if_due(s: &Srv) -> Result<bool, String> {
    if !enabled(s) { return Ok(false); }
    let (at, briefed) = { let c = s.core.conn(); (prefs(&c)["brief"].as_u64(), db::get_meta(&c, "briefed_day")) };
    let Some(at) = at else { return Ok(false) };
    let (h, day, win) = (hour(s) as u64, today(s), consts()["WINDOW"].as_u64().unwrap_or(3));
    if h < at || h >= at + win || briefed.as_deref() == Some(day.as_str()) { return Ok(false); }
    sync::sync_step(&s.core, false).await;
    let (text, weight, markup) = brief_full(s, &day).await?;
    let extra = if markup.is_object() { json!({ "reply_markup": markup }) } else { Value::Null };
    send(s, &text, extra).await?;
    let c = s.core.conn();
    let _ = db::set_meta(&c, "briefed_day", &day);
    if weight { let _ = db::set_meta(&c, "weight_noted", &day); }
    Ok(true)
}

/// Tổng kết tuần tối Chủ nhật (mặc định 20h, trong khung giờ WINDOW).
pub async fn weekly_if_due(s: &Srv) -> Result<bool, String> {
    if !enabled(s) || weekday(s) != Weekday::Sun { return Ok(false); }
    let k = consts();
    let at = k["WEEKLY_AT"].as_u64().unwrap_or(20);
    let win = k["WINDOW"].as_u64().unwrap_or(3);
    let (h, day) = (hour(s) as u64, today(s));
    let done = db::get_meta(&s.core.conn(), "weekly_day");
    if h < at || h >= at + win || done.as_deref() == Some(day.as_str()) { return Ok(false); }
    let text = js::call_async("weekly", vec![raw(s, &day)?]).await?;
    let Some(text) = text.as_str() else { return Ok(false) };
    send(s, text, Value::Null).await?;
    let _ = db::set_meta(&s.core.conn(), "weekly_day", &day);
    Ok(true)
}

/// Hỏi về buổi chạy mới nhất chưa được hỏi. Chỉ hỏi từ 7 đến 22 giờ, mỗi lần gọi tối đa một câu.
pub async fn ask_checkins(s: &Srv) -> Result<bool, String> {
    if !enabled(s) { return Ok(false); }
    let h = hour(s);
    if !(7..22).contains(&h) { return Ok(false); }
    let day = today(s);
    // Kiểm tra nhanh bằng SQL trước khi đọc toàn bộ lịch sử và gọi QuickJS mỗi phút.
    let asked = {
        let c = s.core.conn();
        let plan = db::meta_json(&c, "plan", Value::Null);
        let Some(start) = plan["start"].as_str() else { return Ok(false) };
        let since = sync::add_days(&day, -2);
        let from = if start > since.as_str() { start } else { since.as_str() };
        let checkins = db::meta_json(&c, "checkins", json!({}));
        let asked = db::meta_json(&c, "asked", json!([]));
        let seen: HashSet<&str> = asked.as_array().into_iter().flatten().filter_map(|v| v.as_str()).collect();
        let recent = db::rows(&c, "SELECT id FROM activities WHERE day >= ?1 AND duration >= 600 AND type LIKE '%run%'", &[Sql::Text(from.to_string())])
            .map_err(|e| e.to_string())?;
        let has_new = recent.iter().filter_map(|r| r["id"].as_i64().map(|id| id.to_string()))
            .any(|id| checkins.get(&id).is_none() && !seen.contains(id.as_str()));
        if !has_new { return Ok(false); }
        asked
    };
    let q = js::call_async("ask", vec![raw(s, &day)?, asked]).await?;
    let Some(text) = q["text"].as_str() else { return Ok(false) };
    send(s, text, json!({ "reply_markup": q["markup"] })).await?;
    // Các buổi cũ hơn chưa hỏi thì bỏ qua, để không gửi dồn nhiều câu.
    let _ = db::set_meta(&s.core.conn(), "asked", &q["asked"].to_string());
    Ok(true)
}

/// Báo khi đồng bộ bắt đầu hỏng, nhắc lại mỗi ngày, và báo khi đã ổn. Chỉ ghi nhận sau khi gửi thành công.
pub async fn alert_if_needed(s: &Srv) -> Result<bool, String> {
    if !enabled(s) { return Ok(false); }
    let (problem, alerted) = {
        let c = s.core.conn();
        (sync::health(&s.core, &c)["problem"].as_str().map(str::to_string),
         db::get_meta(&c, "alerted_at").and_then(|v| v.parse::<i64>().ok()).unwrap_or(0))
    };
    let now = now_ms();
    let due = match &problem { Some(_) => now - alerted >= REMIND_MS, None => alerted != 0 };
    if !due { return Ok(false); }
    let text = match &problem { Some(p) => format!("⚠️ Chán Chạy: {p}"), None => "✅ Chán Chạy: đồng bộ đã hoạt động trở lại.".into() };
    send(s, &text, Value::Null).await?;
    let _ = db::set_meta(&s.core.conn(), "alerted_at", &if problem.is_some() { now.to_string() } else { "0".into() });
    Ok(true)
}

fn is_id(x: &str) -> bool { !x.is_empty() && x.len() <= 18 && x.bytes().all(|b| b.is_ascii_digit()) }

pub async fn handle(s: &Srv, u: &Value) -> Result<(), String> {
    let chat_ok = |chat: &Value| chat.as_i64().map(|c| c.to_string()).or_else(|| chat.as_str().map(str::to_string)).as_deref() == Some(s.cfg.telegram_chat.as_str());
    if let Some(q) = u.get("callback_query").filter(|q| q.is_object()) {
        let chat = &q["message"]["chat"]["id"];
        if !chat_ok(chat) { return Ok(()); }
        let data = q["data"].as_str().unwrap_or("");
        if data == "plan:pause" {
            let day = today(s);
            let r = api::pause_plan(&s.core.conn(), &day).map_err(|e| e.to_string())?;
            let reply = js::call_async("commandReply", vec![json!("/tamdung"), json!(r)]).await?.as_str().unwrap_or("").to_string();
            let orig = q["message"]["text"].as_str().unwrap_or("");
            let _ = tg(s, "editMessageText", json!({ "chat_id": chat, "message_id": q["message"]["message_id"], "text": format!("{orig}\n\n{reply}") })).await;
            let _ = tg(s, "answerCallbackQuery", json!({ "callback_query_id": q["id"] })).await;
            return Ok(());
        }
        let mut parts = data.split(':');
        let (kind, id, v) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""), parts.next().and_then(|x| x.parse::<i64>().ok()));
        let base = q["message"]["text"].as_str().unwrap_or("").split("\n\n").next().unwrap_or("").to_string();
        let valid_v = if let Some(v) = v.filter(|_| is_id(id) && (kind == "r" || kind == "p")) {
            let list = &consts()[if kind == "r" { "RPE" } else { "PAIN" }];
            list.as_array().is_some_and(|a| a.iter().any(|x| x[0].as_i64() == Some(v))).then_some(v)
        } else { None };
        if let Some(v) = valid_v {
            let saved = {
                let c = s.core.conn();
                if kind == "r" { api::save_checkin(&c, id, Some(v), None, None, None) } else { api::save_checkin(&c, id, None, Some(v), None, None) }.map_err(|e| e.to_string())?
            };
            let next = if kind == "r" { js::call_async("afterRpe", vec![json!(base), json!(id), json!(v)]).await? }
                else { js::call_async("afterPain", vec![json!(base), saved["rpe"].clone(), json!(v)]).await? };
            let mut body = json!({ "chat_id": chat, "message_id": q["message"]["message_id"], "text": next["text"] });
            if next["markup"].is_object() { body["reply_markup"] = next["markup"].clone(); }
            tg(s, "editMessageText", body).await?;
        }
        let _ = tg(s, "answerCallbackQuery", json!({ "callback_query_id": q["id"] })).await;
        return Ok(());
    }
    let m = &u["message"];
    let Some(text) = m["text"].as_str() else { return Ok(()) };
    if !chat_ok(&m["chat"]["id"]) { return Ok(()); }
    let cmd = text.trim().split(|c: char| c.is_whitespace() || c == '@').next().unwrap_or("").to_lowercase();
    let day = today(s);
    let reply = match cmd.as_str() {
        "/tamdung" | "/tieptuc" => {
            let r = {
                let c = s.core.conn();
                if cmd == "/tamdung" { api::pause_plan(&c, &day) } else { api::resume_plan(&c, &day) }.map_err(|e| e.to_string())?
            };
            js::call_async("commandReply", vec![json!(cmd), json!(r)]).await?.as_str().unwrap_or("").to_string()
        }
        "/bantin" => brief_text(s, &day).await?.0,
        "/tuan" => js::call_async("weekly", vec![raw(s, &day)?]).await?.as_str().unwrap_or("").to_string(),
        _ => js::call_async("commandReply", vec![json!(cmd), Value::Null]).await?.as_str().unwrap_or("").to_string(),
    };
    send(s, &reply, Value::Null).await?;
    Ok(())
}

/// Lấy tin mới bằng long polling (không cần mở cổng webhook) và xử lý từng tin.
pub async fn poll(s: &Srv, timeout: u64) -> Result<usize, String> {
    let offset: i64 = db::get_meta(&s.core.conn(), "tg_offset").and_then(|v| v.parse().ok()).unwrap_or(0);
    let ups = tg(s, "getUpdates", json!({ "offset": offset, "timeout": timeout, "allowed_updates": ["message", "callback_query"] })).await?;
    let list = ups.as_array().cloned().unwrap_or_default();
    for u in &list {
        if let Err(e) = handle(s, u).await { eprintln!("telegram: {e}"); }
        let next = u["update_id"].as_i64().unwrap_or(offset) + 1;
        let _ = db::set_meta(&s.core.conn(), "tg_offset", &next.to_string());
    }
    Ok(list.len())
}
