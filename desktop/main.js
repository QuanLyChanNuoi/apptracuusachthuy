const { app, BrowserWindow, shell } = require("electron");
const fs = require("fs");
const path = require("path");

const HOME_URL = "https://tra-cuu-sach-thu-y.qlcn.workers.dev/";
let mainWindow;

function createWindow() {
  const iconPath = path.join(__dirname, "icon.png");
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 1100,
    minHeight: 750,
    title: "Tra cứu sách thú y",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: "#F3FAF8",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("did-fail-load", (_event, errorCode, _desc, validatedURL, isMainFrame) => {
    if (isMainFrame && validatedURL === HOME_URL) {
      mainWindow.loadURL(
        "data:text/html;charset=utf-8," +
          encodeURIComponent(
            "<html><body style='font-family:sans-serif;text-align:center;padding:64px 24px;color:#0F766E'>" +
              "<h2>Tra cứu sách thú y</h2>" +
              "<p style='color:#333;font-size:16px'>Không có kết nối mạng. Vui lòng kiểm tra Wi-Fi hoặc mạng dây rồi mở lại ứng dụng.</p>" +
              "<p><a href='" + HOME_URL + "' style='font-size:17px'>Thử lại</a></p></body></html>"
          )
      );
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  mainWindow.loadURL(HOME_URL);
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
  app.quit();
});
