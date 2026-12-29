#!/bin/zsh
# Builds dist/Agent Hub.app, and with "dmg" also dist/Agent-Hub.dmg. Needs Node 22 or newer and the Xcode command-line tools.
set -euo pipefail
cd "${0:A:h}/.."
app="dist/Agent Hub.app"
res="$app/Contents/Resources"
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$res/hub/web" "$res/hub/connect" "$res/licenses"

[[ -d web/node_modules ]] || (cd web && npm ci)
(cd web && npm run build --silent)
cp hub.mjs a2a.mjs chatgpt.mjs connections.mjs programs.mjs brain.mjs providers.json "$res/hub/"
cp -R connect/antigravity connect/bridge.mjs connect/openclaw.json "$res/hub/connect/"
cp -R web/dist "$res/hub/web/"
node=$(node -p process.execPath)
cp "$node" "$res/node"

cp LICENSE "$res/licenses/Agent Hub.txt"
cp web/src/reactbits/LICENSE.md "$res/licenses/React Bits.md"
mv "$res/hub/web/dist/.vite/license.md" "$res/licenses/Page.md"
[[ -f "${node:h:h}/LICENSE" ]] && cp "${node:h:h}/LICENSE" "$res/licenses/Node.txt"

swiftc -O -swift-version 5 -target "$(uname -m)-apple-macos14.0" app/main.swift -o "$app/Contents/MacOS/Agent Hub"

# Made from AppIcon.icon with the full Xcode; after changing it run:
# xcrun actool app/icon/AppIcon.icon --compile app/icon --app-icon AppIcon --platform macosx --minimum-deployment-target 14.0 --output-partial-info-plist /dev/null
cp app/icon/Assets.car app/icon/AppIcon.icns "$res/"

cat > "$app/Contents/Info.plist" <<'P'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Agent Hub</string>
  <key>CFBundleIdentifier</key><string>local.agent-hub</string>
  <key>CFBundleExecutable</key><string>Agent Hub</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIconName</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.1</string>
  <key>CFBundleVersion</key><string>2</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
P

# shortcut: not signed with an Apple Developer ID, so other Macs ask before the first start. Notarize it once there is one.
codesign --force --sign - "$app"
echo "Built $app"

if [[ ${1:-} == dmg ]]; then
  stage=$(mktemp -d)
  cp -R "$app" "$stage/"
  ln -s /Applications "$stage/Applications"
  hdiutil create -quiet -ov -volname "Agent Hub" -srcfolder "$stage" -format ULFO dist/Agent-Hub.dmg
  echo "Built dist/Agent-Hub.dmg"
fi
