#!/bin/bash
# Local Coding Agent - macOS installer
#   curl -fsSL https://github.com/kursatkaankara/local_coding_agent/releases/latest/download/install-mac.sh | bash
# Options (after "bash -s --"):  --no-ollama   do not install Ollama
set -euo pipefail

REPO="kursatkaankara/local_coding_agent"
APP_NAME="Local Coding Agent"
INSTALL_OLLAMA=1
for a in "$@"; do [ "$a" = "--no-ollama" ] && INSTALL_OLLAMA=0; done

bold() { printf "\033[1m%s\033[0m\n" "$1"; }
[ "$(uname -s)" = "Darwin" ] || { echo "Bu betik sadece macOS içindir."; exit 1; }

ARCH="$(uname -m)"
[ "$ARCH" = "x86_64" ] && ARCH="x64"
if [ "$ARCH" = "x64" ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = "1" ]; then ARCH="arm64"; fi

bold "→ Son sürüm aranıyor ($ARCH)…"
# github.com/<repo>/releases/latest redirects to the latest release's tag. This is not rate limited
# like the GitHub API (60 requests an hour per address), which stays as the fallback.
URL=""
TAG="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" 2>/dev/null | sed -n 's#.*/releases/tag/##p' || true)"
if [ -n "$TAG" ]; then
  URL="https://github.com/$REPO/releases/download/$TAG/Local-Coding-Agent-${TAG#v}-mac-${ARCH}.zip"
  # The download answers with a redirect when the file exists (not followed: the signed storage
  # link it points to accepts only GET).
  case "$(curl -sSI -o /dev/null -w '%{http_code}' "$URL" 2>/dev/null || true)" in 30[1278]) ;; *) URL="" ;; esac
fi
if [ -z "$URL" ]; then
  URL="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null | grep -o "https://[^\"]*mac-${ARCH}\.zip" | head -1 || true)"
fi
if [ -z "$URL" ]; then echo "İndirme bağlantısı bulunamadı. https://github.com/$REPO/releases adresine bak."; exit 1; fi

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
bold "→ İndiriliyor: $URL"
curl -fL --progress-bar "$URL" -o "$TMP/app.zip"
ditto -x -k "$TMP/app.zip" "$TMP/x"

DEST="/Applications"
[ -w "$DEST" ] || { DEST="$HOME/Applications"; mkdir -p "$DEST"; }
# If the app is open, ask it to quit and wait until it is gone: replacing a running app would keep
# the old version on screen. SIGTERM makes the app quit as with ⌘Q (it frees the model memory) and,
# unlike AppleScript, needs no Automation permission prompt. The main process is matched by its
# path, which leaves out its helper processes.
APP_PROC="$APP_NAME.app/Contents/MacOS/$APP_NAME"
app_running() { pgrep -f "$APP_PROC" >/dev/null 2>&1; }
if app_running; then
  bold "→ Açık olan $APP_NAME kapatılıyor…"
  pkill -TERM -f "$APP_PROC" 2>/dev/null || true
  for _ in $(seq 1 60); do app_running || break; sleep 0.5; done
  if app_running; then
    echo "$APP_NAME kapanmadı (çalışan bir görev için onay bekliyor olabilir)."
    echo "Uygulamayı kapat (⌘Q) ve bu komutu yeniden çalıştır. Hiçbir şey değiştirilmedi."
    exit 1
  fi
fi
rm -rf "$DEST/$APP_NAME.app"
ditto "$TMP/x/$APP_NAME.app" "$DEST/$APP_NAME.app"
# The app is ad-hoc signed (not notarized): remove the download quarantine flag so it opens normally.
xattr -dr com.apple.quarantine "$DEST/$APP_NAME.app" 2>/dev/null || true
bold "✓ Kuruldu: $DEST/$APP_NAME.app"
if [ "$DEST" != "/Applications" ] && [ -d "/Applications/$APP_NAME.app" ]; then
  echo "Not: /Applications klasörüne yazılamadığı için yeni sürüm $DEST içine kuruldu."
  echo "/Applications/$APP_NAME.app eski sürüm olarak kaldı; onu Çöp Sepeti'ne taşıyabilirsin."
fi

if [ "$INSTALL_OLLAMA" = "1" ]; then
  if command -v ollama >/dev/null 2>&1 || [ -d "/Applications/Ollama.app" ]; then
    bold "✓ Ollama zaten kurulu"
  elif command -v brew >/dev/null 2>&1; then
    bold "→ Ollama kuruluyor (Homebrew)…"
    brew install ollama
    brew services start ollama || true
  else
    echo "Ollama bulunamadı ve Homebrew yok. https://ollama.com/download adresinden Ollama'yı kur."
  fi
fi

bold "→ Uygulama açılıyor. İlk açılışta kurulum sihirbazı sana uygun modeli önerecek."
open "$DEST/$APP_NAME.app"
