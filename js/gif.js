// "Make a GIF": give each layer a looping motion, watch it live, export a GIF.
(() => {
  const studio = window.AuraStudio;
  if (!studio || !window.GifEnc) return;
  const t = window.AuraI18n.t;
  const $ = (id) => document.getElementById(id);
  const { WIDTH, HEIGHT } = studio;

  const modal = $('gifModal');
  const stage = $('gifStage');
  const preview = $('gifPreview');
  const result = $('gifResult');
  const list = $('gifLayerList');
  const durationEl = $('gifDuration');
  const durationVal = $('gifDurationVal');
  const fpsEl = $('gifFps');
  const sizeEl = $('gifSize');
  const makeBtn = $('gifMakeBtn');
  const shuffleBtn = $('gifShuffleBtn');
  const downloadLink = $('gifDownload');
  const backBtn = $('gifBackBtn');
  const statusEl = $('gifStatus');
  const bar = $('gifBar');
  const barFill = bar.firstElementChild;
  const editView = $('gifEdit');
  const doneView = $('gifDone');
  const previewCtx = preview.getContext('2d');

  const MOTIONS = ['none', 'float', 'sway', 'bounce', 'pulse', 'wiggle', 'spin', 'fade', 'drift', 'glide'];
  const NO_STRENGTH = new Set(['none', 'spin', 'glide']);   // these have nothing to dial
  const STILL = { motion: 'none', speed: 1, strength: 40 };
  const AMP = 60;            // canvas pixels a layer travels at full strength
  const MAX_FRAMES = 120;

  const settings = new Map();   // layer id -> { motion, speed, strength }
  const pivots = new Map();     // layer id -> the middle of what the layer shows
  let seconds = 3;
  let fps = 15;
  let busy = false;
  let cancelled = false;
  let rafId = 0;
  let startedAt = 0;
  let resultUrl = null;

  // ---------- Motion: everything is periodic in `time` (0..1), so it loops seamlessly ----------
  function motionAt(cfg, time) {
    const a = cfg.strength / 100;
    const theta = Math.PI * 2 * cfg.speed * time;
    const m = { dx: 0, dy: 0, rot: 0, scale: 1, alpha: 1, wrap: false };
    switch (cfg.motion) {
      case 'float': m.dy = -Math.sin(theta) * AMP * a; break;
      case 'sway': m.dx = Math.sin(theta) * AMP * a; break;
      case 'bounce': m.dy = -Math.abs(Math.sin(theta / 2)) * AMP * 1.6 * a; break;
      case 'pulse': m.scale = 1 + Math.sin(theta) * 0.25 * a; break;
      case 'wiggle': m.rot = Math.sin(theta) * 0.26 * a; break;
      case 'spin': m.rot = theta; break;
      case 'fade': m.alpha = 1 - a * 0.5 * (1 - Math.cos(theta)); break;
      case 'drift': m.dx = Math.sin(theta) * AMP * a; m.dy = Math.cos(theta) * AMP * 0.6 * a; break;
      case 'glide': m.dx = ((cfg.speed * time) % 1) * WIDTH; m.wrap = true; break;
      default: break;
    }
    return m;
  }

  function drawFrame(ctx, w, h, time) {
    const k = w / WIDTH;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingQuality = 'high';
    for (const layer of studio.getLayers()) {
      if (!layer.visible) continue;
      const m = motionAt(settings.get(layer.id) || STILL, time);
      const p = pivots.get(layer.id) || { x: WIDTH / 2, y: HEIGHT / 2 };
      ctx.globalAlpha = (layer.opacity / 100) * m.alpha;
      const paint = (extraX) => {
        ctx.setTransform(k, 0, 0, k, 0, 0);
        ctx.translate(p.x + m.dx + extraX, p.y + m.dy);
        ctx.rotate(m.rot);
        ctx.scale(m.scale, m.scale);
        ctx.translate(-p.x, -p.y);
        ctx.drawImage(layer.canvas, 0, 0);
      };
      paint(0);
      if (m.wrap) paint(-WIDTH);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
  }

  // What a layer actually shows: its middle (so it spins and pulses around itself)
  // and the box around it (for the thumbnail).
  function contentBox(canvas) {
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
    if (maxX < 0) return { x: WIDTH / 2, y: HEIGHT / 2, box: { x: 0, y: 0, w: WIDTH, h: HEIGHT } };
    return {
      x: (minX + maxX + 1) / 2,
      y: (minY + maxY + 1) / 2,
      box: { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
    };
  }

  // ---------- Starting motions ----------
  const POOL = [
    { motion: 'float', speed: 1, strength: 35 },
    { motion: 'sway', speed: 1, strength: 35 },
    { motion: 'bounce', speed: 1, strength: 35 },
    { motion: 'pulse', speed: 1, strength: 30 },
    { motion: 'wiggle', speed: 1, strength: 40 },
    { motion: 'drift', speed: 1, strength: 30 }
  ];

  // A layer that covers the whole canvas (a background) stays put: moving it would
  // slide white edges into view. Every other layer gets a gentle motion of its own.
  function coversCanvas(layer) {
    const box = (pivots.get(layer.id) || {}).box;
    return !!box && box.w * box.h >= 0.85 * WIDTH * HEIGHT;
  }

  function randomMotion() {
    const pick = POOL[Math.floor(Math.random() * POOL.length)];
    return { motion: pick.motion, speed: Math.random() < 0.4 ? 2 : 1, strength: 25 + Math.round(Math.random() * 35) };
  }

  function visibleLayers() {
    return studio.getLayers().filter((layer) => layer.visible);
  }

  function ensureSettings(shuffle) {
    const shown = visibleLayers();
    let moving = 0;
    shown.forEach((layer) => {
      const fresh = shuffle || !settings.has(layer.id);
      if (coversCanvas(layer)) {
        if (fresh) settings.set(layer.id, { ...STILL });
        return;
      }
      if (fresh) settings.set(layer.id, shuffle ? randomMotion() : { ...POOL[moving % POOL.length] });
      moving++;
    });
    // Nothing but full-canvas layers (say, a drawing made straight on the background):
    // let the top one drift a little so there is something to see.
    if (!moving && shown.length && !shown.some((layer) => settings.get(layer.id).motion !== 'none')) {
      settings.set(shown[shown.length - 1].id, { motion: 'float', speed: 1, strength: 20 });
    }
  }

  // ---------- The panel ----------
  function option(value, label, selected) {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    o.selected = selected;
    return o;
  }

  function renderList() {
    list.textContent = '';
    visibleLayers().slice().reverse().forEach((layer) => {
      const cfg = settings.get(layer.id);
      const li = document.createElement('li');
      li.className = 'gif-layer';

      const thumb = document.createElement('canvas');
      thumb.className = 'gif-thumb';
      thumb.width = 108;
      thumb.height = 72;
      const box = (pivots.get(layer.id) || {}).box || { x: 0, y: 0, w: WIDTH, h: HEIGHT };
      const fit = Math.min(thumb.width / box.w, thumb.height / box.h);
      const tctx = thumb.getContext('2d');
      tctx.imageSmoothingQuality = 'high';
      tctx.drawImage(layer.canvas, box.x, box.y, box.w, box.h,
        (thumb.width - box.w * fit) / 2, (thumb.height - box.h * fit) / 2, box.w * fit, box.h * fit);

      const main = document.createElement('div');
      main.className = 'gif-layer-main';
      const name = document.createElement('span');
      name.className = 'gif-layer-name';
      name.textContent = layer.name;

      const controls = document.createElement('div');
      controls.className = 'gif-layer-controls';
      const motion = document.createElement('select');
      motion.className = 'gif-motion';
      motion.setAttribute('aria-label', t('gifLayersHeading'));
      MOTIONS.forEach((m) => motion.appendChild(option(m, t('motion' + m[0].toUpperCase() + m.slice(1)), cfg.motion === m)));
      const speed = document.createElement('select');
      speed.className = 'gif-speed';
      speed.title = t('gifSpeed');
      [1, 2, 3].forEach((s) => speed.appendChild(option(String(s), s + '×', cfg.speed === s)));
      controls.append(motion, speed);

      const strength = document.createElement('input');
      strength.type = 'range';
      strength.className = 'gif-strength';
      strength.min = '5';
      strength.max = '100';
      strength.value = String(cfg.strength);
      strength.title = t('gifStrength');
      strength.setAttribute('aria-label', t('gifStrength'));
      const sync = () => {
        strength.style.setProperty('--fill', ((strength.value - 5) / 95) * 100 + '%');
        strength.hidden = NO_STRENGTH.has(cfg.motion);
        speed.hidden = cfg.motion === 'none';
      };
      sync();

      motion.addEventListener('change', () => { cfg.motion = motion.value; sync(); });
      speed.addEventListener('change', () => { cfg.speed = Number(speed.value); });
      strength.addEventListener('input', () => { cfg.strength = Number(strength.value); sync(); });

      main.append(name, controls, strength);
      li.append(thumb, main);
      list.appendChild(li);
    });
  }

  function formatBytes(bytes) {
    return bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = 'gif-status' + (kind ? ' ' + kind : '');
  }

  function showEdit() {
    editView.hidden = false;
    doneView.hidden = true;
    result.hidden = true;
    preview.hidden = false;
    bar.hidden = true;
    setStatus('', '');
  }

  // ---------- Live preview ----------
  function loop(now) {
    const time = (((now - startedAt) / 1000) / seconds) % 1;
    drawFrame(previewCtx, preview.width, preview.height, time);
    rafId = requestAnimationFrame(loop);
  }

  function startPreview() {
    cancelAnimationFrame(rafId);
    startedAt = performance.now();
    rafId = requestAnimationFrame(loop);
  }

  function stopPreview() {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }

  // ---------- Export ----------
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  async function makeGif() {
    if (busy) return;
    busy = true;
    cancelled = false;
    const w = Number(sizeEl.value);
    const h = Math.round((w * HEIGHT) / WIDTH);
    const frames = Math.min(MAX_FRAMES, Math.max(2, Math.round(seconds * fps)));
    makeBtn.disabled = true;
    shuffleBtn.disabled = true;
    bar.hidden = false;
    barFill.style.width = '0%';
    setStatus(t('gifMaking'), '');
    stopPreview();

    try {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      // Pass one: sample a few frames to pick the 255 colors this animation really uses.
      const hist = new Uint32Array(32768);
      const samples = Math.min(frames, 8);
      for (let s = 0; s < samples; s++) {
        drawFrame(ctx, w, h, Math.floor((s * frames) / samples) / frames);
        window.GifEnc.addToHistogram(hist, ctx.getImageData(0, 0, w, h).data, 2);
      }
      const palette = window.GifEnc.buildPalette(hist);
      const quantizer = new window.GifEnc.Quantizer(palette);
      const writer = new window.GifEnc.GifWriter(w, h, palette, 100 / fps);

      // Pass two: draw, quantize and write every frame.
      let previous = null;
      for (let i = 0; i < frames; i++) {
        if (cancelled) return;
        drawFrame(ctx, w, h, i / frames);
        const indices = quantizer.map(ctx.getImageData(0, 0, w, h).data, w, h, true);
        writer.addFrame(indices, previous);
        previous = indices;
        barFill.style.width = Math.round(((i + 1) / frames) * 100) + '%';
        if (i % 3 === 2) await tick();   // let the page breathe (and the bar move)
      }
      const blob = writer.finish();

      if (resultUrl) URL.revokeObjectURL(resultUrl);
      resultUrl = URL.createObjectURL(blob);
      result.src = resultUrl;
      downloadLink.href = resultUrl;
      editView.hidden = true;
      doneView.hidden = false;
      preview.hidden = true;
      result.hidden = false;
      bar.hidden = true;
      const info = t('gifInfo')
        .replace('{size}', formatBytes(blob.size)).replace('{frames}', frames).replace('{w}', w).replace('{h}', h);
      setStatus(blob.size > 8 * 1048576 ? info + '\n' + t('gifLarge') : info, '');
    } catch (err) {
      console.error('GIF export failed:', err);
      showEdit();
      setStatus(t('gifErr'), 'error');
      startPreview();
    } finally {
      busy = false;
      makeBtn.disabled = false;
      shuffleBtn.disabled = false;
    }
  }

  // ---------- Open / close ----------
  function open() {
    if (busy) return;
    visibleLayers().forEach((layer) => pivots.set(layer.id, contentBox(layer.canvas)));
    ensureSettings(false);
    renderList();
    durationEl.value = String(seconds);
    durationVal.textContent = t('gifSecondsFmt').replace('{n}', seconds);
    fpsEl.value = String(fps);
    showEdit();
    modal.classList.remove('hidden');
    startPreview();
  }

  function close() {
    cancelled = true;
    stopPreview();
    modal.classList.add('hidden');
  }

  $('gifBtn').addEventListener('click', open);
  $('gifCloseBtn').addEventListener('click', close);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) close();
  });

  shuffleBtn.addEventListener('click', () => {
    ensureSettings(true);
    renderList();
    startPreview();
  });
  durationEl.addEventListener('input', () => {
    seconds = Number(durationEl.value);
    durationVal.textContent = t('gifSecondsFmt').replace('{n}', seconds);
    startPreview();
  });
  fpsEl.addEventListener('change', () => { fps = Number(fpsEl.value); });
  makeBtn.addEventListener('click', makeGif);
  backBtn.addEventListener('click', () => {
    showEdit();
    startPreview();
  });

  document.addEventListener('aura-lang-changed', () => {
    if (modal.classList.contains('hidden')) return;
    renderList();
    durationVal.textContent = t('gifSecondsFmt').replace('{n}', seconds);
  });

  window.AuraGif = { open };
})();
