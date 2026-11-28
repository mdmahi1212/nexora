#!/data/data/com.termux/files/usr/bin/bash
# NEXORA Gateway for Android (Termux). Run once:  bash install.sh
set -e
cd "$(dirname "$0")"
echo "== Installing Python and libraries (first time can take 5-15 minutes) =="
pkg update -y
pkg install -y python unzip
# pydantic-core is native: use Termux's prebuilt package if available, otherwise compile with Rust
pkg install -y python-pydantic 2>/dev/null || pkg install -y rust binutils
pip install --upgrade pip
pip install fastapi uvicorn aiosqlite pydantic pydantic-settings httpx qrcode websockets
mkdir -p "$HOME/nexora" && unzip -o nexora-gateway.zip -d "$HOME/nexora"
cp run.sh "$HOME/nexora/run.sh" && chmod +x "$HOME/nexora/run.sh"
echo "== Done. Start it with:  ~/nexora/run.sh =="
