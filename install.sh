#!/usr/bin/env bash
# Cài View Phone trên Mac mini (Intel hoặc Apple Silicon), không cần Homebrew.
# Chạy lại bao nhiêu lần cũng được: bước nào xong rồi sẽ bỏ qua.
#   ./install.sh
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(pwd)"

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33m!  %s\033[0m\n' "$*"; }
die()  { printf '\033[31mx  %s\033[0m\n' "$*"; exit 1; }
ask_yes() { local a; read -r -p "$1 [c/K] " a; [[ "$a" =~ ^[cCyY] ]]; }

[[ "$(uname -s)" == "Darwin" ]] || die "Script này dành cho macOS (Mac mini nối iPhone)."
[[ $EUID -ne 0 ]] || die "Đừng chạy bằng sudo. Chạy: ./install.sh"
echo "macOS $(sw_vers -productVersion), chip $(uname -m)"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
NODE_DIR="$HOME/.local/view-phone-node"
export PATH="$NODE_DIR/bin:$HOME/.local/bin:$PATH"

# --- 1. Công cụ dòng lệnh của Apple (git, python3) ------------------------------
if ! xcode-select -p >/dev/null 2>&1; then
  xcode-select --install || true
  die "Đang cài Command Line Tools của Apple. Cài xong thì chạy lại ./install.sh"
fi

# --- 2. Node.js 24 (bản chính thức từ nodejs.org, kiểm SHA-256) ----------------
node_ok() { command -v node >/dev/null && node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)'; }
if ! node_ok; then
  say "Cài Node.js 24"
  case "$(uname -m)" in x86_64) arch=x64 ;; arm64) arch=arm64 ;; *) die "Chip lạ: $(uname -m)" ;; esac
  base=https://nodejs.org/dist/latest-v24.x
  line="$(curl -fsSL "$base/SHASUMS256.txt" | grep -E " node-v[0-9.]+-darwin-$arch\.tar\.gz$")" || die "Không tải được danh sách Node.js"
  sum="${line%% *}"; file="${line##* }"
  curl -fL --progress-bar -o "$TMP/$file" "$base/$file"
  [[ "$(shasum -a 256 "$TMP/$file" | cut -d' ' -f1)" == "$sum" ]] || die "File Node.js tải về bị sai SHA-256"
  rm -rf "$NODE_DIR" && mkdir -p "$NODE_DIR"
  tar -xzf "$TMP/$file" -C "$NODE_DIR" --strip-components 1
  node_ok || die "Node.js không chạy được trên máy này (macOS quá cũ?): $(node -v 2>&1 || true)"
fi
echo "Node.js $(node -v) ở $(command -v node)"

# Cho Terminal mới cũng thấy node, npm và iphone-control.
line='export PATH="$HOME/.local/view-phone-node/bin:$HOME/.local/bin:$PATH"'
grep -qxF "$line" "$HOME/.zprofile" 2>/dev/null || { printf '\n# View Phone\n%s\n' "$line" >> "$HOME/.zprofile"; echo "Đã thêm Node.js vào PATH trong ~/.zprofile"; }

# --- 3. iphone-control (bộ cài chính thức, có kiểm chữ ký) ---------------------
if ! command -v iphone-control >/dev/null; then
  say "Cài iphone-control"
  curl -fsSLo "$TMP/iphone-control-install.sh" https://github.com/Derrors/iphone-control/releases/latest/download/install.sh
  # Bộ cài kiểm chữ ký Ed25519 bằng lệnh openssl của OpenSSL 3. macOS chỉ có LibreSSL,
  # nên khi cần thì cho nó dùng tools/ed25519-verify.mjs: cùng phép kiểm, làm bằng Node.js.
  if ! openssl version 2>/dev/null | grep -q '^OpenSSL [3-9]'; then
    mkdir -p "$TMP/bin"
    cat > "$TMP/bin/openssl" <<EOF
#!/bin/sh
[ "\$1" = pkeyutl ] && exec node "$ROOT/tools/ed25519-verify.mjs" "\$@"
exec /usr/bin/openssl "\$@"
EOF
    chmod +x "$TMP/bin/openssl"
    PATH="$TMP/bin:$PATH" sh "$TMP/iphone-control-install.sh"
  else
    sh "$TMP/iphone-control-install.sh"
  fi
  command -v iphone-control >/dev/null || die "Chưa thấy lệnh iphone-control sau khi cài."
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
