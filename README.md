# View Phone

Xem và điều khiển bằng tay nhiều iPhone **thật** qua mạng Wi-Fi chung, trên trình duyệt.
View Phone không tự nói chuyện với iPhone: mỗi iPhone cắm vào Mac mini và chạy [`iphone-control`](https://github.com/Derrors/iphone-control), View Phone gom các trang viewer của nó về một trang lưới.

```
Trình duyệt (cùng Wi-Fi) ──HTTPS──> View Phone ──> viewer iphone-control :8200 ── iPhone XS Max 1
                                                └> viewer iphone-control :8201 ── iPhone XS Max 2
```

Làm được: lưới ảnh màn hình của mọi máy; bấm vào một máy để xem trực tiếp; chạm, nhấn giữ, vuốt, gõ chữ, Home/Khóa/Âm lượng; tải ảnh màn hình; tài khoản điều khiển và chỉ xem; mỗi máy một người điều khiển (tự nhả sau 60 giây không thao tác).
Chưa làm: điều khiển khi máy xoay ngang (vẫn xem được), hiển thị pin.

## Cài nhanh trên Mac mini

```bash
git clone https://github.com/vzetiZero/view_phone.git view-phone && cd view-phone
./install.sh      # cài Node.js, iphone-control, View Phone (không cần Homebrew); hỏi token và tạo tài khoản
./start.sh        # chạy View Phone, in địa chỉ https://<IP Mac>:8443 để mở trên máy cùng Wi-Fi
```

`install.sh` chạy lại được nhiều lần, bước nào xong rồi sẽ bỏ qua. Phần ghép đôi iPhone, Apple ID và WebDriverAgent vẫn phải làm bằng tay theo trình thiết lập của iphone-control (mục 1 bên dưới).
Các mục dưới đây là cách làm từng bước, khi cần sửa hoặc chạy View Phone trên Windows.

## 1. Chuẩn bị iPhone trên Mac mini

Làm theo [docs/iphone-control-trial.md](docs/iphone-control-trial.md), phần A và B: mỗi iPhone một instance, viewer máy 1 ở cổng **8200**, máy 2 ở cổng **8201**.
Tạo token cho View Phone (chạy trên Mac mini):

```bash
iphone-control viewer token add viewphone      # in ra token, dùng chung cho mọi instance
```

## 2. Chọn nơi chạy View Phone

| | Cách A: chạy trên Mac mini (khuyên dùng) | Cách B: chạy trên máy Windows |
|---|---|---|
| View Phone nối viewer | `http://127.0.0.1:8200` trong cùng máy | `https://<IP Mac mini>:8200` qua Wi-Fi |
| Cần thêm | Node.js 22.18+ trên Mac | Viewer bật LAN + chép chứng chỉ của Mac sang |
| Máy Windows tắt | Vẫn dùng được từ máy khác | View Phone dừng |

### Cách A: trên Mac mini

```bash
./install.sh                          # cài Node.js 24 (không cần Homebrew), hoặc tự cài từ nodejs.org
cd ~/view-phone                       # thư mục đã chép từ máy Windows (không cần node_modules)
npm ci && npm run build
cp viewphone.config.example.json viewphone.config.json
```

Sửa `viewphone.config.json`: điền `token` cho cả hai máy, giữ `url` là `http://127.0.0.1:8200` và `http://127.0.0.1:8201`.

### Cách B: trên máy Windows

Trên **Mac mini**, cho viewer nghe trong mạng nội bộ:

```bash
grep -q VIEWER_LAN ~/.config/iphone-control/env || echo 'IPHONE_CONTROL_VIEWER_LAN=1' >> ~/.config/iphone-control/env
iphone-control service viewer restart
```

Nếu đã làm bước 3 của hướng dẫn chạy thử (bật LAN **trước** khi `instance add xs2`) thì viewer máy 2 đã nghe LAN sẵn.
Nếu bật LAN sau, viewer của instance `xs2` chỉ đọc lại cấu hình khi khởi động lại: đăng xuất rồi đăng nhập lại Mac mini (instance có tên không có lệnh `service` riêng).
Kiểm tra từ Windows: mở `https://<IP Mac mini>:8201` phải ra trang đăng nhập của iphone-control.

Chép file `~/.local/share/iphone-control/viewer-tls/cert.pem` từ Mac mini sang thư mục View Phone trên Windows, đặt tên `mac-viewer.pem`.
Trên **Windows** (PowerShell, trong thư mục dự án):

```powershell
npm ci; npm run build; Copy-Item viewphone.config.example.json viewphone.config.json
```

Sửa `viewphone.config.json`:

```json
{ "id": "xs1", "name": "XS Max 1", "url": "https://<IP Mac mini>:8200", "token": "<token>", "caFile": "mac-viewer.pem" },
{ "id": "xs2", "name": "XS Max 2", "url": "https://<IP Mac mini>:8201", "token": "<token>", "caFile": "mac-viewer.pem" }
```

`caFile` làm View Phone tin **đúng** chứng chỉ của Mac mini, không tắt kiểm tra chứng chỉ.

## 3. Tạo tài khoản và chạy

```bash
npm run add-user -- an operator       # xem và điều khiển; hỏi mật khẩu (ít nhất 8 ký tự)
npm run add-user -- khach viewer      # chỉ xem
npm start
```

Màn hình in ra địa chỉ để mở trên máy cùng Wi-Fi, ví dụ `https://192.168.1.33:8443`, và dấu vân tay SHA-256 của chứng chỉ.
Lần đầu trình duyệt cảnh báo chứng chỉ tự ký: so dấu vân tay trên cảnh báo với dòng in ra, trùng mới bấm tiếp tục.

Windows sẽ hỏi cho Node.js qua tường lửa: chỉ chọn **mạng riêng (Private)**.
View Phone chỉ nhận kết nối từ địa chỉ trong mạng nội bộ (192.168.x.x, 10.x.x.x, 172.16–31.x.x, Tailscale 100.64/10).

## Cách dùng

- Lưới: mỗi ô là ảnh màn hình mới nhất (1,5 giây/lần) và trạng thái máy. Ảnh mờ đi nghĩa là hơn 10 giây chưa có hình mới.
- Bấm vào một máy → hình trực tiếp. Bấm **Điều khiển** để giữ máy, rồi thao tác ngay trên hình:
  bấm nhanh = chạm, giữ ½ giây = nhấn giữ, kéo = vuốt.
- Đóng cửa sổ hoặc bấm **Nhả quyền điều khiển** để người khác dùng.

| Trạng thái hiện trên ô | Làm gì |
|---|---|
| Mất kết nối tới viewer | Viewer chưa chạy, sai token, hoặc (cách B) sai IP/chứng chỉ: xem dòng lỗi khi rê chuột |
| Cần mở khóa máy | Mở khóa iPhone bằng tay |
| Cần ký lại WebDriverAgent | Trên Mac mini: `iphone-control doctor` |
| Đang khởi động | Chờ 10–60 giây |

## Phát triển

```bash
npm test          # kiểm thử tự động (dùng viewer giả lập trong test/, chỉ để test; ứng dụng luôn nối máy thật)
npm run check     # kiểm kiểu TypeScript
npm run build     # biên dịch giao diện client/app.ts → public/app.js
```

Cần Node.js 22.18 trở lên (chạy thẳng file TypeScript). Cấu hình và chứng chỉ (`viewphone.config.json`, `data/`) không được đưa vào git vì chứa token và khóa riêng.
