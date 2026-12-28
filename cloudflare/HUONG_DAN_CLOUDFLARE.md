# Hướng dẫn đưa app Tra cứu sách thú y lên Cloudflare Free

Bản này chạy **hoàn toàn trên gói miễn phí của Cloudflare**, không ngủ khi lâu không ai dùng:

- **1 Worker** phục vụ giao diện web + API `/api/*` (Workers Free: 100.000 lượt gọi/ngày).
- **D1** (SQLite của Cloudflare) chứa đoạn văn bản sách, chỉ mục tìm kiếm FTS5, chỉ mục tên thuốc, bộ đếm lượt tra cứu.
- **Không dùng R2** (kích hoạt R2 đòi phương thức thanh toán): nội dung chữ của sách lưu trong D1, còn **tệp gốc (PDF/TXT/MD) lưu vào Google Drive của chính quản trị**, trong thư mục `TraCuuSachThuY` do app tự tạo. Dung lượng tệp gốc tính vào hạn mức Google Drive của tài khoản quản trị.
- **Gemini** gọi từ Worker bằng khóa bí mật `GEMINI_API_KEY` (không lộ ra trình duyệt).
- **Đăng nhập quản trị** bằng Google qua Firebase như bản cũ; chỉ email trong `ADMIN_EMAILS` mới vào được khu quản trị.

## Admin upload sách PDF như thế nào?

1. Admin mở trang web, vào mục **Quản trị tài liệu**, đăng nhập Google (email phải nằm trong `ADMIN_EMAILS`).
2. Chọn **Thêm tài liệu → chọn tệp PDF** (tối đa 35 MB), đặt tiêu đề nếu muốn, bấm **Lưu vào kho dữ liệu**.
3. Lần đầu tải sách, Google sẽ hỏi cấp quyền Drive cho app — bấm **Cho phép**. App chỉ xin quyền `drive.file`, tức chỉ thấy được tệp/thư mục do chính app tạo ra (thư mục `TraCuuSachThuY`), không đọc được các tệp khác trong Drive của quản trị. Các lần sau thường không hỏi lại.
4. Trình duyệt của admin tự bóc chữ từ PDF, lưu tệp gốc lên thư mục `TraCuuSachThuY` trong Google Drive của quản trị, cắt nội dung thành từng đoạn, lập chỉ mục tên thuốc và gửi dần lên máy chủ — có **thanh tiến trình** hiển thị từng bước (bóc trang, lưu Drive, nạp đoạn, lập chỉ mục). Sách càng dày càng lâu, cứ để trang mở đến khi báo xong.
5. Nạp xong là **tra cứu được ngay**, không cần khởi động lại gì. Trong danh sách tài liệu ở trang quản trị có liên kết **Mở file gốc trên Drive** cho các sách đã lưu tệp gốc thành công.
6. Nếu quản trị từ chối cấp quyền Drive, Drive đầy dung lượng, hoặc Google Drive API chưa bật (xem bước chuẩn bị dưới đây), sách **vẫn nạp vào kho tra cứu bình thường**, chỉ riêng tệp gốc chưa được lưu lên Drive và app sẽ báo rõ lý do sau khi nạp xong.

> **Xóa tài liệu trong app không xóa tệp gốc trên Google Drive.** App cố ý không đụng vào Drive khi xóa để tránh mất sách gốc; muốn xóa hẳn thì quản trị tự xóa tệp trong thư mục `TraCuuSachThuY` trên Drive.

> **PDF scan ảnh (không có lớp chữ):** hệ thống phát hiện và báo rõ, **không lưu sách rỗng**. Cần OCR tệp trước (chuyển ảnh scan thành chữ, ví dụ bằng công cụ OCR) rồi tải lên lại.

## Các bước đưa lên Cloudflare (làm 1 lần)

Cần có: tài khoản Cloudflare (đã có sẵn từ app biên bản họp), Node.js trên máy tính, khóa Gemini miễn phí lấy ở Google AI Studio.

```bash
cd cloudflare
npm install
npx wrangler login
```

### 1. Tạo cơ sở dữ liệu D1

```bash
npx wrangler d1 create tra-cuu-sach-db
```

Lệnh tạo D1 in ra `database_id`. Mở file `wrangler.jsonc`, thay dòng
`"database_id": "00000000-0000-0000-0000-000000000000"` bằng mã thật đó.

### 2. Tạo bảng trong D1

```bash
npm run db:migrate:remote
```

### 3. Đặt khóa bí mật (tự tay nhập, không gửi qua chat, không đưa lên GitHub)

```bash
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put ADMIN_EMAILS
```

- `GEMINI_API_KEY`: khóa Gemini miễn phí của Nguyễn.
- `ADMIN_EMAILS`: email Google của admin, nhiều email cách nhau bằng dấu phẩy, ví dụ `a@gmail.com,b@gmail.com`.

### 4. Đưa lên mạng

```bash
npm run deploy
```

Xong sẽ có địa chỉ dạng `https://tra-cuu-sach-thu-y.<tên-tài-khoản>.workers.dev`.

### 5. Cho phép đăng nhập Google từ địa chỉ mới

Vào [Firebase Console](https://console.firebase.google.com) → dự án của app → **Authentication → Settings → Authorized domains → Add domain**, thêm tên miền `tra-cuu-sach-thu-y.<tên-tài-khoản>.workers.dev` (chỉ phần tên miền, không có `https://`). Thiếu bước này, nút đăng nhập Google sẽ báo lỗi.

### 6. Bật Google Drive API (làm 1 lần)

Để app lưu được tệp gốc vào Drive của quản trị, cần bật Google Drive API cho dự án Google Cloud của app:

1. Mở [console.cloud.google.com/apis/library/drive.googleapis.com](https://console.cloud.google.com/apis/library/drive.googleapis.com), đăng nhập bằng tài khoản quản trị dự án.
2. Chọn đúng dự án **`tra-cuu-sach-thu-y`** (dự án Firebase của app) ở thanh chọn dự án phía trên.
3. Bấm **Enable** (Bật). Chờ vài phút để Google kích hoạt.

Chưa bật bước này thì sách vẫn nạp và tra cứu được, chỉ riêng tệp gốc không lưu lên Drive được và app sẽ báo rõ.

### 7. Nạp sách

Mở địa chỉ web → **Quản trị tài liệu** → đăng nhập Google → tải PDF lên như hướng dẫn ở trên (lần đầu nhớ bấm Cho phép khi Google hỏi cấp quyền Drive). Kho ban đầu trống nên chưa tra được gì cho đến khi nạp sách đầu tiên.

## Chạy thử ở máy local (không cần Cloudflare thật)

```bash
cp .dev.vars.example .dev.vars   # rồi điền DEV_ADMIN_TOKEN=test-local để test API quản trị
npm install
npm run db:migrate:local
npm run build
npx wrangler dev --port 8787
```

Mở `http://127.0.0.1:8787`. Kiểm thử tự động (cửa sổ terminal khác):

```bash
DEV_ADMIN_TOKEN=test-local npm run smoke
```

> `DEV_ADMIN_TOKEN` chỉ để test local. **Tuyệt đối không đặt biến này trên Cloudflare thật**, vì ai biết mã đó đều vào được khu quản trị mà không cần đăng nhập Google.

## Giới hạn gói Free và điều gì xảy ra khi vượt

| Hạng mục | Giới hạn Free | Khi vượt |
|---|---|---|
| Lượt gọi Worker | 100.000/ngày | API báo lỗi đến 00:00 UTC hôm sau; giao diện tĩnh vẫn mở được |
| CPU mỗi lượt gọi | 10 mili-giây | Lượt gọi đó bị hủy (lỗi 1102). Bản này đã thiết kế để nhẹ: bóc PDF/chỉ mục làm ở trình duyệt admin, tìm kiếm giao cho D1/FTS5 |
| D1 dung lượng | 500 MB/cơ sở dữ liệu, 5 GB/tài khoản | Không nạp thêm được sách; cần xóa bớt hoặc nâng gói |
| D1 đọc/ghi | 5 triệu dòng đọc/ngày, 100.000 dòng ghi/ngày | Truy vấn báo lỗi đến hôm sau. Nạp 1 cuốn sách dày vài nghìn đoạn tốn vài nghìn dòng ghi, nên tránh nạp nhiều sách dày trong cùng 1 ngày |
| Tệp tải lên | App giới hạn 35 MB/tệp | Báo lỗi rõ ràng, không lưu gì |
| Google Drive (tệp gốc) | Tính vào dung lượng Drive của tài khoản quản trị | Drive đầy thì tệp gốc không lưu được (app báo rõ), sách vẫn nạp và tra cứu được |

Ước lượng sức chứa: 500 MB D1 chứa được khoảng vài chục cuốn sách chữ thông thường (mỗi cuốn vài trăm trang ≈ vài MB chữ + chỉ mục).

## Sao lưu dữ liệu

Xuất toàn bộ D1 ra file SQL để cất giữ:

```bash
npx wrangler d1 export tra-cuu-sach-db --remote --output=sao-luu.sql
```

Khôi phục khi cần: `npx wrangler d1 execute tra-cuu-sach-db --remote --file=sao-luu.sql`
(nên thử trên một D1 trống trước).

## Đổi model Gemini

Tên model nằm trong `wrangler.jsonc` (`GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`). Google đổi tên model thì sửa 2 dòng đó rồi `npm run deploy` lại, không cần sửa code. Nếu chưa đặt `GEMINI_API_KEY`, app vẫn tra được nhưng trả **đoạn trích trực tiếp từ sách** kèm nguồn thay vì câu trả lời do AI soạn.

## Khác biệt so với bản Node cũ

- Bóc PDF và lập chỉ mục tên thuốc chuyển từ máy chủ sang **trình duyệt của admin** lúc nạp sách (có thanh tiến trình). Máy admin yếu vẫn nạp được, chỉ lâu hơn.
- Không còn nạp sách tự động từ thư mục `server_data/seed_docs`; mọi sách đều nạp qua trang quản trị.
- Tệp gốc không lưu trên máy chủ/Cloudflare mà lưu vào **Google Drive của quản trị** (thư mục `TraCuuSachThuY`), tải thẳng từ trình duyệt quản trị lên Drive; máy chủ chỉ giữ đường dẫn tới tệp. Xóa tài liệu trong app không xóa tệp trên Drive.
- Toàn văn sách không lưu thành 1 cục trong cơ sở dữ liệu (giới hạn 1 MB/dòng của D1) mà dựng lại từ các đoạn khi admin mở sửa — sách rất dày mở sửa sẽ chậm hơn bản cũ.
- Chấm điểm đoạn sách và gợi ý thuốc giữ nguyên logic chính, nhưng tập ứng viên được lọc bằng SQL trước cho nhẹ CPU; trường hợp hiếm có thể khác bản cũ đôi chút.

## Bản cài đặt Android / PC / iPhone và địa chỉ GitHub

- Web: https://tra-cuu-sach-thu-y.qlcn.workers.dev và https://quanlychannuoi.github.io/apptracuusachthuy/ (GitHub Pages, gọi API về Cloudflare).
- Android: tải APK tại https://github.com/QuanLyChanNuoi/apptracuusachthuy/releases/download/app-latest/TraCuuSachThuY-Android.apk rồi mở file để cài (nếu máy hỏi, cho phép cài ứng dụng từ trình duyệt/tệp).
- PC Windows: tải https://github.com/QuanLyChanNuoi/apptracuusachthuy/releases/download/app-latest/TraCuuSachThuY-Setup.exe, chạy để cài, biểu tượng "Tra cứu sách thú y" xuất hiện trên Desktop.
- iPhone/iPad (không có bản IPA vì cần tài khoản Apple trả phí): mở địa chỉ web bằng **Safari**, bấm nút **Chia sẻ**, chọn **Thêm vào MH chính**, bấm **Thêm**. Biểu tượng app xuất hiện như ứng dụng thường.
