#!/usr/bin/env bash
# Kết nối bot Telegram với app trên VPS:  scripts/telegram-setup.sh root@may-chu
# Token được nhập ẩn, đi thẳng qua SSH vào /etc/running-lab.env, không nằm trong lịch sử lệnh hay danh sách tiến trình.
set -euo pipefail
host=${1:?Dùng: scripts/telegram-setup.sh user@host}
cd "$(dirname "$0")/.."
read -rsp 'Dán token của bot rồi nhấn Enter (chữ sẽ không hiện ra): ' token; echo
chat=$(printf '%s' "$token" | node scripts/telegram-link.mjs)
printf 'TELEGRAM_BOT_TOKEN=%s\nTELEGRAM_CHAT_ID=%s\n' "$token" "$chat" | ssh "$host" '
  set -euo pipefail
  umask 077; f=/etc/running-lab.env
  { grep -v "^TELEGRAM_" "$f"; cat; } > "$f.new"
  mv "$f.new" "$f"
  systemctl restart running-lab
  # Gửi tin thử từ chính máy chủ. Token đi qua stdin của curl (printf là lệnh có sẵn của shell), không lộ trong danh sách tiến trình.
  set -a; . "$f"; set +a
  printf "url = \"https://api.telegram.org/bot%s/sendMessage\"\n" "$TELEGRAM_BOT_TOKEN" | curl -fsS -o /dev/null -K - \
    --data-urlencode "chat_id=$TELEGRAM_CHAT_ID" --data-urlencode "text=✅ Chán Chạy đã kết nối. Bot sẽ nhắc buổi chạy, gửi bản tin sáng và báo khi đồng bộ Garmin bị dừng." \
    && echo "Đã gửi tin nhắn thử."'
echo 'Xong. Nếu chưa bắt đầu giáo án, mở trang Giáo án và bấm Bắt đầu giáo án.'
