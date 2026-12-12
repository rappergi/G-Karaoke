function waitForDrainOrClose(res) {
  return new Promise((resolve) => {
    const cleanup = () => {
      res.off('drain', onDone);
      res.off('close', onDone);
      res.off('error', onDone);
    };
    const onDone = () => {
      cleanup();
      resolve();
    };
    res.on('drain', onDone);
    res.on('close', onDone);
    res.on('error', onDone);
  });
}

// 4 MB bounded chunks bypass YouTube's open-ended Range throttling on mp4_dash/m4a_dash
const CHUNK_SIZE = 4 * 1024 * 1024;
const UPSTREAM_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

/**
 * Parse an incoming HTTP Range header ("bytes=start-end" or "bytes=start-").
 * Uses standard JS Numbers (exact up to 9 PB, safe for >4GB long videos).
 * @param {string | undefined} rangeHeader
 * @returns {{ start: number, end: number | null } | null}
 */
function parseRangeHeader(rangeHeader) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return null;
  const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : null;
  if (!Number.isFinite(start) || start < 0) return null;
  if (end !== null && (!Number.isFinite(end) || end < start)) return null;
  return { start, end };
}

/**
 * Parse total byte length from an upstream Content-Range header ("bytes 0-1023/1510153088").
 * @param {string | null} contentRange
 * @returns {number | null}
 */
function parseTotalFromContentRange(contentRange) {
  if (!contentRange) return null;
  const m = /\/(\d+)$/.exec(contentRange);
  if (!m) return null;
  const total = Number(m[1]);
  return Number.isFinite(total) && total > 0 ? total : null;
}

/**
 * Extract clen query parameter from a googlevideo URL if present.
 * @param {string} targetUrl
 * @returns {number | null}
 */
function parseClenFromUrl(targetUrl) {
  try {
    const u = new URL(targetUrl);
    const clen = Number(u.searchParams.get('clen'));
    return Number.isFinite(clen) && clen > 0 ? clen : null;
  } catch {
    return null;
  }
}

/**
 * Stream a YouTube direct media URL to an Express response using bounded 4MB upstream
 * HTTP Range chunks so long/multi-GB videos start immediately and never stall.
 */
async function proxyChunkedStream(targetUrl, req, res) {
  const parsedRange = parseRangeHeader(req.headers.range);
  const start = parsedRange ? parsedRange.start : 0;
  const requestedEnd = parsedRange ? parsedRange.end : null;
  const knownTotal = parseClenFromUrl(targetUrl);

  let closed = false;
  let currentAbort = new AbortController();

  const onClose = () => {
    closed = true;
    currentAbort.abort();
  };
  req.on('close', onClose);
  res.on('close', onClose);

  try {
    // Compute first bounded chunk end
    let firstChunkEnd = start + CHUNK_SIZE - 1;
    if (requestedEnd !== null) firstChunkEnd = Math.min(firstChunkEnd, requestedEnd);
    if (knownTotal !== null) firstChunkEnd = Math.min(firstChunkEnd, knownTotal - 1);

    const firstRes = await fetch(targetUrl, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: {
        Range: `bytes=${start}-${firstChunkEnd}`,
        'User-Agent': UPSTREAM_USER_AGENT
      },
      signal: currentAbort.signal
    });

    if (!firstRes.ok && firstRes.status !== 206) {
      if (!res.headersSent) {
        res.status(firstRes.status || 502).end();
      }
      return;
    }

    const contentType = firstRes.headers.get('content-type') || 'video/mp4';
    const upstreamRange = firstRes.headers.get('content-range');
    const totalSize =
      parseTotalFromContentRange(upstreamRange) ||
      knownTotal ||
      Number(firstRes.headers.get('content-length')) ||
      0;

    if (!totalSize || start >= totalSize) {
      if (!res.headersSent) res.status(416).end();
      return;
    }

    const finalEnd = requestedEnd !== null
      ? Math.min(requestedEnd, totalSize - 1)
      : totalSize - 1;
    const totalToSend = finalEnd - start + 1;

    res.status(parsedRange ? 206 : 200);
    res.setHeader('Content-Type', contentType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store');
    if (parsedRange) {
      res.setHeader('Content-Range', `bytes ${start}-${finalEnd}/${totalSize}`);
    }
    res.setHeader('Content-Length', String(totalToSend));

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    let cursor = start;

    // Helper to pipe a fetch response body with backpressure
    const pipeBody = async (body) => {
      if (!body) return 0;
      let bytesWritten = 0;
      for await (const chunk of body) {
        if (closed) break;
        bytesWritten += chunk.length;
        if (!res.write(chunk)) {
          await waitForDrainOrClose(res);
        }
      }
      return bytesWritten;
    };

    const firstWritten = await pipeBody(firstRes.body);
    cursor += firstWritten;
    if (firstWritten === 0) {
      res.end();
      return;
    }

    // Stream remaining 4MB chunks sequentially while client keeps connection open
    while (!closed && cursor <= finalEnd) {
      currentAbort = new AbortController();
      const chunkEnd = Math.min(cursor + CHUNK_SIZE - 1, finalEnd);
      const nextRes = await fetch(targetUrl, {
        headers: {
          Range: `bytes=${cursor}-${chunkEnd}`,
          'User-Agent': UPSTREAM_USER_AGENT
        },
        signal: currentAbort.signal
      });

      if (!nextRes.ok && nextRes.status !== 206) {
        break;
      }

      const written = await pipeBody(nextRes.body);
      if (written <= 0) break;
      cursor += written;
    }

    if (!closed) {
      res.end();
    }
  } catch (err) {
    if (!closed && !res.headersSent) {
      res.status(502).end();
    } else if (!closed) {
      res.end();
    }
  } finally {
    req.off('close', onClose);
    res.off('close', onClose);
  }
}

module.exports = {
  proxyChunkedStream,
  parseRangeHeader,
  parseTotalFromContentRange,
  parseClenFromUrl
};
