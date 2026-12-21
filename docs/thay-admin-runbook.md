# Runbook: thay tài khoản admin demo bằng admin mới

Bối cảnh: mật khẩu của 3 tài khoản seed (`koc@`, `business@`, `admin@demo.vn`) từng bị hardcode trong
`seed.ts` và nằm trong lịch sử git của repo public. Admin hiện tại trên production là `admin@demo.vn`,
được hệ thống đánh dấu là tài khoản demo nên **không đổi được mật khẩu qua giao diện**.

Script `back-end/src/scripts/replace-admin.ts`:

- Tạo một admin mới (id mới, không bị đánh dấu demo) với email/mật khẩu bạn chọn.
- Chuyển thông báo (`notifications`) của admin cũ sang admin mới.
- **Không** đổi lịch sử: `audit_log.actor`, `booking_video_submissions.reviewed_by`,
  `partner_members.assigned_by`, `lead_activities.actor_id` vẫn ghi admin cũ.
- **Không** chuyển `push_subscriptions` (gắn với trình duyệt đã đăng ký). Admin mới tự bật lại thông báo.
- **Không** đụng tới admin cũ. Khóa admin cũ là bước riêng, làm sau khi đã kiểm tra admin mới.
- Mặc định chạy thử: mọi thay đổi nằm trong 1 transaction và bị rollback. Chỉ ghi khi có `--apply`.
- Chạy lại nhiều lần an toàn: không tạo admin thứ hai, không đổi mật khẩu admin đã tạo, chỉ chuyển
  thêm thông báo mới phát sinh cho admin cũ.

Các màn hình admin hiển thị dữ liệu theo vai trò, nên admin mới thấy toàn bộ booking, ví, payout, KOC…
ngay sau khi tạo. Thông báo mới cho admin được gửi tới mọi admin đang active.

## Điều kiện

- PR chứa script đã được merge và deploy (có `back-end/dist/scripts/replace-admin.js` trên server).
- Mật khẩu admin mới: ít nhất 14 ký tự, không phải mật khẩu phổ biến. Lưu trong trình quản lý mật khẩu.
- Tên admin mới không trùng tên tài khoản demo (`Admin NetViet`, `Cocoon`, `Nguyễn Thu Hà`).

## 1. Backup trước

```bash
backup_dir="/home/ubuntu/koc-viet-backups/$(date -u +%Y%m%dT%H%M%SZ)-replace-admin"
mkdir -p "$backup_dir"
docker exec koc-viet-postgres pg_dump -U postgres -d koc_viet -Fc > "$backup_dir/postgresql.dump"
ls -lh "$backup_dir"
```

## 2. Nhập thông tin (mật khẩu nhập ẩn, không lưu vào lịch sử shell)

```bash
cd /var/www/koc-viet/back-end
export OLD_ADMIN_EMAIL='admin@demo.vn'
export NEW_ADMIN_EMAIL='ten-ban@congty.vn'      # thay bằng email thật của bạn
export NEW_ADMIN_NAME='Quản trị KOC Việt'       # thay bằng tên hiển thị
read -rs -p 'Mật khẩu admin mới: ' NEW_ADMIN_PASSWORD; echo; export NEW_ADMIN_PASSWORD
```

Script đọc `DATABASE_URL` từ `back-end/.env`. Không cần và không nên in file này.

## 3. Chạy thử

```bash
node dist/scripts/replace-admin.js
```

Kết quả mong đợi: dòng `CHẠY THỬ (đã rollback…)`, `tạo admin mới: có`, và số thông báo sẽ chuyển.
Nếu báo lỗi, dừng lại và gửi nội dung lỗi (script không in mật khẩu).

## 4. Chạy thật

```bash
node dist/scripts/replace-admin.js --apply
unset NEW_ADMIN_PASSWORD OLD_ADMIN_EMAIL NEW_ADMIN_EMAIL NEW_ADMIN_NAME
```

Ghi lại `admin mới id` và `admin cũ id` in ra.

## 5. Kiểm tra

```bash
docker exec koc-viet-postgres psql -U postgres -d koc_viet -c \
  "SELECT role,status,COUNT(*) FROM users WHERE role='admin' GROUP BY 1,2;"
docker exec koc-viet-postgres psql -U postgres -d koc_viet -c \
  "SELECT action,ref,detail,created_at FROM audit_log WHERE action='admin.replace' ORDER BY created_at DESC LIMIT 3;"
```

Trên trình duyệt (cửa sổ ẩn danh), đăng nhập bằng email admin mới và kiểm tra:

- [ ] Đăng nhập được, vào được trang quản trị.
- [ ] Thấy danh sách booking, KOC, doanh nghiệp, payout/ví như trước.
- [ ] Thấy các thông báo cũ.
- [ ] Đổi mật khẩu trong tài khoản được (admin mới không phải tài khoản demo).
- [ ] Bật lại thông báo đẩy trên trình duyệt của bạn nếu cần.

## 6. Rà soát truy cập trái phép (khuyến nghị)

Mật khẩu cũ bị lộ từ commit đầu tiên (13/08/2026). Xem các hành động admin cũ đã làm, gom theo loại:

```bash
docker exec koc-viet-postgres psql -U postgres -d koc_viet -c \
  "SELECT action, COUNT(*), to_timestamp(MIN(created_at)), to_timestamp(MAX(created_at))
     FROM audit_log WHERE actor='<id admin cũ>' GROUP BY action ORDER BY 2 DESC;"
```

Đối chiếu với những gì đội thật sự đã làm. Hành động lạ (duyệt payout, đổi trạng thái thanh toán,
xem giấy tờ định danh…) cần báo chủ dự án ngay.

## 7. Bước sau, chưa làm

Sau khi bạn xác nhận admin mới hoạt động ổn:

- Khóa admin cũ: `status='locked'`, tăng `session_version` để đăng xuất mọi phiên, đặt mật khẩu ngẫu nhiên.
- Cân nhắc đặt `DEMO_ACCOUNTS_ENABLED=false` trong `back-end/.env` production rồi
  `pm2 restart koc-viet-api --update-env`. Việc này chặn đăng nhập của cả 3 tài khoản demo
  (kể cả admin cũ). **Chỉ làm sau khi admin mới đã đăng nhập được**, nếu không sẽ mất quyền admin.

## Hoàn tác

Script không xóa hay sửa admin cũ, nên admin cũ vẫn đăng nhập được như trước. Nếu cần hoàn tác:

```sql
-- Trả thông báo về admin cũ
UPDATE notifications SET user_id='<id admin cũ>' WHERE user_id='<id admin mới>';
-- Vô hiệu hóa admin mới (giữ dòng để audit_log còn tham chiếu được)
UPDATE users SET status='locked', locked_reason='rollback replace-admin',
  session_version=session_version+1, updated_at=EXTRACT(EPOCH FROM now())::int
WHERE id='<id admin mới>';
```

Hoặc khôi phục từ file backup ở bước 1 (sẽ mất mọi dữ liệu phát sinh sau thời điểm backup).
