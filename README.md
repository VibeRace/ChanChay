# Chán Chạy

[![CI](https://github.com/VibeRace/ChanChay/actions/workflows/ci.yml/badge.svg)](https://github.com/VibeRace/ChanChay/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/VibeRace/ChanChay?label=Desktop)](https://github.com/VibeRace/ChanChay/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> **Trang tải app & hướng dẫn cho người dùng (Mac & Windows):** [viberace.github.io/ChanChay](https://viberace.github.io/ChanChay) · Không cần máy chủ, không cần Node.js, dữ liệu nằm trọn trên máy bạn.

Dành cho những giai đoạn đôi giày chạy nằm bám bụi góc cửa, mở mạng xã hội thấy thiên hạ toàn pace 4–5 còn mình chỉ muốn đắp chăn — nhưng đâu đó vẫn hơi nhớ cảm giác thở hổn hển ngoài công viên.

Không bảng xếp hạng, không kudos, không ai phán xét bạn đi bộ giữa chừng, và không gửi dữ liệu sức khỏe lên cloud bên thứ ba. App đọc trực tiếp từ **Garmin Connect** (Personal API chính thức), tự tính lại vùng nhịp tim thật, báo mỗi sáng hôm nay nên chạy hay nên nghỉ, rồi dẫn bạn quay lại từng bước bằng giáo án chạy xen đi bộ tự điều chỉnh theo nhịp tim và cảm nhận: mệt thì giữ mức, đau thì lùi, bận (hoặc tụt mood) thì bấm tạm dừng — tuyệt đối không bắt chạy bù.

### Câu chuyện đằng sau

App ra đời từ một buổi hướng dẫn người mới **vibe coding** cùng AI: thay vì làm Todo List cho có, làm luôn một app thật đọc đồng hồ Garmin. Trớ trêu là lúc đó đôi giày của tác giả đã nằm góc cửa hơn 70 ngày. Chân chưa chạy nhưng app phải chạy nhanh trước đã: lõi và vỏ app viết bằng **Rust + Tauri + SQLite**, bộ cài khoảng 3 MB. Phần phân tích vẫn là JavaScript thuần, và bot Telegram chạy lại chính đoạn JS đó trong QuickJS nhúng trong Rust. Vibe coding nhưng không ẩu: mọi thay đổi đều qua kiểm thử chạy thật app với Garmin giả lập.

## Giao diện

![Tổng quan Chán Chạy](docs/overview.png)

| Giáo án chạy lại | Chi tiết buổi chạy (từ file FIT) |
|---|---|
| ![Giáo án](docs/plan.png) | ![Chi tiết buổi chạy](docs/run.png) |

## Tính năng nổi bật

- **Thẻ Hôm nay & "Giấy xin nghỉ chạy" (ảnh PNG 1080×1080):** Đánh giá mức sẵn sàng buổi sáng (không cần HRV) từ nhịp tim nghỉ, xu hướng 7 ngày, giấc ngủ và cảm nhận gần nhất. Xuất ảnh vuông một chạm kèm con dấu *ĐƯỢC PHÉP NGHỈ* / *CHẠY CHẬM THÔI* / *RA ĐƯỜNG THÔI*, có nút bật/tắt giọng văn vui và nút **Tạm dừng giáo án** ngay khi cơ thể báo đỏ.
- **Nhắc nhở kiểu Duolingo khi nghỉ lâu:** Bỏ chạy từ 14, 30 hay 60+ ngày, app gọi tên đôi giày đang nằm góc cửa để rủ ra đi bộ 15 phút — hài hước, nhẹ nhàng, không phạt chạy bù.
- **Huy hiệu Chán Chạy ("thành tích ngược"):** Khen những thứ giúp bạn chạy lâu dài (*Xỏ giày ra cửa thành công*, *Kiên nhẫn đi bộ*, *Biết dừng đúng lúc*, *Nghe cơ thể hơn nhìn pace*…) thay vì so kè pace.
- **Giáo án chạy lại 8 mức:** Chạy xen đi bộ, tự điều chỉnh mỗi tuần theo số buổi, trần nhịp tim, mức mệt (RPE) và đau; hỗ trợ tạm dừng không phạt.
- **Phân tích sâu từng buổi từ file FIT:** Pace, nhịp tim, nhịp bước, **tách chạy/đi bộ**, **độ cao**, **từng hiệp (Lap)**, từng km, trôi nhịp tim, ghi chú ngắn và gán giày chạy.
- **Nhập file FIT từ đồng hồ khác:** Chọn nhiều file `.fit`, `.fit.gz` hoặc `.zip` cùng lúc; buổi trùng tự bỏ qua, và không cần key Garmin (bản Desktop). File FIT của buổi tập không có giấc ngủ và nhịp tim nghỉ, nên phần đánh giá buổi sáng cần Garmin.
- **Thời tiết lúc chạy (quy đổi trời mát):** Tự lấy nhiệt độ và điểm sương từ Open-Meteo theo nơi ở (làm tròn ~1 km) để quy đổi pace và hiệu quả chạy về trời mát (hỗ trợ cả Web và Desktop).
- **Báo có bản mới (Desktop):** Mỗi ngày hỏi GitHub một lần số phiên bản mới nhất, không gửi kèm dữ liệu nào, và chỉ báo chứ không tự cài. Tắt được trong Cài đặt.
- **Theo dõi giày chạy & cân nặng:** Tự cộng số km cho từng đôi giày và cảnh báo khi tới mức thay đế; theo dõi xu hướng cân nặng bất thường.
- **Bot Telegram cá nhân (bản VPS):** Nhắc buổi chạy, bản tin sáng (kèm gợi ý chạy chậm khi trời nóng & nút tạm dừng nhanh), hỏi cảm nhận bằng nút bấm, **tổng kết tuần tối Chủ nhật** (`/tuan`), `/bantin`, `/tamdung`, `/tieptuc`.
- **Tự chủ dữ liệu 100%:** Xuất lịch sử ra **CSV** (UTF-8 có BOM cho Excel), sao lưu SQLite mỗi ngày đã bỏ key/token, PWA chạy ngoại tuyến, hỗ trợ `ETag`/`304` và giao diện Sáng/Tối.

## Bắt đầu nhanh

### 1. App Desktop cho Mac & Windows (dễ nhất)

Chưa có Garmin hoặc đang dùng điện thoại? Thử [trang tạo giấy xin nghỉ chạy](https://viberace.github.io/ChanChay/nghi/): trả lời ba câu, nhận ảnh đóng dấu, không cần cài gì (mã ở `site/nghi/`, dùng lại quy tắc của app).

Tải bộ cài mới nhất tại [GitHub Releases](https://github.com/VibeRace/ChanChay/releases/latest) (`.dmg` cho Mac Apple Silicon/Intel hoặc `…-setup.exe` cho Windows). Dán Garmin Personal API key là dùng ngay, không cần cài thêm gì. Xem chi tiết hướng dẫn cài đặt và tự build tại [desktop/README.md](desktop/README.md).

### 2. Xem thử trên máy với dữ liệu mẫu

Cần Rust (`rustup`) và Node 24 trở lên (chỉ dùng cho kiểm thử và Garmin giả lập):

```bash
npm install
npm run demo
```

Mở http://localhost:8787, mật khẩu `demo-password`. Dữ liệu do máy tạo, lưu riêng ở `data/demo.db`.

## Kiến trúc dự án

- `public/`: giao diện web (PWA ngoại tuyến, chuyển Sáng/Tối) và toàn bộ phần phân tích bằng JS thuần chạy trong trình duyệt, không có bước build.
- `crates/core`: lõi Rust dùng chung: gọi Garmin, hàng đợi đồng bộ, thời tiết Open-Meteo, SQLite, đọc FIT, các API.
- `crates/server`: máy chủ trên VPS: đăng nhập, relay (`runlab-server relay`), bot Telegram, bản tin sáng, tổng kết tuần, sao lưu. Tin nhắn Telegram dùng lại `public/js` qua QuickJS.
- `desktop/`: app Mac/Windows (Tauri 2, build thuần Rust) cho người dùng tự giữ dữ liệu trên máy.

## Cách hoạt động (bản tự host trên VPS)

```
Máy ở nhà: runlab-server relay ──(token 24h)──► Máy chủ Rust ──(mỗi giờ)──► Garmin API
  giữ API key (dự phòng)                           SQLite
                                                     │
                                                     ▼
                                           Trình duyệt: phân tích + đọc FIT
```

Từ 4/12/2026 nhiều người báo Garmin trả HTTP 500 khi **xin token** từ IP máy chủ cloud, trong khi gọi dữ liệu bằng token có sẵn vẫn được ([thread](https://forums.garmin.com/developer/fit-sdk/f/discussion/449469/personal-api-token-endpoint-returns-http-500-empty-body-depending-on-the-client-ip-address-since-dec-4-2026)). Vì vậy có thể để máy ở nhà xin token rồi gửi lên. Nếu máy chủ của bạn xin được token trực tiếp, chỉ cần đặt `GARMIN_API_KEY` trên máy chủ và bỏ qua relay.

### Chuẩn bị key Garmin

1. Tạo key tại https://connect.garmin.com/app/settings/personalApiToken (hết hạn sau 30 ngày đến 1 năm, Garmin báo email trước).
2. Nếu dùng relay: trên máy ở nhà, lưu key vào `~/.config/garmin/connect-personal-api-key` rồi `chmod 600` file đó.

### Triển khai lên VPS

Máy chủ là một file chạy duy nhất cho Linux x86_64 (glibc 2.31 trở lên, ví dụ Ubuntu 20.04+), đã gói sẵn giao diện; VPS không cần cài Node hay Rust. Script build trên máy bạn bằng zig, cài một lần:

```bash
brew install zig
cargo install cargo-zigbuild
rustup target add x86_64-unknown-linux-gnu
```

Triển khai (app chạy bằng systemd, chỉ nghe ở `127.0.0.1:3240`):

```bash
deploy/push.sh root@may-chu
```

Lần đầu script tạo `/etc/running-lab.env` với mật khẩu và khóa ngẫu nhiên (xem các biến trong `.env.example`); chạy lại để cập nhật phiên bản. Sau đó thêm một site cho Caddy theo `deploy/running-lab.caddy` rồi reload. Dữ liệu nằm ở `/var/lib/running-lab`.

Mỗi lần triển khai chạy kiểm thử trước, giữ 5 bản gần nhất, và tự quay về bản cũ nếu bản mới không trả lời `/api/healthz`. Quay về bản trước bằng tay:

```bash
deploy/push.sh root@may-chu --rollback
```

Đặt `TRUST_PROXY=1` chỉ khi thật sự có reverse proxy phía trước.

### Cài relay trên máy ở nhà (tùy chọn)

Tạo `~/.config/running-lab/relay.env` (`chmod 600`):

```env
APP_URL=https://run.example.com
RELAY_SECRET=<giống trên server>
```

Chạy thử (thuần Rust không cần Node, hoặc dùng `npm run relay`):

```bash
cargo run -p runlab-server -- relay
```

Cho chạy mỗi giờ trên macOS (chỉ xin token mới khi token cũ còn dưới 12 giờ):

```bash
sed -e "s|__NODE__|$(readlink -f "$(which node)")|" -e "s|__REPO__|$PWD|" deploy/com.running-lab.relay.plist > ~/Library/LaunchAgents/com.running-lab.relay.plist && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.running-lab.relay.plist
```

Nhật ký: `/tmp/running-lab-relay.log`. Máy tắt quá 24 giờ thì đồng bộ tạm dừng và tự tiếp tục sau đó, không mất dữ liệu.

## Vận hành

- **Token:** Có `GARMIN_API_KEY` trên server thì server tự xin token khi token cũ còn dưới 10 phút. Relay trên máy nhà là đường dự phòng. Khi đổi key Garmin, cập nhật cả `/etc/running-lab.env` (rồi `systemctl restart running-lab`) và file key trên máy nhà.
- **Cảnh báo:** Quá 6 giờ không đồng bộ được, hoặc có phần tải thất bại nhiều lần, web hiện thông báo trên đầu trang. Nếu đã kết nối Telegram thì có thêm tin nhắn khi có lỗi, nhắc lại mỗi 24 giờ, và báo khi đã ổn.
- **Telegram:** Tạo bot bằng lệnh `/newbot` với `@BotFather`, rồi chạy:
  ```bash
  scripts/telegram-setup.sh root@may-chu
  ```
  Ngày có buổi chạy, bot nhắc một lần vào giờ chọn ở trang Giáo án (trừ khi hôm đó đã có buổi chạy được đồng bộ). Ngoài ra bot gửi **bản tin sáng**, hỏi cảm nhận sau buổi chạy bằng nút bấm, và gửi **tổng kết tuần vào 20h tối Chủ nhật** (hoặc bất kỳ lúc nào qua `/tuan`, `/bantin`, `/tamdung`, `/tieptuc`).
- **Sao lưu:** Máy chủ tự chụp mỗi ngày vào `/var/lib/running-lab/backups`, giữ 14 bản, đã kiểm tra toàn vẹn và không chứa token. Chép về máy bằng:
  ```bash
  scp -r root@may-chu:/var/lib/running-lab/backups ~/running-lab-backups
  ```
  Khôi phục: dừng dịch vụ, xóa `running.db-wal` và `running.db-shm`, chép bản sao đè lên `running.db` (chủ sở hữu `running-lab`), rồi khởi động lại.

## Phương pháp phân tích

| Chỉ số | Cách tính |
|---|---|
| Tải | Một thang cho **toàn bộ** lịch sử: Training Load của Garmin nếu có ở ≥ 90% buổi có nhịp tim; nếu không, và app đang dùng vùng của Garmin, thì TRIMP Edwards (cũng cần ≥ 90% buổi có thời gian vùng); còn lại thì số phút × hệ số 0–5 theo % nhịp tim tối đa |
| Vùng nhịp tim | 50/60/70/80/90% dự trữ nhịp tim (Karvonen). Nhịp nghỉ là trung vị 30 đêm gần nhất có ngủ ≥ 3 giờ, nhịp tối đa lấy từ Garmin (hoặc tự nhập); dưới 7 đêm thì dùng vùng của Garmin. Thời gian mỗi vùng tính từ file FIT của từng buổi |
| Giáo án chạy lại | 8 mức chạy xen đi bộ (`public/js/plan.js`). Tăng một mức khi tuần trước đủ buổi (được lỡ một, tối thiểu 2) và không quá 1/3 thời gian trên vùng 2; không thì giữ; tuần trống lùi một mức; 4 tuần trống về mức 1 |
| CTL / ATL / TSB | Trung bình mũ 42 và 7 ngày; TSB là hiệu của ngày hôm trước |
| Hiệu quả chạy | Tốc độ đã quy đổi dốc ÷ nhịp tim; chỉ buổi đều ≥ 20 phút, dưới 25% thời gian ở trên 88% nhịp tim tối đa (không có file thì dùng vùng 4–5) |
| Dự đoán | VDOT (Daniels–Gilbert) từ đoạn nhanh nhất ≥ 5 km trong 90 ngày |
| Trôi nhịp tim | Hiệu quả nửa sau so với nửa đầu, từ file FIT, bỏ lúc dừng |
| So với nền | 7 ngày gần nhất so với 60 ngày trước đó, theo độ lệch chuẩn |
| Tương quan | Spearman, khoảng tin cậy 95%, cần ≥ 20 cặp |

Các ngưỡng cảnh báo (1,3; 2; −30%…) là quy ước phổ biến, không phải chẩn đoán y tế. Sửa tại `insights()` trong `public/js/analytics.js`.

## Bảo mật & Quyền riêng tư

- Mọi API dữ liệu cần đăng nhập; sai 8 lần trong 15 phút thì IP bị khóa tạm. Đổi `APP_PASSWORD` sẽ đăng xuất mọi nơi.
- Tọa độ GPS không được lưu vào cơ sở dữ liệu. Khi đồng bộ, server đọc file FIT của mỗi buổi một lần và chỉ giữ số giây ở từng mức nhịp tim. Khi bạn mở một buổi, file đi qua server tới trình duyệt và được trình duyệt lưu đệm 7 ngày.
- File FIT bạn tự nhập được giữ nguyên bản trong thư mục dữ liệu (`fit/`), kể cả tọa độ GPS nếu file có; xóa buổi thì file cũng bị xóa.
- Theo Garmin, Personal API chỉ dành cho dữ liệu của chính bạn, không dùng cho dịch vụ nhiều người. Chán Chạy là dự án cá nhân độc lập, không liên kết hay được bảo chứng bởi Garmin.

## Phát triển & Giấy phép

- Kiểm thử: `npm test` (phân tích JS + máy chủ Rust qua HTTP với Garmin, Telegram, thời tiết giả lập), `cargo test --workspace`, `npm run typecheck`.
- Giấy phép: [MIT](LICENSE).
