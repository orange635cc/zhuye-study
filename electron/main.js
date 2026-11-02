// 逐页 · 桌面应用主进程
const path = require("path");
const { app, BrowserWindow, Menu, dialog, shell } = require("electron");
const fs = require("fs");
const net = require("net");

/* 书库数据（自建的书、导出的包）统一放系统用户目录，程序装到哪都不会被当成只读。
   必须在 require server.js 之前设好：server.js 加载时就把数据目录定下来了。 */
/* 旧版本叫「三书共读」，数据目录跟着应用名走。改名后把老书库整体搬过来，用户无感。 */
const legacyDataDir = path.join(app.getPath("appData"), "三书共读");
const userDataDir = app.getPath("userData");
if (fs.existsSync(path.join(legacyDataDir, "books")) && !fs.existsSync(path.join(userDataDir, "books"))) {
  try {
    fs.cpSync(legacyDataDir, userDataDir, { recursive: true });
    console.log("已迁移旧书库：" + legacyDataDir + " -> " + userDataDir);
  } catch (error) {
    console.warn("旧书库迁移失败，将从空书库开始：" + (error && error.message));
  }
}
process.env.ZHUYE_DATA_DIR = userDataDir;

const { start } = require(path.join(__dirname, "..", "server.js"));

let mainWindow = null;
let serverPort = 0;

// 只允许开一个窗口，第二次双击就把已有窗口拉到前面
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

/* 端口固定，学习进度存在 localStorage（按「域名:端口」隔离），端口每次都变会导致进度丢失 */
function probePort(port) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once("error", () => resolve(false));
    tester.once("listening", () => tester.close(() => resolve(true)));
    tester.listen(port, "127.0.0.1");
  });
}

async function pickPort() {
  for (let port = 5177; port <= 5199; port += 1) {
    if (await probePort(port)) return port;
  }
  return 0;
}

async function createWindow() {
  serverPort = await start(await pickPort());

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 1000,
    minHeight: 660,
    show: false,
    title: "逐页",
    backgroundColor: "#eceef1",
    icon: path.join(__dirname, "icon.ico"),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      /* 扫描版书籍要内嵌 Chromium 自带的 PDF 阅读器来翻页 */
      plugins: true,
    },
  });

  Menu.setApplicationMenu(null);
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.loadURL(`http://127.0.0.1:${serverPort}/`);

  // 站外链接交给系统浏览器，不在应用窗口里跳走
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(`http://127.0.0.1:${serverPort}`)) {
      shell.openExternal(url);
      return { action: "deny" };
    }
    return { action: "allow" };
  });

  // 导出书籍包时弹出「另存为」，否则下载会悄悄落到系统下载目录，用户找不到
  mainWindow.webContents.session.on("will-download", (event, item) => {
    const suggested = item.getFilename() || "book.zhuye";
    const target = dialog.showSaveDialogSync(mainWindow, {
      title: "导出书籍包",
      defaultPath: path.join(app.getPath("downloads"), suggested),
      filters: [
        { name: "逐页书籍包", extensions: ["zhuye"] },
        { name: "旧版书籍包", extensions: ["sanshu"] },
      ],
    });
    if (!target) {
      item.cancel();
      return;
    }
    item.setSavePath(target);
    item.once("done", (_event, state) => {
      if (state === "completed" && mainWindow) {
        dialog.showMessageBox(mainWindow, {
          type: "info",
          title: "导出完成",
          message: "书籍包已保存到：",
          detail: target,
          buttons: ["好"],
        });
      } else if (state === "interrupted" && !fs.existsSync(target)) {
        // 用户中途取消，不再打扰
      }
    });
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady()
  .then(createWindow)
  .catch((error) => {
    dialog.showErrorBox("逐页启动失败", String((error && error.message) || error));
    app.quit();
  });

app.on("window-all-closed", () => app.quit());
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});