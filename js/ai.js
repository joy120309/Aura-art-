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
  const deleteBtn = $('aiDeleteBtn');
  const clearAllBtn = $('aiClearAll');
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
  const splitBtn = $('aiSplitBtn');
  const smartBtn = $('aiSmart');
  const note = $('aiNote');
  const noteText = $('aiNoteText');
  const noteToggle = $('aiNoteToggle');
  const notePrompt = $('aiNotePrompt');
  const notePromptText = $('aiNotePromptText');
  const noteUse = $('aiNoteUse');
  const addRow = $('aiAddRow');
  const addToggle = $('aiAdd');
  const addHint = $('aiAddHint');
  const promptLabel = $('aiPromptLabel');

  const HISTORY_KEY = 'aura-ai-history';     // the old per-tab history, imported once
  const PREFS_KEY = 'aura-ai-prefs';
  const MAX_HISTORY = 60;                    // pictures kept on this device (the newest ones)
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
  // Newest first: { id, createdAt, thumb, prompt, style, ratio, quality, posted, url, layers }.
  // `url` (and `layers`) are only in memory for the picture on show; the rest is on disk.
  let history = [];
  let current = null;     // the history item on show
  let timer = null;
  let startedAt = 0;
  let layersOn = false;         // "Split into layers": a background plus separate elements
  let ratioBeforeLayers = null;
  let busyLayered = false;
  let busyAdding = false;       // a new layer is being drawn onto the picture on show
  let addOn = false;           // "Add to this picture": a prompt adds to the picture on show
  let smartOn = true;           // "Smart": Aura thinks about the idea before drawing it
  // Layered pictures use the image model's own landscape size, so nothing is resampled. (They used to
  // be cut to the studio's 900x600, which made them softer than a normal picture of the same idea.)
  // Pictures saved earlier keep the size they were made at: see canvasSize().
  const CANVAS_W = 1008;
  const CANVAS_H = 672;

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
      localStorage.setItem(PREFS_KEY, JSON.stringify({ style: styleEl.value, ratio, quality, layers: layersOn, add: addOn, smart: smartOn }));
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
    formatEl.classList.toggle('disabled', on || adding());
    updateLayersPicHint();
    if (on) {
      ratioBeforeLayers = ratio;
      setRatio('landscape');
    } else if (ratioBeforeLayers) {
      setRatio(ratioBeforeLayers);
      ratioBeforeLayers = null;
    }
    savePrefs();
  }

  // With a starting image, the layers are cut from that picture. Adding to a picture and
  // splitting into layers exclude each other: switching one on switches the other off, so
  // neither switch is ever dead (a greyed-out switch with no reason looked like a bug).
  function updateLayersAvailability() {
    layersToggle.disabled = false;
    layersRow.classList.remove('disabled');
    if (adding()) setLayersMode(false);
  }

  layersToggle.addEventListener('change', () => {
    if (layersToggle.checked && addOn) {        // asking for layers while "Add" is on: layers win
      addOn = false;
      applyAddMode();
    }
    setLayersMode(layersToggle.checked);
  });

  // The extra line under the switch that says what happens to a starting picture.
  const layersPicHint = $('aiLayersPicHint');
  function updateLayersPicHint() {
    layersPicHint.hidden = !(layersOn && reference);
  }

  // ---------- Smart ----------
  // On, Aura thinks about the idea first (on the server): it understands it in any language, makes
  // the choices a short idea leaves open, and for edits looks at the picture. What it understood
  // is shown under the picture, with the full prompt behind a link.
  smartBtn.addEventListener('click', () => {
    smartOn = !smartOn;
    smartBtn.setAttribute('aria-pressed', String(smartOn));
    savePrefs();
  });

  function renderNote(item) {
    const has = !!(item && (item.note || item.thought));
    note.hidden = !has;
    if (!has) return;
    noteText.textContent = item.note || '';
    notePromptText.textContent = item.thought || '';
    notePrompt.hidden = true;
    setKey(noteToggle, 'aiNoteShow');
    noteToggle.hidden = !item.thought;
  }

  noteToggle.addEventListener('click', () => {
    notePrompt.hidden = !notePrompt.hidden;
    setKey(noteToggle, notePrompt.hidden ? 'aiNoteShow' : 'aiNoteHide');
  });

  // The prompt Aura wrote goes back into the box, to be tweaked and sent again.
  noteUse.addEventListener('click', () => {
    if (!current || !current.thought) return;
    promptEl.value = current.thought;
    promptEl.focus();
  });

  // ---------- Add to this picture ----------
  // With this on, a prompt doesn't make a new picture: a picture goes along and the model keeps
  // it as it is, adding only what the prompt describes. That is the starting image if one is
  // attached, else the picture on show. The choice is remembered, but only takes effect while
  // there is a picture to add to.
  function addBase() {
    if (reference) return { url: reference, ratio, fromUpload: true };   // `ratio` follows the attached image
    if (current) return { url: current.url, ratio: current.ratio, fromUpload: false };
    return null;
  }
  const adding = () => addOn && !!addBase();

  // Points an element at another translation key (and shows it right away).
  function setKey(el, key) {
    el.setAttribute('data-i18n', key);
    el.textContent = t(key);
  }

  function applyAddMode() {
    const base = addBase();
    const active = addOn && !!base;
    addToggle.checked = addOn;
    addToggle.disabled = !base;
    addRow.classList.toggle('disabled', !base);
    setKey(addHint, base ? 'aiAddHint' : 'aiAddHintNone');
    panel.classList.toggle('adding', active);
    // What an addition doesn't use is greyed out: the format follows the picture, there is no
    // layer split, and the style stays the picture's own. (An attached image stays usable: it
    // is the picture to add to.)
    formatEl.classList.toggle('disabled', layersOn || active);
    styleEl.disabled = active;
    setKey(promptLabel, active ? 'aiAddPrompt' : 'promptLabel');
    const holder = active ? 'aiAddPlaceholder' : 'aiPromptPlaceholder';
    promptEl.setAttribute('data-i18n-placeholder', holder);
    promptEl.placeholder = t(holder);
    if (!busy) setKey(generateLabel, active ? 'aiAddGenerate' : 'aiGenerate');
    updateLayersAvailability();
  }

  addToggle.addEventListener('change', () => {
    addOn = addToggle.checked;
    applyAddMode();
    savePrefs();
    if (addOn) promptEl.focus();
  });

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
    // (Split into layers keeps the landscape frame: the picture is trimmed to it when sent.)
    if (aspect && !layersOn) setRatio(aspect > 1.2 ? 'landscape' : aspect < 0.83 ? 'portrait' : 'square');
    updateLayersPicHint();
    applyAddMode();                                  // (this also refreshes the layers switch)
  }

  function clearReference() {
    reference = null;
    refThumb.removeAttribute('src');
    refChip.classList.add('hidden');
    refBox.classList.remove('has-image');
    refFile.value = '';
    updateLayersPicHint();
    applyAddMode();                                  // the picture to add to may be another one now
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
    if (busyAdding && !busyLayered) {   // the picture is looked at, then the new element is drawn
      if (seconds < 4) return t('aiAddStage1');
      if (seconds < 20) return t('aiAddStage2');
      return t('aiStageSlow');
    }
    if (busyLayered) {          // the picture is read and cut apart
      if (seconds < 8) return t('aiLStage1');
      if (seconds < 24) return t('aiLStage2');
      if (seconds < 50) return t('aiLStage3');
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

  // `adds`: a layer is being added to the picture on show, so the picture stays visible under a
  // translucent "working" cover instead of being replaced by the waiting animation.
  function setBusy(on, layered = false, shape = ratio, adds = false) {
    busy = on;
    busyLayered = on && layered;
    busyAdding = on && adds;
    frame.classList.toggle('adding', on && adds);
    frame.setAttribute('aria-busy', String(on));
    generateBtn.disabled = on;
    generateBtn.classList.toggle('busy', on);
    generateIcon.textContent = on ? 'progress_activity' : 'auto_awesome';
    generateIcon.classList.toggle('icon-fill', !on);
    const key = on ? 'aiGenerating' : (adding() ? 'aiAddGenerate' : 'aiGenerate');
    generateLabel.setAttribute('data-i18n', key);
    generateLabel.textContent = t(key);
    if (on) {
      leaveMoveMode();
      frame.dataset.ratio = shape;
      if (!adds) frame.dataset.state = 'busy';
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
      const wrap = document.createElement('div');
      wrap.className = 'ai-thumb-wrap';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ai-thumb' + (current && current.id === item.id ? ' active' : '') + (item.id === freshId ? ' fresh' : '');
      btn.style.setProperty('--ar', RATIOS[item.ratio] || RATIOS.landscape);
      btn.title = item.prompt || '';
      const img = document.createElement('img');
      img.src = item.thumb || item.url;
      img.alt = '';
      btn.appendChild(img);
      btn.addEventListener('click', () => openItem(item));
      // A small x on every picture: remove it without opening it first.
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'ai-thumb-x';
      x.title = t('aiDeleteTitle');
      x.setAttribute('aria-label', t('aiDeleteTitle'));
      x.innerHTML = '<span class="material-symbols-outlined">close</span>';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        removePicture(item);
      });
      wrap.append(btn, x);
      historyEl.appendChild(wrap);
    });
  }

  function show(item, animate = true) {
    current = item;
    leaveMoveMode();          // a picture is never opened mid-move
    selectedLayer = null;     // and no layer is picked yet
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
    // Only the picture on show is kept in memory; the others are read from disk when opened.
    history.forEach((h) => {
      if (h !== item && h.thumb) { h.url = null; h.layers = undefined; h.original = undefined; }
    });
    renderLayerChips(item);
    gifBtn.hidden = false;
    splitBtn.hidden = !!(item.layers && item.layers.length);    // a layered picture is split already
    renderNote(item);
    renderHistory(animate ? item.id : null);
    applyAddMode();           // there is a picture to add to now
  }

  function showCurrentOrEmpty() {
    if (current) {
      show(current, false);
    } else {
      frame.dataset.ratio = ratio;
      frame.dataset.state = 'empty';
      actions.hidden = true;
      leaveMoveMode();
      applyAddMode();         // nothing to add to
    }
  }

  // ---------- Your pictures, kept on this device ----------
  // Every picture you make is saved in this browser (IndexedDB, one set per account), so
  // it is still here after a refresh, a closed tab or a new visit, layers included. The
  // strip only needs the small records; a picture and its layers are read when opened.
  let dbPromise = null;
  function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) { reject(new Error('IndexedDB is not available')); return; }
        const request = indexedDB.open('aura-ai', 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore('meta', { keyPath: 'key' });   // small: what the strip shows
          request.result.createObjectStore('full', { keyPath: 'key' });   // the picture and its layers
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  }

  const transactionDone = (tx) => new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('The write was cancelled'));
  });
  const requestResult = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const sortNewest = (a, b) => (b.createdAt || 0) - (a.createdAt || 0);

  // A small picture for the strip (about 10 KB), so showing dozens costs nothing.
  async function makeStripThumb(url, itemRatio) {
    const img = await loadImage(url);
    const h = 144;
    const w = Math.round(h * (itemRatio === 'square' ? 1 : itemRatio === 'portrait' ? 2 / 3 : 3 / 2));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const c = canvas.getContext('2d');
    c.imageSmoothingQuality = 'high';
    const cover = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    c.drawImage(img, (w - img.naturalWidth * cover) / 2, (h - img.naturalHeight * cover) / 2, img.naturalWidth * cover, img.naturalHeight * cover);
    return canvas.toDataURL('image/jpeg', 0.78);
  }

  // Writes the record (and, with `full`, the picture itself) and drops the oldest beyond MAX_HISTORY.
  async function saveItem(item, full = true) {
    const user = firebase.auth().currentUser;
    if (!user || !item.thumb) return;
    const { url, layers, original } = item;       // as they are now, whatever is opened next
    try {
      const db = await openDb();
      const key = `${user.uid}/${item.id}`;
      const tx = db.transaction(['meta', 'full'], 'readwrite');
      tx.objectStore('meta').put({
        key, uid: user.uid, id: item.id, createdAt: item.createdAt, prompt: item.prompt, style: item.style,
        ratio: item.ratio, quality: item.quality, posted: !!item.posted, postId: item.postId || '', thumb: item.thumb,
        note: item.note || '', thought: item.thought || '', hasLayers: !!(layers && layers.length)
      });
      if (full && url) {
        tx.objectStore('full').put({
          key,
          url,
          original: original || null,
          layers: layers
            ? layers.map((l) => ({ name: l.name, url: l.url, thumb: l.thumb, visible: l.visible, dx: l.dx || 0, dy: l.dy || 0, fixed: !!l.fixed, texture: l.texture ? { ...l.texture } : null }))
            : null
        });
      }
      await transactionDone(tx);
      // Older pictures beyond the limit go (keys sort by time: ids are millisecond clocks).
      const range = IDBKeyRange.bound(user.uid + '/', user.uid + '/\uffff');
      const keys = await requestResult(db.transaction('meta').objectStore('meta').getAllKeys(range));
      if (keys.length > MAX_HISTORY) {
        const drop = db.transaction(['meta', 'full'], 'readwrite');
        keys.slice(0, keys.length - MAX_HISTORY).forEach((k) => { drop.objectStore('meta').delete(k); drop.objectStore('full').delete(k); });
        await transactionDone(drop);
      }
    } catch (err) {
      console.warn('Could not save the picture on this device:', err);
    }
  }

  async function removeSaved(item) {
    const user = firebase.auth().currentUser;
    if (!user) return;
    try {
      const db = await openDb();
      const tx = db.transaction(['meta', 'full'], 'readwrite');
      tx.objectStore('meta').delete(`${user.uid}/${item.id}`);
      tx.objectStore('full').delete(`${user.uid}/${item.id}`);
      await transactionDone(tx);
    } catch (err) {
      console.warn('Could not remove the picture:', err);
    }
  }

  const isDataImage = (s) => typeof s === 'string' && s.startsWith('data:image/');

  // Reads the picture itself (and its layers) into memory; false if it is gone or damaged.
  async function loadFull(item) {
    if (item.url) return true;
    const user = firebase.auth().currentUser;
    if (!user) return false;
    try {
      const db = await openDb();
      const record = await requestResult(db.transaction('full').objectStore('full').get(`${user.uid}/${item.id}`));
      if (!record || !isDataImage(record.url)) return false;
      item.url = record.url;
      item.original = isDataImage(record.original) ? record.original : null;
      item.layers = Array.isArray(record.layers)
        ? record.layers.filter((l) => l && isDataImage(l.url) && isDataImage(l.thumb))
          .map((l) => ({
            name: String(l.name || '').slice(0, 40), url: l.url, thumb: l.thumb, visible: l.visible !== false, img: null,
            dx: Number.isFinite(l.dx) ? l.dx : 0, dy: Number.isFinite(l.dy) ? l.dy : 0, fixed: !!l.fixed,
            texture: window.AuraTexture ? window.AuraTexture.clean(l.texture) : null, view: null
          }))
        : undefined;
      return true;
    } catch (err) {
      console.warn('Could not read the picture:', err);
      return false;
    }
  }

  async function loadHistory(uid) {
    const db = await openDb();
    const range = IDBKeyRange.bound(uid + '/', uid + '/\uffff');
    const records = await requestResult(db.transaction('meta').objectStore('meta').getAll(range));
    return records
      .filter((r) => r && typeof r.id === 'string' && isDataImage(r.thumb))
      .map((r) => ({
        id: r.id,
        createdAt: Number(r.createdAt) || Number(r.id) || 0,
        thumb: r.thumb,
        url: null,
        prompt: String(r.prompt || ''),
        style: String(r.style || ''),
        ratio: RATIOS[r.ratio] ? r.ratio : 'landscape',
        quality: ['fast', 'detailed'].includes(r.quality) ? r.quality : 'standard',
        posted: !!r.posted,
        postId: typeof r.postId === 'string' ? r.postId : '',
        note: typeof r.note === 'string' ? r.note : '',
        thought: typeof r.thought === 'string' ? r.thought : ''
      }))
      .sort(sortNewest)
      .slice(0, MAX_HISTORY);
  }

  // The per-tab history of earlier versions (pictures only): moved to the device once.
  async function importSessionHistory() {
    const old = readJSON('session', HISTORY_KEY, []);
    if (!Array.isArray(old) || !old.length) return;
    const known = new Set(history.map((h) => h.id));
    for (const i of old) {
      if (!i || typeof i.id !== 'string' || known.has(i.id) || !isDataImage(i.url)) continue;
      const item = {
        id: i.id,
        createdAt: Number(i.id) || Date.now(),
        url: i.url,
        prompt: String(i.prompt || ''),
        style: String(i.style || ''),
        ratio: RATIOS[i.ratio] ? i.ratio : 'landscape',
        quality: ['fast', 'detailed'].includes(i.quality) ? i.quality : 'standard',
        posted: !!i.posted
      };
      try { item.thumb = await makeStripThumb(item.url, item.ratio); } catch (e) { continue; }
      await saveItem(item);
      item.url = null;
      history.push(item);
    }
    history.sort(sortNewest);
    history = history.slice(0, MAX_HISTORY);
    try { sessionStorage.removeItem(HISTORY_KEY); } catch (e) { /* optional */ }
  }

  // Brings the saved pictures back (once the account is known) and shows the newest.
  async function restoreHistory() {
    const user = firebase.auth().currentUser || await authReady;
    try {
      const saved = await loadHistory(user.uid);
      const known = new Set(history.map((h) => h.id));          // anything made while this loaded
      history = [...history, ...saved.filter((h) => !known.has(h.id))].sort(sortNewest).slice(0, MAX_HISTORY);
      await importSessionHistory();
    } catch (err) {
      console.warn('Could not read your saved pictures:', err);
    }
    renderHistory();
    if (!current && history.length) await openItem(history[0]);
  }

  // Opens a picture from the strip (reading it from disk first if it isn't in memory).
  async function openItem(item) {
    if (busy) return;
    if (!(await loadFull(item))) {      // gone or damaged: forget it
      history = history.filter((h) => h !== item);
      removeSaved(item);
      renderHistory();
      return;
    }
    show(item, false);
  }

  // ---------- Layered pictures ----------
  // Every layer is a whole canvas (transparent around an element), so layers line up when stacked.
  // A layer's dx / dy is how far it has been moved from where it was made, in canvas pixels.
  function newCanvas(w = CANVAS_W, h = CANVAS_H) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }

  // The canvas size of a picture's layers (the background is the first layer, and as big as the rest).
  function canvasSize(item) {
    const first = item.layers && item.layers[0] && item.layers[0].img;
    return first && first.naturalWidth ? { w: first.naturalWidth, h: first.naturalHeight } : { w: CANVAS_W, h: CANVAS_H };
  }

  async function loadLayerImages(item) {
    await Promise.all(item.layers.map(async (layer) => {
      if (!layer.img) layer.img = await loadImage(layer.url);
    }));
  }

  // A small preview of what a layer holds (cropped to the element, not the whole canvas).
  function makeLayer(name, canvas, rect, type, fixed = false) {
    const thumb = document.createElement('canvas');
    thumb.width = 108;
    thumb.height = 72;
    const tctx = thumb.getContext('2d');
    tctx.imageSmoothingQuality = 'high';
    const s = Math.min(thumb.width / rect.w, thumb.height / rect.h);
    tctx.drawImage(canvas, rect.x, rect.y, rect.w, rect.h,
      (thumb.width - rect.w * s) / 2, (thumb.height - rect.h * s) / 2, rect.w * s, rect.h * s);
    return { name, url: canvas.toDataURL(type, 0.95), thumb: thumb.toDataURL('image/png'), visible: true, img: null, dx: 0, dy: 0, fixed, texture: null, view: null };
  }

  // Trims a cut-out to what is actually drawn and fits it into the box the plan gave it, on a canvas
  // of `cw` x `ch` (a layered picture's own size).
  function placeElement(img, box, cw = CANVAS_W, ch = CANVAS_H) {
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
    // A "cut-out" that fills nearly the whole frame, for something planned to be small, is the
    // model ignoring the transparency rather than a subject: leave it out.
    if (sw * sh > 0.9 * src.width * src.height && box.w * box.h < 0.5) return null;
    const bx = box.x * cw, by = box.y * ch, bw = box.w * cw, bh = box.h * ch;
    const scale = Math.min(bw / sw, bh / sh, 2);
    const dw = sw * scale, dh = sh * scale;
    const dx = bx + (bw - dw) / 2, dy = by + (bh - dh) / 2;
    const out = newCanvas(cw, ch);
    const octx = out.getContext('2d');
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(src, minX, minY, sw, sh, dx, dy, dw, dh);
    return { canvas: out, rect: { x: Math.floor(dx), y: Math.floor(dy), w: Math.ceil(dw), h: Math.ceil(dh) } };
  }

  // Draws the layers (hidden ones left out, moved ones where they were moved to, textured ones
  // with their texture on) onto `ctx`.
  function paintLayers(ctx, item) {
    item.layers.forEach((layer) => {
      const source = layer.texture && layer.view ? layer.view : layer.img;
      if (layer.visible && source) ctx.drawImage(source, Math.round(layer.dx || 0), Math.round(layer.dy || 0));
    });
  }

  const untouched = (item) => item.layers.every((l) => l.visible && !l.dx && !l.dy && !l.texture);

  // A layer's own pixels as a canvas (the textures are drawn from a canvas). They are never changed:
  // a texture is shown through `layer.view`, a copy.
  function layerCanvas(layer) {
    if (!layer.canvas) {
      layer.canvas = newCanvas(layer.img.naturalWidth, layer.img.naturalHeight);
      layer.canvas.getContext('2d', { willReadFrequently: true }).drawImage(layer.img, 0, 0);
    }
    return layer.canvas;
  }

  function refreshLayerView(layer) {
    if (!layer.texture || !window.AuraTexture) {
      layer.view = null;
      return;
    }
    if (!layer.view) layer.view = document.createElement('canvas');
    window.AuraTexture.renderInto(layer.view, layerCanvas(layer), layer.texture);
  }

  // Makes sure every textured layer has the textured copy it is drawn from.
  function ensureViews(item) {
    item.layers.forEach((layer) => { if (layer.texture && layer.img && !layer.view) refreshLayerView(layer); });
  }

  // The picture the layers make. While nothing is hidden or moved that is the picture the layers were
  // cut from, exactly as it was drawn (the best it will ever look); otherwise the layers are stacked.
  async function flattenItem(item) {
    await loadLayerImages(item);
    ensureViews(item);
    if (item.original && untouched(item)) {
      item.url = item.original;
      return;
    }
    const { w, h } = canvasSize(item);
    const out = newCanvas(w, h);
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    paintLayers(ctx, item);
    item.url = out.toDataURL('image/jpeg', 0.95);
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
    const layers = [makeLayer(t('background'), background, { x: 0, y: 0, w: CANVAS_W, h: CANVAS_H }, 'image/jpeg', true)];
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
      layers,
      original: isDataImage(data.original) ? data.original : null,   // the picture as drawn, before it was cut apart
      note: data.note || '',
      thought: data.thought || ''
    };
    await flattenItem(item);
    return item;
  }

  function renderLayerChips(item) {
    const layers = item.layers || [];
    layerBar.hidden = layers.length === 0;
    layerChips.textContent = '';
    layers.forEach((layer, index) => {
      const wrap = document.createElement('div');
      wrap.className = 'ai-layer-wrap';
      // The chip picks the layer (its texture is changed below); the eye shows or hides it.
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'ai-layer-chip' + (layer.visible ? '' : ' off') + (layer === selectedLayer ? ' selected' : '');
      chip.setAttribute('aria-pressed', String(layer === selectedLayer));
      const thumb = document.createElement('span');
      thumb.className = 'thumb';
      const img = document.createElement('img');
      img.src = layer.thumb;
      img.alt = '';
      thumb.appendChild(img);
      const label = document.createElement('span');
      label.textContent = layer.name;
      chip.append(thumb, label);
      chip.addEventListener('click', () => selectLayer(layer === selectedLayer ? null : layer));
      wrap.appendChild(chip);
      const eye = document.createElement('button');
      eye.type = 'button';
      eye.className = 'ai-layer-eye';
      eye.title = t('aiLayerVisibility');
      eye.setAttribute('aria-label', t('aiLayerVisibility'));
      eye.setAttribute('aria-pressed', String(layer.visible));
      eye.innerHTML = `<span class="material-symbols-outlined">${layer.visible ? 'visibility' : 'visibility_off'}</span>`;
      eye.addEventListener('click', () => toggleLayer(item, layer));
      wrap.appendChild(eye);
      // Every layer but the background can be taken off again (a layer added by mistake, say).
      if (index > 0 && !layer.fixed) {
        const x = document.createElement('button');
        x.type = 'button';
        x.className = 'ai-layer-x';
        x.title = t('aiLayerRemove');
        x.setAttribute('aria-label', t('aiLayerRemove'));
        x.innerHTML = '<span class="material-symbols-outlined">close</span>';
        x.addEventListener('click', () => removeLayer(item, layer));
        wrap.appendChild(x);
      }
      layerChips.appendChild(wrap);
    });
    updateMoveButtons();
    renderLayerProps();
  }

  // ---------- A texture for each layer ----------
  // Pick a layer (its chip, or the element itself while moving) and choose a texture for it: paper,
  // canvas, grain, chalk... The layer's own pixels are never changed; the texture is a setting
  // (js/textures.js) that is drawn over a copy, kept with the picture, and goes along to the studio.
  const layerProps = $('aiLayerProps');
  const textureFor = $('aiTextureFor');
  const textureHint = $('aiTextureHint');
  const textureSel = $('aiTexture');
  const textureControls = $('aiTextureControls');
  const textureAmount = $('aiTextureAmount');
  const textureAmountVal = $('aiTextureAmountVal');
  const textureScale = $('aiTextureScale');
  const textureScaleVal = $('aiTextureScaleVal');
  let selectedLayer = null;

  function renderLayerProps() {
    const item = current;
    if (selectedLayer && !(item && item.layers && item.layers.includes(selectedLayer))) selectedLayer = null;
    const layer = window.AuraTexture ? selectedLayer : null;
    layerProps.hidden = !layer;
    textureHint.hidden = !!layer || !window.AuraTexture || !(item && item.layers && item.layers.length);
    if (!layer) return;
    textureFor.textContent = layer.name;
    textureSel.value = layer.texture ? layer.texture.id : 'none';
    textureControls.hidden = !layer.texture;
    if (layer.texture) {
      textureAmount.value = layer.texture.amount;
      textureScale.value = layer.texture.scale;
      textureAmountVal.textContent = layer.texture.amount + '%';
      textureScaleVal.textContent = layer.texture.scale + '%';
    }
  }

  function selectLayer(layer) {
    selectedLayer = layer;
    if (current && current.layers) {
      layerChips.querySelectorAll('.ai-layer-chip').forEach((chip, i) => {
        const on = current.layers[i] === layer;
        chip.classList.toggle('selected', on);
        chip.setAttribute('aria-pressed', String(on));
      });
    }
    renderLayerProps();
  }

  // While a slider is dragged the picture follows (at most ten times a second); letting go keeps it.
  let texturePreview = null;
  function previewTexture() {
    if (texturePreview) return;
    texturePreview = setTimeout(async () => {
      texturePreview = null;
      const item = current;
      if (!item || !item.layers) return;
      await flattenItem(item);
      if (current === item) { image.src = item.url; redrawLive(); }
    }, 100);
  }

  textureSel.addEventListener('change', async () => {
    const layer = selectedLayer;
    textureSel.blur();
    if (!layer || !window.AuraTexture) return;
    layer.texture = window.AuraTexture.defaults(textureSel.value);       // null for "None"
    refreshLayerView(layer);
    renderLayerProps();
    await commitMove();                                                    // flatten, thumbnail, save
    redrawLive();
  });

  function onTextureSlider() {
    const layer = selectedLayer;
    if (!layer || !layer.texture) return;
    layer.texture = window.AuraTexture.clean({ ...layer.texture, amount: +textureAmount.value, scale: +textureScale.value });
    textureAmountVal.textContent = layer.texture.amount + '%';
    textureScaleVal.textContent = layer.texture.scale + '%';
    refreshLayerView(layer);
    previewTexture();
  }
  [textureAmount, textureScale].forEach((el) => {
    el.addEventListener('input', onTextureSlider);
    el.addEventListener('change', async () => {
      if (!selectedLayer) return;
      await commitMove();
      redrawLive();
    });
  });

  async function removeLayer(item, layer) {
    const index = item.layers.indexOf(layer);
    if (index < 1 || layer.fixed) return;          // never the background
    if (selectedLayer === layer) selectedLayer = null;
    item.layers.splice(index, 1);
    item.original = null;                           // what the layers make is no longer the picture as it was drawn
    if (drag && drag.layer === layer) drag = null;
    if (hoverLayer === layer) hoverLayer = null;
    if (!hasElements(item)) leaveMoveMode();
    await flattenItem(item);
    item.thumb = await makeStripThumb(item.url, item.ratio);
    if (current !== item) { saveItem(item); return; }
    image.src = item.url;
    renderLayerChips(item);
    renderHistory();
    saveItem(item);
    redrawLive();
  }

  // A flat picture becomes a layered one without being touched: the picture itself is the background
  // layer (the same image, not re-encoded) and layers can be put on top of it.
  async function ensureLayered(item) {
    if (item.layers && item.layers.length) {
      await loadLayerImages(item);
      return;
    }
    const img = await loadImage(item.url);
    const thumb = newCanvas(108, 72);
    const g = thumb.getContext('2d');
    g.imageSmoothingQuality = 'high';
    const cover = Math.max(108 / img.naturalWidth, 72 / img.naturalHeight);
    g.drawImage(img, (108 - img.naturalWidth * cover) / 2, (72 - img.naturalHeight * cover) / 2, img.naturalWidth * cover, img.naturalHeight * cover);
    item.layers = [{ name: t('background'), url: item.url, thumb: thumb.toDataURL('image/png'), visible: true, img, dx: 0, dy: 0, fixed: true, texture: null, view: null }];
  }

  // ---------- Add to this picture: one new layer ----------
  // The picture on show is NOT redrawn. The element you describe is drawn alone on a transparent
  // background and put on top as one new layer; every layer that was there (and where it was moved
  // to, and whether it was hidden) stays exactly as it is. A flat picture becomes a layered one,
  // with itself as the background. An attached picture becomes a new item the same way.
  async function addLayer(base) {
    const idea = promptEl.value.trim();
    if (!idea) {
      setStatus(t('aiErrEmpty'), 'error');
      promptEl.focus();
      return;
    }
    setStatus('', '');
    setBusy(true, false, base.ratio, true);
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const user = firebase.auth().currentUser || await authReady;
      const token = await user.getIdToken();
      const picture = await loadImage(base.url);

      let response;
      try {
        response = await fetch('/api/add-layer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({
            prompt: idea, image: base.url, quality, smart: smartOn, lang: window.AuraI18n.getLang(),
            aspect: picture.naturalWidth / picture.naturalHeight
          }),
          signal: controller.signal
        });
      } catch (e) {
        throw failure('network');
      }
      let data = null;
      try { data = await response.json(); } catch (e) { /* not JSON, e.g. a proxy error page */ }
      if (!response.ok || !data || !data.element || !data.element.image) {
        const code = (data && data.code) || (response.status === 401 ? 'auth' : 'failed');
        throw failure(code, Number(response.headers.get('Retry-After')) || (data && data.retry_after));
      }
      const element = await loadImage(data.element.image);

      // The item that gets the layer: the picture on show, or a new one made from the attached picture.
      const item = base.fromUpload
        ? { id: String(Date.now()), url: base.url, prompt: idea, style: '', ratio: base.ratio, quality, posted: false }
        : current;
      await ensureLayered(item);
      const size = canvasSize(item);
      const placed = placeElement(element, data.element.box, size.w, size.h);
      if (!placed) throw failure('failed');
      const layer = makeLayer(data.element.name || idea.slice(0, 24), placed.canvas, placed.rect, 'image/png');
      item.layers.push(layer);                         // on top; the others are untouched
      item.original = null;                            // the picture is now what the layers make
      item.note = data.note || item.note || '';
      item.thought = data.thought || item.thought || '';
      await flattenItem(item);
      item.thumb = await makeStripThumb(item.url, item.ratio);
      if (!history.includes(item)) {
        item.createdAt = Number(item.id) || Date.now();
        history = [item, ...history].slice(0, MAX_HISTORY);
      }
      saveItem(item);
      showAllowance(data.allowance);
      setBusy(false);
      show(item, false);
      if (base.fromUpload) clearReference();
      window.showToast(t('aiAddedLayer').replace('{name}', layer.name), 'success');
      await setMoveMode(true);                         // drag it into place right away
    } catch (err) {
      setBusy(false);
      showCurrentOrEmpty();
      setStatus(messageFor(err), 'error');
      if (err.code === 'rate_limited') loadAllowance();
    } finally {
      clearTimeout(abortTimer);
    }
  }

  async function toggleLayer(item, layer) {
    layer.visible = !layer.visible;
    await flattenItem(item);
    item.thumb = await makeStripThumb(item.url, item.ratio);
    if (current !== item) { saveItem(item); return; }
    image.src = item.url;
    renderLayerChips(item);
    renderHistory();
    saveItem(item);
    redrawLive();
  }

  // ---------- Moving layers ----------
  // "Move" puts a live copy of the picture over the frame: press an element (anything but the
  // background), drag it where you like and let go. The move is kept with the picture (dx / dy on
  // the layer), "Reset" puts everything back, and the studio gets the layers where you left them.
  const live = $('aiLive');
  const moveBtn = $('aiMoveBtn');
  const moveReset = $('aiMoveReset');
  const moveHint = $('aiMoveHint');
  let moveOn = false;
  let drag = null;               // { layer, x0, y0, dx0, dy0, moved } while an element is being dragged
  let hoverLayer = null;         // the element under the pointer
  let liveQueued = false;

  const isFixedLayer = (item, layer) => !!layer.fixed || item.layers.indexOf(layer) === 0;
  const hasElements = (item) => !!(item && item.layers && item.layers.length > 1);

  // What a layer holds: its alpha (to tell what is under the pointer) and the box around it.
  function layerMask(layer) {
    if (layer.mask) return layer.mask;
    const w = layer.img.naturalWidth;
    const h = layer.img.naturalHeight;
    const scratch = newCanvas(w, h);
    const g = scratch.getContext('2d', { willReadFrequently: true });
    g.drawImage(layer.img, 0, 0);
    const px = g.getImageData(0, 0, w, h).data;
    const alpha = new Uint8Array(w * h);
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0, i = 3, k = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4, k++) {
        const a = px[i];
        alpha[k] = a;
        if (a > 24) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    }
    layer.mask = { w, h, alpha, box: x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } };
    return layer.mask;
  }

  // The topmost element that has something under (or just next to, so thin parts can be caught) the point.
  function layerAt(item, x, y) {
    for (let i = item.layers.length - 1; i >= 0; i--) {
      const layer = item.layers[i];
      if (!layer.visible || !layer.img || isFixedLayer(item, layer)) continue;
      const m = layerMask(layer);
      const lx = Math.round(x - (layer.dx || 0));
      const ly = Math.round(y - (layer.dy || 0));
      for (const [ox, oy] of [[0, 0], [4, 0], [-4, 0], [0, 4], [0, -4]]) {
        const px = lx + ox;
        const py = ly + oy;
        if (px >= 0 && py >= 0 && px < m.w && py < m.h && m.alpha[py * m.w + px] > 40) return layer;
      }
    }
    return null;
  }

  // An element can go anywhere on the picture, but at least a fifth of it stays in view so it can't be lost.
  function clampOffset(layer, dx, dy, w, h) {
    const box = layerMask(layer).box;
    if (!box) return { dx: 0, dy: 0 };
    return {
      dx: Math.min(w - box.x - box.w * 0.2, Math.max(-(box.x + box.w * 0.8), dx)),
      dy: Math.min(h - box.y - box.h * 0.2, Math.max(-(box.y + box.h * 0.8), dy))
    };
  }

  function drawLive() {
    liveQueued = false;
    const item = current;
    if (!moveOn || !hasElements(item)) return;
    const g = live.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, live.width, live.height);
    paintLayers(g, item);
    const active = drag ? drag.layer : hoverLayer;
    const box = active && layerMask(active).box;
    if (box) {
      g.save();
      g.strokeStyle = '#0a84ff';
      g.lineWidth = Math.max(2, live.width / 420);
      g.setLineDash([live.width / 120, live.width / 160]);
      g.strokeRect(box.x + (active.dx || 0), box.y + (active.dy || 0), box.w, box.h);
      g.restore();
    }
  }

  function redrawLive() {
    if (moveOn && !liveQueued) {
      liveQueued = true;
      requestAnimationFrame(drawLive);
    }
  }

  function updateMoveButtons() {
    moveBtn.hidden = !hasElements(current);
    moveBtn.setAttribute('aria-pressed', String(moveOn));
    moveReset.hidden = !(hasElements(current) && current.layers.some((l) => l.dx || l.dy));
    moveHint.hidden = !moveOn;
  }

  function leaveMoveMode() {
    moveOn = false;
    drag = null;
    hoverLayer = null;
    live.hidden = true;
    frame.classList.remove('moving');
    updateMoveButtons();
  }

  async function setMoveMode(on) {
    if (!on) { leaveMoveMode(); return; }
    const item = current;
    if (!hasElements(item) || busy) return;
    await loadLayerImages(item);
    if (current !== item) return;
    ensureViews(item);
    const size = canvasSize(item);
    live.width = size.w;
    live.height = size.h;
    moveOn = true;
    hoverLayer = null;
    live.hidden = false;
    live.style.cursor = 'default';
    frame.classList.add('moving');
    updateMoveButtons();
    redrawLive();
  }

  // Keeps what was changed (a move, a texture): the picture the layers make, its strip thumbnail,
  // the saved copy.
  async function commitMove() {
    const item = current;
    if (!item || !item.layers) return;
    await flattenItem(item);
    item.thumb = await makeStripThumb(item.url, item.ratio);
    if (current !== item) { saveItem(item); return; }
    image.src = item.url;
    renderHistory();
    updateMoveButtons();
    saveItem(item);
  }

  function liveToCanvas(e) {
    const r = live.getBoundingClientRect();
    return { x: (e.clientX - r.left) * live.width / r.width, y: (e.clientY - r.top) * live.height / r.height };
  }

  live.addEventListener('pointerdown', (e) => {
    if (!moveOn || !hasElements(current) || e.button !== 0) return;
    const { x, y } = liveToCanvas(e);
    const layer = layerAt(current, x, y);
    if (!layer) return;
    selectLayer(layer);       // the element being dragged is the one whose texture can be changed
    e.preventDefault();
    try { live.setPointerCapture(e.pointerId); } catch (err) { /* a pointer that is already gone */ }
    drag = { layer, x0: x, y0: y, dx0: layer.dx || 0, dy0: layer.dy || 0, moved: false };
    live.style.cursor = 'grabbing';
    redrawLive();
  });

  live.addEventListener('pointermove', (e) => {
    if (!moveOn || !hasElements(current)) return;
    const { x, y } = liveToCanvas(e);
    if (drag) {
      const size = canvasSize(current);
      const next = clampOffset(drag.layer, drag.dx0 + (x - drag.x0), drag.dy0 + (y - drag.y0), size.w, size.h);
      drag.layer.dx = next.dx;
      drag.layer.dy = next.dy;
      drag.moved = true;
      redrawLive();
      return;
    }
    const over = layerAt(current, x, y);
    if (over !== hoverLayer) {
      hoverLayer = over;
      live.style.cursor = over ? 'grab' : 'default';
      redrawLive();
    }
  });

  async function endDrag() {
    if (!drag) return;
    const { moved } = drag;
    drag = null;
    live.style.cursor = hoverLayer ? 'grab' : 'default';
    if (moved) await commitMove();
    redrawLive();
  }
  live.addEventListener('pointerup', endDrag);
  live.addEventListener('pointercancel', endDrag);
  live.addEventListener('pointerleave', () => {
    if (!drag && hoverLayer) { hoverLayer = null; redrawLive(); }
  });

  moveBtn.addEventListener('click', () => setMoveMode(!moveOn));
  moveReset.addEventListener('click', async () => {
    const item = current;
    if (!hasElements(item)) return;
    item.layers.forEach((l) => { l.dx = 0; l.dy = 0; });
    await commitMove();
    redrawLive();
  });

  // A picture trimmed (from the middle) to the canvas shape, 3:2, unless it already is.
  async function cropToCanvasShape(url) {
    const img = await loadImage(url);
    const target = CANVAS_W / CANVAS_H;
    const aspect = img.naturalWidth / img.naturalHeight;
    if (Math.abs(aspect - target) < 0.04) return url;
    let sw = img.naturalWidth;
    let sh = img.naturalHeight;
    if (aspect > target) sw = Math.round(sh * target); else sh = Math.round(sw / target);
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    canvas.getContext('2d').drawImage(img, Math.round((img.naturalWidth - sw) / 2), Math.round((img.naturalHeight - sh) / 2), sw, sh, 0, 0, sw, sh);
    return canvas.toDataURL('image/jpeg', 0.9);
  }

  // The second half of "Split into layers" from a prompt: the picture is already on show, and its layers
  // are cut out of it while it can be looked at (the picture stays visible under the "working" cover).
  // If that fails the picture is simply kept, and the Split button on it can be pressed again.
  async function cutApartPicture(item, token) {
    setBusy(true, true, 'landscape', true);
    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      let response;
      try {
        response = await fetch('/api/generate-layers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({
            prompt: '', theme: '', quality, lang: window.AuraI18n.getLang(),
            image: await cropToCanvasShape(item.url), smart: false
          }),
          signal: controller.signal
        });
      } catch (e) {
        throw failure('network');
      }
      let data = null;
      try { data = await response.json(); } catch (e) { /* not JSON, e.g. a proxy error page */ }
      if (!response.ok || !data || !data.background || !data.elements) {
        throw failure((data && data.code) || 'failed', Number(response.headers.get('Retry-After')) || (data && data.retry_after));
      }
      const built = await buildLayeredItem(data, { prompt: item.prompt, theme: item.style, quality });
      item.layers = built.layers;
      item.original = built.original;                  // the picture as drawn: shown until a layer is changed
      await flattenItem(item);
      showAllowance(data.allowance);
      saveItem(item);
      setBusy(false);
      show(item, false);
    } catch (err) {
      setBusy(false);
      show(item, false);
      window.showToast(t('aiSplitFailed'), '');
      if (err.code === 'rate_limited') loadAllowance();
    } finally {
      clearTimeout(abortTimer);
    }
  }

  // ---------- Generate ----------
  // `opts.split`: a finished picture to cut into layers (the picture's own "Split into layers"
  // button); it needs no prompt, and keeps the picture's own style.
  async function generate(opts = {}) {
    if (busy) return;
    const splitOf = opts.split || null;
    // "Add to this picture" no longer makes a new picture: it adds one layer to this one.
    if (!splitOf && adding()) return addLayer(addBase());
    const layered = !!splitOf || layersOn;                   // (from the starting picture, if there is one)
    // From a prompt, "Split into layers" is two steps, so that the picture can be looked at as soon as it
    // is drawn (~8 s) instead of after everything (~20 s): the picture first, then its layers are cut out
    // of it while it is on show. (A picture of your own is split in one go: there is nothing to look at.)
    const progressive = layered && !splitOf && !reference;
    const layeredCall = layered && !progressive;
    const request = {
      prompt: splitOf ? '' : promptEl.value.trim(),
      theme: splitOf ? '' : styleEl.value,
      ratio,
      quality
    };
    if (!splitOf && !request.prompt && !reference) {
      setStatus(t('aiErrEmpty'), 'error');
      promptEl.focus();
      return;
    }
    // Layered pictures are always landscape, whatever the format setting says.
    const trimmed = !!splitOf && !!current && current.ratio !== 'landscape';
    setStatus('', '');
    setBusy(true, layeredCall, layered ? 'landscape' : request.ratio);

    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const user = firebase.auth().currentUser || await authReady;
      const token = await user.getIdToken();

      // Layers fill the studio's 3:2 canvas, so a starting picture of another shape is trimmed to it first.
      const layerPicture = splitOf ? await cropToCanvasShape(splitOf)
        : layeredCall && reference ? await cropToCanvasShape(reference) : undefined;

      let response;
      try {
        response = await fetch(layeredCall ? '/api/generate-layers' : '/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify(layeredCall
            ? { prompt: request.prompt, theme: request.theme, quality: request.quality, lang: window.AuraI18n.getLang(),
                image: layerPicture, smart: smartOn }
            : { ...request, image: reference || undefined, smart: smartOn, lang: window.AuraI18n.getLang(),
                compose: progressive ? 'layers' : undefined }),
          signal: controller.signal
        });
      } catch (e) {
        throw failure('network');
      }

      let data = null;
      try { data = await response.json(); } catch (e) { /* not JSON, e.g. a proxy error page */ }
      // From a picture of your own the layers come back in one go; if nothing in it could be separated
      // the answer is that picture alone (`layers: false`) rather than an error.
      const cutApart = layeredCall && data && data.layers !== false;
      const picture = layeredCall && data && data.layers === false;
      if (!response.ok || !data || !(cutApart ? data.background && data.elements : data.image)) {
        const code = (data && data.code) || (response.status === 401 ? 'auth' : 'failed');
        throw failure(code, Number(response.headers.get('Retry-After')) || (data && data.retry_after));
      }

      let item;
      if (cutApart) {
        item = await buildLayeredItem(data, request);
      } else {
        await loadImage(data.image);   // decoded before it appears, so it never pops in half-drawn
        item = {
          id: String(Date.now()),
          url: data.image,
          prompt: request.prompt,
          style: request.theme,
          ratio: picture ? 'landscape' : request.ratio,
          quality: request.quality,
          posted: false,
          note: data.note || '',          // what Aura understood (Smart), in the page's language
          thought: data.thought || ''     // the prompt it wrote for the image model
        };
      }
      item.createdAt = Number(item.id) || Date.now();
      item.thumb = await makeStripThumb(item.url, item.ratio);
      history = [item, ...history].slice(0, MAX_HISTORY);
      saveItem(item);                      // kept on this device from now on
      showAllowance(data.allowance);
      setBusy(false);
      show(item);
      if (picture) window.showToast(t('aiNoLayers'), '');         // "...nothing to cut out, so here it is as one picture"
      else if (trimmed) window.showToast(t('aiLayersFromPic'), '');    // "...the picture is trimmed to landscape"
      if (window.matchMedia('(max-width: 980px)').matches) {
        frame.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      if (progressive) await cutApartPicture(item, token);
    } catch (err) {
      setBusy(false);
      showCurrentOrEmpty();
      setStatus(messageFor(err), 'error');
      if (err.code === 'rate_limited') loadAllowance();     // the counter now reads 0
    } finally {
      clearTimeout(abortTimer);
    }
  }

  generateBtn.addEventListener('click', () => generate());
  // Cut the picture on show into layers: its main subjects on their own layers over an empty
  // background, in one click (no switches to set first).
  splitBtn.addEventListener('click', () => {
    if (current && !busy) generate({ split: current.url });
  });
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
  // The layers as they are now: a moved element is drawn at its new place into a layer of its own.
  async function layersForHandoff(item) {
    await loadLayerImages(item);
    const { w, h } = canvasSize(item);
    return item.layers.map((l) => {
      let url = l.url;
      if (l.dx || l.dy) {
        const c = newCanvas(w, h);
        c.getContext('2d').drawImage(l.img, Math.round(l.dx || 0), Math.round(l.dy || 0));
        url = c.toDataURL('image/png');
      }
      // (a texture goes along as a setting, so it can still be changed over there)
      return { name: l.name, url, visible: l.visible, opacity: 100, texture: l.texture ? { ...l.texture } : null };
    });
  }

  async function sendToStudio(button, action) {
    const item = current;
    if (!item) return;
    button.disabled = true;
    try {
      const layers = item.layers ? await layersForHandoff(item) : [{ name: t('aiResultLayer'), url: item.url, visible: true, opacity: 100 }];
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
      const postRef = await firebase.firestore().collection('posts').add({
        authorUid: user.uid,
        authorEmail: user.email || '',
        imageUrl: await postImage(item.url),
        usedAI: true,
        likeCount: 0,
        commentCount: 0,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      item.posted = true;
      item.postId = postRef.id;
      saveItem(item, false);
      if (current === item) updatePostButton();
      window.showToast(t('postedStatus'), 'success');
    } catch (err) {
      if (current === item) postBtn.disabled = false;
      window.showToast(t('statusErrorPrefix') + err.message, 'error');
    }
  });

  // Back to the empty page when no picture is left.
  function showEmptyPage() {
    layerBar.hidden = true;
    gifBtn.hidden = true;
    showCurrentOrEmpty();
    renderHistory();
  }

  // Removes a picture from the saved pictures (asking first). If it was posted to the
  // gallery, it also asks whether to take the post down.
  async function removePicture(item) {
    if (!item || busy || !confirm(t('aiDeleteConfirm'))) return;
    const alsoPost = !!item.postId && confirm(t('aiDeleteAlsoPost'));
    const wasOnShow = current === item;
    history = history.filter((h) => h !== item);
    if (wasOnShow) current = null;
    await removeSaved(item);
    if (alsoPost) {
      try {
        await firebase.firestore().collection('posts').doc(item.postId).delete();
        window.showToast(t('postDeleted'), 'success');
      } catch (err) { /* the post is already gone, or isn't yours to remove */ }
    }
    if (wasOnShow && history.length) await openItem(history[0]);
    else if (!history.length) showEmptyPage();
    else renderHistory();
  }

  // Everything saved on this device goes (pictures already in the gallery stay there).
  async function removeAllPictures() {
    if (!history.length || busy || !confirm(t('aiDeleteAllConfirm'))) return;
    history = [];
    current = null;
    const user = firebase.auth().currentUser;
    if (user) {
      try {
        const db = await openDb();
        const range = IDBKeyRange.bound(user.uid + '/', user.uid + '/\uffff');
        const tx = db.transaction(['meta', 'full'], 'readwrite');
        tx.objectStore('meta').delete(range);
        tx.objectStore('full').delete(range);
        await transactionDone(tx);
      } catch (err) {
        console.warn('Could not remove the saved pictures:', err);
      }
    }
    showEmptyPage();
  }

  deleteBtn.addEventListener('click', () => removePicture(current));
  clearAllBtn.addEventListener('click', removeAllPictures);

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
    if (['fast', 'detailed'].includes(prefs.quality)) quality = prefs.quality;
    if (typeof prefs.style === 'string' && Array.from(styleEl.options).some((o) => o.value === prefs.style)) {
      styleEl.value = prefs.style;
    }
    setSeg(formatEl, ratio);
    setSeg(qualityEl, quality);
    frame.dataset.ratio = ratio;
    if (prefs.layers) setLayersMode(true);
    addOn = !!prefs.add;
    smartOn = prefs.smart !== false;           // on unless it was switched off
    smartBtn.setAttribute('aria-pressed', String(smartOn));
    applyAddMode();             // greyed out until a picture is on show

    renderHistory();
    restoreHistory();       // your saved pictures come back as soon as the account is known
    loadAllowance();
  })();
})();
