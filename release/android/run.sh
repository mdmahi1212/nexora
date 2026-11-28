#!/data/data/com.termux/files/usr/bin/bash
# Keeps the phone awake while the gateway runs (Termux:API not required for wake-lock).
cd "$HOME/nexora"
termux-wake-lock 2>/dev/null || true
python launcher.py --no-browser
