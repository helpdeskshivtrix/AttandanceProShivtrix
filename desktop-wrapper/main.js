const { app, BrowserWindow, session } = require("electron");
const path = require("path");

function createWindow() {
  const win = new BrowserWindow({
    width: 1320,
    height: 840,
    title: "Attandance Pro - Shivtrix Enterprises",
    icon: path.join(__dirname, "../site/icons/icon-512.png"),
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) => {
    if (["media", "geolocation", "notifications"].includes(permission)) {
      return callback(true);
    }
    callback(false);
  });

  win.loadFile(path.join(__dirname, "../site/admin.html"));
}

app.whenReady().then(createWindow);
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
