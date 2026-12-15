//! Chuyển phản hồi Garmin thành dòng trong bảng. Trường thiếu thành null, không suy đoán.
use crate::db::Row;
use serde_json::Value;

pub const ACTIVITY_COLS: [&str; 46] = ["day", "start_local", "name", "type", "event", "location", "distance", "duration", "moving", "elapsed",
    "elev_gain", "elev_loss", "speed", "gap_speed", "hr", "hr_max", "kcal", "cadence", "stride", "gct", "vosc", "vratio", "power", "norm_power",
    "te_aer", "te_ana", "te_label", "load", "vo2max", "temp_min", "temp_max", "bb_diff", "resp", "is_pr",
    "z1", "z2", "z3", "z4", "z5", "b400", "b1000", "b1609", "b5000", "b10000", "b21098", "b42195"];
pub const SUMMARY_COLS: [&str; 12] = ["steps", "rhr", "hr_max", "stress", "bb_min", "bb_max", "bb_charged", "bb_drained", "min_moderate", "min_vigorous", "kcal_active", "kcal_total"];
pub const SLEEP_COLS: [&str; 9] = ["sleep_s", "deep_s", "light_s", "rem_s", "awake_s", "sleep_score", "sleep_stress", "sleep_resp", "spo2"];
pub const HRV_COLS: [&str; 5] = ["hrv", "hrv_week", "hrv_low", "hrv_high", "hrv_status"];
pub const VO2_COLS: [&str; 1] = ["vo2max"];
pub const WEIGHT_COLS: [&str; 2] = ["weight", "body_fat"];

fn day(v: &Value) -> String {
    v.as_str().map(|s| s.chars().take(10).collect()).unwrap_or_default()
}
fn is_day(s: &str) -> bool {
    s.len() == 10 && chrono::NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
}
fn list(v: &Value) -> &[Value] {
    v.as_array().map(|a| a.as_slice()).unwrap_or(&[])
}
/// Đường dẫn lồng nhau, ví dụ `at(d, &["heartRate", "restingValue"])`.
fn at(v: &Value, path: &[&str]) -> Value {
    path.iter().fold(v, |cur, k| cur.get(*k).unwrap_or(&Value::Null)).clone()
}
fn row(pairs: Vec<(&str, Value)>) -> Row {
    pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

pub fn activities(data: &Value) -> Vec<Row> {
    list(data).iter().filter(|a| !a["activityId"].is_null() && a["startTimeLocal"].is_string()).map(|a| {
        let mut r = row(vec![
            ("id", a["activityId"].clone()), ("day", Value::from(day(&a["startTimeLocal"]))), ("start_local", a["startTimeLocal"].clone()),
            ("name", a["activityName"].clone()), ("type", at(a, &["activityType", "typeKey"])), ("event", at(a, &["eventType", "typeKey"])),
            ("location", a["locationName"].clone()), ("distance", a["distance"].clone()), ("duration", a["duration"].clone()),
            ("moving", a["movingDuration"].clone()), ("elapsed", a["elapsedDuration"].clone()), ("elev_gain", a["elevationGain"].clone()),
            ("elev_loss", a["elevationLoss"].clone()), ("speed", a["averageSpeed"].clone()), ("gap_speed", a["avgGradeAdjustedSpeed"].clone()),
            ("hr", a["averageHR"].clone()), ("hr_max", a["maxHR"].clone()), ("kcal", a["calories"].clone()),
            ("cadence", a["averageRunningCadenceInStepsPerMinute"].clone()), ("stride", a["avgStrideLength"].clone()),
            ("gct", a["avgGroundContactTime"].clone()), ("vosc", a["avgVerticalOscillation"].clone()), ("vratio", a["avgVerticalRatio"].clone()),
            ("power", a["avgPower"].clone()), ("norm_power", a["normPower"].clone()), ("te_aer", a["aerobicTrainingEffect"].clone()),
            ("te_ana", a["anaerobicTrainingEffect"].clone()), ("te_label", a["trainingEffectLabel"].clone()), ("load", a["activityTrainingLoad"].clone()),
            ("vo2max", a["vO2MaxValue"].clone()), ("temp_min", a["minTemperature"].clone()), ("temp_max", a["maxTemperature"].clone()),
            ("bb_diff", a["differenceBodyBattery"].clone()), ("resp", a["avgRespirationRate"].clone()),
            ("is_pr", Value::from(a.get("isPR").or(a.get("pr")).and_then(|v| v.as_bool()).unwrap_or(false) as i64)),
        ]);
        for z in 1..=5 { r.insert(format!("z{z}"), a[format!("hrTimeInZone_{z}").as_str()].clone()); }
        for d in [400, 1000, 1609, 5000, 10000, 21098, 42195] { r.insert(format!("b{d}"), a[format!("fastestSplit_{d}").as_str()].clone()); }
        r
    }).collect()
}

pub fn summaries(data: &Value) -> Vec<Row> {
    list(&data["data"]).iter().map(|d| {
        // Garmin dùng số âm khi không đủ dữ liệu stress.
        let stress = at(d, &["stress", "avgLevel"]);
        row(vec![
            ("day", Value::from(day(&d["calendarDate"]))), ("steps", at(d, &["movement", "steps", "value"])),
            ("rhr", at(d, &["heartRate", "restingValue"])), ("hr_max", at(d, &["heartRate", "maxValue"])),
            ("stress", if stress.as_f64().is_some_and(|x| x >= 0.0) { stress } else { Value::Null }),
            ("bb_min", at(d, &["bodyBattery", "minValue"])), ("bb_max", at(d, &["bodyBattery", "maxValue"])),
            ("bb_charged", at(d, &["bodyBattery", "chargedValue"])), ("bb_drained", at(d, &["bodyBattery", "drainedValue"])),
            ("min_moderate", at(d, &["intensityMinutes", "moderate"])), ("min_vigorous", at(d, &["intensityMinutes", "vigorous"])),
            ("kcal_active", at(d, &["calories", "burnedActive"])), ("kcal_total", at(d, &["calories", "burnedTotal"])),
        ])
    }).filter(|r| is_day(r["day"].as_str().unwrap_or(""))).collect()
}

pub fn sleep(data: &Value) -> Vec<Row> {
    list(data).iter().filter(|s| s["sleepTimeSeconds"].as_f64().is_some_and(|x| x > 0.0)).map(|s| row(vec![
        ("day", Value::from(day(&s["calendarDate"]))), ("sleep_s", s["sleepTimeSeconds"].clone()), ("deep_s", s["deepSleepSeconds"].clone()),
        ("light_s", s["lightSleepSeconds"].clone()), ("rem_s", s["remSleepSeconds"].clone()), ("awake_s", s["awakeSleepSeconds"].clone()),
        ("sleep_score", at(s, &["sleepScores", "overall", "value"])), ("sleep_stress", s["avgSleepStress"].clone()),
        ("sleep_resp", s["averageRespirationValue"].clone()), ("spo2", s["averageSpO2Value"].clone()),
    ])).filter(|r| is_day(r["day"].as_str().unwrap_or(""))).collect()
}

pub fn hrv(data: &Value) -> Vec<Row> {
    list(&data["hrvSummaries"]).iter().map(|h| row(vec![
        ("day", Value::from(day(&h["calendarDate"]))), ("hrv", h["lastNightAvg"].clone()), ("hrv_week", h["weeklyAvg"].clone()),
        ("hrv_low", at(h, &["baseline", "balancedLow"])), ("hrv_high", at(h, &["baseline", "balancedUpper"])), ("hrv_status", h["status"].clone()),
    ])).filter(|r| is_day(r["day"].as_str().unwrap_or(""))).collect()
}

pub fn vo2(data: &Value) -> Vec<Row> {
    list(data).iter().filter(|m| m["generic"].is_object()).map(|m| {
        let g = &m["generic"];
        let v = if g["vo2MaxPreciseValue"].is_null() { g["vo2MaxValue"].clone() } else { g["vo2MaxPreciseValue"].clone() };
        row(vec![("day", Value::from(day(&g["calendarDate"]))), ("vo2max", v)])
    }).filter(|r| is_day(r["day"].as_str().unwrap_or(""))).collect()
}

pub fn weight(data: &Value) -> Vec<Row> {
    list(&data["dailyWeightSummaries"]).iter().filter(|w| at(w, &["latestWeight", "weight"]).as_f64().is_some_and(|x| x > 0.0)).map(|w| {
        // Đặc tả ghi kilogram; một số nguồn Garmin trả về gram nên chuẩn hóa cho chắc.
        let kg = at(w, &["latestWeight", "weight"]).as_f64().unwrap_or(0.0);
        row(vec![
            ("day", Value::from(day(&w["summaryDate"]))),
            ("weight", Value::from(if kg > 1000.0 { kg / 1000.0 } else { kg })),
            ("body_fat", at(w, &["latestWeight", "bodyFat"])),
        ])
    }).filter(|r| is_day(r["day"].as_str().unwrap_or(""))).collect()
}
