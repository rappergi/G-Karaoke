const { app, dialog } = require('electron');
const path = require('path');
const { createConfigStore } = require('./src/config');
const { createYtDlpService } = require('./src/ytdlp');
const { createSearchService } = require('./src/search');
const { createPlayerManager } = require('./src/playerState');
const { createAppServer } = require('./src/server');
const { createWindowManager } = require('./src/windows');

const PORT = 8082;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  // Ngăn Chromium tạm dừng hoặc tua lùi 5s về keyframe đối với thẻ <video muted> khi chuyển màn hình / Alt-Tab
  app.commandLine.appendSwitch('disable-background-media-suspend');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-features', 'BackgroundVideoTrackOptimization');

  let windowManager = null;
  let ytdlpService = null;
  let playerManager = null;
  let configStore = null;
  let appServer = null;

  app.on('second-instance', () => {
    if (windowManager) windowManager.focusController();
  });

  app.whenReady().then(async () => {
    const configFile = path.join(app.getPath('userData'), 'g-karaoke-config.json');
    const iconPath = path.join(__dirname, 'assets', 'icon.png');
    const publicDir = path.join(__dirname, 'public');

    configStore = createConfigStore(configFile);
    ytdlpService = createYtDlpService({ electronApp: app });
    const searchService = createSearchService(ytdlpService);
    windowManager = createWindowManager({ app, port: PORT, iconPath });

    // Break circular reference cleanly via wrapper broadcast fn
    let serverBroadcast = () => {};
    playerManager = createPlayerManager({
      configStore,
      ytdlpService,
      broadcast: (type, payload, stateSnapshot) => serverBroadcast(type, payload, stateSnapshot),
      onToggleTvDisplay: () => windowManager.toggleTVDisplay(playerManager.state)
    });

    appServer = createAppServer({
      port: PORT,
      publicDir,
      configStore,
      searchService,
      ytdlpService,
      playerManager,
      getDisplayCount: () => windowManager.getDisplayCount()
    });
    serverBroadcast = appServer.broadcast;

    try {
      await appServer.start();
      windowManager.createWindows();
    } catch (err) {
      dialog.showErrorBox(
        'G-Karaoke - Lỗi khởi động',
        `Không thể mở cổng ${PORT}. Vui lòng kiểm tra xem có ứng dụng nào đang chiếm cổng này không.\n\nChi tiết: ${err.message}`
      );
      app.quit();
    }
  });

  app.on('before-quit', () => {
    if (ytdlpService) ytdlpService.cleanup();
    if (playerManager) playerManager.cleanup();
    if (configStore) configStore.saveSync();
    if (appServer) appServer.close().catch(() => {});
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
