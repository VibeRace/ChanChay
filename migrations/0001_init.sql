CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);

CREATE TABLE activities (
  id INTEGER PRIMARY KEY, day TEXT NOT NULL, start_local TEXT NOT NULL,
  name TEXT, type TEXT, event TEXT, location TEXT,
  distance REAL, duration REAL, moving REAL, elapsed REAL, elev_gain REAL, elev_loss REAL,
  speed REAL, gap_speed REAL, hr REAL, hr_max REAL, kcal REAL,
  cadence REAL, stride REAL, gct REAL, vosc REAL, vratio REAL, power REAL, norm_power REAL,
  te_aer REAL, te_ana REAL, te_label TEXT, load REAL, vo2max REAL,
  temp_min REAL, temp_max REAL, bb_diff REAL, resp REAL, is_pr INTEGER,
  z1 REAL, z2 REAL, z3 REAL, z4 REAL, z5 REAL,
  b400 REAL, b1000 REAL, b1609 REAL, b5000 REAL, b10000 REAL, b21098 REAL, b42195 REAL
);
CREATE INDEX activities_day ON activities(day);

CREATE TABLE daily (
  day TEXT PRIMARY KEY,
  steps INTEGER, rhr INTEGER, hr_max INTEGER, stress INTEGER,
  bb_min INTEGER, bb_max INTEGER, bb_charged INTEGER, bb_drained INTEGER,
  min_moderate INTEGER, min_vigorous INTEGER, kcal_active INTEGER, kcal_total INTEGER,
  sleep_s INTEGER, deep_s INTEGER, light_s INTEGER, rem_s INTEGER, awake_s INTEGER,
  sleep_score INTEGER, sleep_stress REAL, sleep_resp REAL, spo2 REAL,
  hrv INTEGER, hrv_week INTEGER, hrv_low INTEGER, hrv_high INTEGER, hrv_status TEXT,
  vo2max REAL, weight REAL, body_fat REAL
);

-- Mỗi dòng là một khoảng ngày cần tải của một loại dữ liệu.
CREATE TABLE sync_jobs (
  dataset TEXT NOT NULL, start TEXT NOT NULL, "end" TEXT NOT NULL,
  page INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0, error TEXT, updated_at INTEGER,
  PRIMARY KEY (dataset, start, "end")
);
CREATE INDEX sync_jobs_status ON sync_jobs(status, "end");

CREATE TABLE login_attempts (ip TEXT PRIMARY KEY, n INTEGER NOT NULL, reset_at INTEGER NOT NULL);
