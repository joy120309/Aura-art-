// "Make a GIF" panel inside the studio: give each layer a looping motion, watch
// it live, export a GIF. The motions and the export live in gifcore.js.
(() => {
  const studio = window.AuraStudio;
  const core = window.GifCore;
  if (!studio || !core || !window.GifEnc) return;
  const t = window.AuraI18n.t;
  const $ = (id) => document.getElementById(id);
  const { W, H, MOTIONS, NO_STRENGTH, STILL, POOL, IDENTITY } = core;

  const modal = $('gifModal');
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

  const settings = new Map();   // layer id -> { motion, speed, strength }
  const pivots = new Map();     // layer id -> { x, y, box }
  let seconds = 3;
  let fps = 15;
  let busy = false;
  let cancelled = false;
  let rafId = 0;
  let startedAt = 0;
  let resultUrl = null;

  function visibleLayers() {
    return studio.getLayers().filter((layer) => layer.visible);
  }

  // The layers as the shared engine wants them.
  function describe() {
    return visibleLayers().map((layer) => ({
      canvas: layer.view || layer.canvas,       // with its texture, if it has one
      visible: true,
      opacity: layer.opacity,
      blend: layer.blend,
      cfg: settings.get(layer.id) || STILL,
      pivot: pivots.get(layer.id),
      base: IDENTITY
    }));
  }

  // ---------- Starting motions ----------
  // A layer that covers the whole canvas (a background) stays put: moving it would
  // slide white edges into view. Every other layer gets a gentle motion of its own.
  function coversCanvas(layer) {
    return core.covers({ pivot: pivots.get(layer.id), base: IDENTITY });
  }

  function randomMotion() {
    const pick = POOL[Math.floor(Math.random() * POOL.length)];
    return { motion: pick.motion, speed: Math.random() < 0.4 ? 2 : 1, strength: 25 + Math.round(Math.random() * 35) };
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
      settings.set(shown[shown.length - 1].id, { motion: 'zoom', speed: 1, strength: 30 });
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
      const box = (pivots.get(layer.id) || {}).box || { x: 0, y: 0, w: W, h: H };
      const fit = Math.min(thumb.width / box.w, thumb.height / box.h);
      const tctx = thumb.getContext('2d');
      tctx.imageSmoothingQuality = 'high';
      const sx = layer.canvas.width / W;
      const sy = layer.canvas.height / H;
      tctx.drawImage(layer.canvas, box.x * sx, box.y * sy, box.w * sx, box.h * sy,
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
    core.drawFrame(previewCtx, preview.width, preview.height, describe(), time);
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
  async function makeGif() {
    if (busy) return;
    busy = true;
    cancelled = false;
    const w = Number(sizeEl.value);
    const h = Math.round((w * H) / W);
    makeBtn.disabled = true;
    shuffleBtn.disabled = true;
    bar.hidden = false;
    barFill.style.width = '0%';
    setStatus(t('gifMaking'), '');
    stopPreview();

    try {
      const made = await core.exportGif({
        getLayers: describe,
        w,
        h,
        frames: Math.round(seconds * fps),
        fps,
        onProgress: (p) => { barFill.style.width = Math.round(p * 100) + '%'; },
        isCancelled: () => cancelled
      });
      if (!made) return;

      if (resultUrl) URL.revokeObjectURL(resultUrl);
      resultUrl = URL.createObjectURL(made.blob);
      result.src = resultUrl;
      downloadLink.href = resultUrl;
      editView.hidden = true;
      doneView.hidden = false;
      preview.hidden = true;
      result.hidden = false;
      bar.hidden = true;
      const info = t('gifInfo')
        .replace('{size}', formatBytes(made.blob.size)).replace('{frames}', made.frames).replace('{w}', made.w).replace('{h}', made.h);
      setStatus(made.blob.size > 8 * 1048576 ? info + '\n' + t('gifLarge') : info, '');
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
    visibleLayers().forEach((layer) => pivots.set(layer.id, core.contentBox(layer.canvas)));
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
