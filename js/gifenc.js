// A small animated-GIF encoder (no libraries): median-cut palette, ordered
// dithering, LZW, and frame differencing so only what changed between frames is
// written. Frames are RGBA pixel arrays of one fixed size.
(() => {
  const TRANSPARENT = 255;   // palette slot reserved for "unchanged since the last frame"
  const MAX_COLORS = 255;

  // ---------- Palette: median cut over a 5-bit-per-channel histogram ----------
  // `hist` has 32768 bins (r5 << 10 | g5 << 5 | b5) holding pixel counts.
  function buildPalette(hist) {
    const bins = [];
    let total = 0;
    for (let i = 0; i < hist.length; i++) {
      if (hist[i]) { bins.push(i); total += hist[i]; }
    }
    if (!bins.length) bins.push(0);
    const boxes = [{ bins, count: total || 1 }];

    while (boxes.length < MAX_COLORS) {
      let pick = -1;
      let most = 0;
      for (let i = 0; i < boxes.length; i++) {
        if (boxes[i].bins.length > 1 && boxes[i].count > most) { most = boxes[i].count; pick = i; }
      }
      if (pick < 0) break;
      const box = boxes[pick];
      let rMin = 31, rMax = 0, gMin = 31, gMax = 0, bMin = 31, bMax = 0;
      for (const bin of box.bins) {
        const r = bin >> 10, g = (bin >> 5) & 31, b = bin & 31;
        if (r < rMin) rMin = r; if (r > rMax) rMax = r;
        if (g < gMin) gMin = g; if (g > gMax) gMax = g;
        if (b < bMin) bMin = b; if (b > bMax) bMax = b;
      }
      const spreadR = rMax - rMin, spreadG = gMax - gMin, spreadB = bMax - bMin;
      const shift = spreadR >= spreadG && spreadR >= spreadB ? 10 : spreadG >= spreadB ? 5 : 0;
      box.bins.sort((a, b) => ((a >> shift) & 31) - ((b >> shift) & 31));
      let acc = 0;
      let split = 1;
      for (let i = 0; i < box.bins.length - 1; i++) {
        acc += hist[box.bins[i]];
        split = i + 1;
        if (acc >= box.count / 2) break;
      }
      const left = box.bins.slice(0, split);
      const right = box.bins.slice(split);
      let leftCount = 0;
      for (const bin of left) leftCount += hist[bin];
      boxes.splice(pick, 1, { bins: left, count: leftCount }, { bins: right, count: box.count - leftCount });
    }

    const palette = new Uint8Array(256 * 3);
    boxes.forEach((box, index) => {
      let r = 0, g = 0, b = 0, n = 0;
      for (const bin of box.bins) {
        const c = hist[bin] || 1;
        r += (bin >> 10) * c; g += ((bin >> 5) & 31) * c; b += (bin & 31) * c; n += c;
      }
      palette[index * 3] = Math.round((r / n) * 255 / 31);
      palette[index * 3 + 1] = Math.round((g / n) * 255 / 31);
      palette[index * 3 + 2] = Math.round((b / n) * 255 / 31);
    });
    return { bytes: palette, size: boxes.length };
  }

  // Adds every `step`-th pixel of an RGBA frame to a histogram.
  function addToHistogram(hist, rgba, step = 2) {
    for (let i = 0; i < rgba.length; i += 4 * step) {
      hist[((rgba[i] >> 3) << 10) | ((rgba[i + 1] >> 3) << 5) | (rgba[i + 2] >> 3)]++;
    }
  }

  // ---------- Quantizer: nearest palette color, with a little ordered dithering ----------
  const BAYER = [
    0, 32, 8, 40, 2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
    12, 44, 4, 36, 14, 46, 6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
    3, 35, 11, 43, 1, 33, 9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
    15, 47, 7, 39, 13, 45, 5, 37, 63, 31, 55, 23, 61, 29, 53, 21
  ].map((v) => ((v + 0.5) / 64 - 0.5) * 20);

  class Quantizer {
    constructor(palette) {
      this.palette = palette.bytes;
      this.size = palette.size;
      this.cache = new Int16Array(32768).fill(-1);
    }

    nearest(bin) {
      const r = ((bin >> 10) << 3) + 4, g = (((bin >> 5) & 31) << 3) + 4, b = ((bin & 31) << 3) + 4;
      let best = 0, bestDist = Infinity;
      for (let i = 0; i < this.size; i++) {
        const dr = this.palette[i * 3] - r, dg = this.palette[i * 3 + 1] - g, db = this.palette[i * 3 + 2] - b;
        const dist = dr * dr * 3 + dg * dg * 4 + db * db * 2;   // the eye is most sensitive to green
        if (dist < bestDist) { bestDist = dist; best = i; }
      }
      return best;
    }

    // RGBA frame -> one palette index per pixel.
    map(rgba, width, height, dither = true) {
      const out = new Uint8Array(width * height);
      const cache = this.cache;
      for (let y = 0, p = 0, i = 0; y < height; y++) {
        const row = (y & 7) * 8;
        for (let x = 0; x < width; x++, p++, i += 4) {
          let r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
          if (dither) {
            const d = BAYER[row + (x & 7)];
            r += d; g += d; b += d;
            r = r < 0 ? 0 : r > 255 ? 255 : r;
            g = g < 0 ? 0 : g > 255 ? 255 : g;
            b = b < 0 ? 0 : b > 255 ? 255 : b;
          }
          const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
          let index = cache[bin];
          if (index < 0) index = cache[bin] = this.nearest(bin);
          out[p] = index;
        }
      }
      return out;
    }
  }

  // ---------- LZW (the GIF flavor) ----------
  function lzwEncode(data, minCodeSize) {
    const clear = 1 << minCodeSize;
    const eoi = clear + 1;
    let codeSize = minCodeSize + 1;
    let next = eoi + 1;
    let dict = new Map();
    const bytes = [];
    let acc = 0;
    let accBits = 0;

    const emit = (code) => {
      acc |= code << accBits;
      accBits += codeSize;
      while (accBits >= 8) {
        bytes.push(acc & 255);
        acc >>>= 8;
        accBits -= 8;
      }
    };

    emit(clear);
    let prefix = data[0];
    for (let i = 1; i < data.length; i++) {
      const k = data[i];
      const key = (prefix << 8) | k;
      const found = dict.get(key);
      if (found !== undefined) {
        prefix = found;
        continue;
      }
      emit(prefix);
      if (next < 4096) {
        dict.set(key, next++);
        if (next > (1 << codeSize) && codeSize < 12) codeSize++;
      } else {
        emit(clear);
        dict = new Map();
        codeSize = minCodeSize + 1;
        next = eoi + 1;
      }
      prefix = k;
    }
    emit(prefix);
    emit(eoi);
    if (accBits > 0) bytes.push(acc & 255);
    return bytes;
  }

  // ---------- The file ----------
  class GifWriter {
    // `delayCs`: time each frame is shown, in hundredths of a second.
    constructor(width, height, palette, delayCs) {
      this.width = width;
      this.height = height;
      this.delay = Math.max(2, Math.round(delayCs));
      this.parts = [];
      this.frames = 0;
      const header = [
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61,                       // "GIF89a"
        width & 255, width >> 8, height & 255, height >> 8,
        0xf7, 0, 0                                                 // global 256-color table, no background
      ];
      this.parts.push(new Uint8Array(header));
      this.parts.push(palette.bytes.slice(0, 768));
      this.parts.push(new Uint8Array([                              // loop forever
        0x21, 0xff, 0x0b, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30,
        0x03, 0x01, 0x00, 0x00, 0x00
      ]));
    }

    // `indices`: palette indices for the whole frame. `previous`: the last frame's
    // indices (omit for the first frame); only the changed area is written.
    addFrame(indices, previous) {
      const { width, height } = this;
      let x0 = 0, y0 = 0, w = width, h = height;
      let data = indices;
      let transparent = false;

      if (previous) {
        let minX = width, minY = height, maxX = -1, maxY = -1;
        for (let y = 0, p = 0; y < height; y++) {
          for (let x = 0; x < width; x++, p++) {
            if (indices[p] !== previous[p]) {
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
          }
        }
        transparent = true;
        if (maxX < 0) {
          x0 = 0; y0 = 0; w = 1; h = 1;
          data = new Uint8Array([TRANSPARENT]);
        } else {
          x0 = minX; y0 = minY; w = maxX - minX + 1; h = maxY - minY + 1;
          data = new Uint8Array(w * h);
          for (let y = 0, q = 0; y < h; y++) {
            let p = (y0 + y) * width + x0;
            for (let x = 0; x < w; x++, p++, q++) {
              data[q] = indices[p] === previous[p] ? TRANSPARENT : indices[p];
            }
          }
        }
      }

      this.parts.push(new Uint8Array([
        0x21, 0xf9, 0x04, 0x04 | (transparent ? 1 : 0),             // leave the previous frame in place
        this.delay & 255, this.delay >> 8, TRANSPARENT, 0
      ]));
      this.parts.push(new Uint8Array([0x2c, x0 & 255, x0 >> 8, y0 & 255, y0 >> 8, w & 255, w >> 8, h & 255, h >> 8, 0]));
      this.parts.push(new Uint8Array([8]));
      const lzw = lzwEncode(data, 8);
      for (let i = 0; i < lzw.length; i += 255) {
        const chunk = lzw.slice(i, i + 255);
        this.parts.push(new Uint8Array([chunk.length]));
        this.parts.push(new Uint8Array(chunk));
      }
      this.parts.push(new Uint8Array([0]));
      this.frames++;
    }

    finish() {
      this.parts.push(new Uint8Array([0x3b]));
      return new Blob(this.parts, { type: 'image/gif' });
    }
  }

  window.GifEnc = { buildPalette, addToHistogram, Quantizer, GifWriter, lzwEncode };
})();
