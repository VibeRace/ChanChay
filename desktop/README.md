# Chán Chạy cho máy tính

App Mac/Windows đồng bộ và phân tích dữ liệu Garmin của **chính bạn**, bằng Personal API key của bạn.
Không cần máy chủ, không cần Telegram: dữ liệu nằm trên máy, app chỉ nói chuyện với Garmin.

Giao diện và phần phân tích dùng chung với bản web (thư mục `public/`). Phần đồng bộ, cơ sở dữ liệu và API
nằm trong lõi Rust `crates/core`, dùng chung với máy chủ trên VPS (`crates/server`); `src-tauri/` chỉ là vỏ Tauri 2.

## Dùng app

1. Cài:
   - **Mac:** mở file `.dmg`, kéo app vào Applications. App chưa notarize nên lần đầu macOS sẽ chặn:
     System Settings → Privacy & Security → **Vẫn mở**. (Từ macOS 14 trở về trước: nhấp chuột phải vào app → **Mở** → **Mở**.)
   - **Windows:** chạy file `…-setup.exe`. Nếu SmartScreen cảnh báo: **Thông tin thêm** → **Vẫn chạy**.
2. Lấy key: Garmin Connect → Personal API → tạo key. Key chỉ hiện một lần, hãy dán ngay vào app.
3. Mở app, dán key, chọn múi giờ và ngày bắt đầu lấy lịch sử, bấm **Kết nối và tải dữ liệu**.
   Lần đầu mất vài phút cho mỗi năm dữ liệu; có thể dùng app trong lúc tải.

App tự đồng bộ khi đang mở (mặc định mỗi giờ). Mọi tùy biến nằm ở trang **Cài đặt**: key, múi giờ,
lịch sử, tần suất đồng bộ, nhịp tim tối đa/nghỉ tự đo, ngưỡng cảnh báo cân nặng, nơi ở (để quy đổi
thời tiết lúc chạy), quản lý giày chạy, màu sáng/tối, trang mở đầu, ẩn bớt trang.

### Dữ liệu nằm ở đâu

| Hệ điều hành | Thư mục |
|---|---|
| Mac | `~/Library/Application Support/app.chanchay.desktop/` |
| Windows | `%APPDATA%\app.chanchay.desktop\` |

`running.db` là toàn bộ số liệu, giáo án, cảm nhận, ghi chú, giày chạy và key Garmin; `fit/` là file gốc từng buổi.
**Xuất bản sao lưu (.db)** (trang Cài đặt) tạo bản sao trong thư mục Tải về, đã bỏ key và token; **Xuất CSV** lưu toàn bộ lịch sử hoạt động để mở trong Excel/Numbers.
Gỡ app không xóa thư mục này: xóa tay nếu muốn xóa sạch.

## Build

Thuần Rust, không cần Node.js. Cài Rust (stable) và `tauri-cli` một lần (trên Windows cần thêm Visual Studio Build Tools C++ và WebView2 có sẵn trên Windows 10/11):

```bash
cargo install tauri-cli --locked
cd desktop/src-tauri
cargo tauri build
```

Bộ cài nằm trong `target/release/bundle/` ở gốc dự án (`dmg/` trên Mac, `nsis/` trên Windows).
Muốn build và phát hành cho cả Mac Apple Silicon, Mac Intel và Windows, đẩy mã lên GitHub rồi tạo tag:

```bash
git tag desktop-v0.1.1 && git push origin desktop-v0.1.1
```

Workflow `.github/workflows/desktop.yml` sẽ tự build cả 3 nền tảng, tạo tệp kiểm tra `SHA256SUMS.txt` và đăng bản phát hành lên mục **GitHub Releases**. (Có thể chạy thử không cần tag qua **Actions → Desktop → Run workflow**.)

### Ký số (tùy chọn, dùng GitHub Secrets)

Không bao giờ commit chứng chỉ hay mật khẩu vào repo. Nếu có tài khoản Apple Developer (99 USD/năm), thêm các biến sau vào **Settings → Secrets and variables → Actions** trên GitHub để workflow tự ký và notarize bản macOS:

- `APPLE_CERTIFICATE` (file `.p12` mã hóa base64), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`
- `APPLE_ID`, `APPLE_PASSWORD` (app-specific password), `APPLE_TEAM_ID`

Nếu chưa đặt các secret này, workflow vẫn build bình thường và ký ad-hoc (`signingIdentity: "-"`): không cần tài khoản Apple, người dùng bấm **Vẫn mở** một lần.

### Thử không cần Garmin thật

```bash
# Terminal 1: Garmin giả lập (key: mock-key)
node -e "import('./scripts/mock-garmin.ts').then(m => m.startMock(8799))"
# Terminal 2: app với dữ liệu riêng, cửa sổ ẩn, mở thêm cổng http để thử bằng trình duyệt (chỉ có ở bản debug)
cd desktop/src-tauri
RUNLAB_DATA_DIR=/tmp/runlab GARMIN_BASE_URL=http://127.0.0.1:8799 RUNLAB_DEBUG_PORT=8798 cargo run
```

## Chia sẻ cho người khác

Mỗi người dùng key cá nhân của chính họ và dữ liệu nằm trên máy họ, nên không ai gom dữ liệu của ai.
Đây là cách dùng đúng với loại key cá nhân của Garmin. Muốn app không bị cảnh báo khi cài thì cần ký số:
Apple Developer (99 USD/năm, rồi notarize) và chứng chỉ ký mã cho Windows.
