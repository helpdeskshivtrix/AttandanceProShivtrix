/**
 * High-Capacity ISO/IEC 18004 QR Code Generator (Versions 1-25, EC Level L, Byte Mode)
 * Handles full deep-link URLs with encoded /exec query parameters without capacity overflow.
 */

const EXP = new Uint8Array(256);
const LOG = new Uint8Array(256);
{
  let v = 1;
  for (let i = 0; i < 256; i++) {
    EXP[i] = v;
    LOG[v] = i;
    v <<= 1;
    if (v & 0x100) v ^= 0x11d;
  }
  LOG[1] = 0;
}

function gfMul(x, y) {
  if (x === 0 || y === 0) return 0;
  return EXP[(LOG[x] + LOG[y]) % 255];
}

function rsGenPoly(deg) {
  let poly = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, eccLen) {
  const gen = rsGenPoly(eccLen);
  const res = data.concat(new Array(eccLen).fill(0));
  for (let i = 0; i < data.length; i++) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

const VER_L = {
  1:  [26,  7,  1, 19,  0, 0,   []],
  2:  [44,  10, 1, 34,  0, 0,   [6, 18]],
  3:  [70,  15, 1, 55,  0, 0,   [6, 22]],
  4:  [100, 20, 1, 80,  0, 0,   [6, 26]],
  5:  [134, 26, 1, 108, 0, 0,   [6, 30]],
  6:  [172, 18, 2, 68,  0, 0,   [6, 34]],
  7:  [196, 20, 2, 78,  0, 0,   [6, 22, 38]],
  8:  [242, 24, 2, 97,  0, 0,   [6, 24, 42]],
  9:  [292, 30, 2, 116, 0, 0,   [6, 26, 46]],
  10: [346, 18, 2, 68,  2, 69,  [6, 28, 50]],
  11: [404, 20, 4, 81,  0, 0,   [6, 30, 54]],
  12: [466, 24, 2, 92,  2, 93,  [6, 32, 58]],
  13: [532, 26, 4, 107, 0, 0,   [6, 34, 62]],
  14: [581, 30, 3, 115, 1, 116, [6, 26, 46, 66]],
  15: [655, 22, 5, 87,  1, 88,  [6, 26, 48, 70]],
  16: [733, 24, 5, 98,  1, 99,  [6, 26, 50, 74]],
  17: [815, 28, 1, 107, 5, 108, [6, 30, 54, 78]],
  18: [901, 30, 5, 120, 1, 121, [6, 30, 56, 82]],
  19: [991, 28, 3, 113, 4, 114, [6, 30, 58, 86]],
  20: [1085,28, 3, 107, 5, 108, [6, 34, 62, 90]],
  21: [1156,28, 4, 116, 4, 117, [6, 28, 50, 72, 94]],
  22: [1258,28, 2, 111, 7, 112, [6, 26, 50, 74, 98]],
  23: [1364,30, 4, 121, 5, 122, [6, 30, 54, 78, 102]],
  24: [1474,30, 6, 117, 4, 118, [6, 28, 54, 80, 106]],
  25: [1588,26, 8, 106, 4, 107, [6, 32, 58, 84, 110]]
};

const FORMAT_L = [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976];
const VERSION_BITS = {
  7: 0x07C94, 8: 0x085BC, 9: 0x09A99, 10: 0x0A4D3, 11: 0x0BBF6, 12: 0x0C762,
  13: 0x0D847, 14: 0x0E60D, 15: 0x0F928, 16: 0x10B78, 17: 0x1145D, 18: 0x12A17,
  19: 0x13532, 20: 0x149A6, 21: 0x15683, 22: 0x168C9, 23: 0x177EC, 24: 0x18EC4,
  25: 0x191E1
};

export function encodeQrMatrix(text) {
  const raw = new TextEncoder().encode(String(text));
  const nBytes = raw.length;
  let ver = null;

  for (let v = 1; v <= 25; v++) {
    const [, , b1, d1, b2, d2] = VER_L[v];
    const cap = b1 * d1 + b2 * d2;
    const lenBits = v <= 9 ? 8 : 16;
    if (4 + lenBits + nBytes * 8 <= cap * 8) {
      ver = v;
      break;
    }
  }
  if (!ver) throw new Error("URL payload exceeds QR Version 25 byte capacity");

  const [, eccLen, b1, d1, b2, d2, alignPos] = VER_L[ver];
  const dataCap = b1 * d1 + b2 * d2;
  const lenBits = ver <= 9 ? 8 : 16;

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  pushBits(0b0100, 4);
  pushBits(nBytes, lenBits);
  for (const b of raw) pushBits(b, 8);

  const termLen = Math.min(4, dataCap * 8 - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const cw = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    cw.push(val);
  }

  const padBytes = [0xEC, 0x11];
  let pIdx = 0;
  while (cw.length < dataCap) {
    cw.push(padBytes[pIdx % 2]);
    pIdx++;
  }

  const blocks = [];
  const eccBlocks = [];
  let offset = 0;
  for (let i = 0; i < b1; i++) {
    const blk = cw.slice(offset, offset + d1);
    offset += d1;
    blocks.push(blk);
    eccBlocks.push(rsEncode(blk, eccLen));
  }
  for (let i = 0; i < b2; i++) {
    const blk = cw.slice(offset, offset + d2);
    offset += d2;
    blocks.push(blk);
    eccBlocks.push(rsEncode(blk, eccLen));
  }

  const finalCw = [];
  const maxD = Math.max(d1, d2);
  for (let i = 0; i < maxD; i++) {
    for (const blk of blocks) {
      if (i < blk.length) finalCw.push(blk[i]);
    }
  }
  for (let i = 0; i < eccLen; i++) {
    for (const eblk of eccBlocks) finalCw.push(eblk[i]);
  }

  const size = ver * 4 + 17;
  const mat = Array.from({ length: size }, () => new Uint8Array(size));
  const func = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      mat[r][c] = dark ? 1 : 0;
      func[r][c] = 1;
    }
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r >= 0 && r < size && c >= 0 && c < size) {
          const dark =
            dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6 &&
            (dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
              (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
          setFunc(r, c, dark);
        }
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (const r of alignPos) {
    for (const c of alignPos) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  setFunc(size - 8, 8, true);

  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      func[8][i] = 1;
      func[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) func[8][size - 1 - i] = 1;
  for (let i = 0; i < 7; i++) func[size - 1 - i][8] = 1;
  if (ver >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        func[size - 11 + j][i] = 1;
        func[i][size - 11 + j] = 1;
      }
    }
  }

  const dataBits = [];
  for (const byte of finalCw) {
    for (let b = 7; b >= 0; b--) dataBits.push((byte >> b) & 1);
  }

  let bitIdx = 0;
  let upward = true;
  let col = size - 1;
  while (col > 0) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = upward ? size - 1 - i : i;
      for (const dc of [0, -1]) {
        const c = col + dc;
        if (!func[r][c]) {
          mat[r][c] = bitIdx < dataBits.length ? dataBits[bitIdx++] : 0;
        }
      }
    }
    upward = !upward;
    col -= 2;
  }

  const topLeftCoords = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
  ];
  const otherCoords = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8],
    [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5],
    [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1]
  ];

  const applyMask = (maskId) => {
    const m = mat.map((row) => row.slice());
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!func[r][c]) {
          let cond = false;
          if (maskId === 0) cond = (r + c) % 2 === 0;
          else if (maskId === 1) cond = r % 2 === 0;
          else if (maskId === 2) cond = c % 3 === 0;
          else if (maskId === 3) cond = (r + c) % 3 === 0;
          else if (maskId === 4) cond = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
          else if (maskId === 5) cond = ((r * c) % 2 + (r * c) % 3) === 0;
          else if (maskId === 6) cond = (((r * c) % 2 + (r * c) % 3) % 2) === 0;
          else if (maskId === 7) cond = (((r + c) % 2 + (r * c) % 3) % 2) === 0;
          if (cond) m[r][c] ^= 1;
        }
      }
    }

    const fmt = FORMAT_L[maskId];
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >> (14 - i)) & 1;
      const [r1, c1] = topLeftCoords[i];
      const [r2, c2] = otherCoords[i];
      m[r1][c1] = bit;
      m[r2][c2] = bit;
    }

    if (ver >= 7) {
      const vb = VERSION_BITS[ver];
      for (let i = 0; i < 18; i++) {
        const bit = (vb >> i) & 1;
        const r = Math.floor(i / 3);
        const c = size - 11 + (i % 3);
        m[r][c] = bit;
        m[c][r] = bit;
      }
    }
    return m;
  };

  const penalty = (m) => {
    let score = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (m[r][c] === m[r][c - 1]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (m[r][c] === m[r - 1][c]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score += 1;
        } else run = 1;
      }
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const s = m[r][c] + m[r][c + 1] + m[r + 1][c] + m[r + 1][c + 1];
        if (s === 0 || s === 4) score += 3;
      }
    }
    return score;
  };

  let bestM = null;
  let bestScore = Infinity;
  for (let mid = 0; mid < 8; mid++) {
    const cand = applyMask(mid);
    const sc = penalty(cand);
    if (sc < bestScore) {
      bestScore = sc;
      bestM = cand;
    }
  }
  return bestM;
}

export function renderQrToCanvas(canvas, text, targetPx = 190) {
  if (!canvas) return;
  const mat = encodeQrMatrix(text);
  const count = mat.length;
  const quiet = 4;
  const totalModules = count + quiet * 2;
  const scale = Math.max(2, Math.floor(targetPx / totalModules));
  const finalSize = totalModules * scale;

  canvas.width = finalSize;
  canvas.height = finalSize;
  canvas.style.width = `${targetPx}px`;
  canvas.style.height = `${targetPx}px`;
  canvas.style.imageRendering = "pixelated";

  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, finalSize, finalSize);

  ctx.fillStyle = "#000000";
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (mat[r][c]) {
        ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
      }
    }
  }
}
