(() => {
  const t = window.AuraI18n.t;
  const $ = (id) => document.getElementById(id);

  const frame = $('aiFrame');
  const image = $('aiImage');
  const stageText = $('aiStage');
  const timerEl = $('aiTimer');
  const actions = $('aiActions');
  const downloadBtn = $('aiDownloadBtn');
  const editBtn = $('aiEditBtn');
  const postBtn = $('aiPostBtn');
  const postLabel = $('aiPostLabel');
  const historyWrap = $('aiHistoryWrap');
  const historyEl = $('aiHistory');
  const panel = $('aiPanel');
  const promptEl = $('aiPrompt');
  const styleEl = $('aiStyle');
  const formatEl = $('aiFormat');
  const qualityEl = $('aiQuality');
  const refBox = $('aiRef');
  const refPick = $('aiRefPick');
  const refFile = $('aiRefFile');
  const refChip = $('aiRefChip');
  const refThumb = $('aiRefThumb');
  const refClear = $('aiRefClear');
  const generateBtn = $('aiGenerateBtn');
  const generateIcon = $('aiGenerateIcon');
  const generateLabel = $('aiGenerateLabel');
  const statusEl = $('aiStatus');
  const layersRow = $('aiLayersRow');
  const layersToggle = $('aiLayers');
  const layerBar = $('aiLayerBar');
  const layerChips = $('aiLayerChips');
  const studioBtn = $('aiStudioBtn');
  const gifBtn = $('aiGifBtn');

  const HISTORY_KEY = 'aura-ai-history';
  const PREFS_KEY = 'aura-ai-prefs';
  const MAX_HISTORY = 12;
  const REQUEST_TIMEOUT_MS = 175000;
  const RATIOS = { landscape: '3 / 2', square: '1 / 1', portrait: '2 / 3' };
  // Gallery posts live inside a Firestore document (1 MiB cap) and are shown at
  // card size, so they don't need the full-resolution render.
  const POST_MAX_SIDE = 960;
  const POST_TARGET_BYTES = 350 * 1024;

  let ratio = 'landscape';
  let quality = 'standard';
  let reference = null;   // data URL of the optional starting image
  let busy = false;
  let history = [];       // newest first: { id, url, prompt, style, ratio, quality, posted }
  let current = null;     // the history item on show
  let timer = null;
  let startedAt = 0;
  let layersOn = false;         // "Split into layers": a background plus separate elements
  let ratioBeforeLayers = null;
  let busyLayered = false;
  const CANVAS_W = 900;         // the studio's canvas; layered pictures are cut to fit it
  const CANVAS_H = 600;

  const authReady = new Promise((resolve) => {
    const stop = firebase.auth().onAuthStateChanged((user) => {
      if (user) { stop(); resolve(user); }
    });
  });

  // ---------- Small helpers ----------
  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = 'ai-status' + (kind ? ' ' + kind : '');
  }

  // The little "N images left" line under the Generate button (hidden for the owner's
  // unlimited account, or whenever the server doesn't say).
  const allowanceEl = $('aiAllowance');
  let lastAllowance = null;
  function showAllowance(a) {
    lastAllowance = a || null;
    if (!a || a.unlimited || typeof a.left !== 'number') {
      allowanceEl.hidden = true;
      return;
    }
    allowanceEl.textContent = t(a.scope === 'day' ? 'aiAllowanceDay' : 'aiAllowanceHour').replace('{n}', a.left);
    allowanceEl.classList.toggle('low', a.left <= 5);
    allowanceEl.hidden = false;
  }
  async function loadAllowance() {
    try {
      const user = firebase.auth().currentUser || await authReady;
      const response = await fetch('/api/allowance', { headers: { Authorization: 'Bearer ' + await user.getIdToken() } });
      if (response.ok) showAllowance(await response.json());
    } catch (e) { /* the counter is only a nicety */ }
  }

  function failure(code, retryAfter) {
    const err = new Error(code);
    err.code = code;
    err.retryAfter = retryAfter;
    return err;
  }

  function messageFor(err) {
    switch (err.code) {
      case 'empty': return t('aiErrEmpty');
      case 'blocked': return t('aiErrBlocked');
      case 'busy': return t('aiErrBusy');
      case 'rate_limited':
        // A daily limit can mean hours of waiting; "540 min" would read badly.
        return (err.retryAfter || 0) >= 5400
          ? t('aiErrRateHours').replace('{n}', Math.ceil(err.retryAfter / 3600))
          : t('aiErrRate').replace('{n}', Math.max(1, Math.ceil((err.retryAfter || 60) / 60)));
      case 'capacity': return t('aiErrCapacity');
      case 'auth': return t('aiErrAuth');
      case 'bad_image':
      case 'too_large': return t('aiErrFile');
      case 'network': return t('aiErrNetwork');
      default: return t('aiErrGeneric');
    }
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(failure('failed'));
      img.src = src;
    });
  }

  // Even touching localStorage/sessionStorage can throw (private windows, blocked
  // site data), so the lookup itself lives inside the try.
  function readJSON(kind, key, fallback) {
    try {
      const store = kind === 'session' ? sessionStorage : localStorage;
      const raw = store.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  // ---------- Remembered settings ----------
  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ style: styleEl.value, ratio, quality, layers: layersOn }));
    } catch (e) { /* optional */ }
  }

  function setSeg(group, value) {
    group.querySelectorAll('.seg-btn').forEach((btn) => {
      const on = btn.dataset.value === value;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', String(on));
    });
  }

  function setRatio(value) {
    ratio = value;
    setSeg(formatEl, value);
    // The frame previews the shape of the next picture until a result is on show.
    if (frame.dataset.state === 'empty') frame.dataset.ratio = value;
    savePrefs();
  }

  formatEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (btn) setRatio(btn.dataset.value);
  });
  qualityEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    quality = btn.dataset.value;
    setSeg(qualityEl, quality);
    savePrefs();
  });
  styleEl.addEventListener('change', savePrefs);

  // ---------- Split into layers ----------
  function setLayersMode(on) {
    if (on === layersOn) return;
    layersOn = on;
    layersToggle.checked = on;
    // Layers are cut to the studio's 3:2 canvas, so the format is fixed while it's on.
    formatEl.classList.toggle('disabled', on);
    refBox.classList.toggle('disabled', on);
    if (on) {
      ratioBeforeLayers = ratio;
      setRatio('landscape');
    } else if (ratioBeforeLayers) {
      setRatio(ratioBeforeLayers);
      ratioBeforeLayers = null;
    }
    savePrefs();
  }

  // A starting image and splitting into layers exclude each other: the layers
  // are drawn from scratch.
  function updateLayersAvailability() {
    const blocked = !!reference;
    layersToggle.disabled = blocked;
    layersRow.classList.toggle('disabled', blocked);
    if (blocked) setLayersMode(false);
  }

  layersToggle.addEventListener('change', () => setLayersMode(layersToggle.checked));

  // ---------- Ideas ----------
  document.querySelectorAll('.ai-idea').forEach((chip) => {
    chip.addEventListener('click', () => {
      promptEl.value = t(chip.dataset.idea);
      promptEl.focus();
    });
  });

  // ---------- Optional starting image ----------
  function setReference(url, aspect) {
    reference = url;
    refThumb.src = url;
    refChip.classList.remove('hidden');
    refBox.classList.add('has-image');
    updateLayersAvailability();
    if (aspect) setRatio(aspect > 1.2 ? 'landscape' : aspect < 0.83 ? 'portrait' : 'square');
  }

  function clearReference() {
    reference = null;
    refThumb.removeAttribute('src');
    refChip.classList.add('hidden');
    refBox.classList.remove('has-image');
    refFile.value = '';
    updateLayersAvailability();
  }

  // Re-encode what the user picks: a phone photo can be many MB, and the model
  // doesn't need more than ~1.5k pixels to understand a sketch.
  async function useFile(file) {
    if (!file || !/^image\/(png|jpe?g|webp)$/.test(file.type)) {
      setStatus(t('aiErrFile'), 'error');
      return;
    }
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await loadImage(objectUrl);
      const scale = Math.min(1, 1536 / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      setStatus('', '');
      setReference(canvas.toDataURL('image/jpeg', 0.9), canvas.width / canvas.height);
    } catch (e) {
      setStatus(t('aiErrFile'), 'error');
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  refPick.addEventListener('click', () => refFile.click());
  refFile.addEventListener('change', () => useFile(refFile.files[0]));
  refClear.addEventListener('click', clearReference);

  // A picture can be dropped anywhere on the page. (Handling it page-wide also
  // stops a miss from making the browser navigate away to the image file.)
  function hasFiles(e) {
    return !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  }
  ['dragenter', 'dragover'].forEach((type) => document.addEventListener(type, (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    refBox.classList.add('drag');
  }));
  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) refBox.classList.remove('drag');   // the pointer left the window
  });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    refBox.classList.remove('drag');
    if (e.dataTransfer.files.length) useFile(e.dataTransfer.files[0]);
  });

  // ---------- Waiting state ----------
  function formatTime(seconds) {
    const s = Math.floor(seconds);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function stageFor(seconds) {
    if (busyLayered) {
      if (seconds < 4) return t('aiLStage1');
      if (seconds < 12) return t('aiLStage2');
      if (seconds < 30) return t('aiLStage3');
      return t('aiStageSlow');
    }
    if (seconds < 3) return t('aiStage1');
    if (seconds < 7) return t('aiStage2');
    if (seconds < 25) return t('aiStage3');
    return t('aiStageSlow');
  }

  function tick() {
    const seconds = (performance.now() - startedAt) / 1000;
    timerEl.textContent = formatTime(seconds);
    stageText.textContent = stageFor(seconds);
  }

  function setBusy(on, layered = false) {
    busy = on;
    busyLayered = on && layered;
    frame.setAttribute('aria-busy', String(on));
    generateBtn.disabled = on;
    generateBtn.classList.toggle('busy', on);
    generateIcon.textContent = on ? 'progress_activity' : 'auto_awesome';
    generateIcon.classList.toggle('icon-fill', !on);
    const key = on ? 'aiGenerating' : 'aiGenerate';
    generateLabel.setAttribute('data-i18n', key);
    generateLabel.textContent = t(key);
    if (on) {
      frame.dataset.ratio = ratio;
      frame.dataset.state = 'busy';
      actions.hidden = true;
      startedAt = performance.now();
      tick();
      timer = setInterval(tick, 250);
    } else {
      clearInterval(timer);
      timer = null;
    }
  }

  // ---------- Showing results ----------
  function updatePostButton() {
    const posted = !!(current && current.posted);
    const key = posted ? 'aiPosted' : 'aiPostBtn';
    postBtn.disabled = posted;
    postLabel.setAttribute('data-i18n', key);
    postLabel.textContent = t(key);
  }

  function renderHistory(freshId) {
    historyWrap.hidden = history.length === 0;
    historyEl.textContent = '';
    history.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ai-thumb' + (current && current.id === item.id ? ' active' : '') + (item.id === freshId ? ' fresh' : '');
      btn.style.setProperty('--ar', RATIOS[item.ratio] || RATIOS.landscape);
      btn.title = item.prompt || '';
      const img = document.createElement('img');
      img.src = item.url;
      img.alt = '';
      btn.appendChild(img);
      btn.addEventListener('click', () => { if (!busy) show(item, false); });
      historyEl.appendChild(btn);
    });
  }

  function show(item, animate = true) {
    current = item;
    image.src = item.url;
    image.alt = item.prompt || '';
    frame.dataset.ratio = item.ratio;
    frame.dataset.state = 'result';
    if (animate) {
      image.classList.remove('reveal');
      void image.offsetWidth;   // restart the animation if one just ran
      image.classList.add('reveal');
    }
    actions.hidden = false;
    updatePostButton();
    // Only the picture on show keeps its layers decoded in memory.
    history.forEach((h) => { if (h !== item && h.layers) h.layers.forEach((l) => { l.img = null; }); });
    renderLayerChips(item);
    gifBtn.hidden = false;
    renderHistory(animate ? item.id : null);
  }

  function showCurrentOrEmpty() {
    if (current) {
      show(current, false);
    } else {
      frame.dataset.ratio = ratio;
      frame.dataset.state = 'empty';
      actions.hidden = true;
    }
  }

  // The latest pictures survive a refresh (this tab only); if the browser's
  // storage fills up, the oldest ones are dropped first.
  function saveHistory() {
    // Layers are far too big to keep; after a refresh a layered picture is just the picture.
    let list = history.slice(0, MAX_HISTORY).map(({ layers, ...plain }) => plain);
    try {
      while (list.length) {
        try {
          sessionStorage.setItem(HISTORY_KEY, JSON.stringify(list));
          return;
        } catch (e) {
          list = list.slice(0, -1);
        }
      }
      sessionStorage.removeItem(HISTORY_KEY);
    } catch (e) { /* storage unavailable: history lasts for this page view */ }
  }

  function loadHistory() {
    const saved = readJSON('session', HISTORY_KEY, []);
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((i) => i && typeof i.id === 'string' && typeof i.url === 'string' && i.url.startsWith('data:image/'))
      .map((i) => ({
        id: i.id,
        url: i.url,
        prompt: String(i.prompt || ''),
        style: String(i.style || ''),
        ratio: RATIOS[i.ratio] ? i.ratio : 'landscape',
        quality: i.quality === 'detailed' ? 'detailed' : 'standard',
        posted: !!i.posted
      }))
      .slice(0, MAX_HISTORY);
  }

  // ---------- Layered pictures ----------
  function newCanvas() {
    const c = document.createElement('canvas');
    c.width = CANVAS_W;
    c.height = CANVAS_H;
    return c;
  }

  // A small preview of what a layer holds (cropped to the element, not the whole canvas).
  function makeLayer(name, canvas, rect, type) {
    const thumb = document.createElement('canvas');
    thumb.width = 108;
    thumb.height = 72;
    const tctx = thumb.getContext('2d');
    tctx.imageSmoothingQuality = 'high';
    const s = Math.min(thumb.width / rect.w, thumb.height / rect.h);
    tctx.drawImage(canvas, rect.x, rect.y, rect.w, rect.h,
      (thumb.width - rect.w * s) / 2, (thumb.height - rect.h * s) / 2, rect.w * s, rect.h * s);
    return { name, url: canvas.toDataURL(type, 0.92), thumb: thumb.toDataURL('image/png'), visible: true, img: null };
  }

  // Trims a cut-out to what is actually drawn and fits it into the box the plan gave it.
  function placeElement(img, box) {
    const src = document.createElement('canvas');
    src.width = img.naturalWidth;
    src.height = img.naturalHeight;
    const sctx = src.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(img, 0, 0);
    const frameData = sctx.getImageData(0, 0, src.width, src.height);
    const px = frameData.data;
    let minX = src.width, minY = src.height, maxX = -1, maxY = -1;
    for (let y = 0, i = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++, i += 4) {
        const a = px[i + 3];
        if (a < 10) { px[i + 3] = 0; continue; }   // stray specks of near-transparent noise
        if (a >= 235) px[i + 3] = 255;             // the model leaves cut-outs very slightly see-through
        if (a > 24) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    sctx.putImageData(frameData, 0, 0);
    const sw = maxX - minX + 1;
    const sh = maxY - minY + 1;
    const bx = box.x * CANVAS_W, by = box.y * CANVAS_H, bw = box.w * CANVAS_W, bh = box.h * CANVAS_H;
    const scale = Math.min(bw / sw, bh / sh, 2);
    const dw = sw * scale, dh = sh * scale;
    const dx = bx + (bw - dw) / 2, dy = by + (bh - dh) / 2;
    const out = newCanvas();
    const octx = out.getContext('2d');
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(src, minX, minY, sw, sh, dx, dy, dw, dh);
    return { canvas: out, rect: { x: Math.floor(dx), y: Math.floor(dy), w: Math.ceil(dw), h: Math.ceil(dh) } };
  }

  // The layers drawn on top of each other (hidden ones left out) as one picture.
  async function flattenItem(item) {
    await Promise.all(item.layers.map(async (layer) => {
      if (!layer.img) layer.img = await loadImage(layer.url);
    }));
    const out = newCanvas();
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    item.layers.forEach((layer) => { if (layer.visible) ctx.drawImage(layer.img, 0, 0); });
    item.url = out.toDataURL('image/jpeg', 0.92);
  }

  async function buildLayeredItem(data, request) {
    const images = await Promise.all([data.background.image, ...data.elements.map((e) => e.image)].map(loadImage));
    const background = newCanvas();
    const bctx = background.getContext('2d');
    const bgImg = images[0];
    const cover = Math.max(CANVAS_W / bgImg.naturalWidth, CANVAS_H / bgImg.naturalHeight);
    bctx.imageSmoothingQuality = 'high';
    bctx.drawImage(bgImg, (CANVAS_W - bgImg.naturalWidth * cover) / 2, (CANVAS_H - bgImg.naturalHeight * cover) / 2,
      bgImg.naturalWidth * cover, bgImg.naturalHeight * cover);
    const layers = [makeLayer(t('background'), background, { x: 0, y: 0, w: CANVAS_W, h: CANVAS_H }, 'image/jpeg')];
    data.elements.forEach((element, i) => {
      const placed = placeElement(images[i + 1], element.box);
      if (placed) layers.push(makeLayer(element.name, placed.canvas, placed.rect, 'image/png'));
    });
    const item = {
      id: String(Date.now()),
      url: '',
      prompt: request.prompt,
      style: request.theme,
      ratio: 'landscape',
      quality: request.quality,
      posted: false,
      layers
    };
    await flattenItem(item);
    return item;
  }

  function renderLayerChips(item) {
    const layers = item.layers || [];
    layerBar.hidden = layers.length === 0;
    layerChips.textContent = '';
    layers.forEach((layer) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ai-layer-chip' + (layer.visible ? '' : ' off');
      chip.setAttribute('aria-pressed', String(layer.visible));
      const thumb = document.createElement('span');
      thumb.className = 'thumb';
      const img = document.createElement('img');
      img.src = layer.thumb;
      img.alt = '';
      thumb.appendChild(img);
      const label = document.createElement('span');
      label.textContent = layer.name;
      const eye = document.createElement('span');
      eye.className = 'material-symbols-outlined';
      eye.textContent = layer.visible ? 'visibility' : 'visibility_off';
      chip.append(thumb, label, eye);
      chip.addEventListener('click', () => toggleLayer(item, layer));
      layerChips.appendChild(chip);
    });
  }

  async function toggleLayer(item, layer) {
    layer.visible = !layer.visible;
    await flattenItem(item);
    if (current !== item) return;
    image.src = item.url;
    renderLayerChips(item);
    renderHistory();
    saveHistory();
  }

  // ---------- Generate ----------
  async function generate() {
    if (busy) return;
    const layered = layersOn && !reference;
    const request = { prompt: promptEl.value.trim(), theme: styleEl.value, ratio, quality };
    if (!request.prompt && !reference) {
      setStatus(t('aiErrEmpty'), 'error');
      promptEl.focus();
      return;
    }
    setStatus('', '');
    setBusy(true, layered);

    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const user = firebase.auth().currentUser || await authReady;
      const token = await user.getIdToken();

      let response;
      try {
        response = await fetch(layered ? '/api/generate-layers' : '/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify(layered
            ? { prompt: request.prompt, theme: request.theme, quality: request.quality, lang: window.AuraI18n.getLang() }
            : { ...request, image: reference || undefined }),
          signal: controller.signal
        });
      } catch (e) {
        throw failure('network');
      }

      let data = null;
      try { data = await response.json(); } catch (e) { /* not JSON, e.g. a proxy error page */ }
      if (!response.ok || !data || !(layered ? data.background && data.elements : data.image)) {
        const code = (data && data.code) || (response.status === 401 ? 'auth' : 'failed');
        throw failure(code, Number(response.headers.get('Retry-After')) || (data && data.retry_after));
      }

      let item;
      if (layered) {
        item = await buildLayeredItem(data, request);
      } else {
        await loadImage(data.image);   // decoded before it appears, so it never pops in half-drawn
        item = {
          id: String(Date.now()),
          url: data.image,
          prompt: request.prompt,
          style: request.theme,
          ratio: request.ratio,
          quality: request.quality,
          posted: false
        };
      }
      history = [item, ...history].slice(0, MAX_HISTORY);
      saveHistory();
      showAllowance(data.allowance);
      setBusy(false);
      show(item);
      if (window.matchMedia('(max-width: 980px)').matches) {
        frame.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } catch (err) {
      setBusy(false);
      showCurrentOrEmpty();
      setStatus(messageFor(err), 'error');
      if (err.code === 'rate_limited') loadAllowance();     // the counter now reads 0
    } finally {
      clearTimeout(abortTimer);
    }
  }

  generateBtn.addEventListener('click', generate);
  promptEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      generate();
    }
  });
  $('aiKeyHint').textContent = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '⌘↵' : 'Ctrl+↵';

  // ---------- Result actions ----------
  downloadBtn.addEventListener('click', async () => {
    if (!current) return;
    const blob = await (await fetch(current.url)).blob();
    const href = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    link.href = href;
    link.download = `aura-ai-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.jpg`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(href), 4000);
  });

  // Make the picture on show the starting image for the next round.
  editBtn.addEventListener('click', async () => {
    if (!current) return;
    try {
      const img = await loadImage(current.url);
      setReference(current.url, img.naturalWidth / img.naturalHeight);
      promptEl.focus();
      if (window.matchMedia('(max-width: 980px)').matches) {
        panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (e) {
      setStatus(t('aiErrGeneric'), 'error');
    }
  });

  // Carry the picture (as layers, when it has them) over to the studio; with
  // `action: 'gif'` the studio opens its GIF panel straight away.
  async function sendToStudio(button, action) {
    const item = current;
    if (!item) return;
    const layers = item.layers
      ? item.layers.map((l) => ({ name: l.name, url: l.url, visible: l.visible, opacity: 100 }))
      : [{ name: t('aiResultLayer'), url: item.url, visible: true, opacity: 100 }];
    button.disabled = true;
    try {
      await window.AuraHandoff.put({ layers, action });
      window.location.href = action === 'gif' ? 'gif.html' : 'draw.html';
    } catch (e) {
      button.disabled = false;
      window.showToast(t('aiErrGeneric'), 'error');
    }
  }
  studioBtn.addEventListener('click', () => sendToStudio(studioBtn));
  gifBtn.addEventListener('click', () => sendToStudio(gifBtn, 'gif'));

  async function postImage(url) {
    const img = await loadImage(url);
    const scale = Math.min(1, POST_MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const q of [0.86, 0.76, 0.64, 0.5]) {
      const out = canvas.toDataURL('image/jpeg', q);
      if (out.length <= POST_TARGET_BYTES || q === 0.5) return out;
    }
  }

  postBtn.addEventListener('click', async () => {
    const item = current;
    const user = firebase.auth().currentUser;
    if (!item || item.posted || !user) return;
    postBtn.disabled = true;
    window.showToast(t('postingStatus'), '');
    try {
      await firebase.firestore().collection('posts').add({
        authorUid: user.uid,
        authorEmail: user.email || '',
        imageUrl: await postImage(item.url),
        usedAI: true,
        likeCount: 0,
        commentCount: 0,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      item.posted = true;
      saveHistory();
      if (current === item) updatePostButton();
      window.showToast(t('postedStatus'), 'success');
    } catch (err) {
      if (current === item) postBtn.disabled = false;
      window.showToast(t('statusErrorPrefix') + err.message, 'error');
    }
  });

  document.addEventListener('aura-lang-changed', () => {
    if (busy) tick();
    updatePostButton();
    setStatus('', '');
    showAllowance(lastAllowance);
  });

  // ---------- Init ----------
  (function init() {
    const prefs = readJSON('local', PREFS_KEY, {});
    if (RATIOS[prefs.ratio]) ratio = prefs.ratio;
    if (prefs.quality === 'detailed') quality = 'detailed';
    if (typeof prefs.style === 'string' && Array.from(styleEl.options).some((o) => o.value === prefs.style)) {
      styleEl.value = prefs.style;
    }
    setSeg(formatEl, ratio);
    setSeg(qualityEl, quality);
    frame.dataset.ratio = ratio;
    if (prefs.layers) setLayersMode(true);

    history = loadHistory();
    if (history.length) show(history[0], false);
    else renderHistory();
    loadAllowance();
  })();
})();
