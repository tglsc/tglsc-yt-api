#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BIN_DIR="$ROOT_DIR/bin"
mkdir -p "$BIN_DIR"
cd "$BIN_DIR"

OS="$(uname -s)"
ARCH="$(uname -m)"

download() {
 local url="$1"
 local out="$2"
 if command -v curl >/dev/null 2>&1; then
  curl -fsSL "$url" -o "$out"
 elif command -v wget >/dev/null 2>&1; then
  wget -qO "$out" "$url"
 else
  echo "Error: curl or wget is required." >&2
  exit 1
 fi
}

if [[ "$OS" == "Linux" ]]; then
 if [[ "$ARCH" == "x86_64" || "$ARCH" == "amd64" ]]; then
  ASSET="yt-dlp_linux.zip"
  TARGET="yt-dlp_linux"
 elif [[ "$ARCH" == "aarch64" || "$ARCH" == "arm64" ]]; then
  ASSET="yt-dlp_linux_aarch64.zip"
  TARGET="yt-dlp_linux"
 else
  ASSET="yt-dlp"
  TARGET="yt-dlp"
 fi

 echo "Downloading $ASSET into $BIN_DIR..."
 download "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$ASSET" "$ASSET"

 if [[ "$ASSET" == *.zip ]]; then
  if command -v unzip >/dev/null 2>&1; then
   unzip -oq "$ASSET"
  elif command -v python3 >/dev/null 2>&1; then
   python3 -m zipfile -e "$ASSET" .
  else
   echo "Error: unzip or python3 is required to extract $ASSET." >&2
   exit 1
  fi
  rm -f "$ASSET"
  if [[ -f "yt-dlp_linux_aarch64" && ! -f "$TARGET" ]]; then
   mv "yt-dlp_linux_aarch64" "$TARGET"
  fi
 fi
 chmod +x "$TARGET"
 echo "Installed $BIN_DIR/$TARGET ($("$BIN_DIR/$TARGET" --version))"
elif [[ "$OS" == "Darwin" ]]; then
 echo "Downloading yt-dlp_macos into $BIN_DIR..."
 download "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos" "yt-dlp"
 chmod +x "yt-dlp"
 echo "Installed $BIN_DIR/yt-dlp ($("$BIN_DIR/yt-dlp" --version))"
else
 echo "Unsupported OS ($OS) for this helper script. Install yt-dlp manually and set YT_DLP_PATH." >&2
 exit 1
fi
