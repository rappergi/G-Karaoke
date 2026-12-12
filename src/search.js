const { execFile } = require('child_process');
const yts = require('yt-search');
const { isValidVideoId } = require('./ytdlp');

const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 40;

function formatDuration(seconds) {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) {
    return '0:00';
  }
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function normalizeYtSearchVideo(v) {
  return {
    videoId: v.videoId,
    title: v.title || 'Khong co tieu de',
    thumbnail: v.thumbnail || `https://i.ytimg.com/vi/${v.videoId}/hqdefault.jpg`,
    duration: v.timestamp || formatDuration(v.seconds),
    author: v.author?.name || 'YouTube'
  };
}

function normalizeYtDlpEntry(entry) {
  if (!entry || !isValidVideoId(entry.id)) return null;
  const thumbs = Array.isArray(entry.thumbnails) ? entry.thumbnails : [];
  const bestThumb = thumbs.length > 0 ? thumbs[thumbs.length - 1].url : null;
  return {
    videoId: entry.id,
    title: entry.title || 'Khong co tieu de',
    thumbnail: bestThumb || `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`,
    duration: entry.duration_string || formatDuration(entry.duration),
    author: entry.channel || entry.uploader || 'YouTube'
  };
}

/**
 * Create a YouTube search service combining fast initial results (yt-search)
 * and deep result expansion (yt-dlp flat-playlist search up to 80+ videos).
 * @param {{ getYtDlpPath: () => string }} ytdlpService
 */
function createSearchService(ytdlpService) {
  const cache = new Map();

  function getCached(key) {
    const item = cache.get(key);
    if (!item) return null;
    if (Date.now() > item.expiresAt) {
      cache.delete(key);
      return null;
    }
    return item.videos;
  }

  function setCached(key, videos) {
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(key, { videos, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  function searchWithYtDlp(searchQuery, count = 60) {
    return new Promise((resolve, reject) => {
      const ytDlp = ytdlpService.getYtDlpPath();
      const target = `ytsearch${count}:${searchQuery}`;
      execFile(
        ytDlp,
        [target, '--flat-playlist', '--dump-single-json', '--no-warnings'],
        { timeout: 20000, maxBuffer: 15 * 1024 * 1024 },
        (err, stdout) => {
          if (err) return reject(err);
          try {
            const parsed = JSON.parse(stdout);
            const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
            const videos = entries.map(normalizeYtDlpEntry).filter(Boolean);
            resolve(videos);
          } catch (parseErr) {
            reject(parseErr);
          }
        }
      );
    });
  }

  function buildSearchQuery(rawQuery, karaokeMode) {
    const q = String(rawQuery || '').trim();
    if (!q) return '';
    return karaokeMode && !q.toLowerCase().includes('karaoke')
      ? `${q} karaoke`
      : q;
  }

  /**
   * Search YouTube videos.
   * - page=1: fast initial batch (~18-25 results via yt-search, falling back to yt-dlp).
   * - page=2: deep batch (up to 60 results via yt-dlp).
   * - page>=3: extended batch (up to 100 results via yt-dlp).
   */
  async function search(rawQuery, { karaokeMode = true, page = 1 } = {}) {
    const searchQuery = buildSearchQuery(rawQuery, karaokeMode);
    if (!searchQuery) return { videos: [], hasMore: false };

    const safePage = Math.max(1, Math.min(3, Number(page) || 1));
    const cacheKey = `${searchQuery}::p${safePage}`;
    const cached = getCached(cacheKey);
    if (cached) {
      return { videos: cached, hasMore: safePage < 3 };
    }

    let videos = [];

    if (safePage === 1) {
      try {
        const res = await yts({ query: searchQuery, hl: 'vi', gl: 'VN', pages: 1 });
        videos = (res.videos || [])
          .filter((v) => isValidVideoId(v.videoId))
          .map(normalizeYtSearchVideo);
      } catch (err) {
        console.warn('yt-search loi, chuyen sang yt-dlp:', err.message);
      }
      if (videos.length === 0) {
        videos = await searchWithYtDlp(searchQuery, 45);
      }
    } else {
      const targetCount = safePage === 2 ? 60 : 100;
      videos = await searchWithYtDlp(searchQuery, targetCount);
    }

    // Deduplicate by videoId while preserving order
    const seen = new Set();
    const deduped = [];
    for (const v of videos) {
      if (!seen.has(v.videoId)) {
        seen.add(v.videoId);
        deduped.push(v);
      }
    }

    setCached(cacheKey, deduped);
    return {
      videos: deduped,
      hasMore: safePage < 3 && deduped.length >= 10
    };
  }

  return {
    search,
    buildSearchQuery
  };
}

module.exports = {
  createSearchService,
  formatDuration
};
