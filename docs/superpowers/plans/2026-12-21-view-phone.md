# View Phone Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Một trang web HTTPS trong mạng nội bộ: xem lưới nhiều iPhone và điều khiển bằng tay từng máy, qua các viewer của `iphone-control`.

**Architecture:** Server Node.js (TypeScript chạy thẳng bằng type stripping) giữ token của từng viewer, mở một luồng MJPEG `/stream` cho mỗi máy khi có người xem, tách khung mới nhất làm ảnh thu nhỏ và phát lại cho màn hình phóng to. Lệnh chạm đi qua server, server gắn `X-Ictl-Device` và `view`. Giao diện TypeScript biên dịch bằng `tsc`, không framework.

**Tech Stack:** Node.js ≥ 22.18 (type stripping), TypeScript 7 (chỉ để kiểm kiểu và biên dịch giao diện), `node:test`, `selfsigned` (chứng chỉ tự ký).

**Spec:** `docs/superpowers/specs/2026-12-20-view-phone-design.md`

## Global Constraints

- Không có tính năng tự động hóa, phát lệnh nhiều máy, ghi/phát lại thao tác, hẹn giờ.
- Chỉ chuyển tiếp: `/api/info`, `/stream`, và các lệnh `tap`, `swipe`, `long_press`, `type`, `button`. Không mở `/mcp`, `/api/agent/*`.
- HTTPS; chỉ nhận kết nối từ loopback, 10/8, 172.16/12, 192.168/16, 100.64/10, link-local, IPv6 ULA.
- Mỗi máy một người điều khiển; tự nhả sau 60 giây không thao tác.
- Quyền `viewer` (chỉ xem) bị server từ chối mọi lệnh.
- Không ghi nội dung gõ chữ vào log. Lệnh chạm lỗi không tự gửi lại.
- Điều khiển chỉ khi màn hình dọc (`display.rotation === 0`).

## Review Focus

- Viewer upstream tắt/khởi động lại giữa chừng → ô máy báo "Mất kết nối", tự nối lại, máy khác không ảnh hưởng (test trong Task 3).
- Màn hình đổi (`display.id` khác) giữa lúc người dùng chạm → 409 với thông báo rõ, không gửi lệnh (Task 4).
- Người thứ hai cố điều khiển máy đang có người giữ → 409 nêu tên người giữ (Task 4).
- Khung MJPEG bị cắt ngang giữa hai lần đọc → parser ghép đúng (Task 2).
- Cookie phiên bị đánh cắp từ trang khác (CSRF) → POST khác Origin bị 403 (Task 5).

---

## File Structure

```
package.json, tsconfig.json, client/tsconfig.json, .gitignore
viewphone.config.example.json
src/config.ts        đọc và kiểm tra cấu hình
src/mjpeg.ts         MjpegParser: tách khung JPEG từ multipart
src/upstream.ts      ViewerClient: gọi API một viewer iphone-control
src/device-hub.ts    DeviceHub: luồng, khung mới nhất, trạng thái, khóa điều khiển
src/auth.ts          băm mật khẩu, phiên, giới hạn đăng nhập sai
src/net.ts           kiểm tra địa chỉ mạng riêng
src/server.ts        định tuyến HTTP
src/main.ts          khởi động HTTPS
tools/add-user.ts    thêm người dùng vào cấu hình
test/helpers/fake-viewer.ts viewer giả lập, CHỈ dùng trong test tự động (ứng dụng luôn nối iPhone thật)
client/app.ts        giao diện; public/index.html, public/style.css
test/*.test.ts
```

### Task 1: Khung dự án và cấu hình
**Files:** `package.json`, `tsconfig.json`, `src/config.ts`, `test/config.test.ts`
**Produces:** `loadConfig(path: string): Config`; `Config = { listen: {host: string, port: number}, devices: DeviceConfig[], users: UserConfig[], tlsDir: string }`; `DeviceConfig = { id: string, name: string, url: string, token: string }`; `UserConfig = { name: string, role: 'operator'|'viewer', password: string /* scrypt$salt$hash */ }`.
- [ ] Test: cấu hình thiếu `devices`, `id` trùng, `id` không khớp `^[a-z0-9-]{1,32}$`, `url` không phải http(s) → ném lỗi nêu trường. Mặc định `listen = {host:'0.0.0.0', port: 8443}`.
- [ ] Viết `loadConfig`, chạy `npm test` → PASS.

### Task 2: MjpegParser
**Files:** `src/mjpeg.ts`, `test/mjpeg.test.ts`
**Produces:** `class MjpegParser { constructor(contentType: string); push(chunk: Buffer): Buffer[] }`; `boundaryOf(contentType: string): string | null`.
- [ ] Tests: 3 khung trong 1 chunk → 3 Buffer bắt đầu `FF D8`; một khung cắt làm 2 chunk → trả ra đủ ở lần push thứ hai; có/không có `Content-Length`; boundary có/không có tiền tố `--`; bộ đệm vượt 8 MB thì bỏ và đọc lại từ boundary kế tiếp.
- [ ] Cách làm: tìm `--boundary`, bỏ header tới `\r\n\r\n`, nếu có `Content-Length` lấy đúng số byte, không thì lấy tới boundary kế.

### Task 3: ViewerClient và DeviceHub (xem)
**Files:** `src/upstream.ts`, `src/device-hub.ts`, `test/device-hub.test.ts`, `test/helpers/fake-viewer.ts`
**Consumes:** `MjpegParser`, `DeviceConfig`.
**Produces:** `ViewerClient.info(): Promise<ViewerInfo>`, `ViewerClient.openStream(signal): Promise<{contentType, body: ReadableStream}>`, `ViewerClient.act(name, body, udid): Promise<{status:number, ok:boolean, message?:string}>`; `ViewerInfo = { udid: string, device: string|null, state: string, display: {id:string,width:number,height:number,rotation:number}|null }`. `DeviceHub.watch(): () => void` (giữ luồng mở, trả hàm hủy), `DeviceHub.latest(): {jpeg: Buffer, at: number}|null`, `DeviceHub.subscribe(fn: (jpeg)=>void): () => void`, `DeviceHub.status(): DeviceStatus`.
- [ ] Tests với `fake-viewer` trên cổng ngẫu nhiên: watch → có khung trong 2 s; tắt fake → `status().online === false` và `error` có nội dung; bật lại → tự nối lại (lùi 1→2→5→10 s); hủy hết người xem 10 s → đóng luồng.

### Task 4: Khóa điều khiển và lệnh
**Files:** `src/device-hub.ts`, `test/control.test.ts`
**Produces:** `DeviceHub.claim(user: string, session: string): ClaimResult`, `release(session)`, `act(session, req: ActionRequest): Promise<ActResult>`; `ActionRequest = {type:'tap',x,y,view} | {type:'long_press',x,y,seconds,view} | {type:'swipe',x1,y1,x2,y2,seconds,view} | {type:'type',text,submit?} | {type:'button',button:'home'|'lock'|'volume_up'|'volume_down'}`.
- [ ] Tests: người thứ hai claim → `{ok:false, holder:'an'}`; sau 60 s không thao tác → claim được; `view` khác `display.id` hiện tại → `{status:409}` và fake không nhận lệnh; rotation ≠ 0 với lệnh tọa độ → 409; tọa độ ngoài `[0,width]×[0,height]` → 400; text > 2000 ký tự → 400; lệnh lỗi upstream không gửi lại (fake đếm đúng 1).

### Task 5: Đăng nhập và server HTTP
**Files:** `src/auth.ts`, `src/net.ts`, `src/server.ts`, `src/main.ts`, `tools/add-user.ts`, `test/server.test.ts`
**Produces:** routes: `POST /api/login {name,password}`, `POST /api/logout`, `GET /api/me`, `GET /api/devices`, `GET /api/devices/:id/frame.jpg`, `GET /api/devices/:id/stream`, `POST|DELETE /api/devices/:id/control`, `POST /api/devices/:id/action`, tĩnh `/`, `/app.js`, `/style.css`.
- [ ] Tests: chưa đăng nhập → 401; sai mật khẩu 10 lần/phút → 429; `viewer` POST action → 403; POST có `Origin` khác host → 403; POST không phải JSON → 415; địa chỉ công cộng (`8.8.8.8`) → 403 theo `isPrivateAddress`; `id` máy lạ → 404; header phản hồi có CSP `default-src 'self'` và `X-Content-Type-Options: nosniff`.

### Task 6: Giao diện
**Files:** `client/app.ts`, `client/tsconfig.json`, `public/index.html`, `public/style.css`
- [ ] Màn đăng nhập → lưới (ảnh thu nhỏ 1,5 s/lần, tên, trạng thái, người đang giữ) → bấm vào: màn phóng to dùng `<img src=/stream>`, nút "Điều khiển"/"Nhả", Home, Khóa, ô gõ chữ, tải ảnh. Chuột: nhấn-thả nhanh = tap, giữ ≥ 0,5 s = long_press, kéo ≥ 10 px = swipe. Toạ độ = vị trí trong ảnh × `display.width/height`.
- [ ] Kiểm tra cuối trên Mac mini với 2 iPhone XS Max thật (người dùng không muốn chạy giả lập).

### Task 7: Tài liệu chạy
**Files:** `README.md`
- [ ] Cách chạy trên Mac mini với viewer thật, mở tường lửa, cảnh báo chứng chỉ.
