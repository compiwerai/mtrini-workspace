#!/usr/bin/env bash
# Build Mtrini Bots for Linux (x86_64) and package it as .tar.gz, .deb and AppImage.
# Run from the repo root on Ubuntu 22.04 or newer (CI uses ubuntu-22.04 so the result runs on older glibc too).
# Needs: python3.12, node 20, dpkg-deb, and network access to download appimagetool.
# On Linux the app opens in your browser (no bundled webview) and keeps bots running in the background.
set -euo pipefail
cd "$(dirname "$0")/.."

VERSION=$(python3 -c "import re; print(re.search(r'__version__ = \"(.+?)\"', open('backend/mtrini/bots/__init__.py').read()).group(1))")
NAME=MtriniBots
PKG=mtrini-bots
OUT=installer
mkdir -p "$OUT"

echo "== 1/5 screens =="
npm ci --prefix frontend
npm run build --prefix frontend

echo "== 2/5 app bundle =="
python3 -m pip install --quiet -r backend/requirements.txt pyinstaller
python3 -m PyInstaller --noconfirm --clean --name "$NAME" \
  --add-data "frontend/dist:frontend/dist" --add-data "frontend/public/bots.png:assets" \
  --paths backend --hidden-import desktop \
  --collect-submodules mtrini \
  --exclude-module torch --exclude-module torchvision --exclude-module transformers \
  --exclude-module tensorflow --exclude-module pandas --exclude-module pyarrow \
  --exclude-module pytest --exclude-module matplotlib --exclude-module zstandard --exclude-module webview \
  backend/bots_desktop.py

echo "== 3/5 smoke test =="
MTRINI_HEADLESS=1 MTRINI_HOME=$(mktemp -d) "dist/$NAME/$NAME" >/tmp/mtrini-bots-smoke.log 2>&1 &
PID=$!
ok=0
for _ in $(seq 1 40); do
  if H=$(curl -fs http://127.0.0.1:8789/api/health) && echo "$H" | grep -q "\"$VERSION\""; then
    curl -fs http://127.0.0.1:8789/ | grep -q "Mtrini Bots" && { ok=1; echo "OK: $H"; break; }
  fi
  sleep 2
done
kill "$PID" 2>/dev/null || true
if [ "$ok" != 1 ]; then echo "Smoke test failed:"; tail -50 /tmp/mtrini-bots-smoke.log; exit 1; fi
if find "dist/$NAME" -type d -name zstandard | grep -q .; then echo "zstandard was bundled"; exit 1; fi

echo "== 4/5 .tar.gz and .deb =="
tar -C dist -czf "$OUT/$NAME-$VERSION-linux-x86_64.tar.gz" "$NAME"

DEB=$(mktemp -d)/$PKG
mkdir -p "$DEB/DEBIAN" "$DEB/opt" "$DEB/usr/bin" "$DEB/usr/share/applications" "$DEB/usr/share/icons/hicolor/256x256/apps"
cp -r "dist/$NAME" "$DEB/opt/$PKG"
ln -s /opt/$PKG/$NAME "$DEB/usr/bin/$PKG"
cp frontend/public/bots.png "$DEB/usr/share/icons/hicolor/256x256/apps/$PKG.png"
cat > "$DEB/usr/share/applications/$PKG.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Mtrini Bots
Comment=Personal AI bots that run on your computer
Exec=$PKG
Icon=$PKG
Categories=Utility;Office;
Terminal=false
EOF
cat > "$DEB/DEBIAN/control" <<EOF
Package: $PKG
Version: $VERSION
Section: utils
Priority: optional
Architecture: amd64
Depends: xdg-utils
Maintainer: Compiwer AI <contact.compiwerai@gmail.com>
Homepage: https://github.com/compiwerai/mtrini-workspace
Description: Mtrini Bots, personal AI bots on your computer
 Free, open-source bots with a job, a folder and a memory. They work on a
 schedule while your computer is on and ask before they act.
EOF
dpkg-deb -Zxz --root-owner-group --build "$DEB" "$OUT/${PKG}_${VERSION}_amd64.deb"

echo "== 5/5 AppImage =="
APPDIR=$(mktemp -d)/$NAME.AppDir
mkdir -p "$APPDIR/usr/bin"
cp -r "dist/$NAME/." "$APPDIR/usr/bin/"
cp frontend/public/bots.png "$APPDIR/$PKG.png"
sed "s/^Exec=.*/Exec=$NAME/" "$DEB/usr/share/applications/$PKG.desktop" > "$APPDIR/$PKG.desktop"
cat > "$APPDIR/AppRun" <<EOF
#!/bin/sh
HERE="\$(dirname "\$(readlink -f "\$0")")"
exec "\$HERE/usr/bin/$NAME" "\$@"
EOF
chmod +x "$APPDIR/AppRun"
TOOL=$(mktemp -d)/appimagetool
curl -fsSL -o "$TOOL" https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage
chmod +x "$TOOL"
ARCH=x86_64 APPIMAGE_EXTRACT_AND_RUN=1 "$TOOL" "$APPDIR" "$OUT/$NAME-$VERSION-x86_64.AppImage"

(cd "$OUT" && sha256sum "$NAME-$VERSION-linux-x86_64.tar.gz" "${PKG}_${VERSION}_amd64.deb" \
  "$NAME-$VERSION-x86_64.AppImage" > "$NAME-$VERSION-linux.sha256")
ls -la "$OUT"
