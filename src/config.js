const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

/**
 * Hash a plaintext password with a random 16-byte salt using scrypt.
 * @param {string} password
 * @returns {string} Format: "salt:hashHex"
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verify a plaintext password against a stored "salt:hashHex" string.
 * @param {string} password
 * @param {string} storedHash
 * @returns {boolean}
 */
function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string' || !storedHash.includes(':')) {
    return false;
  }
  const [salt, originalHex] = storedHash.split(':');
  if (!salt || !originalHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

/**
 * Create a persistent configuration & auth store backed by a JSON file.
 * @param {string} configFilePath
 */
function createConfigStore(configFilePath) {
  const revokedTokens = new Set();
  let saveTimer = null;

  const defaultData = () => ({
    adminUser: 'admin',
    adminPassHash: hashPassword('123456'),
    authSecret: crypto.randomBytes(32).toString('hex'),
    tokenVersion: 1,
    allowGuestQueue: false,
    preferredIp: null,
    volume: 85,
    history: [],
    favorites: []
  });

  let data = defaultData();

  function load() {
    try {
      if (fs.existsSync(configFilePath)) {
        const parsed = JSON.parse(fs.readFileSync(configFilePath, 'utf8'));
        data = {
          ...defaultData(),
          ...parsed,
          history: Array.isArray(parsed.history) ? parsed.history.slice(0, 100) : [],
          favorites: Array.isArray(parsed.favorites) ? parsed.favorites.slice(0, 200) : []
        };
      } else {
        saveSync();
      }
    } catch (err) {
      console.error('Khong the doc file cau hinh, dung mac dinh:', err.message);
      data = defaultData();
    }
    return data;
  }

  function saveSync() {
    try {
      fs.mkdirSync(path.dirname(configFilePath), { recursive: true });
      fs.writeFileSync(configFilePath, JSON.stringify(data, null, 2), 'utf8');
    } catch (err) {
      console.error('Khong the luu file cau hinh:', err.message);
    }
  }

  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveSync();
    }, 300);
  }

  function verifyCredentials(username, password) {
    if (username !== data.adminUser) return false;
    return verifyPassword(password, data.adminPassHash);
  }

  function createToken(username) {
    const payload = Buffer.from(JSON.stringify({
      u: username,
      v: data.tokenVersion,
      exp: Date.now() + TOKEN_TTL_MS,
      jti: crypto.randomBytes(8).toString('hex')
    })).toString('base64url');
    const sig = crypto
      .createHmac('sha256', data.authSecret)
      .update(payload)
      .digest('base64url');
    return `${payload}.${sig}`;
  }

  function verifyToken(token) {
    if (!token || typeof token !== 'string' || revokedTokens.has(token)) return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payloadB64, sig] = parts;
    if (!payloadB64 || !sig) return false;

    const expectedSig = crypto
      .createHmac('sha256', data.authSecret)
      .update(payloadB64)
      .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return false;
    }

    try {
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
      if (parsed.u !== data.adminUser) return false;
      if (parsed.v !== data.tokenVersion) return false;
      if (typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return false;
      return true;
    } catch {
      return false;
    }
  }

  function revokeToken(token) {
    if (token) revokedTokens.add(token);
  }

  function changePassword(currentPassword, newPassword) {
    if (!verifyPassword(currentPassword, data.adminPassHash)) {
      return { ok: false, message: 'Mật khẩu hiện tại không đúng!' };
    }
    if (typeof newPassword !== 'string' || newPassword.length < 4) {
      return { ok: false, message: 'Mật khẩu mới phải có ít nhất 4 ký tự!' };
    }
    data.adminPassHash = hashPassword(newPassword);
    data.tokenVersion += 1;
    revokedTokens.clear();
    saveSync();
    return { ok: true, token: createToken(data.adminUser) };
  }

  function updateSettings(partial = {}) {
    if (typeof partial.allowGuestQueue === 'boolean') {
      data.allowGuestQueue = partial.allowGuestQueue;
    }
    if (partial.preferredIp === null || typeof partial.preferredIp === 'string') {
      data.preferredIp = partial.preferredIp || null;
    }
    if (typeof partial.volume === 'number' && Number.isFinite(partial.volume)) {
      data.volume = Math.max(0, Math.min(100, Math.round(partial.volume)));
    }
    scheduleSave();
  }

  function saveLists({ history, favorites }) {
    if (Array.isArray(history)) data.history = history.slice(0, 100);
    if (Array.isArray(favorites)) data.favorites = favorites.slice(0, 200);
    scheduleSave();
  }

  load();

  return {
    getData: () => data,
    verifyCredentials,
    createToken,
    verifyToken,
    revokeToken,
    changePassword,
    updateSettings,
    saveLists,
    saveSync
  };
}

module.exports = {
  createConfigStore,
  hashPassword,
  verifyPassword
};
