# Hướng dẫn đưa app Tra cứu sách thú y lên Cloudflare Free

Bản này chạy **hoàn toàn trên gói miễn phí của Cloudflare**, không ngủ khi lâu không ai dùng:

- **1 Worker** phục vụ giao diện web + API `/api/*` (Workers Free: 100.000 lượt gọi/ngày).
- **D1** (SQLite của Cloudflare) chứa đoạn văn bản sách, chỉ mục tìm kiếm FTS5, chỉ mục tên thuốc, bộ đếm lượt tra cứu.
- **R2** lưu tệp gốc PDF/TXT/MD đã tải lên (miễn phí 10 GB).
- **Gemini** gọi từ Worker bằng khóa bí mật `GEMINI_API_KEY` (không lộ ra trình duyệt).
- **Đăng nhập quản trị** bằng Google qua Firebase như bản cũ; chỉ email trong `ADMIN_EMAILS` mới vào được khu quản trị.

## Admin upload sách PDF như thế nào?

1. Admin mở trang web, vào mục **Quản trị tài liệu**, đăng nhập Google (email phải nằm trong `ADMIN_EMAILS`).
2. Chọn **Thêm tài liệu → chọn tệp PDF** (tối đa 35 MB), đặt tiêu đề nếu muốn, bấm **Lưu vào kho dữ liệu**.
3. Trình duyệt của admin tự bóc chữ từ PDF, cắt thành từng đoạn, lập chỉ mục tên thuốc và gửi dần lên máy chủ — có **thanh tiến trình** hiển thị từng bước (bóc trang, nạp đoạn, lập chỉ mục). Sách càng dày càng lâu, cứ để trang mở đến khi báo xong.
4. Nạp xong là **tra cứu được ngay**, không cần khởi động lại gì.

> **PDF scan ảnh (không có lớp chữ):** hệ thống phát hiện và báo rõ, **không lưu sách rỗng**. Cần OCR tệp trước (chuyển ảnh scan thành chữ, ví dụ bằng công cụ OCR) rồi tải lên lại.

## Các bước đưa lên Cloudflare (làm 1 lần)

Cần có: tài khoản Cloudflare (đã có sẵn từ app biên bản họp), Node.js trên máy tính, khóa Gemini miễn phí lấy ở Google AI Studio.

```bash
cd cloudflare
npm install
npx wrangler login
```

### 1. Tạo cơ sở dữ liệu D1 và kho tệp R2

```bash
npx wrangler d1 create tra-cuu-sach-db
npx wrangler r2 bucket create tra-cuu-sach-files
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

### 6. Nạp sách

Mở địa chỉ web → **Quản trị tài liệu** → đăng nhập Google → tải PDF lên như hướng dẫn ở trên. Kho ban đầu trống nên chưa tra được gì cho đến khi nạp sách đầu tiên.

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
| R2 | 10 GB lưu trữ | Không lưu thêm tệp gốc được (tra cứu vẫn chạy vì nội dung chữ nằm ở D1) |
| Tệp tải lên | App giới hạn 35 MB/tệp | Báo lỗi rõ ràng, không lưu gì |

Ước lượng sức chứa: 500 MB D1 chứa được khoảng vài chục cuốn sách chữ thông thường (mỗi cuốn vài trăm trang ≈ vài MB chữ + chỉ mục). R2 10 GB chứa tệp PDF gốc thoải mái hơn nhiều.

## Sao lưu dữ liệu

Xuất toàn bộ D1 ra file SQL để cất giữ:

```bash
npx wrangler d1 export tra-cuu-sach-db --remote --output=sao-luu.sql
```

Khôi phục khi cần: `npx wrangler d1 execute tra-cuu-sach-db --remote --file=sao-luu.sql`
(nên thử trên một D1 trống trước). Tệp gốc trên R2 xem/tải trong Cloudflare Dashboard → R2 → `tra-cuu-sach-files`.

## Đổi model Gemini

Tên model nằm trong `wrangler.jsonc` (`GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`). Google đổi tên model thì sửa 2 dòng đó rồi `npm run deploy` lại, không cần sửa code. Nếu chưa đặt `GEMINI_API_KEY`, app vẫn tra được nhưng trả **đoạn trích trực tiếp từ sách** kèm nguồn thay vì câu trả lời do AI soạn.

## Khác biệt so với bản Node cũ

- Bóc PDF và lập chỉ mục tên thuốc chuyển từ máy chủ sang **trình duyệt của admin** lúc nạp sách (có thanh tiến trình). Máy admin yếu vẫn nạp được, chỉ lâu hơn.
- Không còn nạp sách tự động từ thư mục `server_data/seed_docs`; mọi sách đều nạp qua trang quản trị.
- Toàn văn sách không lưu thành 1 cục trong cơ sở dữ liệu (giới hạn 1 MB/dòng của D1) mà dựng lại từ các đoạn khi admin mở sửa — sách rất dày mở sửa sẽ chậm hơn bản cũ.
- Chấm điểm đoạn sách và gợi ý thuốc giữ nguyên logic chính, nhưng tập ứng viên được lọc bằng SQL trước cho nhẹ CPU; trường hợp hiếm có thể khác bản cũ đôi chút.
