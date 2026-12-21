# Chạy thử GADS trên Mac mini

Mục tiêu: trong khoảng một buổi, biết GADS có thay được View Phone không.
Dựa trên tài liệu GADS bản v6.1.0 (2026-10-04). Mọi lệnh chạy trên **Mac mini**, không chạy trên máy Windows.

## Cần chuẩn bị

- Mac mini M4, cùng mạng LAN với máy bạn dùng để xem.
- 2 iPhone XS Max, iOS 18 (bản cuối của dòng này, nên luôn phải dùng WebDriverAgent). Cáp có truyền dữ liệu.
- Xcode (để ký WebDriverAgent) và một Apple ID. Nên dùng Apple ID riêng cho việc này.
- Docker Desktop (để chạy MongoDB).

## Bước 1: Chuẩn bị iPhone (mỗi máy)

1. Cài đặt → Quyền riêng tư & Bảo mật → **Chế độ nhà phát triển**: bật, máy sẽ khởi động lại.
2. Cài đặt → Màn hình & Độ sáng → **Tự động khóa: Không bao giờ**. GADS bắt buộc bước này: màn hình khóa là mất kết nối.
3. Cắm vào Mac mini, chọn **Tin cậy**.

## Bước 2: MongoDB

```bash
docker run -d --restart=always --name mongodb -p 127.0.0.1:27017:27017 mongo:6.0
```

`127.0.0.1:` giữ MongoDB chỉ trong Mac mini. Tài liệu GADS mở cho cả mạng, không cần cho bản chạy thử.

## Bước 3: Tải GADS

Tải `gads-mac-arm64.zip` từ https://github.com/shamanec/GADS/releases (bản v6.1.0), giải nén vào ví dụ `~/GADS`.

```bash
cd ~/GADS
xattr -dr com.apple.quarantine .   # macOS chặn file tải về chưa ký; chỉ chạy với file tải từ trang release trên
```

## Bước 4: Ký WebDriverAgent (bước khó nhất)

GADS chỉ chạy với bản WebDriverAgent của tác giả: https://github.com/shamanec/WebDriverAgent

1. `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`
2. Mở `WebDriverAgent.xcodeproj` → target `WebDriverAgentRunner` → **Signing & Capabilities**:
   - bật Automatically manage signing, chọn Team (Apple ID của bạn);
   - đặt Bundle Identifier riêng, ví dụ `com.tenban.WebDriverAgentRunner`, và **ghi lại**.
3. Chọn iPhone đang cắm làm đích → Product → Clean Build Folder → **Build For Testing**.
4. Đóng gói (dùng `ditto`, không dùng `zip`):

```bash
cd ~/Library/Developer/Xcode/DerivedData/WebDriverAgent-*/Build/Products/Debug-iphoneos
mkdir Payload
ditto WebDriverAgentRunner-Runner.app Payload/WebDriverAgentRunner-Runner.app
ditto -c -k --sequesterRsrc --keepParent Payload ~/Downloads/WebDriverAgent-signed.ipa
```

Lưu ý: với Apple ID miễn phí, chữ ký chỉ có hiệu lực khoảng 7 ngày và mỗi iPhone phải được cắm vào lúc build. Muốn chạy lâu dài thì cần tài khoản Apple Developer trả phí ($99/năm). Đây là một tiêu chí đánh giá bên dưới.

## Bước 5: Chạy Hub

```bash
cd ~/GADS
./GADS hub --host-address=<IP LAN của Mac mini> --port=10000 --auth=true
```

Mở `http://<IP Mac mini>:10000` từ máy Windows. Đăng nhập admin và **đổi mật khẩu admin ngay** (Admin → Users).

Trong Admin:
1. **Files**: tải lên `WebDriverAgent-signed.ipa`.
2. **Providers**: tạo provider, ví dụ nickname `macmini`. Tắt Appium nếu chỉ cần điều khiển bằng tay.
3. **Devices**: thêm từng iPhone (UDID, gán vào provider `macmini`, WDA bundle ID như bước 4).

Lấy UDID: cắm iPhone, mở Finder, bấm vào dòng thông tin dưới tên máy cho tới khi hiện UDID.

## Bước 6: Chạy Provider (terminal thứ hai)

```bash
cd ~/GADS
./GADS provider --nickname=macmini --hub=http://<IP Mac mini>:10000 --log-level=debug
```

Nếu máy hiện "live" mà không vào được: đọc `macmini/provider.log` và log của từng thiết bị trong thư mục đó.

## Bước 7: Đánh giá (so với những gì View Phone cần)

| Tiêu chí | Đạt? | Ghi chú |
|---|---|---|
| Thấy được nhiều iPhone cùng lúc trên một trang | | Hay phải mở từng máy? |
| Chạm, vuốt, gõ chữ trên trình duyệt, độ trễ chấp nhận được | | Thử cả qua LAN từ máy Windows |
| Mỗi máy một người điều khiển (đặt chỗ máy) | | |
| Có tài khoản chỉ xem | | |
| Rút cáp một máy, máy kia không bị ảnh hưởng | | |
| Chạy ổn 30 phút không phải khởi động lại | | |
| Chi phí ký WDA chấp nhận được (7 ngày hoặc $99/năm) | | |
| Mac mini còn dư RAM/CPU khi chạy 2 máy | | Xem Activity Monitor |

**Hạn chế đã biết từ trước:**
- Giao diện web của GADS (`hub-ui`) là mã đóng, đã làm rối mã, nên **không sửa giao diện được**.
- iOS đi qua WebDriverAgent và MJPEG. WebRTC cho iOS vẫn là thử nghiệm.

## Phụ lục: chạy thuần trên Windows (khó hơn, không khuyên dùng để thử lần đầu)

GADS có bản `gads-win.zip` và hỗ trợ iOS trên Windows ở mức "hạn chế". Những gì khác so với Mac:

| Việc | Trên Windows |
|---|---|
| Kết nối iPhone | Cài **iTunes** (Microsoft Store). Máy này hiện chưa có |
| MongoDB | Không cần Docker: cài MongoDB Community bản 6.0 cho Windows (file .msi) |
| Ký WebDriverAgent | Không có Xcode. Tải `WebDriverAgent.ipa` dựng sẵn từ bản fork của shamanec, rồi ký lại bằng `zsign` với chứng chỉ `.p12` + file `.mobileprovision`. Lấy được hai file này mà không có Mac thường đòi tài khoản Apple Developer trả phí |
| iOS 17.0–17.3 | Phải xóa các thư mục `XC*.framework` trong gói rồi ký lại |
| Chạy | `GADS.exe hub ...` và `GADS.exe provider ...`, cùng tham số như trên Mac |

Nút thắt là bước ký WDA, không phải bản thân GADS. Nếu đã có tài khoản Apple Developer trả phí thì Windows là phương án khả thi.

`iphone-control` không có bản Windows. Chạy qua WSL2 (chuyển USB vào Linux bằng `usbipd`) là cách không chính thức, tài liệu của dự án không hỗ trợ.

**Kết luận:**
- Đạt hầu hết tiêu chí → dùng GADS, bỏ việc tự viết.
- Thiếu lưới xem nhiều máy, hoặc vướng ký WDA → quay lại bản thiết kế View Phone (`iphone-control`, trên iOS 27+ không cần WDA).
