const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;
const STREAM_CACHE_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours

/**
 * Validate a YouTube video ID strictly to prevent argument/URL injection.
 * @param {unknown} videoId
 * @returns {boolean}
 */
function isValidVideoId(videoId) {
  return typeof videoId === 'string' && VIDEO_ID_REGEX.test(videoId);
}

/**
 * Resolve the path to yt-dlp.exe in both dev and packaged Electron builds.
 * @param {{ isPackaged?: boolean }} [electronApp]
 * @returns {string}
 */
function getYtDlpPath(electronApp) {
  const basePath = electronApp && electronApp.isPackaged
    ? process.resourcesPath
    : path.resolve(__dirname, '..');
  const localExe = path.join(basePath, 'yt-dlp.exe');
  if (fs.existsSync(localExe)) return localExe;
  return 'yt-dlp';
}

/**
 * Create a yt-dlp service with active-process cancellation, stream caching, and prefetching.
 * @param {{ electronApp?: { isPackaged?: boolean } }} [options]
 */
function createYtDlpService(options = {}) {
  const { electronApp } = options;
  const activeResolutions = new Map(); // videoId -> Set<ChildProcess>
  const inflight = new Map();          // videoId -> Promise<{ videoUrl, audioUrl }>
  const streamCache = new Map();       // videoId -> { videoUrl, audioUrl, expiresAt }

  function getCachedStream(videoId) {
    const entry = streamCache.get(videoId);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      streamCache.delete(videoId);
      return null;
    }
    return { videoUrl: entry.videoUrl, audioUrl: entry.audioUrl };
  }

  function invalidateCachedStream(videoId) {
    streamCache.delete(videoId);
    streamCache.delete(`${videoId}:fb`);
  }

  function trackProcess(videoId, child) {
    if (!child) return;
    if (!activeResolutions.has(videoId)) activeResolutions.set(videoId, new Set());
    activeResolutions.get(videoId).add(child);
    const untrack = () => {
      const set = activeResolutions.get(videoId);
      if (set) {
        set.delete(child);
        if (set.size === 0) activeResolutions.delete(videoId);
      }
    };
    child.once('exit', untrack);
    child.once('error', untrack);
  }

  function cancelExcept(keepVideoId = null) {
    for (const [vid, procs] of activeResolutions.entries()) {
      if (vid === keepVideoId) continue;
      for (const proc of procs) {
        try {
          proc.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
      activeResolutions.delete(vid);
      inflight.delete(vid);
    }
  }

  function cleanup() {
    cancelExcept(null);
  }

  const PRIMARY_FORMAT =
    'bestvideo[height<=1080][protocol=https][vcodec^=avc1]+bestaudio[protocol=https][ext=m4a]/' +
    'bestvideo[height<=1080][protocol=https][ext=mp4]+bestaudio[protocol=https][ext=m4a]/' +
    'bestvideo[height<=1080][protocol=https]+bestaudio[protocol=https]/' +
    'best[protocol=https]';
  const FALLBACK_FORMAT =
    'bestvideo[height<=720][protocol=https][vcodec^=avc1]+bestaudio[protocol=https][ext=m4a]/' +
    'bestvideo[height<=720][protocol=https]+bestaudio[protocol=https]/' +
    'best[protocol=https]';

  function isPlayableHttpUrl(u) {
    return typeof u === 'string' && /^https?:\/\//i.test(u) && !/hls_playlist|\.m3u8(\?|$)/i.test(u);
  }

  function resolveStreamUrls(videoId, { useCache = true, fallback = false } = {}) {
    if (!isValidVideoId(videoId)) {
      return Promise.reject(new Error('Ma video YouTube khong hop le'));
    }

    const cacheKey = fallback ? `${videoId}:fb` : videoId;

    if (useCache) {
      const cached = getCachedStream(cacheKey);
      if (cached) return Promise.resolve(cached);
    }

    if (inflight.has(cacheKey)) {
      return inflight.get(cacheKey);
    }

    const promise = new Promise((resolve, reject) => {
      const ytDlp = getYtDlpPath(electronApp);
      const url = `https://www.youtube.com/watch?v=${videoId}`;
      const args = [
        '--force-ipv4',
        '-f', fallback ? FALLBACK_FORMAT : PRIMARY_FORMAT,
        '-g',
        '--no-playlist',
        '--no-warnings',
        url
      ];

      const child = execFile(ytDlp, args, { timeout: 35000 }, (err, stdout, stderr) => {
        inflight.delete(cacheKey);
        if (err) {
          if (err.killed) {
            return reject(new Error('Da huy tai video cu'));
          }
          console.error('Loi yt-dlp:', stderr || err.message);
          return reject(new Error('Khong the lay luong video tu yt-dlp'));
        }
        const urls = stdout.trim().split(/\r?\n/).filter(isPlayableHttpUrl);
        if (urls.length === 0) {
          if (!fallback) {
            return resolveStreamUrls(videoId, { useCache: false, fallback: true }).then(resolve, reject);
          }
          return reject(new Error('Khong tim thay link stream hop le'));
        }
        const result = {
          videoUrl: urls[0],
          audioUrl: urls.length > 1 ? urls[1] : null
        };
        streamCache.set(cacheKey, {
          ...result,
          expiresAt: Date.now() + STREAM_CACHE_TTL_MS
        });
        resolve(result);
      });

      trackProcess(videoId, child);
    });

    inflight.set(cacheKey, promise);
    return promise;
  }

  function prefetchStream(videoId) {
    if (!isValidVideoId(videoId)) return;
    if (getCachedStream(videoId) || inflight.has(videoId)) return;
    resolveStreamUrls(videoId, { useCache: true }).catch(() => {
      // Prefetch failure is non-fatal
    });
  }

  function updateYtDlp() {
    return new Promise((resolve) => {
      const ytDlp = getYtDlpPath(electronApp);
      execFile(ytDlp, ['-U'], { timeout: 60000 }, (err, stdout, stderr) => {
        const output = (stdout || stderr || err?.message || '').trim();
        if (err) {
          return resolve({ success: false, message: output || 'Cap nhat yt-dlp that bai' });
        }
        resolve({ success: true, message: output || 'yt-dlp da o phien ban moi nhat' });
      });
    });
  }

  return {
    getYtDlpPath: () => getYtDlpPath(electronApp),
    resolveStreamUrls,
    prefetchStream,
    invalidateCachedStream,
    cancelExcept,
    cleanup,
    updateYtDlp
  };
}

module.exports = {
  isValidVideoId,
  getYtDlpPath,
  createYtDlpService
};
