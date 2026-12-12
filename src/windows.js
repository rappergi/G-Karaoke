const path = require('path');
const { BrowserWindow, screen } = require('electron');

function hardenNavigation(win, port) {
  const allowedOrigin = `http://localhost:${port}`;
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(allowedOrigin)) {
      event.preventDefault();
    }
  });
}

function createWindowManager({ app, port, iconPath }) {
  let controllerWin = null;
  let tvWin = null;

  function createWindows() {
    const displays = screen.getAllDisplays();
    const primaryDisplay = screen.getPrimaryDisplay();
    const externalDisplay = displays.find(
      (d) => d.bounds.x !== primaryDisplay.bounds.x || d.bounds.y !== primaryDisplay.bounds.y
    );

    controllerWin = new BrowserWindow({
      x: primaryDisplay.bounds.x,
      y: primaryDisplay.bounds.y,
      width: 1280,
      height: 820,
      title: 'G-Karaoke - Màn Hình Chọn Bài',
      icon: iconPath,
      autoHideMenuBar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true }
    });
    hardenNavigation(controllerWin, port);
    controllerWin.maximize();
    controllerWin.loadURL(`http://localhost:${port}/`);

    if (externalDisplay) {
      tvWin = new BrowserWindow({
        x: externalDisplay.bounds.x,
        y: externalDisplay.bounds.y,
        width: externalDisplay.bounds.width,
        height: externalDisplay.bounds.height,
        fullscreen: true,
        frame: false,
        title: 'G-Karaoke - Màn Hình TV',
        icon: iconPath,
        backgroundColor: '#000000',
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false
        }
      });
    } else {
      tvWin = new BrowserWindow({
        width: 960,
        height: 540,
        title: 'G-Karaoke - Màn Hình TV (Nhấn F11 để Fullscreen)',
        icon: iconPath,
        autoHideMenuBar: true,
        backgroundColor: '#000000',
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          backgroundThrottling: false
        }
      });
    }

    hardenNavigation(tvWin, port);
    tvWin.loadURL(`http://localhost:${port}/tv`);

    controllerWin.on('closed', () => {
      if (tvWin && !tvWin.isDestroyed()) tvWin.close();
      app.quit();
    });
  }

  function toggleTVDisplay(state) {
    if (!tvWin || tvWin.isDestroyed()) return;
    const displays = screen.getAllDisplays();
    if (displays.length < 2) {
      tvWin.setFullScreen(!tvWin.isFullScreen());
      return;
    }
    const currentDisplay = screen.getDisplayMatching(tvWin.getBounds());
    const curIdx = displays.findIndex((d) => d.id === currentDisplay.id);
    const nextIdx = ((curIdx >= 0 ? curIdx : state.tvMonitorIndex) + 1) % displays.length;
    state.tvMonitorIndex = nextIdx;
    const target = displays[nextIdx];

    if (tvWin.isFullScreen()) {
      tvWin.setFullScreen(false);
    }
    tvWin.setBounds(target.bounds);
    tvWin.setFullScreen(true);
  }

  function focusController() {
    if (controllerWin && !controllerWin.isDestroyed()) {
      if (controllerWin.isMinimized()) controllerWin.restore();
      controllerWin.focus();
    }
  }

  function getDisplayCount() {
    return screen.getAllDisplays().length;
  }

  return {
    createWindows,
    toggleTVDisplay,
    focusController,
    getDisplayCount
  };
}

module.exports = {
  createWindowManager
};
