/**
 * Minimal, dependency-free ISO/IEC 18004 QR Code SVG generator (Byte mode).
 * Supports single-block versions 1..5 (up to 106 UTF-8 bytes).
 */

const VERSIONS = [
  // [version, size, ecLevelCode, ecBits(01=L,00=M), dataBytes, ecBytes, alignPos]
  { v: 1, size: 21, ecBits: 0b00, dataBytes: 16, ecBytes: 10, align: [] },   // M: max 14 bytes
  { v: 2, size: 25, ecBits: 0b00, dataBytes: 28, ecBytes: 16, align: [18] }, // M: max 26 bytes
  { v: 3, size: 29, ecBits: 0b00, dataBytes: 44, ecBytes: 26, align: [22] }, // M: max 42 bytes
  { v: 4, size: 33, ecBits: 0b01, dataBytes: 80, ecBytes: 20, align: [26] }, // L: max 78 bytes
  { v: 5, size: 37, ecBits: 0b01, dataBytes: 108, ecBytes: 26, align: [30] } // L: max 106 bytes
];

// GF(256) exp/log tables with primitive polynomial 0x11d
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeECC(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(data.length + ecCount);
  res.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

function encodeData(bytes, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Mode: Byte (0100), Character count (8 bits for V1-V9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = spec.dataBytes * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i + b];
    out.push(byte);
  }
  let padToggle = true;
  while (out.length < spec.dataBytes) {
    out.push(padToggle ? 0xec : 0x11);
    padToggle = !padToggle;
  }
  return new Uint8Array(out);
}

function createMatrix(size) {
  return {
    size,
    modules: Array.from({ length: size }, () => new Uint8Array(size)),
    reserved: Array.from({ length: size }, () => new Uint8Array(size))
  };
}

function setModule(m, r, c, val, reserve = true) {
  if (r < 0 || c < 0 || r >= m.size || c >= m.size) return;
  m.modules[r][c] = val ? 1 : 0;
  if (reserve) m.reserved[r][c] = 1;
}

function placeFinder(m, row, col) {
  for (let dr = -1; dr <= 7; dr++) {
    for (let dc = -1; dc <= 7; dc++) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || c < 0 || r >= m.size || c >= m.size) continue;
      const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const isDark =
        inBox &&
        (dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      setModule(m, r, c, isDark, true);
    }
  }
}

function placeAlignment(m, row, col) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const isDark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      setModule(m, row + dr, col + dc, isDark, true);
    }
  }
}

function placeFunctionPatterns(m, spec) {
  const s = m.size;
  placeFinder(m, 0, 0);
  placeFinder(m, 0, s - 7);
  placeFinder(m, s - 7, 0);

  for (let i = 8; i < s - 8; i++) {
    setModule(m, 6, i, i % 2 === 0, true);
    setModule(m, i, 6, i % 2 === 0, true);
  }

  for (const pos of spec.align) {
    placeAlignment(m, pos, pos);
  }

  // Dark module
  setModule(m, 4 * spec.v + 9, 8, 1, true);

  // Reserve format info areas
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      m.reserved[8][i] = 1;
      m.reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    m.reserved[8][s - 1 - i] = 1;
    if (i < 7) m.reserved[s - 1 - i][8] = 1;
  }
}

function placeCodewords(m, codewords) {
  const s = m.size;
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let up = true;

  for (let col = s - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < s; i++) {
      const r = up ? s - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!m.reserved[r][c]) {
          let bit = 0;
          if (bitIdx < totalBits) {
            bit = (codewords[bitIdx >> 3] >>> (7 - (bitIdx & 7))) & 1;
            bitIdx++;
          }
          m.modules[r][c] = bit;
        }
      }
    }
    up = !up;
  }
}

function maskBit(maskId, r, c) {
  switch (maskId) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2 + (r * c) % 3) === 0;
    case 6: return (((r * c) % 2 + (r * c) % 3) % 2) === 0;
    case 7: return (((r + c) % 2 + (r * c) % 3) % 2) === 0;
    default: return false;
  }
}

function computeFormatBits(ecBits, maskId) {
  const data = (ecBits << 3) | maskId;
  let rem = data << 10;
  const gen = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= gen << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function applyFormat(m, ecBits, maskId) {
  const fmt = computeFormatBits(ecBits, maskId);
  const s = m.size;
  for (let i = 0; i < 15; i++) {
    const bit = (fmt >>> i) & 1;
    // Vertical (top-left -> bottom-left)
    if (i < 6) m.modules[i][8] = bit;
    else if (i < 8) m.modules[i + 1][8] = bit;
    else m.modules[s - 15 + i][8] = bit;

    // Horizontal (top-right -> top-left)
    if (i < 8) m.modules[8][s - 1 - i] = bit;
    else if (i < 9) m.modules[8][15 - i] = bit;
    else m.modules[8][14 - i] = bit;
  }
}

function penaltyScore(m) {
  const s = m.size;
  let score = 0;

  // Rule 1: 5+ consecutive same-color modules in rows/cols
  for (let r = 0; r < s; r++) {
    let runR = 1, runC = 1;
    for (let c = 1; c < s; c++) {
      if (m.modules[r][c] === m.modules[r][c - 1]) runR++;
      else { if (runR >= 5) score += 3 + (runR - 5); runR = 1; }

      if (m.modules[c][r] === m.modules[c - 1][r]) runC++;
      else { if (runC >= 5) score += 3 + (runC - 5); runC = 1; }
    }
    if (runR >= 5) score += 3 + (runR - 5);
    if (runC >= 5) score += 3 + (runC - 5);
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < s - 1; r++) {
    for (let c = 0; c < s - 1; c++) {
      const v = m.modules[r][c];
      if (v === m.modules[r][c + 1] && v === m.modules[r + 1][c] && v === m.modules[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 4: dark ratio
  let dark = 0;
  for (let r = 0; r < s; r++) {
    for (let c = 0; c < s; c++) dark += m.modules[r][c];
  }
  const pct = (dark * 100) / (s * s);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

/**
 * Generate a QR Code matrix for the given UTF-8 string.
 * @param {string} text
 * @returns {{ size: number, modules: Uint8Array[] }}
 */
function generateQrMatrix(text) {
  const bytes = Buffer.from(String(text), 'utf8');
  const spec = VERSIONS.find((v) => bytes.length <= v.dataBytes - 2);
  if (!spec) {
    throw new Error('Noi dung qua dai de tao QR Code');
  }

  const data = encodeData(bytes, spec);
  const ecc = computeECC(data, spec.ecBytes);
  const codewords = new Uint8Array(data.length + ecc.length);
  codewords.set(data, 0);
  codewords.set(ecc, data.length);

  let bestMatrix = null;
  let bestScore = Infinity;

  for (let maskId = 0; maskId < 8; maskId++) {
    const m = createMatrix(spec.size);
    placeFunctionPatterns(m, spec);
    placeCodewords(m, codewords);

    for (let r = 0; r < spec.size; r++) {
      for (let c = 0; c < spec.size; c++) {
        if (!m.reserved[r][c] && maskBit(maskId, r, c)) {
          m.modules[r][c] ^= 1;
        }
      }
    }
    applyFormat(m, spec.ecBits, maskId);

    const sc = penaltyScore(m);
    if (sc < bestScore) {
      bestScore = sc;
      bestMatrix = m;
    }
  }

  return bestMatrix;
}

/**
 * Render a QR Code as a crisp SVG string.
 * @param {string} text
 * @param {{ margin?: number, darkColor?: string, lightColor?: string }} options
 * @returns {string}
 */
function generateQrSvg(text, options = {}) {
  const margin = options.margin ?? 2;
  const darkColor = options.darkColor || '#060e1e';
  const lightColor = options.lightColor || '#ffffff';
  const matrix = generateQrMatrix(text);
  const total = matrix.size + margin * 2;

  const paths = [];
  for (let r = 0; r < matrix.size; r++) {
    for (let c = 0; c < matrix.size; c++) {
      if (matrix.modules[r][c]) {
        paths.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${lightColor}"/><path d="${paths.join('')}" fill="${darkColor}"/></svg>`;
}

module.exports = {
  generateQrMatrix,
  generateQrSvg
};
