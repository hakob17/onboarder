const fs = require("fs");
const path = require("path");

// Copy the freshly built, version-stamped .vsix to a STABLE filename at the repo
// root (onboarder-vscode.vsix). This mirrors the IntelliJ `copyPluginToRoot`
// Gradle task: the direct-download link never changes even as the internal
// version bumps, so GitHub always offers the current installer. The version
// lives inside the .vsix manifest, not in its filename, so VS Code still detects
// upgrades correctly.
const { version } = require("../package.json");
const src = path.resolve(__dirname, "..", `onboarder-${version}.vsix`);
const dest = path.resolve(__dirname, "..", "..", "onboarder-vscode.vsix");

if (!fs.existsSync(src)) {
  console.error(`built vsix not found at ${src} — did vsce package run?`);
  process.exit(1);
}
fs.copyFileSync(src, dest);
console.log(`Copied onboarder-${version}.vsix → onboarder-vscode.vsix (repo root)`);
