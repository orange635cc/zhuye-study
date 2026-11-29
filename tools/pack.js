#!/usr/bin/env node
/* 一键打包：自动解决三件事
   1. 旧版应用还在运行时无法覆盖 dist -> 先检测并提示
   2. 没有外网时 electron-packager 会 ECONNRESET -> 自动用本地 zip 缓存离线打包
   3. 打包后校验 resources/app 里的前端文件与源码一致
*/
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { execFileSync, spawnSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const APP_NAME = "逐页";

function fail(msg) {
  console.error("✗ " + msg);
  process.exit(1);
}

/* 1. 应用是否在运行 */
const tasklist = spawnSync("tasklist", ["/FI", "IMAGENAME eq " + APP_NAME + ".exe", "/NH"], { encoding: "utf8" });
if ((tasklist.stdout || "").includes(APP_NAME + ".exe")) {
  fail("旧版 " + APP_NAME + ".exe 正在运行，占用 dist 无法覆盖。请先关闭应用窗口再重新打包。");
}

/* 2. 找到本地 electron zip */
const electronVersion = JSON.parse(
  fs.readFileSync(path.join(root, "node_modules", "electron", "package.json"), "utf8")
).version;
const zipName = "electron-v" + electronVersion + "-win32-x64.zip";
const cacheRoot = path.join(os.homedir(), "AppData", "Local", "electron", "Cache");
let zipDir = "";
if (fs.existsSync(cacheRoot)) {
  for (const entry of fs.readdirSync(cacheRoot)) {
    const candidate = path.join(cacheRoot, entry);
    if (fs.existsSync(path.join(candidate, zipName))) { zipDir = candidate; break; }
  }
}
if (zipDir) console.log("· 离线模式：使用本地 electron zip " + path.join(zipDir, zipName));
else console.log("· 本地没有 electron zip 缓存，将尝试联网下载");

/* 3. 清掉旧 dist */
const dist = path.join(root, "dist");
if (path.dirname(dist) !== root || path.basename(dist) !== "dist") fail("打包输出目录校验失败");
if (fs.existsSync(dist)) {
  console.log("· 清理旧 dist …");
  fs.rmSync(dist, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}

/* 4. 打包 */
const args = [
  root, APP_NAME,
  "--platform=win32", "--arch=x64",
  "--out=dist", "--overwrite", "--no-asar",
  "--icon=electron/icon.ico",
  "--ignore=^/dist", "--ignore=^/_shots",
  "--ignore=^/userdata", "--ignore=\\.bak$",
  "--ignore=^/tools/(?!win-ocr\\.ps1$)", "--ignore=^/electron/icon.png", "--ignore=\\.log$",
  "--ignore=^/\\.env(?:\\.|$)", "--ignore=(?:^|/)(?:API\\.txt|api\\.txt|settings\\.json|secrets)(?:$|/)",
  "--ignore=\\.(?:key|pem)$"
];
if (zipDir) args.push("--electron-zip-dir=" + zipDir);
const packager = path.join(root, "node_modules", "@electron", "packager", "bin", "electron-packager.js");
console.log("· 开始打包 …");
execFileSync(process.execPath, [packager, ...args], { cwd: root, stdio: "inherit" });

/* 5. 校验前端文件是否同步 */
const outDir = path.join(dist, APP_NAME + "-win32-x64");
const appDir = path.join(outDir, "resources", "app");
const hash = (file) => crypto.createHash("md5").update(fs.readFileSync(file)).digest("hex");
const pairs = [
  "public/app.js",
  "public/style.css",
  "public/index.html",
  "public/data/toc.json",
  "public/data/agent.json",
  "public/data/military.json",
  "public/data/military-2026.pdf",
  "public/vendor/mermaid.min.js",
  "server.js",
  "src/extract.js",
  "src/ocr.js",
  "tools/win-ocr.ps1",
  "src/build-book.js",
  "src/ai-book.js",
  "src/ai-quiz.js",
  "src/vision.js",
  "src/ai-retry.js",
  "src/build-quiz.js",
  "src/zip.js",
  "electron/main.js"
];
let bad = 0;
for (const rel of pairs) {
  const a = path.join(root, rel);
  const b = path.join(appDir, rel);
  if (!fs.existsSync(a)) continue;
  if (!fs.existsSync(b) || hash(a) !== hash(b)) { console.error("✗ 未同步：" + rel); bad++; }
}
const size = (dir) => {
  let total = 0;
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else total += fs.statSync(p).size;
  });
  walk(dir);
  return total;
};
if (bad) fail("打包产物与源码不一致（" + bad + " 个文件）");
console.log("");
console.log("✓ 打包完成：" + outDir);
console.log("  exe   : " + path.join(outDir, APP_NAME + ".exe"));
console.log("  数据  : " + path.join(appDir, "public", "data") + "（改完直接生效）");
console.log("  总体积: " + (size(outDir) / 1048576).toFixed(0) + " MB");
