#!/usr/bin/env bash
# Chạy View Phone trên Mac mini. Dừng bằng Ctrl+C.
#   ./start.sh
set -euo pipefail
cd "$(dirname "$0")"

for p in /opt/homebrew/bin /usr/local/bin; do [[ -x "$p/brew" ]] && eval "$("$p/brew" shellenv)" && break; done

missing() { printf '\033[31mx  %s\033[0m\n' "$*"; echo "Chạy ./install.sh trước."; exit 1; }
command -v node >/dev/null              || missing "Chưa có Node.js."
[[ -d node_modules && -f public/app.js ]] || missing "Chưa cài View Phone."
[[ -f viewphone.config.json ]]          || missing "Chưa có viewphone.config.json."

# Báo sớm nếu viewer của iphone-control chưa chạy (View Phone vẫn chạy, máy đó hiện Offline).
for port in 8200 8201; do
  nc -z 127.0.0.1 "$port" 2>/dev/null \
    || printf '\033[33m!  Chưa thấy viewer iphone-control ở cổng %s. Kiểm tra: iphone-control instance list\033[0m\n' "$port"
done

# caffeinate giữ Mac không ngủ khi View Phone đang chạy.
exec caffeinate -i node src/main.ts
