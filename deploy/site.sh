#!/bin/sh
# Gom trang tải và trang tạo giấy xin nghỉ (site/) vào một thư mục để xuất bản.
# Dùng chung cho GitHub Pages, bản xem trước và kiểm thử:  sh deploy/site.sh <thư mục đích>
set -eu
out=${1:?Dùng: deploy/site.sh <thư mục đích>}
mkdir -p "$out"; out=$(cd "$out" && pwd)
cd "$(dirname "$0")/.."
mkdir -p "$out/docs" "$out/js"
cp -r site/. "$out/"
cp docs/*.png "$out/docs/"
cp public/icon.svg "$out/icon.svg"
# Các mô-đun của app mà trang site/nghi dùng lại (ready.js cần analytics.js và plan.js).
for f in share ready analytics plan; do cp "public/js/$f.js" "$out/js/$f.js"; done
