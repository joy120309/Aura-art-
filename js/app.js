(() => {
  const WIDTH = 900;
  const HEIGHT = 600;
  const t = window.AuraI18n.t;

  const stage = document.getElementById('canvasStage');
  const overlayCanvas = document.getElementById('overlayCanvas');
  const overlayCtx = overlayCanvas.getContext('2d');
  const layersList = document.getElementById('layersList');
  const swatchRow = document.getElementById('swatchRow');

  stage.style.width = WIDTH + 'px';
  stage.style.height = HEIGHT + 'px';
  overlayCanvas.width = WIDTH;
  overlayCanvas.height = HEIGHT;

  let layers = [];
  let activeLayerId = null;
  let layerCounter = 0;

  let currentTool = 'brush';
  let color = '#222222';
  let brushSize = 10;
  let opacity = 100;
  let shapeFill = false;
  let zoom = 1;

  let isDrawing = false;
  let startX = 0, startY = 0, lastX = 0, lastY = 0;

  let undoStack = [];
  let redoStack = [];

  const moodPalettes = {
    calm: ['#a8dadc', '#c9e4de', '#f1faee', '#457b9d', '#e0fbfc'],
    energetic: ['#ff6b35', '#f7c548', '#d7263d', '#ff9f1c', '#fff275'],
    melancholy: ['#3d405b', '#5c6b73', '#81a4cd', '#2b2d42', '#8d99ae'],
    joyful: ['#ffd166', '#ef476f', '#06d6a0', '#118ab2', '#fcbf49'],
    mysterious: ['#22223b', '#4a4e69', '#9a8c98', '#0d1b2a', '#3a0ca3']
  };

  function getActiveLayer() {
    return layers.find(l => l.id === activeLayerId) || null;
  }

  // Only a layer the user just added slides into the list; restoring a saved
  // drawing shouldn't animate every row.
  let animateNewLayer = false;
  let enterLayerId = null;

  function createLayer(name, fillWhite) {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const ctx = canvas.getContext('2d');
    if (fillWhite) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
    layerCounter++;
    const id = 'layer-' + layerCounter;
    const layer = { id, name: name || `${t('layer')} ${layerCounter}`, canvas, ctx, visible: true, opacity: 100 };
    layers.push(layer);
    stage.insertBefore(canvas, overlayCanvas);
    activeLayerId = id;
    if (animateNewLayer) enterLayerId = id;
    renderLayersList();
    return layer;
  }

  function deleteLayer(id) {
    const idx = layers.findIndex(l => l.id === id);
    if (idx === -1) return;
    layers[idx].canvas.remove();
    layers.splice(idx, 1);
    if (layers.length === 0) {
      createLayer(t('background'), true);
    } else if (activeLayerId === id) {
      activeLayerId = layers[layers.length - 1].id;
    }
    renderLayersList();
  }

  function applyLayerStyles() {
    layers.forEach(l => {
      l.canvas.style.display = l.visible ? 'block' : 'none';
      l.canvas.style.opacity = String(l.opacity / 100);
    });
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function renderLayersList() {
    applyLayerStyles();
    layersList.innerHTML = '';
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      const li = document.createElement('li');
      li.className = 'layer-item' + (layer.id === activeLayerId ? ' active' : '') + (layer.id === enterLayerId ? ' enter' : '');
      li.dataset.id = layer.id;
      li.innerHTML = `
        <input type="checkbox" class="vis-toggle" ${layer.visible ? 'checked' : ''} title="${t('layerVisTitle')}">
        <canvas class="layer-thumb" width="88" height="60"></canvas>
        <span class="layer-name" title="${t('layerNameTitle')}">${escapeHtml(layer.name)}</span>
        <button class="del-layer" title="${t('deleteLayerTitle')}">✕</button>
        <input type="range" class="layer-opacity" min="0" max="100" value="${layer.opacity}">
      `;
      layersList.appendChild(li);
    }
    enterLayerId = null;
    refreshThumbs();
    syncRangeFills(layersList);
  }

  function refreshThumbs() {
    layersList.querySelectorAll('.layer-item').forEach(li => {
      const layer = layers.find(l => l.id === li.dataset.id);
      const thumb = li.querySelector('.layer-thumb');
      if (!layer || !thumb) return;
      const tctx = thumb.getContext('2d');
      tctx.clearRect(0, 0, thumb.width, thumb.height);
      tctx.drawImage(layer.canvas, 0, 0, thumb.width, thumb.height);
    });
  }

  // Sliders show their filled portion via a --fill custom property (WebKit has
  // no native progress track), so keep it in sync with the value.
  function syncRange(el) {
    const min = Number(el.min) || 0;
    const max = Number(el.max) || 100;
    el.style.setProperty('--fill', ((Number(el.value) - min) / (max - min)) * 100 + '%');
  }
  function syncRangeFills(root) {
    root.querySelectorAll('input[type="range"]').forEach(syncRange);
  }
  document.addEventListener('input', (e) => {
    if (e.target instanceof HTMLInputElement && e.target.type === 'range') syncRange(e.target);
  });

  layersList.addEventListener('click', (e) => {
    const li = e.target.closest('.layer-item');
    if (!li) return;
    const id = li.dataset.id;
    if (e.target.classList.contains('del-layer')) {
      deleteLayer(id);
      scheduleAutoSave();
      return;
    }
    if (e.target.classList.contains('vis-toggle')) {
      const layer = layers.find(l => l.id === id);
      layer.visible = e.target.checked;
      applyLayerStyles();
      scheduleAutoSave();
      return;
    }
    if (!e.target.classList.contains('layer-opacity')) {
      activeLayerId = id;
      renderLayersList();
    }
  });

  layersList.addEventListener('input', (e) => {
    if (e.target.classList.contains('layer-opacity')) {
      const li = e.target.closest('.layer-item');
      const layer = layers.find(l => l.id === li.dataset.id);
      layer.opacity = +e.target.value;
      applyLayerStyles();
      scheduleAutoSave();
    }
  });

  layersList.addEventListener('dblclick', (e) => {
    if (!e.target.classList.contains('layer-name')) return;
    const li = e.target.closest('.layer-item');
    const layer = layers.find(l => l.id === li.dataset.id);
    const name = prompt(t('renameLayerPrompt'), layer.name);
    if (name) {
      layer.name = name;
      renderLayersList();
      scheduleAutoSave();
    }
  });

  document.getElementById('addLayerBtn').addEventListener('click', () => {
    animateNewLayer = true;
    createLayer();
    animateNewLayer = false;
    scheduleAutoSave();
  });

  // ---- Add pictures as layers (button, drag-and-drop) ----
  const addImageFile = document.getElementById('addImageFile');

  // True while the canvas is just the untouched white sheet.
  function isBlankBase() {
    if (layers.length !== 1) return false;
    const { data } = layers[0].ctx.getImageData(0, 0, WIDTH, HEIGHT);
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250 || data[i + 3] < 250) return false;
    }
    return true;
  }

  async function addImageLayers(fileList) {
    const files = Array.from(fileList).filter((f) => /^image\//.test(f.type)).slice(0, 8);
    let added = 0;
    for (const file of files) {
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImg(url);
        // The first picture on a blank canvas fills it; later ones land smaller, so
        // the layers underneath stay visible and the picture can be moved and resized.
        const room = isBlankBase() ? 1 : 0.7;
        const layer = createLayer((file.name || '').replace(/\.[^.]+$/, '').slice(0, 40) || undefined);
        const fit = Math.min((WIDTH * room) / img.naturalWidth, (HEIGHT * room) / img.naturalHeight);
        const w = img.naturalWidth * fit;
        const h = img.naturalHeight * fit;
        layer.ctx.imageSmoothingQuality = 'high';
        layer.ctx.drawImage(img, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
        added++;
      } catch (err) { /* not a picture the browser can read: skipped */ } finally {
        URL.revokeObjectURL(url);
      }
    }
    if (!added) return;
    renderLayersList();
    scheduleAutoSave();
    selectTool('move');
    openFlyout('brush');
    window.showToast(t('imageAdded'), 'success');
  }

  document.getElementById('addImageBtn').addEventListener('click', () => addImageFile.click());
  addImageFile.addEventListener('change', () => {
    addImageLayers(addImageFile.files);
    addImageFile.value = '';
  });
  const dragHasFiles = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  document.addEventListener('dragover', (e) => { if (dragHasFiles(e)) e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    addImageLayers(e.dataTransfer.files);
  });

  // ---- Undo / Redo ----
  function snapshotOf(layer) {
    return { layerId: layer.id, imageData: layer.ctx.getImageData(0, 0, WIDTH, HEIGHT) };
  }

  function saveUndoSnapshot(layer) {
    undoStack.push(snapshotOf(layer));
    if (undoStack.length > 25) undoStack.shift();
    redoStack = [];
  }

  function undo() {
    // Skip past snapshots for layers that were since deleted, instead of
    // silently consuming an undo press and doing nothing.
    while (undoStack.length) {
      const snap = undoStack.pop();
      const layer = layers.find(l => l.id === snap.layerId);
      if (layer) {
        redoStack.push(snapshotOf(layer));
        layer.ctx.putImageData(snap.imageData, 0, 0);
        refreshThumbs();
        return;
      }
    }
  }

  function redo() {
    while (redoStack.length) {
      const snap = redoStack.pop();
      const layer = layers.find(l => l.id === snap.layerId);
      if (layer) {
        undoStack.push(snapshotOf(layer));
        layer.ctx.putImageData(snap.imageData, 0, 0);
        refreshThumbs();
        return;
      }
    }
  }

  document.getElementById('undoBtn').addEventListener('click', undo);
  document.getElementById('redoBtn').addEventListener('click', redo);

  document.getElementById('clearBtn').addEventListener('click', () => {
    const layer = getActiveLayer();
    if (!layer) return;
    if (!confirm(t('confirmClearLayer'))) return;
    saveUndoSnapshot(layer);
    layer.ctx.clearRect(0, 0, WIDTH, HEIGHT);
    if (layers[0] && layers[0].id === layer.id) {
      layer.ctx.fillStyle = '#ffffff';
      layer.ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
    scheduleAutoSave();
  });

  document.getElementById('clearAllBtn').addEventListener('click', () => {
    if (!confirm(t('confirmClearAll'))) return;
    layers.forEach((layer, idx) => {
      saveUndoSnapshot(layer);
      layer.ctx.clearRect(0, 0, WIDTH, HEIGHT);
      if (idx === 0) {
        layer.ctx.fillStyle = '#ffffff';
        layer.ctx.fillRect(0, 0, WIDTH, HEIGHT);
      }
    });
    scheduleAutoSave();
  });

  function getFlattenedCanvas() {
    const temp = document.createElement('canvas');
    temp.width = WIDTH;
    temp.height = HEIGHT;
    const tctx = temp.getContext('2d');
    tctx.fillStyle = '#ffffff';
    tctx.fillRect(0, 0, WIDTH, HEIGHT);
    layers.forEach(l => {
      if (!l.visible) return;
      tctx.globalAlpha = l.opacity / 100;
      tctx.drawImage(l.canvas, 0, 0);
    });
    tctx.globalAlpha = 1;
    return temp;
  }

  function getFlattenedDataURL() {
    return getFlattenedCanvas().toDataURL('image/png');
  }

  // Firestore documents are capped at 1 MiB and base64 inflates the data by a
  // third, so squeeze the drawing (quality first, then size) until it fits with
  // room to spare for the rest of the post.
  function getPostImageDataURL() {
    const flat = getFlattenedCanvas();
    const limit = 700 * 1024;
    for (const scale of [1, 0.8, 0.6, 0.45]) {
      const out = document.createElement('canvas');
      out.width = Math.round(WIDTH * scale);
      out.height = Math.round(HEIGHT * scale);
      out.getContext('2d').drawImage(flat, 0, 0, out.width, out.height);
      for (const quality of [0.9, 0.8, 0.7, 0.55]) {
        const url = out.toDataURL('image/jpeg', quality);
        if (url.length <= limit) return url;
      }
    }
    throw new Error('This drawing is too large to post.');
  }

  document.getElementById('exportBtn').addEventListener('click', () => {
    const link = document.createElement('a');
    link.download = 'project-aura-drawing.png';
    link.href = getFlattenedDataURL();
    link.click();
  });

  // ---- Save / load your work (private, per-account persistence) ----
  const saveBtn = document.getElementById('saveBtn');
  const saveIcon = document.getElementById('saveIcon');
  const saveStatusLabel = document.getElementById('saveStatusLabel');
  let autoSaveTimer = null;
  let isSaving = false;

  let saveStatusTimer = null;
  function setSaveStatus(text, kind) {
    clearTimeout(saveStatusTimer);
    saveStatusLabel.textContent = text;
    saveStatusLabel.className = 'save-status' + (kind ? ' ' + kind : '');
    // "Saved" is a brief confirmation, not a permanent label.
    if (kind === 'success') saveStatusTimer = setTimeout(() => setSaveStatus('', ''), 2200);
  }

  function withTimeout(promise, ms, message) {
    let timer;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
  }

  let pendingSaveRequested = false;

  async function saveProject(showToastFeedback) {
    const user = firebase.auth().currentUser;
    if (!user) return;
    if (isSaving) {
      pendingSaveRequested = true;
      return;
    }
    isSaving = true;
    // Background auto-saves stay silent (no spinner / "Saving…" chip) so the
    // toolbar doesn't look busy on every stroke; only a manual Save shows progress.
    if (showToastFeedback) {
      saveIcon.classList.add('spinning');
      setSaveStatus(t('savingStatus'), '');
    }

    try {
      await withTimeout((async () => {
        const storage = firebase.storage();
        const folderRef = storage.ref(`drawings/${user.uid}`);
        const existing = await folderRef.listAll();
        await Promise.all(existing.items.map(item => item.delete()));

        const layerMeta = [];
        for (let i = 0; i < layers.length; i++) {
          const layer = layers[i];
          const blob = await new Promise(resolve => layer.canvas.toBlob(resolve, 'image/png'));
          const fileRef = storage.ref(`drawings/${user.uid}/layer_${i}.png`);
          await fileRef.put(blob, { contentType: 'image/png' });
          const imageUrl = await fileRef.getDownloadURL();
          layerMeta.push({ name: layer.name, visible: layer.visible, opacity: layer.opacity, imageUrl });
        }

        await firebase.firestore().collection('savedDrawings').doc(user.uid).set({
          layers: layerMeta,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
      })(), 20000, 'Save timed out — please try again.');

      setSaveStatus(t('savedStatus'), 'success');
      if (showToastFeedback) window.showToast(t('savedStatus'), 'success');
    } catch (err) {
      setSaveStatus('', '');
      if (showToastFeedback) window.showToast(t('statusErrorPrefix') + err.message, 'error');
    } finally {
      isSaving = false;
      saveIcon.classList.remove('spinning');
      // If edits came in while this save was in flight, run another one now
      // instead of silently dropping the latest changes.
      if (pendingSaveRequested) {
        pendingSaveRequested = false;
        saveProject(false);
      }
    }
  }

  function scheduleAutoSave() {
    refreshThumbs();
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(() => saveProject(false), 2500);
  }

  async function loadProject() {
    const user = firebase.auth().currentUser;
    if (!user) return false;
    try {
      const doc = await withTimeout(
        firebase.firestore().collection('savedDrawings').doc(user.uid).get(),
        10000,
        'Load timed out'
      );
      if (!doc.exists) return false;
      const data = doc.data();
      if (!data.layers || !data.layers.length) return false;

      // We have a real saved project — clear the placeholder blank canvas
      // (already showing so the page never looks empty) before restoring it.
      layers.forEach(l => l.canvas.remove());
      layers = [];

      for (const layerData of data.layers) {
        const layer = createLayer(layerData.name);
        layer.visible = layerData.visible !== false;
        layer.opacity = typeof layerData.opacity === 'number' ? layerData.opacity : 100;
        await new Promise((resolve) => {
          const img = new Image();
          img.crossOrigin = 'anonymous';
          img.onload = () => {
            layer.ctx.drawImage(img, 0, 0, WIDTH, HEIGHT);
            resolve();
          };
          img.onerror = () => resolve();
          img.src = layerData.imageUrl;
        });
      }
      renderLayersList();
      return true;
    } catch (err) {
      console.error('Failed to load saved drawing:', err);
      return false;
    }
  }

  saveBtn.addEventListener('click', () => saveProject(true));

  // ---- Post to community gallery ----
  const postToGalleryBtn = document.getElementById('postToGalleryBtn');
  postToGalleryBtn.addEventListener('click', async () => {
    const user = firebase.auth().currentUser;
    if (!user) return;
    postToGalleryBtn.disabled = true;
    window.showToast(t('postingStatus'), '');

    try {
      // The picture is stored inside the post itself (no Cloud Storage needed).
      const imageUrl = getPostImageDataURL();

      await firebase.firestore().collection('posts').add({
        authorUid: user.uid,
        authorEmail: user.email || '',
        imageUrl,
        usedAI: false,
        likeCount: 0,
        commentCount: 0,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });

      window.showToast(t('postedStatus'), 'success');
    } catch (err) {
      window.showToast(t('statusErrorPrefix') + err.message, 'error');
    } finally {
      postToGalleryBtn.disabled = false;
    }
  });

  // ---- Submit to AI critic ("출품하기") ----
  const submitBtn = document.getElementById('submitBtn');
  const critiqueModal = document.getElementById('critiqueModal');
  const critiqueCloseBtn = document.getElementById('critiqueCloseBtn');
  const critiqueLoading = document.getElementById('critiqueLoading');
  const critiqueContent = document.getElementById('critiqueContent');
  const critiqueError = document.getElementById('critiqueError');

  function closeCritiqueModal() {
    critiqueModal.classList.add('hidden');
  }
  critiqueCloseBtn.addEventListener('click', closeCritiqueModal);
  critiqueModal.addEventListener('click', (e) => {
    if (e.target === critiqueModal) closeCritiqueModal();
  });

  // Fills a list and hides its whole column when the critic had nothing to
  // put there. Returns whether anything was shown.
  function renderCritiqueList(el, items) {
    el.innerHTML = '';
    const list = Array.isArray(items) ? items.filter(Boolean) : [];
    list.forEach(text => {
      const li = document.createElement('li');
      li.textContent = text;
      el.appendChild(li);
    });
    el.parentElement.classList.toggle('hidden', list.length === 0);
    return list.length > 0;
  }

  function renderCritique(c) {
    const rating = Math.max(1, Math.min(10, Math.round(Number(c.rating)) || 5));
    const filledStars = Math.round(rating / 2);
    document.getElementById('critiqueByline').textContent = c.critic || '';
    document.getElementById('critiqueTitle').textContent = c.title || t('critiqueUntitled');
    document.getElementById('critiqueRating').innerHTML =
      Array.from({ length: 5 }, (_, k) => `<i style="--k:${k}">${k < filledStars ? '★' : '☆'}</i>`).join('') +
      `<span>${rating}/10</span>`;
    document.getElementById('critiqueBody').textContent = c.critique || '';
    const hasStrengths = renderCritiqueList(document.getElementById('critiqueStrengths'), c.strengths);
    const hasGrowth = renderCritiqueList(document.getElementById('critiqueGrowth'), c.growth_points);
    const columns = document.querySelector('.critique-columns');
    columns.classList.toggle('hidden', !hasStrengths && !hasGrowth);
    columns.classList.toggle('single', hasStrengths !== hasGrowth);
    // Restart the entrance animation so each critic's review arrives afresh.
    critiqueContent.classList.remove('swap');
    void critiqueContent.offsetWidth;
    critiqueContent.classList.add('swap');
  }

  function renderCritiqueTabs(critiques) {
    const tabsEl = document.getElementById('critiqueTabs');
    tabsEl.innerHTML = '';
    if (critiques.length < 2) return;
    critiques.forEach((c, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'critique-tab' + (idx === 0 ? ' active' : '');
      // Tab shows just the critic's name; the full "name · role" is the byline.
      btn.textContent = (c.critic || '').split(/[·・•]/)[0].trim() || `#${idx + 1}`;
      btn.title = c.critic || '';
      btn.addEventListener('click', () => {
        tabsEl.querySelectorAll('.critique-tab').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        renderCritique(c);
      });
      tabsEl.appendChild(btn);
    });
  }

  submitBtn.addEventListener('click', async () => {
    submitBtn.disabled = true;
    critiqueModal.classList.remove('hidden');
    critiqueLoading.classList.remove('hidden');
    critiqueContent.classList.add('hidden');
    critiqueError.classList.add('hidden');

    try {
      const response = await fetch('/api/critique', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: getFlattenedDataURL(), lang: window.AuraI18n.getLang() })
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error || `Request failed (${response.status})`);
      }

      const critiques = Array.isArray(result.critiques) && result.critiques.length
        ? result.critiques
        : [result];
      renderCritiqueTabs(critiques);
      renderCritique(critiques[0]);

      critiqueLoading.classList.add('hidden');
      critiqueContent.classList.remove('hidden');
    } catch (err) {
      critiqueLoading.classList.add('hidden');
      critiqueError.textContent = t('statusErrorPrefix') + err.message;
      critiqueError.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
    }
  });

  // ---- Tools & flyout panels (icon rail, sketch.io-style) ----
  const toolsPanel = document.querySelector('.tools-panel');
  const toolButtons = document.querySelectorAll('.tool-btn');
  const railButtons = document.querySelectorAll('.rail-btn[data-panel]');
  const flyouts = document.querySelectorAll('.flyout');

  // Each tool shows only the options it actually uses, under its own name.
  const TOOL_OPTIONS = {
    brush: ['color', 'size', 'opacity'],
    eraser: ['size', 'opacity'],
    line: ['color', 'size', 'opacity'],
    rect: ['color', 'size', 'opacity', 'shapefill'],
    ellipse: ['color', 'size', 'opacity', 'shapefill'],
    fill: ['color', 'opacity'],
    eyedropper: ['color'],
    text: ['text', 'color', 'size', 'opacity'],
    move: ['scale']
  };
  const toolPanelTitle = document.getElementById('toolPanelTitle');
  const optEls = document.querySelectorAll('.opts .opt');

  function updateToolPanel(tool) {
    toolPanelTitle.textContent = t(tool);
    const shown = TOOL_OPTIONS[tool] || [];
    optEls.forEach(el => el.classList.toggle('hidden', !shown.includes(el.dataset.opt)));
  }
  document.addEventListener('aura-lang-changed', () => updateToolPanel(currentTool));

  function openFlyout(name) {
    flyouts.forEach(f => f.classList.toggle('open', f.dataset.flyout === name));
    railButtons.forEach(b => b.classList.toggle('active', b.dataset.panel === name));
  }
  function closeFlyouts() {
    flyouts.forEach(f => f.classList.remove('open'));
    railButtons.forEach(b => b.classList.remove('active'));
  }
  function isFlyoutOpen(name) {
    return document.querySelector(`.flyout[data-flyout="${name}"]`).classList.contains('open');
  }

  const textToolInput = document.getElementById('textToolInput');

  // The Text tool stamps whatever is typed in its field onto the canvas, so
  // picking the tool puts the cursor there (after the flyout is visible, or
  // the focus silently fails).
  function focusTextInput() {
    textToolInput.focus();
    requestAnimationFrame(() => textToolInput.focus());
  }

  function selectTool(tool) {
    currentTool = tool;
    stage.dataset.tool = tool;
    toolButtons.forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
    updateToolPanel(tool);
  }

  toolButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const tool = btn.dataset.tool;
      const alreadyOpen = currentTool === tool && isFlyoutOpen('brush');
      selectTool(tool);
      if (alreadyOpen) {
        closeFlyouts();
      } else {
        openFlyout('brush');
        if (tool === 'text') focusTextInput();
      }
    });
  });

  // Enter means "done typing": close the panel so the next click lands on the canvas.
  textToolInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      textToolInput.blur();
      closeFlyouts();
    }
  });

  railButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.panel;
      isFlyoutOpen(name) ? closeFlyouts() : openFlyout(name);
    });
  });

  document.addEventListener('click', (e) => {
    if (!toolsPanel.contains(e.target)) closeFlyouts();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeFlyouts();
  });

  // Single place that changes the active color, so the swatch's hex label
  // (and its readable text color) never drifts from the real value.
  const colorPicker = document.getElementById('colorPicker');
  const colorHex = document.getElementById('colorHex');
  function setColor(hex) {
    color = hex;
    colorPicker.value = hex;
    colorHex.textContent = hex;
    const [r, g, b] = hexToRgbArr(hex);
    colorHex.style.color = (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#111' : '#fff';
  }
  colorPicker.addEventListener('input', (e) => setColor(e.target.value));
  document.getElementById('sizeSlider').addEventListener('input', (e) => {
    brushSize = +e.target.value;
    document.getElementById('sizeVal').textContent = brushSize + 'px';
  });
  document.getElementById('opacitySlider').addEventListener('input', (e) => {
    opacity = +e.target.value;
    document.getElementById('opacityVal').textContent = opacity + '%';
  });
  document.getElementById('shapeFillToggle').addEventListener('change', (e) => {
    shapeFill = e.target.checked;
  });

  // ---- Mood colors (a quick brush-color helper, independent of AI theme) ----
  const moodButtonEls = document.querySelectorAll('#moodButtons button');
  document.getElementById('moodButtons').addEventListener('click', (e) => {
    const mood = e.target.dataset.mood;
    if (!mood) return;
    moodButtonEls.forEach(b => b.classList.toggle('active', b === e.target));
    const palette = moodPalettes[mood];
    swatchRow.innerHTML = '';
    palette.forEach(hex => {
      const sw = document.createElement('div');
      sw.className = 'swatch';
      sw.style.background = hex;
      sw.title = hex;
      sw.addEventListener('click', () => setColor(hex));
      swatchRow.appendChild(sw);
    });
  });

  // ---- Zoom ----
  const sizer = document.getElementById('canvasSizer');
  const canvasScroll = document.querySelector('.canvas-scroll');
  let userZoomed = false;

  function setZoom(z, manual = true) {
    zoom = Math.min(3, Math.max(0.25, z));
    if (manual) userZoomed = true;
    stage.style.transform = `scale(${zoom})`;
    // The wrapper takes the scaled size so the canvas stays centered (and
    // scrolls correctly) at every zoom level.
    sizer.style.width = Math.round(WIDTH * zoom) + 'px';
    sizer.style.height = Math.round(HEIGHT * zoom) + 'px';
    document.getElementById('zoomVal').textContent = Math.round(zoom * 100) + '%';
  }

  // Largest zoom (capped at 100%) at which the whole canvas fits the window.
  function fitZoom() {
    const cs = getComputedStyle(canvasScroll);
    // offset* (not client*) so a scrollbar that only exists because the canvas
    // currently overflows doesn't shrink the fit.
    const availW = canvasScroll.offsetWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const availH = canvasScroll.offsetHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (!(availW > 0 && availH > 0)) {
      setZoom(1, false);
      return;
    }
    setZoom(Math.floor(Math.min(1, availW / WIDTH, availH / HEIGHT) * 100) / 100, false);
  }

  document.getElementById('zoomIn').addEventListener('click', () => setZoom(zoom + 0.1));
  document.getElementById('zoomOut').addEventListener('click', () => setZoom(zoom - 0.1));
  document.getElementById('zoomReset').addEventListener('click', () => {
    userZoomed = false;
    fitZoom();
  });
  window.addEventListener('resize', () => {
    if (!userZoomed) fitZoom();
  });

  // ---- Drawing helpers ----
  function getPos(e) {
    const rect = overlayCanvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (WIDTH / rect.width),
      y: (e.clientY - rect.top) * (HEIGHT / rect.height)
    };
  }

  function strokeSetup(ctx, isEraser) {
    // On the bottom (background) layer, erasing should reveal white paper —
    // punching a transparent hole there would show the checkerboard. This
    // matches what Clear does for that layer.
    const paintsWhite = isEraser && layers[0] && layers[0].ctx === ctx;
    const cuts = isEraser && !paintsWhite;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = brushSize;
    ctx.globalAlpha = opacity / 100;
    ctx.globalCompositeOperation = cuts ? 'destination-out' : 'source-over';
    ctx.strokeStyle = cuts ? 'rgba(0,0,0,1)' : (paintsWhite ? '#ffffff' : color);
    ctx.fillStyle = paintsWhite ? '#ffffff' : color;
  }

  function resetCtx(ctx) {
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  function drawDot(ctx, x, y, isEraser) {
    strokeSetup(ctx, isEraser);
    ctx.beginPath();
    ctx.arc(x, y, brushSize / 2, 0, Math.PI * 2);
    ctx.fill();
    resetCtx(ctx);
  }

  function drawLineSeg(ctx, x1, y1, x2, y2, isEraser) {
    strokeSetup(ctx, isEraser);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    resetCtx(ctx);
  }

  function drawShape(ctx, tool, x1, y1, x2, y2) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = brushSize;
    ctx.globalAlpha = opacity / 100;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;

    if (tool === 'line') {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else if (tool === 'rect') {
      const x = Math.min(x1, x2);
      const y = Math.min(y1, y2);
      const w = Math.abs(x2 - x1);
      const h = Math.abs(y2 - y1);
      if (shapeFill) ctx.fillRect(x, y, w, h);
      else ctx.strokeRect(x, y, w, h);
    } else if (tool === 'ellipse') {
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      const rx = Math.abs(x2 - x1) / 2;
      const ry = Math.abs(y2 - y1) / 2;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      if (shapeFill) ctx.fill();
      else ctx.stroke();
    }
    resetCtx(ctx);
  }

  function clearOverlay() {
    overlayCtx.clearRect(0, 0, WIDTH, HEIGHT);
  }

  function hexToRgbArr(hex) {
    const h = hex.replace('#', '');
    const r = parseInt(h.substring(0, 2), 16);
    const g = parseInt(h.substring(2, 4), 16);
    const b = parseInt(h.substring(4, 6), 16);
    return [r, g, b];
  }

  function colorsMatch(a, b, tolerance) {
    return Math.abs(a[0] - b[0]) <= tolerance &&
           Math.abs(a[1] - b[1]) <= tolerance &&
           Math.abs(a[2] - b[2]) <= tolerance &&
           Math.abs(a[3] - b[3]) <= tolerance;
  }

  function floodFill(ctx, x, y) {
    if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return;
    const [r, g, b] = hexToRgbArr(color);
    const a = Math.round((opacity / 100) * 255);
    const fillColor = [r, g, b, a];

    const imgData = ctx.getImageData(0, 0, WIDTH, HEIGHT);
    const data = imgData.data;
    const startIdx = (y * WIDTH + x) * 4;
    const target = [data[startIdx], data[startIdx + 1], data[startIdx + 2], data[startIdx + 3]];
    if (colorsMatch(target, fillColor, 0)) return;

    const stack = [[x, y]];
    const tolerance = 32;
    while (stack.length) {
      const [cx, cy] = stack.pop();
      if (cx < 0 || cy < 0 || cx >= WIDTH || cy >= HEIGHT) continue;
      const i = (cy * WIDTH + cx) * 4;
      const pixel = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (!colorsMatch(pixel, target, tolerance)) continue;
      data[i] = fillColor[0];
      data[i + 1] = fillColor[1];
      data[i + 2] = fillColor[2];
      data[i + 3] = fillColor[3];
      stack.push([cx + 1, cy], [cx - 1, cy], [cx, cy + 1], [cx, cy - 1]);
    }
    ctx.putImageData(imgData, 0, 0);
  }

  function pickColor(ctx, x, y) {
    if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return;
    const pixel = ctx.getImageData(x, y, 1, 1).data;
    const hex = '#' + [pixel[0], pixel[1], pixel[2]].map(v => v.toString(16).padStart(2, '0')).join('');
    setColor(hex);
  }

  // ---- Move tool: drag the active layer's picture around, or scale it ----
  let moveState = null;    // { snapshot, startX, startY } while dragging
  let scaleState = null;   // { layer, snapshot, cx, cy } while the Scale slider is held

  function snapshotCanvas(layer) {
    const copy = document.createElement('canvas');
    copy.width = WIDTH;
    copy.height = HEIGHT;
    copy.getContext('2d').drawImage(layer.canvas, 0, 0);
    return copy;
  }

  // Redraws a layer from `draw`; the base layer stays a solid white sheet.
  function repaintLayer(layer, draw) {
    layer.ctx.clearRect(0, 0, WIDTH, HEIGHT);
    if (layers[0] && layers[0].id === layer.id) {
      layer.ctx.fillStyle = '#ffffff';
      layer.ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
    draw(layer.ctx);
  }

  // The middle of what a layer actually shows (its transparent margins don't count).
  function contentCenter(layer) {
    const { data } = layer.ctx.getImageData(0, 0, WIDTH, HEIGHT);
    let minX = WIDTH, minY = HEIGHT, maxX = -1, maxY = -1;
    for (let y = 0, i = 3; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++, i += 4) {
        if (data[i] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    return maxX < 0 ? { x: WIDTH / 2, y: HEIGHT / 2 } : { x: (minX + maxX + 1) / 2, y: (minY + maxY + 1) / 2 };
  }

  const scaleSlider = document.getElementById('scaleSlider');
  const scaleVal = document.getElementById('scaleVal');
  scaleSlider.addEventListener('input', () => {
    const layer = getActiveLayer();
    if (!layer) return;
    const pct = +scaleSlider.value;
    scaleVal.textContent = pct + '%';
    if (!scaleState || scaleState.layer !== layer) {
      saveUndoSnapshot(layer);
      const center = contentCenter(layer);
      scaleState = { layer, snapshot: snapshotCanvas(layer), cx: center.x, cy: center.y };
    }
    const s = pct / 100;
    repaintLayer(layer, (ctx) => {
      ctx.save();
      ctx.translate(scaleState.cx, scaleState.cy);
      ctx.scale(s, s);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(scaleState.snapshot, -scaleState.cx, -scaleState.cy);
      ctx.restore();
    });
  });
  // Letting go keeps the new size; the slider returns to 100% for the next change.
  scaleSlider.addEventListener('change', () => {
    scaleState = null;
    scaleSlider.value = 100;
    scaleVal.textContent = '100%';
    syncRange(scaleSlider);
    scheduleAutoSave();
  });

  // ---- Pointer events ----
  overlayCanvas.addEventListener('pointerdown', (e) => {
    const layer = getActiveLayer();
    if (!layer) return;
    overlayCanvas.setPointerCapture(e.pointerId);
    const pos = getPos(e);
    startX = pos.x; startY = pos.y; lastX = pos.x; lastY = pos.y;

    if (currentTool === 'eyedropper') {
      pickColor(layer.ctx, Math.floor(pos.x), Math.floor(pos.y));
      return;
    }

    if (currentTool === 'move') {
      saveUndoSnapshot(layer);
      moveState = { snapshot: snapshotCanvas(layer), startX: pos.x, startY: pos.y };
      isDrawing = true;
      overlayCanvas.classList.add('dragging');
      return;
    }

    saveUndoSnapshot(layer);
    isDrawing = true;

    if (currentTool === 'brush') {
      drawDot(layer.ctx, pos.x, pos.y, false);
    } else if (currentTool === 'eraser') {
      drawDot(layer.ctx, pos.x, pos.y, true);
    } else if (currentTool === 'fill') {
      floodFill(layer.ctx, Math.floor(pos.x), Math.floor(pos.y));
      isDrawing = false;
      scheduleAutoSave();
    } else if (currentTool === 'text') {
      const txt = document.getElementById('textToolInput').value.trim();
      if (txt) {
        layer.ctx.globalAlpha = opacity / 100;
        layer.ctx.fillStyle = color;
        layer.ctx.font = `${Math.max(12, brushSize * 2)}px sans-serif`;
        layer.ctx.textBaseline = 'top';
        layer.ctx.fillText(txt, pos.x, pos.y);
        layer.ctx.globalAlpha = 1;
        scheduleAutoSave();
      }
      isDrawing = false;
    }
  });

  overlayCanvas.addEventListener('pointermove', (e) => {
    if (!isDrawing) return;
    const layer = getActiveLayer();
    if (!layer) return;
    const pos = getPos(e);

    if (currentTool === 'brush' || currentTool === 'eraser') {
      drawLineSeg(layer.ctx, lastX, lastY, pos.x, pos.y, currentTool === 'eraser');
      lastX = pos.x; lastY = pos.y;
    } else if (currentTool === 'line' || currentTool === 'rect' || currentTool === 'ellipse') {
      clearOverlay();
      drawShape(overlayCtx, currentTool, startX, startY, pos.x, pos.y);
    } else if (currentTool === 'move' && moveState) {
      repaintLayer(layer, (ctx) => ctx.drawImage(moveState.snapshot, pos.x - moveState.startX, pos.y - moveState.startY));
    }
  });

  window.addEventListener('pointerup', (e) => {
    if (!isDrawing) return;
    isDrawing = false;
    moveState = null;
    overlayCanvas.classList.remove('dragging');
    const layer = getActiveLayer();
    if (!layer) return;
    const pos = getPos(e);

    if (currentTool === 'line' || currentTool === 'rect' || currentTool === 'ellipse') {
      clearOverlay();
      drawShape(layer.ctx, currentTool, startX, startY, pos.x, pos.y);
    }
    scheduleAutoSave();
  });

  // ---- Keyboard shortcuts ----
  const toolKeys = { b: 'brush', e: 'eraser', l: 'line', r: 'rect', o: 'ellipse', g: 'fill', i: 'eyedropper', t: 'text', v: 'move' };
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;

    if (e.ctrlKey && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
      return;
    }
    if (e.ctrlKey && (e.key.toLowerCase() === 'y' || (e.shiftKey && e.key.toLowerCase() === 'z'))) {
      e.preventDefault();
      redo();
      return;
    }
    const tool = toolKeys[e.key.toLowerCase()];
    if (tool) {
      selectTool(tool);
      if (tool === 'text') {
        openFlyout('brush');
        focusTextInput();
      }
    }
  });

  // ---- Init ----
  fitZoom();
  syncRangeFills(document);
  setColor(color);
  updateToolPanel(currentTool);
  stage.dataset.tool = currentTool;
  document.addEventListener('aura-lang-changed', () => renderLayersList());

  // Show a blank white canvas immediately — never make the user stare at an
  // empty/checkered page while we check for a saved drawing in the background.
  createLayer(t('background'), true);

  // Wait for Firebase Auth to confirm the user (same reasoning as gallery.js:
  // reading Firestore/Storage before the auth token is attached can fail)
  // before checking for a saved drawing to swap in.
  // Layers sent over from AI Draw ("Open in Studio") go on top of whatever is here.
  function loadImg(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = url;
    });
  }

  async function importHandoff() {
    if (!window.AuraHandoff) return;
    const job = await window.AuraHandoff.take();
    if (!job || !Array.isArray(job.layers)) return;
    let added = 0;
    for (const item of job.layers.slice(0, 12)) {
      if (!item || typeof item.url !== 'string' || !item.url.startsWith('data:image/')) continue;
      let img;
      try { img = await loadImg(item.url); } catch (e) { continue; }
      const layer = createLayer(String(item.name || '').slice(0, 40) || undefined);
      // Fit the whole picture inside the canvas (a layered picture already is canvas-sized).
      const s = Math.min(WIDTH / img.naturalWidth, HEIGHT / img.naturalHeight);
      const w = img.naturalWidth * s;
      const h = img.naturalHeight * s;
      layer.ctx.imageSmoothingQuality = 'high';
      layer.ctx.drawImage(img, (WIDTH - w) / 2, (HEIGHT - h) / 2, w, h);
      layer.visible = item.visible !== false;
      layer.opacity = Math.max(0, Math.min(100, Number(item.opacity) || 100));
      added++;
    }
    if (!added) return;
    renderLayersList();
    scheduleAutoSave();
    window.showToast(added === 1 ? t('importedOne') : t('importedMany').replace('{n}', added), 'success');
  }

  // js/gif.js reads the layers through this instead of owning them.
  window.AuraStudio = { WIDTH, HEIGHT, getLayers: () => layers };

  let canvasInitialized = false;
  firebase.auth().onAuthStateChanged(async (user) => {
    if (!user || canvasInitialized) return;
    canvasInitialized = true;
    await loadProject();
    try { await importHandoff(); } catch (err) { console.error('Could not import from AI Draw:', err); }
  });
})();
