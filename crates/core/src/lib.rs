//! Lõi dùng chung của Chán Chạy, cho cả app desktop và máy chủ trên VPS.
pub mod api;
pub mod db;
pub mod fit;
pub mod garmin;
pub mod import;
pub mod mappers;
pub mod settings;
pub mod sync;
pub mod update;
pub mod wx;

use chrono_tz::Tz;
use rusqlite::Connection;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// Giao diện dùng chung với bản web, nhúng vào chương trình lúc build.
pub static PUBLIC: include_dir::Dir = include_dir::include_dir!("$CARGO_MANIFEST_DIR/../../public");

/// Khác biệt giữa app desktop và máy chủ.
pub struct Options {
    /// Máy chủ: key lấy từ biến môi trường. Desktop: None, key do người dùng nhập, lưu trong bảng meta.
    pub api_key: Option<String>,
    /// Máy chủ: múi giờ cố định. Desktop: None, theo cài đặt.
    pub timezone: Option<Tz>,
    /// Lần đồng bộ đầu lấy lịch sử từ ngày này (máy chủ: BACKFILL_FROM). Desktop dùng cài đặt.
    pub history_from: Option<String>,
    /// Số việc mỗi lượt đồng bộ và khoảng nghỉ giữa hai lần gọi Garmin.
    pub budget: i64,
    pub delay_ms: u64,
    pub server: bool,
    /// Địa chỉ Open-Meteo (dùng mặc định nếu None; kiểm thử trỏ tới máy chủ giả lập).
    pub meteo_api: Option<String>,
    pub geocode_api: Option<String>,
    pub archive_api: Option<String>,
}

pub struct Core {
    pub db: Mutex<Connection>,
    /// Thư mục dữ liệu: cơ sở dữ liệu, file FIT đã tải, bản sao lưu.
    pub dir: PathBuf,
    pub http: reqwest::Client,
    /// Địa chỉ Garmin; GARMIN_BASE_URL trỏ tới máy chủ giả lập khi thử.
    pub base: String,
    pub meteo_api: String,
    pub geocode_api: String,
    pub archive_api: String,
    pub sync_lock: tokio::sync::Mutex<()>,
    /// Xin token lần lượt: hai yêu cầu cùng lúc sẽ làm yêu cầu sau tưởng lần trước vừa thất bại.
    pub token_lock: tokio::sync::Mutex<()>,
    pub opt: Options,
}
pub type St = Arc<Core>;

impl Core {
    pub fn new(conn: Connection, dir: PathBuf, base: Option<String>, opt: Options) -> reqwest::Result<St> {
        let pick = |v: Option<&str>, d: &str| v.filter(|s| !s.trim().is_empty()).unwrap_or(d).trim_end_matches('/').to_string();
        let base = pick(base.as_deref(), garmin::GARMIN_URL);
        let meteo_api = pick(opt.meteo_api.as_deref(), wx::METEO_URL);
        let geocode_api = pick(opt.geocode_api.as_deref(), wx::GEOCODE_URL);
        let archive_api = pick(opt.archive_api.as_deref(), wx::ARCHIVE_URL);
        let http = reqwest::Client::builder().user_agent(concat!("chanchay/", env!("CARGO_PKG_VERSION"))).build()?;
        Ok(Arc::new(Core { db: Mutex::new(conn), dir, http, base, meteo_api, geocode_api, archive_api, sync_lock: Default::default(), token_lock: Default::default(), opt }))
    }
    pub fn demo(&self) -> bool { self.base != garmin::GARMIN_URL }
    /// Khóa kết nối SQLite; nếu có luồng nào từng panic khi giữ khóa vẫn khôi phục thay vì làm hỏng cả tiến trình.
    pub fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn tz(&self, c: &Connection) -> Tz { self.opt.timezone.unwrap_or_else(|| settings::tz(c)) }
    pub fn today(&self, c: &Connection) -> String { garmin::now().with_timezone(&self.tz(c)).format("%Y-%m-%d").to_string() }
    /// Key Garmin đang dùng; rỗng nếu chưa có.
    pub fn api_key(&self, c: &Connection) -> String {
        self.opt.api_key.clone().unwrap_or_else(|| db::get_meta(c, "api_key").unwrap_or_default())
    }
}
pub use include_dir;
