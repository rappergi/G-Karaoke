const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

const { getLocalIP, getLanCandidates, generateQrSvg } = require('../src/network');
const { createConfigStore } = require('../src/config');

test('getLocalIP prioritizes real Wi-Fi/Ethernet over VMware/WSL/Docker virtual adapters', () => {
  const mockInterfaces = {
    'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.25.160.1' }],
    'VMware Network Adapter VMnet8': [{ family: 'IPv4', internal: false, address: '192.168.188.1' }],
    'Wi-Fi': [{ family: 'IPv4', internal: false, address: '192.168.1.45' }],
    'Loopback Pseudo-Interface 1': [{ family: 'IPv4', internal: true, address: '127.0.0.1' }]
  };

  assert.equal(getLocalIP(null, mockInterfaces), '192.168.1.45');
  assert.equal(getLocalIP('192.168.188.1', mockInterfaces), '192.168.188.1');
  const candidates = getLanCandidates(mockInterfaces);
  assert.equal(candidates[0].address, '192.168.1.45');
});

test('generateQrSvg produces valid SVG markup for LAN URLs', () => {
  const svg = generateQrSvg('http://192.168.1.45:8082');
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('viewBox="0 0 29 29"') || svg.includes('viewBox="0 0 33 33"'));
  assert.ok(svg.includes('<path d="M'));
  assert.ok(svg.endsWith('</svg>'));
});

test('configStore hashes passwords, signs tokens, and invalidates tokens on password change', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gkaraoke-cfg-'));
  const file = path.join(tmpDir, 'config.json');
  const store = createConfigStore(file);

  assert.equal(store.verifyCredentials('admin', '123456'), true);
  assert.equal(store.verifyCredentials('admin', 'wrong'), false);

  const token = store.createToken('admin');
  assert.equal(store.verifyToken(token), true);

  const res = store.changePassword('123456', 'newpass99');
  assert.equal(res.ok, true);
  assert.equal(store.verifyToken(token), false);
  assert.equal(store.verifyToken(res.token), true);
  assert.equal(store.verifyCredentials('admin', 'newpass99'), true);

  // Re-open store from disk to verify persistence
  const store2 = createConfigStore(file);
  assert.equal(store2.verifyCredentials('admin', 'newpass99'), true);
  assert.equal(store2.verifyToken(res.token), true);

  store2.revokeToken(res.token);
  assert.equal(store2.verifyToken(res.token), false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
