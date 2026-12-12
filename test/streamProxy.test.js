const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const express = require('express');

const {
  proxyChunkedStream,
  parseRangeHeader,
  parseTotalFromContentRange,
  parseClenFromUrl
} = require('../src/streamProxy');

test('parseRangeHeader handles open, bounded, and >4GB ranges safely', () => {
  assert.deepEqual(parseRangeHeader('bytes=0-'), { start: 0, end: null });
  assert.deepEqual(parseRangeHeader('bytes=1024-2047'), { start: 1024, end: 2047 });
  assert.deepEqual(parseRangeHeader('bytes=5000000000-5000999999'), {
    start: 5000000000,
    end: 5000999999
  });
  assert.equal(parseRangeHeader('invalid'), null);
});

test('parseTotalFromContentRange and parseClenFromUrl extract large sizes', () => {
  assert.equal(parseTotalFromContentRange('bytes 0-1023/3908685828'), 3908685828);
  assert.equal(
    parseClenFromUrl('https://rr2.googlevideo.com/videoplayback?itag=137&clen=3908685828'),
    3908685828
  );
});

test('proxyChunkedStream stitches multiple upstream chunks seamlessly for open-ended Range', async () => {
  const totalBytes = 9 * 1024 * 1024; // 9 MB (> 2 x 4MB chunks)
  const sourceBuf = Buffer.alloc(totalBytes);
  for (let i = 0; i < totalBytes; i += 4096) {
    sourceBuf[i] = (i / 4096) & 0xff;
  }

  let upstreamCalls = 0;
  const upstream = http.createServer((req, res) => {
    upstreamCalls += 1;
    const r = parseRangeHeader(req.headers.range);
    assert.ok(r && r.end !== null, 'Upstream request must always be a bounded Range');
    const end = Math.min(r.end, totalBytes - 1);
    const slice = sourceBuf.subarray(r.start, end + 1);
    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Range': `bytes ${r.start}-${end}/${totalBytes}`,
      'Content-Length': String(slice.length)
    });
    res.end(slice);
  });

  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const upPort = upstream.address().port;

  const app = express();
  app.get('/stream', (req, res) => {
    proxyChunkedStream(`http://127.0.0.1:${upPort}/video?clen=${totalBytes}`, req, res);
  });
  const proxySrv = http.createServer(app);
  await new Promise((r) => proxySrv.listen(0, '127.0.0.1', r));
  const proxyPort = proxySrv.address().port;

  const clientRes = await fetch(`http://127.0.0.1:${proxyPort}/stream`, {
    headers: { Range: 'bytes=1000-' }
  });
  assert.equal(clientRes.status, 206);
  assert.equal(clientRes.headers.get('content-range'), `bytes 1000-${totalBytes - 1}/${totalBytes}`);

  const received = Buffer.from(await clientRes.arrayBuffer());
  assert.equal(received.length, totalBytes - 1000);
  assert.equal(received.equals(sourceBuf.subarray(1000)), true);
  assert.equal(upstreamCalls, 3); // 4MB + 4MB + ~1MB

  proxySrv.close();
  upstream.close();
});
