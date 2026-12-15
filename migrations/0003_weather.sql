-- Thời tiết lúc chạy (giữa buổi), lấy từ Open-Meteo theo nơi ở đã đặt. Chỉ thêm cột: bản cũ vẫn chạy được.
ALTER TABLE activities ADD COLUMN wx_temp REAL;
ALTER TABLE activities ADD COLUMN wx_dew REAL;
