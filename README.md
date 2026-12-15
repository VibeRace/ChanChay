# Chán Chạy

Dành cho những giai đoạn đôi giày chạy nằm bám bụi góc cửa, mở mạng xã hội thấy thiên hạ toàn pace 4–5 còn mình chỉ muốn đắp chăn — nhưng đâu đó vẫn hơi nhớ cảm giác thở hổn hển ngoài công viên.

Không bảng xếp hạng, không kudos, không ai phán xét bạn đi bộ giữa chừng, và không gửi dữ liệu sức khỏe lên cloud bên thứ ba. App đọc trực tiếp từ Garmin Connect (Personal API chính thức), tự tính lại vùng nhịp tim thật, báo mỗi sáng hôm nay nên chạy hay nên nghỉ, rồi dẫn bạn quay lại từng bước bằng giáo án chạy xen đi bộ tự điều chỉnh theo nhịp tim và cảm nhận: mệt thì giữ mức, đau thì lùi, bận (hoặc tụt mood) thì bấm tạm dừng — tuyệt đối không bắt chạy bù.

## Giao diện *(dữ liệu mẫu)*

![Tổng quan Chán Chạy](docs/overview.png)

| Giáo án chạy lại | Chi tiết buổi chạy (từ file FIT) |
|---|---|
| ![Giáo án](docs/plan.png) | ![Chi tiết buổi chạy](docs/run.png) |

- `public/`: giao diện web (PWA dùng được ngoại tuyến, chuyển Sáng/Tối) và toàn bộ phần phân tích (JS thuần, chạy trong trình duyệt), không có bước build.
- `crates/core`: lõi Rust dùng chung: gọi Garmin, hàng đợi đồng bộ, thời tiết Open-Meteo, SQLite, đọc FIT, các API.
- `crates/server`: máy chủ trên VPS: đăng nhập, relay (`runlab-server relay`), bot Telegram, bản tin sáng, tổng kết tuần, sao lưu. Tin nhắn Telegram dùng lại `public/js` qua QuickJS.
- `desktop/`: app Mac/Windows (Tauri, build thuần Rust) cho người dùng tự giữ dữ liệu trên máy, xem `desktop/README.md`.

## Tính năng chính

- **Thẻ Hôm nay & Mức sẵn sàng (không cần HRV):** Đánh giá từ nhịp tim nghỉ, xu hướng 7 ngày, giấc ngủ và cảm nhận sau buổi gần nhất; khi báo đỏ đúng ngày có buổi chạy sẽ hiện nút **Tạm dừng giáo án** ngay tại chỗ (và trên Telegram).
- **Giáo án chạy lại 8 mức:** Chạy xen đi bộ, tự điều chỉnh mỗi tuần theo số buổi, trần nhịp tim, mức mệt (RPE) và đau; hỗ trợ tạm dừng không phạt.
- **Phân tích sâu từng buổi từ file FIT:** Pace, nhịp tim, nhịp bước, **tách chạy/đi bộ**, **độ cao**, **từng hiệp (Lap)**, từng km, trôi nhịp tim, ghi chú ngắn và gán giày chạy.
- **Thời tiết lúc chạy (quy đổi trời mát):** Tự lấy nhiệt độ và điểm sương từ Open-Meteo theo nơi ở (làm tròn ~1 km) để quy đổi pace và hiệu quả chạy về trời mát (hỗ trợ cả Web và Desktop).
- **Theo dõi giày chạy & cân nặng:** Tự cộng số km cho từng đôi giày và cảnh báo khi vượt mức đặt sẵn; theo dõi xu hướng cân nặng bất thường.
- **Bot Telegram cá nhân:** Nhắc buổi chạy, bản tin sáng (kèm gợi ý chạy chậm khi trời nóng), hỏi cảm nhận bằng nút bấm, **tổng kết tuần tối Chủ nhật** (`/tuan`), `/bantin`, `/tamdung`, `/tieptuc`.
- **Tự chủ dữ liệu:** Xuất lịch sử tập luyện ra **CSV** (chuẩn UTF-8 mở thẳng trong Excel), sao lưu SQLite mỗi ngày đã bỏ key/token, hỗ trợ `ETag`/`304` tiết kiệm băng thông.

## Xem thử

Cần Rust (rustup) và Node 24 trở lên (cho kiểm thử và Garmin giả lập).

```bash
npm install
```

```bash
npm run demo
```

Mở http://localhost:8787, mật khẩu `demo-password`. Dữ liệu do máy tạo, lưu riêng ở `data/demo.db`.

## Cách hoạt động

```
Máy ở nhà: relay.mjs ──(token 24 giờ)──► Máy chủ Rust ──(mỗi giờ)──► Garmin API
  giữ API key (dự phòng)                  SQLite
                                             │
                                             ▼
                                   Trình duyệt: phân tích + đọc FIT
```

Từ 4/12/2026 nhiều người báo Garmin trả HTTP 500 khi **xin token** từ IP máy chủ cloud, trong khi gọi dữ liệu bằng token có sẵn vẫn được ([thread](https://forums.garmin.com/developer/fit-sdk/f/discussion/449469/personal-api-token-endpoint-returns-http-500-empty-body-depending-on-the-client-ip-address-since-dec-4-2026)). Vì vậy có thể để máy ở nhà xin token rồi gửi lên. Nếu máy chủ của bạn xin được token trực tiếp, chỉ cần đặt `GARMIN_API_KEY` trên máy chủ và bỏ qua relay.

## Chuẩn bị

1. Tạo key tại https://connect.garmin.com/app/settings/personalApiToken (hết hạn sau 30 ngày đến 1 năm, Garmin báo email trước).
2. Nếu dùng relay: trên máy ở nhà, lưu key vào `~/.config/garmin/connect-personal-api-key` rồi `chmod 600` file đó.

## Triển khai lên VPS

Máy chủ là một file chạy duy nhất cho Linux x86_64 (glibc 2.31 trở lên, ví dụ Ubuntu 20.04+), đã gói sẵn giao diện; VPS không cần cài Node hay Rust. Script build trên máy bạn bằng zig, nên cần cài một lần:

```bash
brew install zig
```

```bash
cargo install cargo-zigbuild
```

```bash
rustup target add x86_64-unknown-linux-gnu
```

Triển khai (app chạy bằng systemd, chỉ nghe ở `127.0.0.1:3240`):

```bash
deploy/push.sh root@may-chu
```

Lần đầu script tạo `/etc/running-lab.env` với mật khẩu và khóa ngẫu nhiên (các biến có trong `.env.example`); chạy lại để cập nhật phiên bản. Sau đó thêm một site cho Caddy theo `deploy/running-lab.caddy` rồi reload. Dữ liệu ở `/var/lib/running-lab`.

Mỗi lần triển khai chạy kiểm thử trước, giữ 5 bản gần nhất, và tự quay về bản cũ nếu bản mới không trả lời. Quay về bản trước bằng tay:

```bash
deploy/push.sh root@may-chu --rollback
```

Đặt `TRUST_PROXY=1` chỉ khi thật sự có reverse proxy phía trước.

## Cài relay trên máy Mac ở nhà

Tạo `~/.config/running-lab/relay.env` (`chmod 600`):

```
APP_URL=https://run.example.com
RELAY_SECRET=<giống trên server>
```

Chạy thử (có thể dùng lệnh Rust `cargo run -p runlab-server -- relay` không cần Node, hoặc `npm run relay`):

```bash
cargo run -p runlab-server -- relay
```

Cho chạy mỗi giờ (chỉ xin token mới khi token cũ còn dưới 12 giờ):

```bash
sed -e "s|__NODE__|$(readlink -f "$(which node)")|" -e "s|__REPO__|$PWD|" deploy/com.running-lab.relay.plist > ~/Library/LaunchAgents/com.running-lab.relay.plist && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.running-lab.relay.plist
```

Nhật ký: `/tmp/running-lab-relay.log`. Máy tắt quá 24 giờ thì đồng bộ tạm dừng và tự tiếp tục sau đó, không mất dữ liệu.

## Vận hành

**Token.** Có `GARMIN_API_KEY` trên server thì server tự xin token khi token cũ còn dưới 10 phút. Relay trên máy nhà là đường dự phòng. Khi đổi key Garmin, cập nhật cả `/etc/running-lab.env` (rồi `systemctl restart running-lab`) và file key trên máy nhà.

**Cảnh báo.** Quá 6 giờ không đồng bộ được, hoặc có phần tải thất bại nhiều lần, web hiện thông báo trên đầu trang. Nếu đã kết nối Telegram thì có thêm tin nhắn khi có lỗi, nhắc lại mỗi 24 giờ, và khi đã ổn. App gửi cảnh báo này nên nếu cả máy chủ tắt thì sẽ không có tin.

**Telegram.** Tạo bot bằng lệnh `/newbot` với @BotFather, rồi chạy lệnh dưới. Lệnh hỏi token (nhập ẩn), đưa liên kết để bạn bấm Start, ghi cấu hình lên máy chủ và gửi tin thử.

```bash
scripts/telegram-setup.sh root@may-chu
```

Ngày có buổi chạy, bot nhắc một lần vào giờ chọn ở trang Giáo án, trừ khi hôm đó đã có buổi chạy được đồng bộ. Ngoài ra bot còn gửi **bản tin sáng**, hỏi cảm nhận sau buổi chạy bằng nút bấm, và gửi **tổng kết tuần vào 20h tối Chủ nhật** (hoặc bất kỳ lúc nào qua lệnh `/tuan`, `/bantin`, `/tamdung`, `/tieptuc`). Máy chủ tắt quá 3 giờ sau khung giờ gửi thì bỏ qua.

**Sao lưu.** Máy chủ tự chụp mỗi ngày vào `/var/lib/running-lab/backups`, giữ 14 bản, đã kiểm tra toàn vẹn và không chứa token. Các bản này nằm cùng ổ đĩa với dữ liệu gốc; chép về máy mình bằng:

```bash
scp -r root@may-chu:/var/lib/running-lab/backups ~/running-lab-backups
```

Khôi phục: dừng dịch vụ, xóa `running.db-wal` và `running.db-shm`, chép bản sao đè lên `running.db` (chủ sở hữu `running-lab`), rồi khởi động lại.

## Phương pháp phân tích

| Chỉ số | Cách tính |
|---|---|
| Tải | Một thang cho **toàn bộ** lịch sử: Training Load của Garmin nếu có ở ≥ 90% buổi có nhịp tim; nếu không, và app đang dùng vùng của Garmin, thì TRIMP Edwards (cũng cần ≥ 90% buổi có thời gian vùng); còn lại thì số phút × hệ số 0–5 theo % nhịp tim tối đa |
| Vùng nhịp tim | 50/60/70/80/90% dự trữ nhịp tim (Karvonen). Nhịp nghỉ là trung vị 30 đêm gần nhất có ngủ ≥ 3 giờ, nhịp tối đa lấy từ Garmin; dưới 7 đêm thì dùng vùng của Garmin. Thời gian mỗi vùng tính từ file FIT của từng buổi |
| Giáo án chạy lại | 8 mức chạy xen đi bộ (`public/js/plan.js`). Tăng một mức khi tuần trước đủ buổi (được lỡ một, tối thiểu 2) và không quá 1/3 thời gian trên vùng 2; không thì giữ; tuần trống lùi một mức; 4 tuần trống về mức 1. Chỉ lưu ngày bắt đầu và các thứ trong tuần |
| CTL / ATL / TSB | Trung bình mũ 42 và 7 ngày; TSB là hiệu của ngày hôm trước |
| Hiệu quả chạy | Tốc độ đã quy đổi dốc ÷ nhịp tim; chỉ buổi đều ≥ 20 phút, dưới 25% thời gian ở trên 88% nhịp tim tối đa (không có file thì dùng vùng 4–5) |
| Dự đoán | VDOT (Daniels–Gilbert) từ đoạn nhanh nhất ≥ 5 km trong 90 ngày |
| Trôi nhịp tim | Hiệu quả nửa sau so với nửa đầu, từ file FIT, bỏ lúc dừng |
| So với nền | 7 ngày gần nhất so với 60 ngày trước đó, theo độ lệch chuẩn |
| Tương quan | Spearman, khoảng tin cậy 95%, cần ≥ 20 cặp |

Các ngưỡng cảnh báo (1,3; 2; −30%…) là quy ước phổ biến, không phải chẩn đoán. Sửa tại `insights()` trong `public/js/analytics.js`.

## Bảo mật

- Mọi API dữ liệu cần đăng nhập; sai 8 lần trong 15 phút thì IP bị khóa tạm. Đổi `APP_PASSWORD` sẽ đăng xuất mọi nơi.
- Tọa độ GPS không được lưu vào cơ sở dữ liệu. Khi đồng bộ, server đọc file FIT của mỗi buổi một lần và chỉ giữ số giây ở từng mức nhịp tim. Khi bạn mở một buổi, file đi qua server tới trình duyệt và được trình duyệt lưu đệm 7 ngày.
- Theo Garmin, Personal API chỉ dành cho dữ liệu của chính bạn, không dùng cho dịch vụ nhiều người. Chán Chạy là dự án cá nhân độc lập, không liên kết hay được bảo chứng bởi Garmin.

## Phát triển

`npm test` chạy kiểm thử phần phân tích và kiểm thử máy chủ Rust qua HTTP, với Garmin, Telegram và thời tiết giả lập (tự build bản debug trước). `cargo test` chạy kiểm thử của lõi Rust; `npm run typecheck` kiểm tra kiểu các script.
