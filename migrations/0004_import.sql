-- Nguồn của buổi tập: NULL là đồng bộ từ Garmin, 'fit' là người dùng tự nhập từ file FIT.
ALTER TABLE activities ADD COLUMN src TEXT;
