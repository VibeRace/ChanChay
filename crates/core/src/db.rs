//! SQLite trên máy người dùng. Dùng chung lược đồ (thư mục migrations) với bản web.
use rusqlite::types::{Value as Sql, ValueRef};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{Map, Number, Value};
use std::path::Path;

const MIGRATIONS: [&str; 4] = [
    include_str!("../../../migrations/0001_init.sql"),
    include_str!("../../../migrations/0002_hr_hist.sql"),
    include_str!("../../../migrations/0003_weather.sql"),
    include_str!("../../../migrations/0004_import.sql"),
];

pub type Row = Map<String, Value>;

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let c = Connection::open(path)?;
    c.pragma_update(None, "journal_mode", "WAL")?;
    c.busy_timeout(std::time::Duration::from_secs(5))?;
    let v: i64 = c.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    for (i, m) in MIGRATIONS.iter().enumerate().skip(v.max(0) as usize) {
        let tx = c.unchecked_transaction()?;
        tx.execute_batch(m)?;
        tx.pragma_update(None, "user_version", (i + 1) as i64)?;
        tx.commit()?;
    }
    Ok(c)
}

pub fn get_meta(c: &Connection, k: &str) -> Option<String> {
    c.query_row("SELECT v FROM meta WHERE k = ?", [k], |r| r.get(0)).optional().ok().flatten()
}
pub fn set_meta(c: &Connection, k: &str, v: &str) -> rusqlite::Result<()> {
    c.execute("INSERT INTO meta(k, v) VALUES(?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v", params![k, v])?;
    Ok(())
}
pub fn del_meta(c: &Connection, k: &str) -> rusqlite::Result<()> {
    c.execute("DELETE FROM meta WHERE k = ?", [k])?;
    Ok(())
}
/// Giá trị JSON lưu trong bảng meta; không có hoặc hỏng thì trả về `d`.
pub fn meta_json(c: &Connection, k: &str, d: Value) -> Value {
    get_meta(c, k).and_then(|s| serde_json::from_str::<Value>(&s).ok()).filter(|v| !v.is_null()).unwrap_or(d)
}

pub fn to_sql(v: &Value) -> Sql {
    match v {
        Value::Null => Sql::Null,
        Value::Bool(b) => Sql::Integer(*b as i64),
        Value::Number(n) => n.as_i64().map(Sql::Integer).unwrap_or_else(|| Sql::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => Sql::Text(s.clone()),
        other => Sql::Text(other.to_string()),
    }
}

fn from_sql(v: ValueRef) -> Value {
    match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::from(i),
        ValueRef::Real(f) => Number::from_f64(f).map(Value::Number).unwrap_or(Value::Null),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(_) => Value::Null,
    }
}

/// Ghi nhiều dòng; cột thiếu thành NULL. Gọi trong transaction để nhanh.
pub fn upsert(c: &Connection, table: &str, key: &str, cols: &[&str], rows: &[Row]) -> rusqlite::Result<()> {
    let all: Vec<&str> = std::iter::once(key).chain(cols.iter().copied()).collect();
    let sql = format!(
        "INSERT INTO {table}({}) VALUES({}) ON CONFLICT({key}) DO UPDATE SET {}",
        all.join(", "),
        all.iter().map(|_| "?").collect::<Vec<_>>().join(", "),
        cols.iter().map(|c| format!("{c} = excluded.{c}")).collect::<Vec<_>>().join(", ")
    );
    let mut st = c.prepare_cached(&sql)?;
    for r in rows {
        st.execute(rusqlite::params_from_iter(all.iter().map(|k| to_sql(r.get(*k).unwrap_or(&Value::Null)))))?;
    }
    Ok(())
}

/// Kết quả truy vấn dạng cột + mảng, như /api/data của bản web: bỏ cột không có giá trị nào và cột nội bộ,
/// số lẻ giữ 5 chữ số có nghĩa.
pub fn packed(c: &Connection, sql: &str) -> rusqlite::Result<Value> {
    let mut st = c.prepare(sql)?;
    let names: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows: Vec<Vec<Value>> = Vec::new();
    let mut q = st.query([])?;
    while let Some(r) = q.next()? {
        rows.push((0..names.len()).map(|i| r.get_ref(i).map(from_sql).unwrap_or(Value::Null)).collect());
    }
    let keep: Vec<usize> = (0..names.len())
        .filter(|&i| names[i] != "hr_tries" && rows.iter().any(|r| !r[i].is_null()))
        .collect();
    let short = |v: &Value| match v.as_f64() {
        Some(f) if !v.is_i64() && !v.is_u64() => {
            let s: f64 = format!("{f:.4e}").parse().unwrap_or(f);
            Number::from_f64(s).map(Value::Number).unwrap_or(Value::Null)
        }
        _ => v.clone(),
    };
    Ok(serde_json::json!({
        "cols": keep.iter().map(|&i| names[i].clone()).collect::<Vec<_>>(),
        "rows": rows.iter().map(|r| keep.iter().map(|&i| short(&r[i])).collect::<Vec<_>>()).collect::<Vec<_>>(),
    }))
}

/// Mọi dòng của một truy vấn, dạng đối tượng JSON.
pub fn rows(c: &Connection, sql: &str, p: &[Sql]) -> rusqlite::Result<Vec<Row>> {
    let mut st = c.prepare(sql)?;
    let names: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
    let mut q = st.query(rusqlite::params_from_iter(p.iter()))?;
    let mut out = Vec::new();
    while let Some(r) = q.next()? {
        out.push(names.iter().enumerate().map(|(i, n)| (n.clone(), r.get_ref(i).map(from_sql).unwrap_or(Value::Null))).collect());
    }
    Ok(out)
}
