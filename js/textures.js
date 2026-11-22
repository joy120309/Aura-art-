// Textures for layers: a surface (paper, canvas, grain ...) laid over what a layer shows,
// or worn into it (chalk, stipple, halftone), without touching the layer's own pixels.
// The studio and the GIF page both draw their layers through this, so a texture looks
// the same in both and in every export.
//
// A texture is { id, amount (0-100), scale (25-300, percent of the normal size) }.
(() => {
  const TILE = 256;
  const IDS = ['paper', 'canvas', 'grain', 'chalk', 'watercolor', 'stipple', 'halftone', 'kraft'];
  const DEFAULT_AMOUNT = { paper: 70, canvas: 70, grain: 45, chalk: 60, watercolor: 70, stipple: 65, halftone: 100, kraft: 85 };

  // ---------- Seeded noise, so a texture looks the same everywhere and every time ----------
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Smooth value noise with `cells` lattice points across the tile (it wraps, so tiles join up).
  function valueNoise(cells, seed) {
    const random = rng(seed);
    const lattice = new Float32Array(cells * cells);
    for (let i = 0; i < lattice.length; i++) lattice[i] = random();
    const out = new Float32Array(TILE * TILE);
    const step = cells / TILE;
    for (let y = 0; y < TILE; y++) {
      const fy = y * step;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      const row0 = (y0 % cells) * cells;
      const row1 = ((y0 + 1) % cells) * cells;
      for (let x = 0; x < TILE; x++) {
        const fx = x * step;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const xa = x0 % cells;
        const xb = (x0 + 1) % cells;
        const top = lattice[row0 + xa] + (lattice[row0 + xb] - lattice[row0 + xa]) * sx;
        const bottom = lattice[row1 + xa] + (lattice[row1 + xb] - lattice[row1 + xa]) * sx;
        out[y * TILE + x] = top + (bottom - top) * sy;
      }
    }
    return out;
  }

  // Several sizes of noise added up: [[cells, weight], ...], the weights adding to 1.
  function fbm(parts, seed) {
    const out = new Float32Array(TILE * TILE);
    parts.forEach(([cells, weight], i) => {
      const noise = valueNoise(cells, seed + i * 101);
      for (let k = 0; k < out.length; k++) out[k] += noise[k] * weight;
    });
    return out;
  }

  function whiteNoise(seed) {
    const random = rng(seed);
    const out = new Float32Array(TILE * TILE);
    for (let i = 0; i < out.length; i++) out[i] = random();
    return out;
  }

  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const smooth = (a, b, v) => {
    const t = clamp01((v - a) / (b - a));
    return t * t * (3 - 2 * t);
  };

  // A tile as a canvas; `fill(i, p)` writes r, g, b, a (0-255) for pixel i into p.
  function tileFrom(fill) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = TILE;
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(TILE, TILE);
    const px = image.data;
    const p = [0, 0, 0, 255];
    for (let i = 0; i < TILE * TILE; i++) {
      fill(i, p);
      px[i * 4] = p[0];
      px[i * 4 + 1] = p[1];
      px[i * 4 + 2] = p[2];
      px[i * 4 + 3] = p[3];
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  // mode: how the tile meets the picture. A blend mode darkens/lightens it through the
  // tile; 'erase' wears holes into it where the tile is opaque.
  const DEFS = {
    // Paper fibre: a soft, uneven darkening.
    paper: {
      mode: 'multiply',
      build() {
        const coarse = fbm([[48, 0.45], [16, 0.35], [5, 0.2]], 11);
        const fine = whiteNoise(12);
        return tileFrom((i, p) => {
          const v = 0.82 * coarse[i] + 0.18 * fine[i];
          p[0] = p[1] = p[2] = 255 * (0.58 + 0.42 * v);
        });
      }
    },
    // A plain weave: threads over and under in 8 pixel squares.
    canvas: {
      mode: 'multiply',
      build() {
        const noise = fbm([[64, 0.6], [32, 0.4]], 21);
        return tileFrom((i, p) => {
          const x = i % TILE;
          const y = (i / TILE) | 0;
          const over = (((x >> 3) + (y >> 3)) & 1) === 0;
          const thread = Math.sin((Math.PI * ((x & 7) + 0.5)) / 8) * (over ? 1 : 0) + Math.sin((Math.PI * ((y & 7) + 0.5)) / 8) * (over ? 0 : 1);
          p[0] = p[1] = p[2] = Math.min(255, 255 * (0.42 + 0.58 * thread) * (0.9 + 0.2 * noise[i]));
        });
      }
    },
    // Film grain: neutral grey noise, so it lightens and darkens in equal measure.
    // Hard light (not overlay): overlay leaves pure white and pure black untouched, so on a
    // plain white sheet the grain would not show at all.
    grain: {
      mode: 'hard-light',
      build() {
        const random = rng(31);
        return tileFrom((i, p) => {
          p[0] = p[1] = p[2] = 255 * ((random() + random() + random()) / 3);
        });
      }
    },
    // Chalk: coarse, blotchy holes, like a stick dragged over rough paper.
    chalk: {
      mode: 'erase',
      build() {
        const noise = fbm([[40, 0.5], [120, 0.3], [250, 0.2]], 41);
        return tileFrom((i, p) => {
          p[0] = p[1] = p[2] = 0;
          p[3] = 255 * smooth(0.53, 0.67, noise[i]);
        });
      }
    },
    // Watercolor: big soft pools of lighter and darker pigment.
    watercolor: {
      mode: 'multiply',
      build() {
        const pools = fbm([[3, 0.45], [7, 0.35], [18, 0.2]], 51);
        const fine = whiteNoise(52);
        return tileFrom((i, p) => {
          const v = clamp01((pools[i] - 0.3) * 2.2);
          p[0] = p[1] = p[2] = 255 * (0.5 + 0.5 * (0.92 * v + 0.08 * fine[i]));
        });
      }
    },
    // Stipple: fine speckles worn out of the picture.
    stipple: {
      mode: 'erase',
      build() {
        const noise = fbm([[128, 0.55], [250, 0.45]], 61);
        return tileFrom((i, p) => {
          p[0] = p[1] = p[2] = 0;
          p[3] = 255 * smooth(0.58, 0.68, noise[i]);
        });
      }
    },
    // Kraft cardboard: the picture printed on brown, fibrous board.
    kraft: {
      mode: 'multiply',
      build() {
        const fibre = fbm([[96, 0.5], [24, 0.3], [6, 0.2]], 71);
        const fine = whiteNoise(72);
        return tileFrom((i, p) => {
          const k = 0.8 + 0.4 * (0.8 * fibre[i] + 0.2 * fine[i]);
          p[0] = 255 * clamp01(0.8 * k);
          p[1] = 255 * clamp01(0.64 * k);
          p[2] = 255 * clamp01(0.46 * k);
        });
      }
    },
    halftone: { mode: 'halftone' }      // not a tile: dots drawn from the picture itself
  };

  const tiles = {};
  const tileOf = (id) => tiles[id] || (tiles[id] = DEFS[id].build());

  // ---------- Specs ----------
  function clean(spec) {
    if (!spec || !IDS.includes(spec.id)) return null;
    const amount = Number(spec.amount);
    const scale = Number(spec.scale);
    return {
      id: spec.id,
      amount: Math.min(100, Math.max(0, Number.isFinite(amount) ? Math.round(amount) : DEFAULT_AMOUNT[spec.id])),
      scale: Math.min(300, Math.max(25, Number.isFinite(scale) ? Math.round(scale) : 100))
    };
  }

  function defaults(id) {
    return IDS.includes(id) ? { id, amount: DEFAULT_AMOUNT[id], scale: 100 } : null;
  }

  // ---------- Drawing ----------
  let scratch = null;       // one work canvas, reused (drawing here is never re-entrant)
  function work(w, h) {
    if (!scratch || scratch.width !== w || scratch.height !== h) {
      scratch = document.createElement('canvas');
      scratch.width = w;
      scratch.height = h;
    }
    return scratch;
  }

  function pattern(ctx, id, scale) {
    const p = ctx.createPattern(tileOf(id), 'repeat');
    if (p.setTransform) p.setTransform(new DOMMatrix().scale(scale));
    return p;
  }

  // Dots on a 45 degree grid, each as big as the picture is dark there, in the picture's colour.
  function halftone(t, src, amount, scalePercent, unit) {
    const w = src.width;
    const h = src.height;
    const data = src.getContext('2d').getImageData(0, 0, w, h).data;
    const cell = Math.max(3, (3 + (scalePercent / 100) * 7) * unit);     // pixels between dots
    const c = Math.SQRT1_2;
    const dots = document.createElement('canvas');
    dots.width = w;
    dots.height = h;
    const dctx = dots.getContext('2d');
    const out = dctx.createImageData(w, h);
    const px = out.data;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const u = (x * c + y * c) / cell;
        const v = (-x * c + y * c) / cell;
        const cu = Math.floor(u) + 0.5;
        const cv = Math.floor(v) + 0.5;
        const sx = Math.round((cu * c - cv * c) * cell);
        const sy = Math.round((cu * c + cv * c) * cell);
        if (sx < 0 || sy < 0 || sx >= w || sy >= h) continue;
        const si = (sy * w + sx) * 4;
        const alpha = data[si + 3];
        if (alpha < 12) continue;
        const lum = (0.299 * data[si] + 0.587 * data[si + 1] + 0.114 * data[si + 2]) / 255;
        const radius = cell * 0.5 * Math.sqrt(1 - 0.92 * lum);
        const du = (u - cu) * cell;
        const dv = (v - cv) * cell;
        const cover = clamp01(radius - Math.sqrt(du * du + dv * dv) + 0.5);
        if (cover <= 0) continue;
        const i = (y * w + x) * 4;
        px[i] = data[si];
        px[i + 1] = data[si + 1];
        px[i + 2] = data[si + 2];
        px[i + 3] = alpha * cover;
      }
    }
    dctx.putImageData(out, 0, 0);
    t.globalAlpha = 1 - amount;       // below 100% some of the original shows through
    t.drawImage(src, 0, 0);
    t.globalAlpha = amount;
    t.drawImage(dots, 0, 0);
    t.globalAlpha = 1;
  }

  // Draws `src` (a layer's pixels) with the texture into `target`, replacing what was there.
  function renderInto(target, src, spec) {
    const w = src.width;
    const h = src.height;
    if (target.width !== w || target.height !== h) {
      target.width = w;
      target.height = h;
    }
    const t = target.getContext('2d');
    t.setTransform(1, 0, 0, 1, 0, 0);
    t.globalAlpha = 1;
    t.globalCompositeOperation = 'source-over';
    t.clearRect(0, 0, w, h);
    const s = clean(spec);
    if (!s || s.amount <= 0) {
      t.drawImage(src, 0, 0);
      return;
    }
    const amount = s.amount / 100;
    const unit = w / 900;                       // layers are 900 wide in the studio, 1800 on the GIF page
    if (s.id === 'halftone') {
      halftone(t, src, amount, s.scale, unit);
      return;
    }
    const def = DEFS[s.id];
    const scale = (s.scale / 100) * unit;
    t.drawImage(src, 0, 0);
    if (def.mode === 'erase') {
      t.globalCompositeOperation = 'destination-out';
      t.globalAlpha = amount;
      t.fillStyle = pattern(t, s.id, scale);
      t.fillRect(0, 0, w, h);
    } else {
      const over = work(w, h);
      const o = over.getContext('2d');
      o.setTransform(1, 0, 0, 1, 0, 0);
      o.globalAlpha = 1;
      o.globalCompositeOperation = 'source-over';
      o.clearRect(0, 0, w, h);
      o.fillStyle = pattern(o, s.id, scale);
      o.fillRect(0, 0, w, h);
      o.globalCompositeOperation = 'destination-in';
      o.drawImage(src, 0, 0);                   // the surface only where the layer has something
      t.globalCompositeOperation = def.mode;
      t.globalAlpha = amount;
      t.drawImage(over, 0, 0);
    }
    t.globalAlpha = 1;
    t.globalCompositeOperation = 'source-over';
  }

  function renderCanvas(src, spec) {
    const out = document.createElement('canvas');
    out.width = src.width;
    out.height = src.height;
    renderInto(out, src, spec);
    return out;
  }

  window.AuraTexture = { IDS, clean, defaults, renderInto, renderCanvas };
})();
