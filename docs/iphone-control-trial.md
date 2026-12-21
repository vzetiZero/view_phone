# Chạy thử iphone-control: Mac mini + 2 iPhone XS Max (iOS 18)

Mục tiêu: điều khiển 2 iPhone từ trình duyệt trên máy Windows, rồi đánh giá xem đã đủ dùng chưa.
Dựa trên tài liệu `iphone-control` bản 0.5.3. Mọi lệnh chạy trên **Mac mini**, bằng tài khoản thường, **không dùng `sudo`**.

Vì máy chạy iOS 18 nên mọi thao tác đi qua WebDriverAgent (WDA). Công cụ tự ký WDA bằng Apple ID miễn phí và tự ký lại trước khi hết hạn 7 ngày.

> Dự án ghi rõ **chưa kiểm chứng trên Mac với nhiều thiết bị cùng lúc**. Phần B dưới đây là chỗ dễ gặp lỗi nhất, gặp lỗi gì thì ghi lại.

## Chuẩn bị

- Một **Apple ID riêng** cho việc này, đã bật xác thực hai lớp. Không dùng Apple ID chính của bạn.
- Mac mini cắm điện, cùng mạng LAN với máy Windows.
- Cáp Lightning có truyền dữ liệu, mỗi máy một sợi. Cắm thẳng vào Mac, chưa dùng hub.
- Trên mỗi iPhone:
  - Cài đặt → Màn hình & Độ sáng → Tự động khóa: **Không bao giờ**.
  - Cài đặt → Pin → Tình trạng pin & Sạc: tắt **Sạc pin được tối ưu hóa**, để sạc ổn định khi cắm lâu.
- Mac: tạm tắt chế độ ngủ khi chạy lâu (`caffeinate -i` trong một cửa sổ Terminal để mở).

## Phần A: iPhone thứ nhất (khoảng 20 phút)

Chỉ cắm **iPhone 1**, mở khóa máy.

**1. Cài đặt**

```bash
curl -fsSLo iphone-control-install.sh https://github.com/Derrors/iphone-control/releases/latest/download/install.sh && sh iphone-control-install.sh
```

Nếu báo lỗi "requires OpenSSL 3" (macOS chỉ có LibreSSL; Homebrew không còn cài trên Mac Intel), dùng `./install.sh` của View Phone: nó chạy đúng bộ cài này, kiểm chữ ký Ed25519 bằng Node.js thay cho OpenSSL 3.

**2. Thiết lập theo hướng dẫn**

```bash
iphone-control
```

Lần lượt các bước:

| Bước | Bạn làm gì |
|---|---|
| Ngôn ngữ | Chọn English (hoặc 中文) |
| Proxy | Bỏ trống, nhấn Enter |
| Dịch vụ nền | Nhấn Enter |
| Ghép đôi | Trên iPhone chọn **Tin cậy**, nhập mật mã |
| Chế độ nhà phát triển | Cài đặt → Quyền riêng tư & Bảo mật → Chế độ nhà phát triển → bật, khởi động lại, mở khóa và chọn **Bật** |
| Apple ID | Nhập Apple ID riêng, mật khẩu và mã hai lớp ngay trong Terminal (mật khẩu không bị lưu xuống ổ cứng) |
| Ký và cài WDA | Giữ máy mở khóa |
| Chờ WDA | Trên iPhone: Cài đặt → Cài đặt chung → **Quản lý VPN & Thiết bị** → tin cậy Apple ID của bạn. Nếu hỏi mật mã cho "XCTest" thì nhập |
| Tự mở khóa, thông báo | Bỏ qua lần này |
| Đăng ký MCP | Bỏ qua (chỉ cần khi cho AI điều khiển) |
| Wi-Fi | Bỏ qua lần này, dùng cáp cho ổn định |

Xong khi Terminal hiện **All set**. Kiểm tra:

```bash
iphone-control status
iphone-control doctor
```

**3. Mở trang điều khiển cho máy Windows**

Bật chế độ mạng LAN rồi cài viewer thành dịch vụ chạy nền:

```bash
echo 'IPHONE_CONTROL_VIEWER_LAN=1' >> ~/.config/iphone-control/env
iphone-control service viewer install
iphone-control service status        # ghi lại dấu vân tay SHA-256 của chứng chỉ
iphone-control viewer token add windows-pc
```

Trên máy Windows mở `https://<IP Mac mini>:8200/?token=...` theo đường link lệnh cuối in ra.
- Trình duyệt sẽ cảnh báo chứng chỉ tự ký. Kiểm tra dấu vân tay SHA-256 trùng với dòng `service status` rồi mới bấm tiếp tục.
- Token như chìa khóa, đừng dán vào chat hay gửi người khác.

Thử: chạm mở Cài đặt, vuốt lên xuống, gõ chữ vào ô tìm kiếm, bấm Home.

## Phần B: thêm iPhone thứ hai

**1. Cài WDA cho máy 2.** Cắm **iPhone 2**, mở khóa, chọn Tin cậy.

```bash
iphone-control devices                    # ghi lại UDID của cả hai máy
iphone-control select <UDID máy 2>
iphone-control setup --reconfigure        # chọn Phone: ghép đôi, chế độ nhà phát triển, ký và cài WDA
```

Trên iPhone 2 cũng làm bước **Quản lý VPN & Thiết bị → tin cậy** như máy 1.

**2. Trả máy 1 về instance mặc định, giao máy 2 cho instance riêng**

```bash
iphone-control select <UDID máy 1>
iphone-control instance add xs2 --device <UDID máy 2>
iphone-control instance list              # mặc định: máy 1, cổng 8200 · xs2: máy 2, cổng 8201
```

**3. Mở trang máy 2:** `https://<IP Mac mini>:8201/`. Dùng chung token, nhưng phải đăng nhập riêng cho cổng này.

Nếu cổng 8201 không mở được từ máy Windows thì kiểm tra trên Mac mini:

```bash
iphone-control --instance xs2 status
```

## Đánh giá

| Tiêu chí | Đạt? | Ghi chú |
|---|---|---|
| Hai máy chạy cùng lúc, mỗi máy một tab | | |
| Chạm, vuốt, gõ từ máy Windows, độ trễ chấp nhận được | | Hình mượt không, trễ khoảng bao nhiêu? |
| Rút cáp máy 1, máy 2 vẫn chạy | | |
| Cắm lại máy 1, tự kết nối lại | | |
| Chạy 30 phút không phải khởi động lại | | |
| Máy nóng tới mức nào, Mac mini dùng bao nhiêu RAM/CPU | | Xem Activity Monitor |
| Sau 7 ngày vẫn chạy (tự ký lại) | | Kiểm tra bằng `iphone-control status` |

**Kết luận:**
- Đạt và 2 tab là đủ → dùng luôn, chưa cần viết gì.
- Đạt nhưng muốn xem nhiều máy trên một trang → viết View Phone (TypeScript) theo bản thiết kế.
- Lỗi khi chạy 2 máy → gửi kết quả `iphone-control doctor` và `iphone-control instance list` để tìm nguyên nhân.

## Khi cần gỡ

```bash
iphone-control instance remove xs2
sh iphone-control-install.sh --uninstall
rm -rf ~/.local/share/iphone-control ~/.config/iphone-control   # xóa cả phiên Apple ID và WDA đã ký
```

Sau đó xóa app WebDriverAgent trên từng iPhone.
