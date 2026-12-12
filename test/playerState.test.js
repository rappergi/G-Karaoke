const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const path = require('path');
const fs = require('fs');

const { createConfigStore } = require('../src/config');
const { createPlayerManager, sanitizeSong } = require('../src/playerState');
const { isValidVideoId } = require('../src/ytdlp');

function makeTempConfig() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gkaraoke-test-'));
  const file = path.join(tmpDir, 'config.json');
  return { store: createConfigStore(file), tmpDir, file };
}

test('isValidVideoId validates 11-char YouTube IDs strictly', () => {
  assert.equal(isValidVideoId('t4rjaYhmazo'), true);
  assert.equal(isValidVideoId('abc_DEF-123'), true);
  assert.equal(isValidVideoId('short'), false);
  assert.equal(isValidVideoId('t4rjaYhmazo;rm'), false);
  assert.equal(isValidVideoId(null), false);
});

test('sanitizeSong rejects invalid songs and sanitizes valid ones', () => {
  assert.equal(sanitizeSong(null), null);
  assert.equal(sanitizeSong({ videoId: 'bad' }), null);
  const clean = sanitizeSong({
    videoId: 't4rjaYhmazo',
    title: 'Bai hat test',
    thumbnail: 'javascript:alert(1)',
    duration: '4:20',
    author: 'Singer'
  });
  assert.equal(clean.videoId, 't4rjaYhmazo');
  assert.equal(clean.thumbnail, 'https://i.ytimg.com/vi/t4rjaYhmazo/hqdefault.jpg');
});

test('playerState validates volume and ignores NaN', () => {
  const { store, tmpDir } = makeTempConfig();
  const events = [];
  const ytdlpMock = {
    resolveStreamUrls: async () => ({ videoUrl: 'https://example.com/v.mp4', audioUrl: null }),
    prefetchStream: () => {},
    cancelExcept: () => {},
    invalidateCachedStream: () => {}
  };
  const pm = createPlayerManager({
    configStore: store,
    ytdlpService: ytdlpMock,
    broadcast: (type, payload) => events.push({ type, payload })
  });

  pm.handleAction('SET_VOLUME', { volume: NaN }, { isAdmin: true });
  assert.equal(pm.state.volume, 85);

  pm.handleAction('SET_VOLUME', { volume: 150 }, { isAdmin: true });
  assert.equal(pm.state.volume, 100);

  pm.handleAction('SET_VOLUME', { volume: -20 }, { isAdmin: true });
  assert.equal(pm.state.volume, 0);

  pm.handleAction('TOGGLE_MUTE', {}, { isAdmin: true });
  assert.equal(pm.state.isMuted, true);

  pm.cleanup();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('playerState prevents duplicate VIDEO_ENDED double-skipping', async () => {
  const { store, tmpDir } = makeTempConfig();
  const prefetched = [];
  const ytdlpMock = {
    resolveStreamUrls: async (id) => ({ videoUrl: `https://example.com/${id}.mp4`, audioUrl: null }),
    prefetchStream: (id) => prefetched.push(id),
    cancelExcept: () => {},
    invalidateCachedStream: () => {}
  };
  const pm = createPlayerManager({
    configStore: store,
    ytdlpService: ytdlpMock,
    broadcast: () => {}
  });

  pm.handleAction('ADD_SONG', { song: { videoId: 'aaaaaaaaaaa', title: 'Song 1' } }, { isAdmin: true });
  pm.handleAction('ADD_SONG', { song: { videoId: 'bbbbbbbbbbb', title: 'Song 2' } }, { isAdmin: true });
  pm.handleAction('ADD_SONG', { song: { videoId: 'ccccccccccc', title: 'Song 3' } }, { isAdmin: true });

  // Wait microtasks for loadAndPlaySong
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(pm.state.currentSong.videoId, 'aaaaaaaaaaa');
  assert.equal(pm.state.queue.length, 2);
  assert.ok(prefetched.includes('bbbbbbbbbbb'));

  const song1Uid = pm.state.currentSong.uid;

  // Simulate two TV tabs sending VIDEO_ENDED for song 1
  pm.handleAction('VIDEO_ENDED', { uid: song1Uid }, { isTv: true });
  pm.handleAction('VIDEO_ENDED', { uid: song1Uid }, { isTv: true });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pm.state.currentSong.videoId, 'bbbbbbbbbbb');
  assert.equal(pm.state.queue.length, 1);
  assert.equal(pm.state.history[0].videoId, 'aaaaaaaaaaa');

  pm.cleanup();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('guest add song respects allowGuestQueue setting and ignores priority', async () => {
  const { store, tmpDir } = makeTempConfig();
  const ytdlpMock = {
    resolveStreamUrls: async () => ({ videoUrl: 'https://example.com/v.mp4', audioUrl: null }),
    prefetchStream: () => {},
    cancelExcept: () => {},
    invalidateCachedStream: () => {}
  };
  const pm = createPlayerManager({
    configStore: store,
    ytdlpService: ytdlpMock,
    broadcast: () => {}
  });

  // Disabled by default
  const blocked = pm.handleAction('GUEST_ADD_SONG', { song: { videoId: 'aaaaaaaaaaa', title: 'Guest 1' } }, { isAdmin: false });
  assert.equal(blocked.ok, false);

  store.updateSettings({ allowGuestQueue: true });
  pm.syncSettingsFromConfig();

  const allowed1 = pm.handleAction('GUEST_ADD_SONG', { song: { videoId: 'aaaaaaaaaaa', title: 'Song 1' }, priority: true }, { isAdmin: false });
  const allowed2 = pm.handleAction('GUEST_ADD_SONG', { song: { videoId: 'bbbbbbbbbbb', title: 'Song 2' }, priority: true }, { isAdmin: false });
  const allowed3 = pm.handleAction('GUEST_ADD_SONG', { song: { videoId: 'ccccccccccc', title: 'Song 3' }, priority: true }, { isAdmin: false });

  await new Promise((r) => setTimeout(r, 20));
  assert.equal(allowed1.ok, true);
  assert.equal(allowed2.ok, true);
  assert.equal(allowed3.ok, true);
  // Guest priority flag must be ignored so Song 3 stays after Song 2
  assert.deepEqual(pm.state.queue.map((s) => s.videoId), ['bbbbbbbbbbb', 'ccccccccccc']);

  pm.cleanup();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('TV_STREAM_ERROR retries once with fallback stream before skipping', async () => {
  const { store, tmpDir } = makeTempConfig();
  const events = [];
  const calls = [];
  const ytdlpMock = {
    resolveStreamUrls: async (id, opts = {}) => {
      calls.push({ id, fallback: Boolean(opts.fallback) });
      return { videoUrl: `https://example.com/${id}-${opts.fallback ? 'fb' : 'hd'}.mp4`, audioUrl: null };
    },
    prefetchStream: () => {},
    cancelExcept: () => {},
    invalidateCachedStream: () => {}
  };
  const pm = createPlayerManager({
    configStore: store,
    ytdlpService: ytdlpMock,
    broadcast: (type, payload) => events.push({ type, payload })
  });

  pm.handleAction('ADD_SONG', { song: { videoId: 'Hz0fuvl-Ipo', title: 'Quan Ho' } }, { isAdmin: true });
  await new Promise((r) => setTimeout(r, 20));
  const uid = pm.state.currentSong.uid;

  // First TV error should trigger fallback stream instead of skipping
  pm.handleAction('TV_STREAM_ERROR', { uid }, { isTv: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pm.state.currentSong.uid, uid);
  assert.equal(calls.some((c) => c.fallback === true), true);
  assert.equal(events.some((e) => e.type === 'LOAD_STREAM' && e.payload.isFallback === true), true);

  // Second TV error for same uid advances/stops
  pm.handleAction('TV_STREAM_ERROR', { uid }, { isTv: true });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pm.state.currentSong, null);

  pm.cleanup();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});
