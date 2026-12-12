const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const { getLanCandidates, getLocalIP, generateQrSvg } = require('./network');
const { proxyChunkedStream } = require('./streamProxy');

const GUEST_SEARCH_COOLDOWN_MS = 1200;
const GUEST_ADD_COOLDOWN_MS = 4000;

function createAppServer({
  port = 8082,
  publicDir,
  configStore,
  searchService,
  ytdlpService,
  playerManager,
  getDisplayCount
}) {
  const expressApp = express();
  expressApp.use(express.json({ limit: '256kb' }));
  expressApp.use(express.static(publicDir));

  const guestSearchRate = new Map();
  const guestAddRate = new Map();

  let wss = null;
  const tvClients = new Set();

  function broadcast(type, payload = {}, stateSnapshot = null) {
    if (!wss) return;
    const msg = stateSnapshot
      ? JSON.stringify({ type, payload, state: stateSnapshot })
      : JSON.stringify({ type, payload });

    wss.clients.forEach((client) => {
      if (client.readyState === 1) {
        client.send(msg);
      }
    });
  }

  function isAdminRequest(req) {
    const token = req.headers['x-auth-token'];
    return configStore.verifyToken(token);
  }

  function buildInfoPayload() {
    const cfg = configStore.getData();
    const ip = getLocalIP(cfg.preferredIp);
    const lanUrl = `http://${ip}:${port}`;
    let qrSvg = '';
    try {
      qrSvg = generateQrSvg(lanUrl, { margin: 2 });
    } catch {
      qrSvg = '';
    }
    return {
      lanUrl,
      currentIp: ip,
      port,
      allIps: getLanCandidates(),
      qrSvg,
      displays: typeof getDisplayCount === 'function' ? getDisplayCount() : 1,
      allowGuestQueue: Boolean(cfg.allowGuestQueue)
    };
  }

  expressApp.get('/', (req, res) => {
    res.sendFile(path.join(publicDir, 'controller.html'));
  });

  expressApp.get('/tv', (req, res) => {
    res.sendFile(path.join(publicDir, 'tv.html'));
  });

  // Chunked Range media proxy to eliminate YouTube open-ended DASH throttling on long videos
  expressApp.get('/api/stream', async (req, res) => {
    const uid = String(req.query.uid || '');
    const kind = req.query.kind === 'audio' ? 'audio' : 'video';
    const raw = typeof playerManager.getRawStreamUrls === 'function'
      ? playerManager.getRawStreamUrls(uid)
      : null;
    const targetUrl = raw ? (kind === 'audio' ? raw.audioUrl : raw.videoUrl) : null;
    if (!targetUrl) {
      return res.status(404).end();
    }
    await proxyChunkedStream(targetUrl, req, res);
  });

  expressApp.get('/api/info', (req, res) => {
    res.json(buildInfoPayload());
  });

  expressApp.post('/api/login', (req, res) => {
    const { username, password } = req.body || {};
    if (configStore.verifyCredentials(username, password)) {
      const token = configStore.createToken(username);
      return res.json({ success: true, token, username });
    }
    res.status(401).json({ success: false, message: 'Sai tài khoản hoặc mật khẩu!' });
  });

  expressApp.get('/api/auth-check', (req, res) => {
    res.json({ isAdmin: isAdminRequest(req) });
  });

  expressApp.post('/api/logout', (req, res) => {
    const token = req.headers['x-auth-token'];
    if (token) configStore.revokeToken(token);
    res.json({ success: true });
  });

  expressApp.post('/api/change-password', (req, res) => {
    if (!isAdminRequest(req)) {
      return res.status(403).json({ success: false, message: 'Chưa đăng nhập Quản trị!' });
    }
    const { currentPassword, newPassword } = req.body || {};
    const result = configStore.changePassword(currentPassword, newPassword);
    if (!result.ok) {
      return res.status(400).json({ success: false, message: result.message });
    }
    res.json({ success: true, token: result.token });
  });

  expressApp.post('/api/settings', (req, res) => {
    if (!isAdminRequest(req)) {
      return res.status(403).json({ success: false, message: 'Chưa đăng nhập Quản trị!' });
    }
    const { allowGuestQueue, preferredIp } = req.body || {};
    configStore.updateSettings({ allowGuestQueue, preferredIp });
    playerManager.syncSettingsFromConfig();
    res.json({ success: true, info: buildInfoPayload() });
  });

  expressApp.post('/api/update-ytdlp', async (req, res) => {
    if (!isAdminRequest(req)) {
      return res.status(403).json({ success: false, message: 'Chưa đăng nhập Quản trị!' });
    }
    const result = await ytdlpService.updateYtDlp();
    res.json(result);
  });

  expressApp.get('/api/search', async (req, res) => {
    const isAdmin = isAdminRequest(req);
    const allowGuest = Boolean(configStore.getData().allowGuestQueue);

    if (!isAdmin && !allowGuest) {
      return res.status(403).json({ error: 'Vui lòng đăng nhập Quản trị để tìm bài!' });
    }

    if (!isAdmin) {
      const ip = req.ip || 'guest';
      const last = guestSearchRate.get(ip) || 0;
      if (Date.now() - last < GUEST_SEARCH_COOLDOWN_MS) {
        return res.status(429).json({ error: 'Bạn thao tác hơi nhanh, vui lòng đợi 1 giây.' });
      }
      guestSearchRate.set(ip, Date.now());
    }

    try {
      const q = (req.query.q || '').trim();
      const karaokeMode = req.query.karaoke !== 'false';
      const page = Number(req.query.page) || 1;
      if (!q) return res.json({ videos: [], hasMore: false });

      const result = await searchService.search(q, { karaokeMode, page });
      res.json(result);
    } catch (err) {
      console.error('Loi tim kiem YouTube:', err);
      res.status(500).json({ error: 'Không thể tìm kiếm YouTube' });
    }
  });

  const server = http.createServer(expressApp);
  wss = new WebSocketServer({ server });

  wss.on('connection', (ws, req) => {
    ws.send(JSON.stringify({ type: 'SYNC_STATE', state: playerManager.state }));

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!msg || typeof msg.type !== 'string') return;

      if (msg.type === 'REGISTER_TV') {
        tvClients.add(ws);
        const active = await playerManager.getActiveStreamForTv();
        if (active && ws.readyState === 1) {
          ws.send(JSON.stringify({
            type: 'LOAD_STREAM',
            payload: active,
            state: playerManager.state
          }));
        }
        return;
      }

      const isTv = tvClients.has(ws);
      const isAdmin = configStore.verifyToken(msg.token);

      if (msg.type === 'VIDEO_ENDED' || msg.type === 'TV_PROGRESS' || msg.type === 'TV_STREAM_ERROR') {
        if (!isTv && !isAdmin) return;
        playerManager.handleAction(msg.type, msg.payload || {}, { isAdmin, isTv });
        return;
      }

      if (msg.type === 'GUEST_ADD_SONG') {
        if (!isAdmin) {
          if (!configStore.getData().allowGuestQueue) {
            ws.send(JSON.stringify({ type: 'AUTH_REQUIRED' }));
            return;
          }
          const clientIp = req.socket.remoteAddress || 'guest';
          const lastAdd = guestAddRate.get(clientIp) || 0;
          if (Date.now() - lastAdd < GUEST_ADD_COOLDOWN_MS) {
            ws.send(JSON.stringify({ type: 'ERROR_TOAST', payload: { text: 'Vui lòng đợi vài giây trước khi chọn thêm bài!' } }));
            return;
          }
          guestAddRate.set(clientIp, Date.now());
        }
        const res = playerManager.handleAction('GUEST_ADD_SONG', msg.payload || {}, { isAdmin, isTv });
        if (!res.ok && res.error) {
          ws.send(JSON.stringify({ type: 'ERROR_TOAST', payload: { text: res.error } }));
        }
        return;
      }

      if (!isAdmin) {
        ws.send(JSON.stringify({ type: 'AUTH_REQUIRED' }));
        return;
      }

      playerManager.handleAction(msg.type, msg.payload || {}, { isAdmin: true, isTv });
    });

    ws.on('close', () => {
      tvClients.delete(ws);
    });
  });

  function start() {
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '0.0.0.0', () => {
        console.log(`G-Karaoke Server dang chay tai http://localhost:${port}`);
        resolve();
      });
    });
  }

  function close() {
    return new Promise((resolve) => {
      if (wss) wss.close();
      server.close(() => resolve());
    });
  }

  return {
    start,
    close,
    broadcast,
    expressApp
  };
}

module.exports = {
  createAppServer
};
