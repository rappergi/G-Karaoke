# 🎤 G-Karaoke

**G-Karaoke** là ứng dụng đầu máy **Karaoke Full HD chuyên nghiệp dành cho Windows**, được xây dựng trên nền tảng **Electron**, **Express**, **WebSocket** và **yt-dlp**. Ứng dụng tái hiện trải nghiệm phòng hát KTV thực thụ với khả năng xuất 2 màn hình độc lập (Màn hình Chọn bài & Màn hình TV Fullscreen) cùng tính năng quét mã QR để chọn bài trực tiếp từ điện thoại qua mạng Wi-Fi nội bộ (LAN).

---

## ✨ Tính năng nổi bật

- **🖥️ Hỗ trợ 2 màn hình độc lập (Dual-Display KTV)**
  - Tự động nhận diện màn hình phụ/TV (HDMI) để mở **Màn hình TV** không viền (Fullscreen) và giữ **Màn hình Chọn bài** ở màn hình chính.
  - Hỗ trợ nút **Đảo màn hình TV** ngay trên giao diện điều khiển hoặc nhấn `F11` khi dùng 1 màn hình.
- **🎬 Phát Video Full HD 1080p mượt mà & chống nghẽn băng thông**
  - Tách và đồng bộ hóa thời gian thực luồng Video `H.264 (avc1)` độ phân giải lên tới 1080p và Audio `M4A` chất lượng cao.
  - Tích hợp **Chunked Range Media Proxy (4 MB/chunk)** giúp khắc phục triệt để tình trạng YouTube bóp băng thông (DASH throttling) trên các video hoặc liên khúc dài.
  - Tự động **prefetch** (giải mã trước) bài hát tiếp theo trong hàng chờ để chuyển bài tức thì.
  - Cơ chế tự phục hồi: tự động thử lại bằng luồng dự phòng (720p fallback) khi gặp lỗi mạng trước khi bỏ qua bài lỗi.
- **📱 Chọn bài từ xa bằng Điện thoại qua mã QR (LAN Remote)**
  - Máy chủ nội bộ (cổng `8082`) tự động ưu tiên địa chỉ IP Wi-Fi/Ethernet thật (bỏ qua card mạng ảo WSL, Docker, VMware, VirtualBox).
  - Hiển thị mã QR trực tiếp trên cả Màn hình chờ TV và Màn hình điều khiển để nhiều người cùng quét và chọn bài trên trình duyệt điện thoại mà không cần cài thêm ứng dụng.
- **🔐 Phân quyền Quản trị (Admin) & Chế độ Khách (Guest)**
  - **Quản trị viên**: Toàn quyền điều khiển phát/dừng, qua bài, hát lại, tua nhanh, chỉnh âm lượng, ưu tiên bài, sắp xếp/xóa hàng chờ và cấu hình hệ thống. Mật khẩu được băm an toàn bằng `scrypt` kèm phiên đăng nhập ký bằng `HMAC-SHA256`.
  - **Chế độ Khách**: Quản trị viên có thể bật/tắt quyền cho phép khách tìm kiếm và thêm bài vào cuối hàng chờ, đi kèm giới hạn tần suất (rate-limiting) chống spam.
- **🔎 Tìm kiếm thông minh & Quản lý danh sách**
  - Kết hợp `yt-search` phản hồi nhanh cho trang đầu và `yt-dlp` mở rộng sâu tới 100 kết quả, kèm nút bật/tắt tự động gắn từ khóa `karaoke` và thẻ gợi ý nhanh (*Nhạc Trẻ Remix, Bolero, Song Ca, Nhạc Đỏ*).
  - Lưu trữ bền vững **Lịch sử đã hát** (tối đa 100 bài) và danh sách **Bài hát yêu thích** (tối đa 200 bài).
  - Hiển thị thông báo **OSD** & banner bài đang phát / bài kế tiếp trực quan trên màn hình TV.

---

## 🗂️ Cấu trúc thư mục

```text
G-Karaoke/
├── assets/                 # Biểu tượng ứng dụng (.ico, .png, .svg)
├── public/                 # Giao diện Web (Frontend)
│   ├── css/controller.css  # Giao diện responsive cho PC & Điện thoại
│   ├── js/controller.js    # Logic điều khiển, đồng bộ WebSocket & kéo-thả hàng chờ
│   ├── controller.html     # Màn hình chọn bài & điều khiển trung tâm
│   └── tv.html             # Màn hình phát TV Fullscreen (Video/Audio sync + OSD)
├── src/                    # Các mô-đun xử lý phía Backend / Electron
│   ├── config.js           # Lưu trữ cấu hình JSON, băm mật khẩu scrypt & xác thực token
│   ├── network.js          # Nhận diện IP mạng LAN vật lý & xuất mã QR
│   ├── playerState.js      # Quản lý trạng thái đầu phát, hàng chờ, lịch sử & yêu thích
│   ├── qr.js               # Bộ tạo mã QR SVG thuần (zero-dependency)
│   ├── search.js           # Dịch vụ tìm kiếm kết hợp yt-search & yt-dlp có bộ nhớ đệm
│   ├── server.js           # Máy chủ Express HTTP API & WebSocket đồng bộ thời gian thực
│   ├── streamProxy.js      # Proxy chia nhỏ HTTP Range 4MB chống nghẽn luồng video dài
│   ├── windows.js          # Quản lý cửa sổ Electron & điều phối đa màn hình
│   └── ytdlp.js            # Quản lý tiến trình yt-dlp, cache luồng, prefetch & tự cập nhật
├── test/                   # Bộ kiểm thử đơn vị (Node.js built-in test runner)
├── main.js                 # Điểm khởi chạy chính của ứng dụng Electron
└── package.json            # Khai báo thư viện và cấu hình đóng gói electron-builder
```

---

## 🚀 Hướng dẫn cài đặt & Chạy dự án

### 1. Yêu cầu hệ thống
- **Hệ điều hành**: Windows 10 / Windows 11 (64-bit)
- **Node.js**: Phiên bản `18.x` trở lên (khuyến nghị Node 20 LTS)
- **yt-dlp**: File thực thi `yt-dlp.exe`

### 2. Cài đặt mã nguồn

```powershell
git clone https://github.com/rappergi/G-Karaoke.git
cd G-Karaoke
npm install
```

### 3. Tải `yt-dlp.exe`

Tải bản phát hành chính thức mới nhất của `yt-dlp.exe` vào thư mục gốc của dự án (cùng cấp với `main.js`):

```powershell
Invoke-WebRequest -Uri "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile "yt-dlp.exe"
```

> **Ghi chú:** Nếu máy đã cài sẵn `yt-dlp` trong biến môi trường `PATH` (ví dụ qua `winget install yt-dlp.yt-dlp`), ứng dụng sẽ tự động sử dụng khi chạy ở chế độ phát triển. Tuy nhiên, khi đóng gói bộ cài Windows (`npm run build`), file `yt-dlp.exe` cần nằm ở thư mục gốc để được tích hợp vào `extraResources`. Bạn cũng có thể cập nhật `yt-dlp` bất cứ lúc nào ngay trong phần **Cài đặt ⚙️ → Cập nhật yt-dlp** của ứng dụng.

### 4. Khởi chạy ứng dụng

```powershell
npm start
```

Ứng dụng sẽ mở cửa sổ Chọn bài, cửa sổ TV và khởi chạy máy chủ nội bộ tại địa chỉ `http://localhost:8082`.

---

## 🧪 Kiểm thử & Đóng gói bộ cài

- **Chạy bộ kiểm thử đơn vị (Unit Tests):**
  ```powershell
  npm test
  ```

- **Đóng gói bộ cài đặt Windows (`.exe` NSIS Installer):**
  ```powershell
  npm run build
  ```
  File cài đặt sau khi hoàn tất sẽ nằm trong thư mục `dist/`.

---

## 🔑 Thông tin đăng nhập Quản trị mặc định

Khi khởi chạy lần đầu, hệ thống tự động tạo tài khoản Quản trị mặc định:

| Thông tin | Giá trị mặc định |
| :--- | :--- |
| **Tài khoản** | `admin` |
| **Mật khẩu** | `123456` |

> **Khuyến nghị bảo mật:** Sau khi đăng nhập lần đầu, hãy mở nút **⚙️ Cài đặt** trên thanh công cụ để đổi mật khẩu Quản trị và bật tùy chọn *"Cho phép Khách tìm & thêm bài vào cuối hàng chờ"* nếu muốn mọi người trong phòng hát cùng chọn bài qua điện thoại.
>
> Dữ liệu cấu hình, mật khẩu băm, lịch sử và danh sách yêu thích được lưu cục bộ tại:
> `%APPDATA%\g-karaoke-windows\g-karaoke-config.json`

---

## 📄 Giấy phép

Dự án được chia sẻ phục vụ mục đích học tập và giải trí cá nhân/gia đình.
