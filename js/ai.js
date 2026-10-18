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
        return t('aiErrRate').replace('{n}', Math.max(1, Math.ceil((err.retryAfter || 60) / 60)));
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
      localStorage.setItem(PREFS_KEY, JSON.stringify({ style: styleEl.value, ratio, quality }));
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
    if (aspect) setRatio(aspect > 1.2 ? 'landscape' : aspect < 0.83 ? 'portrait' : 'square');
  }

  function clearReference() {
    reference = null;
    refThumb.removeAttribute('src');
    refChip.classList.add('hidden');
    refBox.classList.remove('has-image');
    refFile.value = '';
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

  function setBusy(on) {
    busy = on;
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
    let list = history.slice(0, MAX_HISTORY);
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

  // ---------- Generate ----------
  async function generate() {
    if (busy) return;
    const request = { prompt: promptEl.value.trim(), theme: styleEl.value, ratio, quality };
    if (!request.prompt && !reference) {
      setStatus(t('aiErrEmpty'), 'error');
      promptEl.focus();
      return;
    }
    setStatus('', '');
    setBusy(true);

    const controller = new AbortController();
    const abortTimer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const user = firebase.auth().currentUser || await authReady;
      const token = await user.getIdToken();

      let response;
      try {
        response = await fetch('/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ ...request, image: reference || undefined }),
          signal: controller.signal
        });
      } catch (e) {
        throw failure('network');
      }

      let data = null;
      try { data = await response.json(); } catch (e) { /* not JSON, e.g. a proxy error page */ }
      if (!response.ok || !data || !data.image) {
        const code = (data && data.code) || (response.status === 401 ? 'auth' : 'failed');
        throw failure(code, Number(response.headers.get('Retry-After')) || (data && data.retry_after));
      }

      await loadImage(data.image);   // decoded before it appears, so it never pops in half-drawn
      const item = {
        id: String(Date.now()),
        url: data.image,
        prompt: request.prompt,
        style: request.theme,
        ratio: request.ratio,
        quality: request.quality,
        posted: false
      };
      history = [item, ...history].slice(0, MAX_HISTORY);
      saveHistory();
      setBusy(false);
      show(item);
      if (window.matchMedia('(max-width: 980px)').matches) {
        frame.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } catch (err) {
      setBusy(false);
      showCurrentOrEmpty();
      setStatus(messageFor(err), 'error');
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

    history = loadHistory();
    if (history.length) show(history[0], false);
    else renderHistory();
  })();
})();
