# View Phone: bản thiết kế

Ngày: 2026-12-20, cập nhật 2026-12-21. Trạng thái: **đã duyệt** (người dùng: "Viết View Phone bằng TypeScript luôn, tôi cần kết nối view phone qua mạng wifi chung").

## Mục đích

Một trang web xem màn hình nhiều iPhone thật cùng lúc, và điều khiển bằng tay từng máy ngay trên trang đó.

**Đã chốt với người dùng:** cần cả xem và điều khiển. Máy chủ là Mac mini M4 (16GB RAM, SSD 256GB).

**Thiết bị (2026-12-21):** 2 iPhone XS Max, iOS 18. Đây là bản iOS cuối của dòng máy này, nên không dùng được đường iOS 27 không cần WDA. Mọi máy đi qua WebDriverAgent, `iphone-control` tự ký bằng Apple ID miễn phí. Hướng dẫn chạy thử `iphone-control`: `docs/iphone-control-trial.md`.

## Phạm vi

**Làm**
- Lưới nhiều iPhone: ảnh thu nhỏ, tên máy, trạng thái kết nối. (Pin: viewer không trả về trong `/api/info`, để sau.)
- Phóng to một máy để chạm, vuốt, nhấn giữ, gõ chữ, bấm Home/Khóa, tải ảnh màn hình.
- **Truy cập qua Wi-Fi chung:** máy tính, điện thoại cùng mạng nội bộ mở View Phone bằng HTTPS.
- **iPhone nối Mac mini qua Wi-Fi:** do `iphone-control wifi on` lo, View Phone không phân biệt cáp hay Wi-Fi.
- Đăng nhập, với hai quyền: điều khiển và chỉ xem.

**Không làm**
- Tự động like, comment, kết bạn, nhắn tin, hoặc quản lý dàn tài khoản mạng xã hội.
- Giả lập hành vi người, xoay IP, hoặc cách né hệ thống phát hiện của nền tảng.
- Phát một thao tác tới nhiều máy cùng lúc, ghi và phát lại thao tác, hẹn giờ thao tác.
- Mở ra Internet. Muốn dùng từ xa thì qua mạng riêng như Tailscale.

## Ràng buộc từ `iphone-control` (đọc mã nguồn, bản 0.5.3)

| Điều đã xác nhận | Ảnh hưởng |
|---|---|
| Mỗi iPhone cần một instance, có cổng viewer riêng | View Phone gom nhiều cổng về một trang |
| Trang viewer cấm nhúng (`frame-ancestors 'none'`) | Không dùng iframe được, phải gọi API qua server trung gian |
| API nhận `Authorization: Bearer <token>` | Server giữ token, trình duyệt không bao giờ thấy |
| Có sẵn `/api/tap`, `/api/swipe`, `/api/long_press`, `/api/touch`, `/api/type`, `/api/button` | Không phải tự viết phần điều khiển |
| Lệnh theo tọa độ phải kèm mã thiết bị và mã khung hình (`view`) | Màn hình vừa đổi thì lệnh cũ bị từ chối, trang phải báo rõ |
| Có token chỉ xem (`--read-only`) | Dùng cho phần lấy hình và trạng thái |
| Không có API GET chụp màn hình; `/stream` phát MJPEG (iOS 17–26 qua WDA) | Mỗi máy một luồng `/stream`, server tách khung JPEG mới nhất làm ảnh thu nhỏ và phát lại cho màn hình phóng to |
| `/api/info` trả `display {id, width, height, rotation}`, `udid`, `state` | Tọa độ chạm tính theo `display` (đơn vị point); `view` = `display.id` |
| Lệnh gửi kèm `X-Ictl-Device: <udid>` và JSON | Server tự gắn, trình duyệt không chọn được máy khác |

## Các cách làm đã cân nhắc

1. **Trang riêng, server Node.js trung gian (chọn).** Xem và điều khiển ở cùng một chỗ, đăng nhập một lần, không sửa mã gốc. Đổi lại, phải tự viết phần hiển thị video và đổi tọa độ chuột.
2. **Lưới xem, bấm vào thì mở trang viewer gốc ở tab mới.** Nhanh hơn nhiều và đủ tính năng điều khiển. Đổi lại, phải đăng nhập riêng từng máy và nhảy qua nhiều tab. Đây là phương án dự phòng nếu video ở cách 1 gặp khó.
3. **Sửa thẳng `iphone-control` (Rust).** Tích hợp sâu nhất, nhưng phải tự theo kịp mỗi lần dự án gốc cập nhật.

Cách 1 là đề xuất đã trình bày trong cuộc trò chuyện. Duyệt tài liệu này là chốt cách 1.

## Kiến trúc

```
Trình duyệt ──đăng nhập──> View Phone (Node.js, Mac mini)
                              ├─ 127.0.0.1:8200 ─ instance 1 ─ iPhone 01
                              ├─ 127.0.0.1:8201 ─ instance 2 ─ iPhone 02
                              └─ ...
```

- **Danh sách máy:** file cấu hình trên server gồm mã máy, tên hiển thị, UDID và cổng. Trình duyệt chỉ gửi mã máy, không gửi được địa chỉ tùy ý.
- **Bộ kết nối viewer:** phần duy nhất biết API của `iphone-control`. Dự án gốc đổi API thì chỉ sửa ở đây. Khóa phiên bản `iphone-control` đã kiểm thử.
- **Bộ lấy ảnh lưới:** lấy luân phiên, mỗi máy khoảng 1–2 giây một ảnh, chỉ chạy khi có người xem. Giữ ảnh mới nhất trong RAM, không ghi ổ cứng.
- **Bộ điều khiển:** chỉ chuyển tiếp các lệnh trong danh sách cho phép. `/mcp` và `/api/agent/*` không được mở ra.
- **Giao diện:** lưới và màn hình phóng to, dùng được trên máy tính và máy tính bảng.

## Quy tắc hoạt động

- Mỗi người xem chỉ phóng to một máy một lúc. Đóng màn hình phóng to thì dừng video ngay.
- Mỗi iPhone chỉ một người điều khiển tại một thời điểm. Người khác vẫn xem được và thấy ai đang điều khiển. Quyền này tự nhả khi đóng trang hoặc sau 60 giây không thao tác.
- Quyền "chỉ xem" được kiểm tra trên server, không chỉ ẩn nút.
- Một máy lỗi không ảnh hưởng máy khác. Ô đó hiện "Mất kết nối", "Đang khóa" hoặc "Cần ký lại", kèm thời điểm của ảnh cuối.
- Lệnh chạm thất bại không tự gửi lại, vì có thể thành chạm hai lần.
- Không ghi nội dung gõ chữ vào log.
- Server nghe trên mạng nội bộ qua **HTTPS** (chứng chỉ tự ký, tạo lần đầu chạy) và chỉ nhận kết nối từ địa chỉ riêng (10/8, 172.16/12, 192.168/16, 100.64/10, loopback). Cần chạy chỉ trong máy thì đặt `host: 127.0.0.1`.
- Đăng nhập bằng tên và mật khẩu (băm scrypt), cookie HttpOnly + Secure + SameSite=Strict. Lệnh POST phải là JSON và cùng nguồn (Origin).
- Phiên bản đầu chỉ điều khiển khi màn hình **dọc**; xoay ngang thì trang báo và vẫn xem được.

## Các bước

| Bước | Kết quả | Đạt khi |
|---|---|---|
| 0. Thử 1 iPhone | Viewer gốc chạy trên Mac mini. Chốt nguồn ảnh thu nhỏ và định dạng video theo phiên bản iOS | Thấy hình, chạm đúng chỗ, lấy được 1 ảnh mỗi 2 giây trong 30 phút |
| 1. Lưới xem | Trang hiện từ 2 iPhone trở lên | Rút cáp một máy, máy kia vẫn cập nhật |
| 2. Điều khiển | Phóng to, chạm, vuốt, gõ, nút Home/Khóa | Chạm đúng vị trí ở cả màn hình dọc và ngang |
| 3. Đăng nhập và quyền | Hai quyền, khóa một người điều khiển | Tài khoản chỉ xem gửi lệnh thì bị server từ chối |
| 4. Đo tải | Tăng dần số máy, đo RAM, CPU, độ trễ | Có con số thực tế thay cho ước lượng 10–12 máy |

Kiểm thử tự động dùng viewer giả lập, nên phần lớn code viết và chạy thử được trên Windows. Bước 0, bước 4 và kiểm tra cuối của bước 2 cần Mac mini và iPhone thật.

## Để người viết code quyết định

**Đã chọn khi viết (2026-12-21):** Node.js 22+ chạy thẳng file TypeScript (không cần bước build cho server); giao diện TypeScript biên dịch bằng `tsc`; không dùng framework web; phụ thuộc duy nhất lúc chạy là `selfsigned` để tạo chứng chỉ. Phiên đăng nhập giữ trong RAM (khởi động lại thì đăng nhập lại). Viewer giả lập chỉ nằm trong `test/` cho kiểm thử tự động; ứng dụng và hướng dẫn chỉ nối iPhone thật.
