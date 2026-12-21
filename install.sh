#!/usr/bin/env bash
# Cài View Phone trên Mac mini. Chạy lại bao nhiêu lần cũng được: bước nào xong rồi sẽ bỏ qua.
#   ./install.sh
set -euo pipefail
cd "$(dirname "$0")"

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33m!  %s\033[0m\n' "$*"; }
die()  { printf '\033[31mx  %s\033[0m\n' "$*"; exit 1; }
ask_yes() { local a; read -r -p "$1 [c/K] " a; [[ "$a" =~ ^[cCyY] ]]; }

[[ "$(uname -s)" == "Darwin" ]] || die "Script này dành cho macOS (Mac mini nối iPhone)."
[[ $EUID -ne 0 ]] || die "Đừng chạy bằng sudo. Chạy: ./install.sh"

# --- 1. Homebrew -------------------------------------------------------------
for p in /opt/homebrew/bin /usr/local/bin; do [[ -x "$p/brew" ]] && eval "$("$p/brew" shellenv)" && break; done
if ! command -v brew >/dev/null; then
  say "Cài Homebrew (sẽ hỏi mật khẩu Mac)"
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  for p in /opt/homebrew/bin /usr/local/bin; do [[ -x "$p/brew" ]] && eval "$("$p/brew" shellenv)" && break; done
  command -v brew >/dev/null || die "Chưa thấy lệnh brew sau khi cài. Mở Terminal mới rồi chạy lại ./install.sh"
fi

# --- 2. Node.js 22.18+ -------------------------------------------------------
node_ok() { command -v node >/dev/null && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)'; }
if ! node_ok; then
  say "Cài Node.js"
  brew install node
  node_ok || die "Node.js vẫn cũ hơn 22.18: $(node -v 2>/dev/null || echo 'không có'). Chạy: brew upgrade node"
fi
echo "Node.js $(node -v)"

# --- 3. iphone-control --------------------------------------------------------
if ! command -v iphone-control >/dev/null; then
  say "Cài iphone-control"
  brew install derrors/tap/iphone-control
  brew services start iphone-control || warn "Chưa bật được dịch vụ nền iphone-control, xem: iphone-control doctor"
fi
echo "iphone-control: $(command -v iphone-control)"

say "Kết nối iPhone thật"
cat <<'EOF'
Mỗi iPhone cần thiết lập một lần bằng iphone-control (ghép đôi, chế độ nhà phát triển,
Apple ID riêng, cài WebDriverAgent). Hướng dẫn chi tiết: docs/iphone-control-trial.md
  - iPhone 1: phần A, cổng 8200
  - iPhone 2: phần B (instance xs2), cổng 8201
EOF
if ask_yes "Mở trình thiết lập iphone-control cho iPhone 1 ngay bây giờ? (bỏ qua nếu đã làm)"; then
  echo "Cắm iPhone 1, mở khóa, rồi làm theo các bước trên màn hình."
  iphone-control || warn "Trình thiết lập chưa xong. Chạy lại: iphone-control"
fi
# Viewer phải chạy nền để View Phone đọc hình; cài lại khi đã có thì không sao.
iphone-control service viewer install >/dev/null 2>&1 \
  || warn "Chưa cài được viewer chạy nền. Sau khi thiết lập xong iPhone, chạy: iphone-control service viewer install"

# --- 4. View Phone ------------------------------------------------------------
say "Cài View Phone"
npm ci --no-audit --no-fund
npm run build

CONFIG=viewphone.config.json
if [[ ! -f "$CONFIG" ]]; then
  say "Tạo $CONFIG"
  echo "Tạo token để View Phone đọc viewer của iphone-control:"
  iphone-control viewer token add viewphone || warn "Không tạo được token mới (có thể tên 'viewphone' đã có). Dán token cũ nếu bạn còn giữ."
  token=""
  while [[ -z "$token" ]]; do read -r -s -p "Dán token vừa in ra (không hiện trên màn hình): " token; echo; done
  VP_TOKEN="$token" node -e '
    const fs = require("node:fs");
    const c = JSON.parse(fs.readFileSync("viewphone.config.example.json", "utf8"));
    for (const d of c.devices) d.token = process.env.VP_TOKEN.trim();
    fs.writeFileSync("viewphone.config.json", JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });'
  unset token
  echo "Đã ghi token cho 2 máy: xs1 (cổng 8200) và xs2 (cổng 8201)."
fi

users=$(node -e 'try{const c=require("./viewphone.config.json");console.log((c.users||[]).length)}catch{console.log(0)}')
if [[ "$users" == "0" ]]; then
  say "Tạo tài khoản đăng nhập View Phone"
  read -r -p "Tên đăng nhập [admin]: " name
  npm run --silent add-user -- "${name:-admin}" operator
fi

say "Xong. Chạy View Phone bằng: ./start.sh"
echo "Thêm tài khoản sau này: npm run add-user -- <tên> <operator|viewer>"
