// Shared by the studio's GIF panel and the GIF page: the motions, drawing one
// frame of a stack of layers, picking a layer with the pointer, and exporting.
//
// A layer is { canvas, view, visible, opacity, blend, cfg, pivot, base }:
//   canvas  any size with the picture's 3:2 shape; it fills the 900x600 scene
//   view    optional: the same picture with a texture on (drawn instead of canvas)
//   blend   optional blend mode, a canvas globalCompositeOperation name ("normal" = none)
//   cfg     { motion, speed, strength }, the looping motion
//   pivot   { x, y, box } from contentBox(): the middle of what it shows
//   base    { dx, dy, scale, rot, flipX, flipY } where the user placed it (optional)
(() => {
  const W = 900;
  const H = 600;
  const MOTIONS = ['none', 'float', 'sway', 'bounce', 'pulse', 'wiggle', 'spin', 'fade', 'drift', 'glide', 'zoom', 'pan', 'shake'];
  const NO_STRENGTH = new Set(['none', 'spin', 'glide']);   // these have nothing to dial
  const STILL = { motion: 'none', speed: 1, strength: 40 };
  const IDENTITY = { dx: 0, dy: 0, scale: 1, rot: 0 };
  const AMP = 60;            // scene pixels a layer travels at full strength
  const MAX_FRAMES = 120;
  const DEG = 180 / Math.PI;

  // Gentle starting motions, handed out in turn.
  const POOL = [
    { motion: 'float', speed: 1, strength: 35 },
    { motion: 'sway', speed: 1, strength: 35 },
    { motion: 'bounce', speed: 1, strength: 35 },
    { motion: 'pulse', speed: 1, strength: 30 },
    { motion: 'wiggle', speed: 1, strength: 40 },
    { motion: 'drift', speed: 1, strength: 30 }
  ];

  // What a layer actually shows, in scene coordinates: its middle (so it spins and
  // pulses around itself) and the box around it.
  function contentBox(canvas) {
    const sx = W / canvas.width;
    const sy = H / canvas.height;
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    let minX = canvas.width, minY = canvas.height, maxX = -1, maxY = -1;
    for (let y = 0, i = 3; y < canvas.height; y++) {
      for (let x = 0; x < canvas.width; x++, i += 4) {
        if (data[i] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return { x: W / 2, y: H / 2, box: { x: 0, y: 0, w: W, h: H } };
    const box = { x: minX * sx, y: minY * sy, w: (maxX - minX + 1) * sx, h: (maxY - minY + 1) * sy };
    return { x: box.x + box.w / 2, y: box.y + box.h / 2, box };
  }

  // A layer that covers (nearly) the whole scene is a background: camera moves
  // zoom it slightly so no edge slides into view.
  function covers(layer) {
    const box = layer.pivot && layer.pivot.box;
    const s = (layer.base || IDENTITY).scale;
    return !!box && box.w * box.h * s * s >= 0.85 * W * H;
  }

  // ---------- Motion: everything is periodic in `time` (0..1), so it loops seamlessly ----------
  function motionAt(cfg, time, coversScene) {
    const a = cfg.strength / 100;
    const theta = Math.PI * 2 * cfg.speed * time;
    const m = { dx: 0, dy: 0, rot: 0, scale: 1, alpha: 1, wrap: false, camera: false };
    switch (cfg.motion) {
      case 'float': m.dy = -Math.sin(theta) * AMP * a; break;
      case 'sway': m.dx = Math.sin(theta) * AMP * a; break;
      case 'bounce': m.dy = -Math.abs(Math.sin(theta / 2)) * AMP * 1.6 * a; break;
      case 'pulse': m.scale = 1 + Math.sin(theta) * 0.25 * a; break;
      case 'wiggle': m.rot = Math.sin(theta) * 0.26 * a; break;
      case 'spin': m.rot = theta; break;
      case 'fade': m.alpha = 1 - a * 0.5 * (1 - Math.cos(theta)); break;
      case 'drift': m.dx = Math.sin(theta) * AMP * a; m.dy = Math.cos(theta) * AMP * 0.6 * a; break;
      case 'glide': m.dx = ((cfg.speed * time) % 1) * W; m.wrap = true; break;
      // Camera moves act on the whole scene (around its middle), like a video edit.
      case 'zoom':
        m.camera = true;
        m.scale = 1 + a * 0.3 * (1 - Math.cos(theta)) / 2;     // push in, then back out
        break;
      case 'pan': {
        m.camera = true;
        const d = AMP * 1.5 * a;
        m.dx = Math.sin(theta) * d;
        if (coversScene) m.scale = 1 + (2 * d) / W;
        break;
      }
      case 'shake': {
        m.camera = true;
        const d = AMP * 0.3 * a;
        m.dx = d * (Math.sin(5 * theta) + 0.5 * Math.sin(13 * theta));
        m.dy = d * (Math.cos(7 * theta) + 0.5 * Math.cos(11 * theta));
        m.rot = 0.012 * a * Math.sin(9 * theta);
        if (coversScene) m.scale = 1 + (3 * d) / H + 0.02;
        break;
      }
      default: break;
    }
    return m;
  }

  // The matrices (scene coordinates) that place a layer at `time`: one, or two
  // when a gliding layer wraps around the edge.
  function layerMatrices(layer, time) {
    const base = layer.base || IDENTITY;
    const p = layer.pivot || { x: W / 2, y: H / 2 };
    const m = motionAt(layer.cfg || STILL, time, covers(layer));
    const fx = base.flipX ? -1 : 1;     // mirrored around the picture's own middle
    const fy = base.flipY ? -1 : 1;
    const build = (extraX) => {
      const M = new DOMMatrix();
      if (m.camera) {
        M.translateSelf(W / 2 + m.dx, H / 2 + m.dy).rotateSelf(m.rot * DEG).scaleSelf(m.scale).translateSelf(-W / 2, -H / 2);
        M.translateSelf(p.x + base.dx, p.y + base.dy).rotateSelf(base.rot * DEG).scaleSelf(base.scale * fx, base.scale * fy).translateSelf(-p.x, -p.y);
      } else {
        M.translateSelf(p.x + base.dx + m.dx + extraX, p.y + base.dy + m.dy)
          .rotateSelf((base.rot + m.rot) * DEG)
          .scaleSelf(base.scale * m.scale * fx, base.scale * m.scale * fy)
          .translateSelf(-p.x, -p.y);
      }
      return M;
    };
    return { matrices: m.wrap ? [build(0), build(-W)] : [build(0)], alpha: m.alpha };
  }

  function drawFrame(ctx, w, h, layers, time) {
    const k = new DOMMatrix([w / W, 0, 0, w / W, 0, 0]);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    for (const layer of layers) {
      if (!layer.visible) continue;
      const placed = layerMatrices(layer, time);
      ctx.globalAlpha = ((layer.opacity == null ? 100 : layer.opacity) / 100) * placed.alpha;
      ctx.globalCompositeOperation = layer.blend && layer.blend !== 'normal' ? layer.blend : 'source-over';
      for (const M of placed.matrices) {
        ctx.setTransform(k.multiply(M));
        ctx.drawImage(layer.view || layer.canvas, 0, 0, W, H);      // with its texture, if it has one
      }
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  // The topmost layer with something drawn under the point (scene coordinates).
  function hitTest(layers, x, y, time) {
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      if (!layer.visible) continue;
      for (const M of layerMatrices(layer, time).matrices) {
        const pt = M.inverse().transformPoint(new DOMPoint(x, y));
        if (pt.x < 0 || pt.y < 0 || pt.x >= W || pt.y >= H) continue;
        const px = Math.floor((pt.x * layer.canvas.width) / W);
        const py = Math.floor((pt.y * layer.canvas.height) / H);
        if (layer.canvas.getContext('2d').getImageData(px, py, 1, 1).data[3] > 16) return layer;
      }
    }
    return null;
  }

  // The four corners of what a layer shows, where it is at `time` (for an outline).
  function corners(layer, time) {
    const box = (layer.pivot && layer.pivot.box) || { x: 0, y: 0, w: W, h: H };
    const M = layerMatrices(layer, time).matrices[0];
    return [[box.x, box.y], [box.x + box.w, box.y], [box.x + box.w, box.y + box.h], [box.x, box.y + box.h]]
      .map(([x, y]) => M.transformPoint(new DOMPoint(x, y)));
  }

  // ---------- Export ----------
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  // `getLayers()` returns the layers to draw (called per frame, so edits show up).
  // Resolves { blob, frames, w, h }, or null if `isCancelled()` turned true.
  async function exportGif({ getLayers, w, h, frames, fps, onProgress, isCancelled }) {
    const count = Math.min(MAX_FRAMES, Math.max(2, frames));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    // Pass one: sample a few frames to pick the 255 colors this animation really uses.
    const hist = new Uint32Array(32768);
    const samples = Math.min(count, 8);
    for (let s = 0; s < samples; s++) {
      drawFrame(ctx, w, h, getLayers(), Math.floor((s * count) / samples) / count);
      window.GifEnc.addToHistogram(hist, ctx.getImageData(0, 0, w, h).data, 2);
    }
    const palette = window.GifEnc.buildPalette(hist);
    const quantizer = new window.GifEnc.Quantizer(palette);
    const writer = new window.GifEnc.GifWriter(w, h, palette, 100 / fps);

    // Pass two: draw, quantize and write every frame.
    let previous = null;
    for (let i = 0; i < count; i++) {
      if (isCancelled && isCancelled()) return null;
      drawFrame(ctx, w, h, getLayers(), i / count);
      const indices = quantizer.map(ctx.getImageData(0, 0, w, h).data, w, h, true);
      writer.addFrame(indices, previous);
      previous = indices;
      if (onProgress) onProgress((i + 1) / count);
      if (i % 3 === 2) await tick();   // let the page breathe (and the bar move)
    }
    return { blob: writer.finish(), frames: count, w, h };
  }

  window.GifCore = {
    W, H, MOTIONS, NO_STRENGTH, STILL, IDENTITY, POOL, AMP, MAX_FRAMES,
    contentBox, covers, motionAt, layerMatrices, drawFrame, hitTest, corners, exportGif
  };
})();
