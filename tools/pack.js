#!/usr/bin/env node
// 逐页 v1 · 简化的 Windows 打包脚本
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync, execFileSync } = require("child_process");

const root = path.resolve(__dirname, "..");
const APP_NAME = "逐页-v1";

function fail(message) {
  console.error("✗ " + message);
  process.exit(1);
}

const running = spawnSync("tasklist", ["/FI", "IMAGENAME eq " + APP_NAME + ".exe", "/NH"], { encoding: "utf8" });
if ((running.stdout || "").includes(APP_NAME + ".exe")) fail("请先关闭正在运行的 " + APP_NAME + ".exe");

const electronPackage = path.join(root, "node_modules", "electron", "package.json");
const packagerBin = path.join(root, "node_modules", "@electron", "packager", "bin", "electron-packager.js");
if (!fs.existsSync(electronPackage) || !fs.existsSync(packagerBin)) fail("缺少打包依赖，请先运行 npm install");

const electronVersion = JSON.parse(fs.readFileSync(electronPackage, "utf8")).version;
const zipName = "electron-v" + electronVersion + "-win32-x64.zip";
const cacheRoot = path.join(os.homedir(), "AppData", "Local", "electron", "Cache");
let zipDir = "";
if (fs.existsSync(cacheRoot)) {
  for (const entry of fs.readdirSync(cacheRoot)) {
    const candidate = path.join(cacheRoot, entry);
    if (fs.existsSync(path.join(candidate, zipName))) { zipDir = candidate; break; }
  }
}
if (zipDir) console.log("· 使用本地 Electron 缓存：" + path.join(zipDir, zipName));

const dist = path.join(root, "dist");
if (fs.existsSync(dist)) fs.rmSync(dist, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });

const args = [
  root, APP_NAME,
  "--platform=win32", "--arch=x64",
  "--out=dist", "--overwrite", "--no-asar",
  "--icon=electron/icon.ico",
  "--ignore=^/dist", "--ignore=^/node_modules", "--ignore=^/tools",
  "--ignore=^/PROMPT-v1\\.md", "--ignore=^/README\\.md", "--ignore=^/\\.test-shots", "--ignore=^/docs", "--ignore=^/\\.env", "--ignore=^/\\.env\\.example",
  "--ignore=\\.log$", "--ignore=^/package-lock\\.json",
];
if (zipDir) args.push("--electron-zip-dir=" + zipDir);

console.log("· 开始打包…");
execFileSync(process.execPath, [packagerBin, ...args], { cwd: root, stdio: "inherit" });

const outDir = path.join(dist, APP_NAME + "-win32-x64");
const appDir = path.join(outDir, "resources", "app");
const md5 = (file) => crypto.createHash("md5").update(fs.readFileSync(file)).digest("hex");
const files = ["public/index.html", "public/style.css", "public/app.js", "public/data/agent.json", "public/data/handbook.json", "public/data/military.json", "server.js", "electron/main.js"];
let bad = 0;
for (const relative of files) {
  const source = path.join(root, relative);
  const target = path.join(appDir, relative);
  if (!fs.existsSync(target) || md5(source) !== md5(target)) {
    console.error("✗ 未同步：" + relative);
    bad += 1;
  }
}
if (bad) fail("打包产物校验失败");
console.log("✓ 打包完成：" + outDir);
console.log("  exe：" + path.join(outDir, APP_NAME + ".exe"));