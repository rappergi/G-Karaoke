const { isValidVideoId } = require('./ytdlp');

function sanitizeSong(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isValidVideoId(raw.videoId)) return null;
  const thumb = typeof raw.thumbnail === 'string' && /^https?:\/\//i.test(raw.thumbnail)
    ? raw.thumbnail
    : `https://i.ytimg.com/vi/${raw.videoId}/hqdefault.jpg`;

  return {
    videoId: raw.videoId,
    title: String(raw.title || 'Không rõ tên bài hát').slice(0, 200),
    thumbnail: thumb,
    duration: String(raw.duration || '0:00').slice(0, 24),
    author: String(raw.author || 'YouTube').slice(0, 100)
  };
}

function createUid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * Create the centralized karaoke player state & action dispatcher.
 */
function createPlayerManager({ configStore, ytdlpService, broadcast, onToggleTvDisplay }) {
  const cfg = configStore.getData();

  const state = {
    currentSong: null,
    queue: [],
    history: Array.isArray(cfg.history) ? [...cfg.history] : [],
    favorites: Array.isArray(cfg.favorites) ? [...cfg.favorites] : [],
    isPlaying: false,
    volume: typeof cfg.volume === 'number' ? cfg.volume : 85,
    isMuted: false,
    currentTime: 0,
    duration: 0,
    tvMonitorIndex: 1,
    allowGuestQueue: Boolean(cfg.allowGuestQueue)
  };

  let errorAdvanceTimer = null;
  let currentStreams = null; // { uid, videoUrl, audioUrl }
  const fallbackAttemptedUids = new Set();

  function clearErrorTimer() {
    if (errorAdvanceTimer) {
      clearTimeout(errorAdvanceTimer);
      errorAdvanceTimer = null;
    }
  }

  function persistLists() {
    configStore.saveLists({
      history: state.history,
      favorites: state.favorites
    });
  }

  function prefetchNextInQueue() {
    if (state.queue.length > 0) {
      ytdlpService.prefetchStream(state.queue[0].videoId);
    }
  }

  function pushToHistory(song) {
    if (!song) return;
    // Avoid immediate duplicate back-to-back in history
    state.history = state.history.filter((h) => h.videoId !== song.videoId);
    state.history.unshift({
      videoId: song.videoId,
      title: song.title,
      thumbnail: song.thumbnail,
      duration: song.duration,
      author: song.author,
      playedAt: Date.now()
    });
    if (state.history.length > 100) state.history.length = 100;
    persistLists();
  }

  function buildClientStreamUrls(uid, streams, isFallback = false) {
    const fbParam = isFallback ? '&fb=1' : '';
    const encUid = encodeURIComponent(uid);
    return {
      videoUrl: `/api/stream?uid=${encUid}&kind=video${fbParam}`,
      audioUrl: streams.audioUrl ? `/api/stream?uid=${encUid}&kind=audio${fbParam}` : null
    };
  }

  function getRawStreamUrls(uid) {
    if (!currentStreams || !state.currentSong) return null;
    if (uid && currentStreams.uid !== uid) return null;
    return {
      videoUrl: currentStreams.videoUrl,
      audioUrl: currentStreams.audioUrl
    };
  }

  async function loadAndPlaySong(song) {
    clearErrorTimer();
    currentStreams = null;
    state.currentSong = song;
    state.isPlaying = true;
    state.currentTime = 0;
    state.duration = 0;

    // Cancel stale yt-dlp lookups for skipped songs
    ytdlpService.cancelExcept(song.videoId);
    broadcast('OSD', { text: `⏳ Đang tải HD: ${song.title}` }, state);

    try {
      const streams = await ytdlpService.resolveStreamUrls(song.videoId);
      // Verify the user did not skip while yt-dlp was resolving
      if (!state.currentSong || state.currentSong.uid !== song.uid) return;

      currentStreams = { uid: song.uid, ...streams };
      const clientStreams = buildClientStreamUrls(song.uid, streams, false);
      broadcast('LOAD_STREAM', { song, ...clientStreams }, state);
      prefetchNextInQueue();
    } catch (err) {
      if (!state.currentSong || state.currentSong.uid !== song.uid) return;
      broadcast('OSD', { text: '⚠ Lỗi tải video, tự động chuyển bài...' }, state);
      const failedUid = song.uid;
      errorAdvanceTimer = setTimeout(() => {
        errorAdvanceTimer = null;
        if (state.currentSong && state.currentSong.uid === failedUid) {
          playNextSong();
        }
      }, 2000);
    }
  }

  function playNextSong() {
    clearErrorTimer();
    if (state.currentSong) {
      pushToHistory(state.currentSong);
    }

    if (state.queue.length > 0) {
      const next = state.queue.shift();
      loadAndPlaySong(next);
    } else {
      currentStreams = null;
      state.currentSong = null;
      state.isPlaying = false;
      state.currentTime = 0;
      state.duration = 0;
      broadcast('STOP_VIDEO', {}, state);
    }
  }

  async function getActiveStreamForTv() {
    if (!state.currentSong) return null;
    const isFb = fallbackAttemptedUids.has(state.currentSong.uid);
    if (currentStreams && currentStreams.uid === state.currentSong.uid) {
      const clientStreams = buildClientStreamUrls(state.currentSong.uid, currentStreams, isFb);
      return {
        song: state.currentSong,
        ...clientStreams,
        currentTime: state.currentTime,
        isPlaying: state.isPlaying
      };
    }
    try {
      const streams = await ytdlpService.resolveStreamUrls(state.currentSong.videoId, { fallback: isFb });
      if (!state.currentSong) return null;
      currentStreams = { uid: state.currentSong.uid, ...streams };
      const clientStreams = buildClientStreamUrls(state.currentSong.uid, streams, isFb);
      return {
        song: state.currentSong,
        ...clientStreams,
        currentTime: state.currentTime,
        isPlaying: state.isPlaying
      };
    } catch {
      return null;
    }
  }

  function handleAction(type, payload = {}, { isAdmin = false, isTv = false } = {}) {
    switch (type) {
      case 'ADD_SONG':
      case 'GUEST_ADD_SONG': {
        const cleanSong = sanitizeSong(payload.song);
        if (!cleanSong) return { ok: false, error: 'Thông tin bài hát không hợp lệ' };

        if (!isAdmin && !state.allowGuestQueue) {
          return { ok: false, error: 'Chế độ khách không được phép chọn bài' };
        }
        if (state.queue.length >= 100) {
          return { ok: false, error: 'Hàng chờ đã đạt tối đa 100 bài' };
        }

        const priority = isAdmin ? Boolean(payload.priority) : false;
        const song = { ...cleanSong, uid: createUid() };

        if (!state.currentSong) {
          loadAndPlaySong(song);
        } else if (priority) {
          state.queue.unshift(song);
          broadcast('OSD', { text: `★ Đã ưu tiên: ${song.title}` }, state);
          prefetchNextInQueue();
        } else {
          state.queue.push(song);
          broadcast('OSD', { text: `+ Đã thêm bài: ${song.title}` }, state);
          if (state.queue.length === 1) prefetchNextInQueue();
        }
        return { ok: true };
      }

      case 'PRIORITIZE_QUEUE_ITEM': {
        if (!isAdmin) return { ok: false };
        const idx = state.queue.findIndex((s) => s.uid === payload.uid);
        if (idx > 0) {
          const [item] = state.queue.splice(idx, 1);
          state.queue.unshift(item);
          broadcast('OSD', { text: `★ Ưu tiên phát kế tiếp: ${item.title}` }, state);
          prefetchNextInQueue();
        }
        return { ok: true };
      }

      case 'MOVE_QUEUE_ITEM': {
        if (!isAdmin) return { ok: false };
        const index = Number(payload.index);
        const direction = Number(payload.direction);
        if (!Number.isInteger(index) || (direction !== -1 && direction !== 1)) return { ok: false };
        const target = index + direction;
        if (index >= 0 && target >= 0 && target < state.queue.length) {
          const temp = state.queue[index];
          state.queue[index] = state.queue[target];
          state.queue[target] = temp;
          broadcast('SYNC_STATE', {}, state);
          prefetchNextInQueue();
        }
        return { ok: true };
      }

      case 'REORDER_QUEUE': {
        if (!isAdmin) return { ok: false };
        const fromIndex = Number(payload.fromIndex);
        const toIndex = Number(payload.toIndex);
        if (
          Number.isInteger(fromIndex) && Number.isInteger(toIndex) &&
          fromIndex >= 0 && fromIndex < state.queue.length &&
          toIndex >= 0 && toIndex < state.queue.length &&
          fromIndex !== toIndex
        ) {
          const [moved] = state.queue.splice(fromIndex, 1);
          state.queue.splice(toIndex, 0, moved);
          broadcast('SYNC_STATE', {}, state);
          prefetchNextInQueue();
        }
        return { ok: true };
      }

      case 'REMOVE_QUEUE_ITEM': {
        if (!isAdmin) return { ok: false };
        state.queue = state.queue.filter((s) => s.uid !== payload.uid);
        broadcast('SYNC_STATE', {}, state);
        prefetchNextInQueue();
        return { ok: true };
      }

      case 'CLEAR_QUEUE': {
        if (!isAdmin) return { ok: false };
        state.queue = [];
        broadcast('OSD', { text: 'Đã xóa toàn bộ danh sách chờ' }, state);
        return { ok: true };
      }

      case 'NEXT_SONG': {
        if (!isAdmin) return { ok: false };
        broadcast('OSD', { text: '⏭ Đang chuyển bài...' }, state);
        playNextSong();
        return { ok: true };
      }

      case 'VIDEO_ENDED': {
        if (!isTv && !isAdmin) return { ok: false };
        if (!state.currentSong) return { ok: true };
        // Require matching uid so multiple TV tabs or stale error timers cannot double-skip
        if (payload.uid && payload.uid !== state.currentSong.uid) {
          return { ok: true };
        }
        if (payload.reason === 'error') {
          ytdlpService.invalidateCachedStream(state.currentSong.videoId);
        }
        broadcast('OSD', { text: '⏭ Đang chuyển bài...' }, state);
        playNextSong();
        return { ok: true };
      }

      case 'TV_STREAM_ERROR': {
        if (!isTv && !isAdmin) return { ok: false };
        const song = state.currentSong;
        if (!song || (payload.uid && payload.uid !== song.uid)) {
          return { ok: true };
        }
        ytdlpService.invalidateCachedStream(song.videoId);

        if (!fallbackAttemptedUids.has(song.uid)) {
          fallbackAttemptedUids.add(song.uid);
          broadcast('OSD', { text: '⚠ Đang thử luồng dự phòng...' }, state);
          ytdlpService
            .resolveStreamUrls(song.videoId, { useCache: false, fallback: true })
            .then((streams) => {
              if (!state.currentSong || state.currentSong.uid !== song.uid) return;
              currentStreams = { uid: song.uid, ...streams };
              const clientStreams = buildClientStreamUrls(song.uid, streams, true);
              broadcast('LOAD_STREAM', { song, ...clientStreams, isFallback: true }, state);
            })
            .catch(() => {
              if (!state.currentSong || state.currentSong.uid !== song.uid) return;
              broadcast('OSD', { text: '⚠ Lỗi phát video, tự động chuyển bài...' }, state);
              playNextSong();
            });
          return { ok: true };
        }

        broadcast('OSD', { text: '⚠ Lỗi phát video, tự động chuyển bài...' }, state);
        playNextSong();
        return { ok: true };
      }

      case 'REPLAY_SONG': {
        if (!isAdmin || !state.currentSong) return { ok: false };
        state.isPlaying = true;
        state.currentTime = 0;
        broadcast('REPLAY_VIDEO', {}, state);
        broadcast('OSD', { text: '↺ Hát lại từ đầu' }, state);
        return { ok: true };
      }

      case 'TOGGLE_PLAY': {
        if (!isAdmin || !state.currentSong) return { ok: false };
        state.isPlaying = !state.isPlaying;
        broadcast(state.isPlaying ? 'PLAY_VIDEO' : 'PAUSE_VIDEO', {}, state);
        broadcast('OSD', { text: state.isPlaying ? '▶ Tiếp tục phát' : '⏸ Tạm dừng' }, state);
        return { ok: true };
      }

      case 'SEEK_TO': {
        if (!isAdmin || !state.currentSong) return { ok: false };
        const t = Number(payload.time);
        if (!Number.isFinite(t) || t < 0) return { ok: false };
        const clamped = state.duration > 0 ? Math.min(t, state.duration) : t;
        state.currentTime = clamped;
        broadcast('SEEK_VIDEO', { time: clamped }, state);
        return { ok: true };
      }

      case 'TV_PROGRESS': {
        if (!isTv || !state.currentSong) return { ok: false };
        if (payload.uid !== state.currentSong.uid) return { ok: false };
        const cur = Number(payload.currentTime);
        const dur = Number(payload.duration);
        if (Number.isFinite(cur) && cur >= 0) state.currentTime = cur;
        if (Number.isFinite(dur) && dur >= 0) state.duration = dur;
        broadcast('PROGRESS', {
          uid: state.currentSong.uid,
          currentTime: state.currentTime,
          duration: state.duration
        });
        return { ok: true };
      }

      case 'SET_VOLUME': {
        if (!isAdmin) return { ok: false };
        const vol = Number(payload.volume);
        if (!Number.isFinite(vol)) return { ok: false };
        state.volume = Math.max(0, Math.min(100, Math.round(vol)));
        if (state.volume > 0) state.isMuted = false;
        configStore.updateSettings({ volume: state.volume });
        broadcast('APPLY_VOLUME', { volume: state.volume, isMuted: state.isMuted }, state);
        broadcast('OSD', { text: `🔊 Âm lượng: ${state.volume}%` }, state);
        return { ok: true };
      }

      case 'TOGGLE_MUTE': {
        if (!isAdmin) return { ok: false };
        state.isMuted = !state.isMuted;
        broadcast('APPLY_VOLUME', { volume: state.volume, isMuted: state.isMuted }, state);
        broadcast('OSD', { text: state.isMuted ? '🔇 Đã tắt tiếng' : `🔊 Âm lượng: ${state.volume}%` }, state);
        return { ok: true };
      }

      case 'TOGGLE_FAVORITE': {
        if (!isAdmin) return { ok: false };
        const cleanSong = sanitizeSong(payload.song);
        if (!cleanSong) return { ok: false };
        const exists = state.favorites.some((f) => f.videoId === cleanSong.videoId);
        if (exists) {
          state.favorites = state.favorites.filter((f) => f.videoId !== cleanSong.videoId);
        } else {
          state.favorites.unshift(cleanSong);
          if (state.favorites.length > 200) state.favorites.length = 200;
        }
        persistLists();
        broadcast('SYNC_STATE', {}, state);
        return { ok: true, isFavorite: !exists };
      }

      case 'CLEAR_HISTORY': {
        if (!isAdmin) return { ok: false };
        state.history = [];
        persistLists();
        broadcast('SYNC_STATE', {}, state);
        return { ok: true };
      }

      case 'TOGGLE_TV_SCREEN': {
        if (!isAdmin) return { ok: false };
        if (typeof onToggleTvDisplay === 'function') {
          onToggleTvDisplay();
        }
        return { ok: true };
      }

      default:
        return { ok: false };
    }
  }

  function syncSettingsFromConfig() {
    state.allowGuestQueue = Boolean(configStore.getData().allowGuestQueue);
    broadcast('SYNC_STATE', {}, state);
  }

  return {
    state,
    handleAction,
    getActiveStreamForTv,
    getRawStreamUrls,
    syncSettingsFromConfig,
    cleanup: clearErrorTimer
  };
}

module.exports = {
  createPlayerManager,
  sanitizeSong
};
