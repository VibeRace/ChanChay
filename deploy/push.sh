#!/usr/bin/env bash
# Build máy chủ Rust (crates/server) cho Linux x86_64 rồi đưa lên VPS đã có sẵn Caddy. Chạy lại để cập nhật.
# Cần trên máy build: rustup (target x86_64-unknown-linux-gnu), zig và cargo-zigbuild.
#   deploy/push.sh root@may-chu              triển khai (chạy kiểm thử trước)
#   deploy/push.sh root@may-chu --rollback   quay về bản liền trước
#
# Mỗi lần triển khai là một thư mục riêng trong /opt/running-lab/releases, `current` trỏ tới bản đang chạy.
# Bản mới không trả lời /api/healthz thì tự quay về bản cũ. Cơ sở dữ liệu không quay lui theo,
# nên migration mới chỉ được THÊM bảng/cột để bản cũ vẫn chạy được.
set -euo pipefail
host=${1:?Dùng: deploy/push.sh user@host [--rollback]}
cd "$(dirname "$0")/.."

# Phần chạy trên máy chủ, dùng chung cho triển khai và quay lui.
remote_lib='
set -euo pipefail
root=/opt/running-lab
healthy() { for _ in $(seq 20); do curl -fsS -m 3 -o /dev/null http://127.0.0.1:3240/api/healthz 2>/dev/null && return 0; sleep 1; done; return 1; }
# Mỗi bản mang theo tệp systemd của nó, nên quay về bản cũ (kể cả bản Node trước đây) cũng đổi lại đúng lệnh chạy.
activate() {
  ln -sfn "$1" "$root/.next" && mv -Tf "$root/.next" "$root/current"
  if [ -f "$root/current/deploy/running-lab.service" ]; then install -m 644 "$root/current/deploy/running-lab.service" /etc/systemd/system/running-lab.service; systemctl daemon-reload; fi
  systemctl enable -q running-lab
  systemctl restart running-lab
}
'

if [ "${2:-}" = --rollback ]; then
  ssh "$host" "$remote_lib"'
    now=$(basename "$(readlink "$root/current")")
    prev=$(ls "$root/releases" | sort | awk -v n="$now" "\$0 < n" | tail -1)
    [ -n "$prev" ] || { echo "Không có bản cũ hơn $now"; exit 1; }
    activate "releases/$prev"; healthy && echo "Đã quay về $prev (từ $now)" || { echo "Bản $prev cũng không chạy được"; exit 1; }'
  exit
fi

[ "${SKIP_TESTS:-}" = 1 ] || npm test >/dev/null 2>&1 || { echo "Kiểm thử không đạt, dừng triển khai. Chạy npm test để xem."; exit 1; }
cargo=$(rustup which cargo) && export PATH="$(dirname "$cargo"):$HOME/.cargo/bin:$PATH"
target=x86_64-unknown-linux-gnu
# glibc 2.31 trở lên: chạy được trên Ubuntu 20.04+ và Debian 11+.
cargo zigbuild -q --release -p runlab-server --target "$target.2.31" || { echo "Build không được."; exit 1; }
stage=$(mktemp -d); trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/deploy"
install -m 755 "target/$target/release/runlab-server" "$stage/running-lab"
install -m 644 deploy/running-lab.service "$stage/deploy/running-lab.service"
rev=$(git rev-parse --short HEAD 2>/dev/null || echo nogit)
[ -z "$(git status --porcelain 2>/dev/null)" ] || rev="$rev-sua"
release="$(date -u +%Y%m%d-%H%M%S)-$rev"

COPYFILE_DISABLE=1 tar --no-xattrs -czf - -C "$stage" running-lab deploy | ssh "$host" "$remote_lib release=$release"'
  id running-lab >/dev/null 2>&1 || useradd --system --home-dir /var/lib/running-lab --shell /usr/sbin/nologin running-lab
  new="$root/releases/$release"
  # Chưa được kích hoạt mà đã lỗi thì dọn bản dở dang; bản đang chạy không bị đụng tới.
  trap "rm -rf \"$new\"" ERR
  mkdir -p "$new"
  tar --no-same-owner --no-same-permissions -xzf - -C "$new"
  chmod -R u=rwX,go=rX "$new"
  cd "$new"

  if [ ! -e /etc/running-lab.env ]; then
    (umask 077; cat > /etc/running-lab.env) <<ENV
APP_PASSWORD=$(openssl rand -hex 10)
SESSION_SECRET=$(openssl rand -hex 32)
RELAY_SECRET=$(openssl rand -hex 32)
TIMEZONE=Asia/Ho_Chi_Minh
HOST=127.0.0.1
PORT=3240
DB_PATH=/var/lib/running-lab/running.db
TRUST_PROXY=1
COOKIE_SECURE=1
ENV
    echo "Đã tạo /etc/running-lab.env"
  fi
  trap - ERR

  prev=$(readlink "$root/current" || true)
  activate "releases/$release"
  if healthy; then
    echo "Đang chạy: $release"
    ls -d "$root"/releases/* | sort | head -n -5 | xargs -r rm -rf
  else
    echo "Bản $release không chạy được. Nhật ký:"
    journalctl -u running-lab -n 15 --no-pager -o cat
    if [ -n "$prev" ]; then activate "$prev"; healthy && echo "Đã quay về $prev" || echo "Bản cũ $prev cũng không chạy được"; fi
    rm -rf "$new"
    exit 1
  fi'
