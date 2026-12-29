#!/bin/zsh
# Builds dist/Agent Hub.app. Needs Node 22 or newer and the Xcode command-line tools.
set -euo pipefail
cd "${0:A:h}/.."
app="dist/Agent Hub.app"
res="$app/Contents/Resources"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$res/hub/web"

[[ -d web/node_modules ]] || (cd web && npm ci)
(cd web && npm run build --silent)
cp hub.mjs a2a.mjs chatgpt.mjs connections.mjs programs.mjs brain.mjs providers.json "$res/hub/"
cp -R connect "$res/hub/"
cp -R web/dist "$res/hub/web/"
cp "$(node -p process.execPath)" "$res/node"

swiftc -O -swift-version 5 app/main.swift -o "$app/Contents/MacOS/Agent Hub"

icons=$(mktemp -d)/AppIcon.iconset
mkdir "$icons"
for size in 16 32 128 256 512; do
  sips -s format png -z $size $size app/icon.svg --out "$icons/icon_${size}x$size.png" >/dev/null
  sips -s format png -z $((size * 2)) $((size * 2)) app/icon.svg --out "$icons/icon_${size}x$size@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$res/AppIcon.icns"

cat > "$app/Contents/Info.plist" <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Agent Hub</string>
  <key>CFBundleIdentifier</key><string>local.agent-hub</string>
  <key>CFBundleExecutable</key><string>Agent Hub</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
P

# shortcut: signed for this Mac only. Sharing it with others needs an Apple Developer ID and notarization.
codesign --force --sign - "$app"
echo "Built $app"
