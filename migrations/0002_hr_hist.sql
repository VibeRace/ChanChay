-- Số giây ở từng mức nhịp tim của mỗi buổi, đọc từ file FIT: "nhịp thấp nhất,giây,giây,…".
-- NULL: chưa tải; chuỗi rỗng: file không có nhịp tim. Nhờ vậy đổi vùng không phải tải lại file.
ALTER TABLE activities ADD COLUMN hr_hist TEXT;
ALTER TABLE activities ADD COLUMN hr_tries INTEGER NOT NULL DEFAULT 0;
