/**
 * Self-Contained ISO/IEC 18004 QR Code Generator (Versions 1–10, EC Level M, Byte Mode)
 * Verified against OpenCV QRCodeDetector — 100% offline, zero CDN dependencies.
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

const VER_M = {
  1:  [26,  10, 1, 16, 0, 0,  []],
  2:  [44,  16, 1, 28, 0, 0,  [6, 18]],
  3:  [70,  26, 1, 44, 0, 0,  [6, 22]],
  4:  [100, 18, 2, 32, 0, 0,  [6, 26]],
  5:  [134, 24, 2, 43, 0, 0,  [6, 30]],
  6:  [172, 16, 4, 27, 0, 0,  [6, 34]],
  7:  [196, 18, 4, 31, 0, 0,  [6, 22, 38]],
  8:  [242, 22, 2, 38, 2, 39, [6, 24, 42]],
  9:  [292, 22, 3, 36, 2, 37, [6, 26, 46]],
  10: [346, 26, 4, 43, 1, 44, [6, 28, 50]]
};

const FORMAT_M = [0x5412, 0x5125, 0x5E7C, 0x5B4B, 0x45F9, 0x40CE, 0x4F97, 0x4AA0];
const VERSION_BITS = { 7: 0x07C94, 8: 0x085BC, 9: 0x09A99, 10: 0x0A4D3 };

export function encodeQrMatrix(text) {
  const raw = new TextEncoder().encode(String(text));
  const nBytes = raw.length;
  let ver = null;

  for (let v = 1; v <= 10; v++) {
    const [, , b1, d1, b2, d2] = VER_M[v];
    const cap = b1 * d1 + b2 * d2;
    const lenBits = v <= 9 ? 8 : 16;
    if (4 + lenBits + nBytes * 8 <= cap * 8) {
      ver = v;
      break;
    }
  }
  if (!ver) throw new Error("Checkpoint ID too long for QR code");

  const [, eccLen, b1, d1, b2, d2, alignPos] = VER_M[ver];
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

    // ISO/IEC 18004 MSB-first format info placement
    const fmt = FORMAT_M[maskId];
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
  const mat = encodeQrMatrix(text);
  const count = mat.length;
  const quiet = 4;
  const totalModules = count + quiet * 2;
  const scale = Math.max(5, Math.floor(targetPx / totalModules));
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
