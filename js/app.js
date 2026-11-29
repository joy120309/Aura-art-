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

  // The Move tool's current session (see "Move tool" below), and the drag in progress.
  let xform = null;
  let xdrag = null;
  let inTransformGesture = false;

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

  // ---- Layers ----
  // Blend modes have the same names in CSS (mix-blend-mode) and on the canvas
  // (globalCompositeOperation); "normal" is the one that differs.
  const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'soft-light', 'hard-light',
    'darken', 'lighten', 'color-dodge', 'color-burn', 'difference', 'exclusion'];
  const blendOp = (mode) => (mode && mode !== 'normal' ? mode : 'source-over');
  const blendOf = (mode) => (BLEND_MODES.includes(mode) ? mode : 'normal');
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // Only a layer the user just added slides into the list; restoring a saved
  // drawing shouldn't animate every row.
  let animateNewLayer = false;
  let enterLayerId = null;

  const lockedToast = () => window.showToast(t('layerLockedMsg'), '');

  const layerProps = document.getElementById('layerProps');
  const layerBlend = document.getElementById('layerBlend');
  const layerOpacity = document.getElementById('layerOpacity');
  const layerOpacityVal = document.getElementById('layerOpacityVal');
  const layerLockBtn = document.getElementById('layerLockBtn');
  const layerUpBtn = document.getElementById('layerUpBtn');
  const layerDownBtn = document.getElementById('layerDownBtn');
  const layerMergeBtn = document.getElementById('layerMergeBtn');

  function makeLayer(name, fillWhite) {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    // Layers are read back constantly (saving, transforms, fills), so keep them CPU-side.
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (fillWhite) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
    layerCounter++;
    return {
      id: 'layer-' + layerCounter,
      name: name || `${t('layer')} ${layerCounter}`,
      canvas,
      ctx,
      visible: true,
      opacity: 100,
      blend: 'normal',
      locked: false,
      texture: null,   // { id, amount, scale }: see js/textures.js
      view: null,      // with a texture: the canvas that is shown (the layer's own pixels stay as they are)
      // The white sheet: erasing or clearing it paints white instead of cutting holes.
      paper: !!fillWhite
    };
  }

  // Puts the canvases in the stage in layer order (a layer with a texture also has a
  // "view" canvas next to it: that is the one that shows).
  function syncStageOrder() {
    layers.forEach(l => {
      stage.insertBefore(l.canvas, overlayCanvas);
      if (l.view) stage.insertBefore(l.view, overlayCanvas);
    });
  }

  function removeLayerNodes(layer) {
    layer.canvas.remove();
    if (layer.view) layer.view.remove();
  }

  // Adds a layer on top and makes it the active one (not part of the undo history).
  function createLayer(name, fillWhite) {
    const layer = makeLayer(name, fillWhite);
    layers.push(layer);
    stage.insertBefore(layer.canvas, overlayCanvas);
    activeLayerId = layer.id;
    if (animateNewLayer) enterLayerId = layer.id;
    renderLayersList();
    return layer;
  }

  function afterLayersChanged() {
    renderLayersList();
    scheduleAutoSave();
  }

  function selectLayer(id) {
    if (activeLayerId === id) return;
    activeLayerId = id;
    renderLayersList();
  }

  // The user's own "add a layer": same as createLayer, but undoable.
  function addLayerRecorded(name) {
    const previous = activeLayerId;
    animateNewLayer = true;
    const layer = createLayer(name);
    animateNewLayer = false;
    pushCommand({
      undo() {
        const i = layers.indexOf(layer);
        if (i >= 0) layers.splice(i, 1);
        removeLayerNodes(layer);
        activeLayerId = layers.some(l => l.id === previous) ? previous : layers[layers.length - 1].id;
        afterLayersChanged();
      },
      redo() {
        layers.push(layer);
        syncStageOrder();
        activeLayerId = layer.id;
        afterLayersChanged();
      }
    });
    return layer;
  }

  function deleteLayer(id) {
    const idx = layers.findIndex(l => l.id === id);
    if (idx === -1) return;
    const layer = layers[idx];
    layers.splice(idx, 1);
    removeLayerNodes(layer);
    // A drawing always has at least one layer.
    let fresh = null;
    if (!layers.length) fresh = createLayer(t('background'), true);
    else if (activeLayerId === id) activeLayerId = layers[Math.min(idx, layers.length - 1)].id;
    afterLayersChanged();
    pushCommand({
      undo() {
        if (fresh) {
          const i = layers.indexOf(fresh);
          if (i >= 0) layers.splice(i, 1);
          removeLayerNodes(fresh);
        }
        layers.splice(Math.min(idx, layers.length), 0, layer);
        syncStageOrder();
        activeLayerId = layer.id;
        afterLayersChanged();
      },
      redo() {
        const i = layers.indexOf(layer);
        if (i >= 0) layers.splice(i, 1);
        removeLayerNodes(layer);
        if (fresh) {
          layers.push(fresh);
          syncStageOrder();
          activeLayerId = fresh.id;
        } else {
          activeLayerId = layers[Math.min(idx, layers.length - 1)].id;
        }
        afterLayersChanged();
      }
    });
  }

  function reorderLayers(newOrder) {
    const oldOrder = layers.slice();
    if (newOrder.length !== oldOrder.length || newOrder.every((l, i) => l === oldOrder[i])) return;
    const apply = (order) => {
      layers = order.slice();
      syncStageOrder();
      afterLayersChanged();
    };
    apply(newOrder);
    pushCommand({ undo: () => apply(oldOrder), redo: () => apply(newOrder) });
  }

  function moveLayerBy(id, delta) {
    const idx = layers.findIndex(l => l.id === id);
    const to = idx + delta;
    if (idx < 0 || to < 0 || to >= layers.length) return;
    const order = layers.slice();
    const [layer] = order.splice(idx, 1);
    order.splice(to, 0, layer);
    reorderLayers(order);
  }

  function duplicateLayer(id) {
    const idx = layers.findIndex(l => l.id === id);
    if (idx === -1) return;
    const source = layers[idx];
    const copy = makeLayer(`${source.name} ${t('layerCopySuffix')}`.slice(0, 40));
    copy.ctx.drawImage(source.canvas, 0, 0);
    copy.opacity = source.opacity;
    copy.blend = source.blend;
    copy.visible = source.visible;
    if (source.texture) {
      copy.texture = { ...source.texture };
      ensureView(copy);
    }
    const insert = () => {
      layers.splice(Math.min(idx + 1, layers.length), 0, copy);
      syncStageOrder();
      activeLayerId = copy.id;
      afterLayersChanged();
    };
    enterLayerId = copy.id;
    insert();
    pushCommand({
      undo() {
        const i = layers.indexOf(copy);
        if (i >= 0) layers.splice(i, 1);
        removeLayerNodes(copy);
        activeLayerId = source.id;
        afterLayersChanged();
      },
      redo: insert
    });
  }

  // Paints a layer onto the one below it (with its opacity and blend mode) and removes it.
  function mergeDown(id) {
    const idx = layers.findIndex(l => l.id === id);
    if (idx === -1) return;
    if (idx === 0) { window.showToast(t('mergeNoLower'), ''); return; }
    const upper = layers[idx];
    const lower = layers[idx - 1];
    if (lower.locked) { window.showToast(t('mergeLowerLocked'), ''); return; }
    const lowerBefore = snapshotOf(lower);
    const apply = () => {
      xform = null;
      if (upper.visible) {
        lower.ctx.globalAlpha = upper.opacity / 100;
        lower.ctx.globalCompositeOperation = blendOp(upper.blend);
        refreshView(upper);
        lower.ctx.drawImage(upper.view || upper.canvas, 0, 0);
        lower.ctx.globalAlpha = 1;
        lower.ctx.globalCompositeOperation = 'source-over';
      }
      const i = layers.indexOf(upper);
      if (i >= 0) layers.splice(i, 1);
      removeLayerNodes(upper);
      activeLayerId = lower.id;
      afterLayersChanged();
    };
    apply();
    pushCommand({
      undo() {
        xform = null;
        lower.ctx.putImageData(lowerBefore.imageData, 0, 0);
        layers.splice(Math.min(idx, layers.length), 0, upper);
        syncStageOrder();
        activeLayerId = upper.id;
        afterLayersChanged();
      },
      redo: apply
    });
  }

  // Mirrors a layer's picture around its own middle.
  function flipLayer(layer, horizontal) {
    if (!layer) return;
    if (layer.locked) { lockedToast(); return; }
    const box = contentBox(layer);
    if (!box) return;
    saveUndoSnapshot(layer);
    const copy = snapshotCanvas(layer);
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    repaintLayer(layer, (ctx) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(horizontal ? -1 : 1, horizontal ? 1 : -1);
      ctx.drawImage(copy, -cx, -cy);
      ctx.restore();
    });
    renderLayersList();
    scheduleAutoSave();
  }

  // Changes one setting of a layer (name, visibility, lock, blend mode) and records it.
  function setLayerProp(layer, prop, value) {
    const from = layer[prop];
    if (from === value) return;
    const apply = (v) => {
      layer[prop] = v;
      renderLayersList();
      scheduleAutoSave();
    };
    apply(value);
    pushCommand({ undo: () => apply(from), redo: () => apply(value) });
  }

  function applyLayerStyles() {
    layers.forEach(l => {
      // With a texture the view is what shows; the layer's own canvas stays out of sight.
      const shown = l.view || l.canvas;
      l.canvas.style.display = !l.view && l.visible ? 'block' : 'none';
      if (l.view) l.view.style.display = l.visible ? 'block' : 'none';
      shown.style.opacity = String(l.opacity / 100);
      shown.style.mixBlendMode = l.blend === 'normal' ? '' : l.blend;
    });
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function renderLayersList() {
    applyLayerStyles();
    refreshViews();
    layersList.innerHTML = '';
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      const li = document.createElement('li');
      li.className = 'layer-item'
        + (layer.id === activeLayerId ? ' active' : '')
        + (layer.id === enterLayerId ? ' enter' : '')
        + (layer.locked ? ' locked' : '')
        + (layer.visible ? '' : ' off');
      li.dataset.id = layer.id;
      li.innerHTML = `
        <input type="checkbox" class="vis-toggle" ${layer.visible ? 'checked' : ''} title="${t('layerVisTitle')}">
        <canvas class="layer-thumb" width="88" height="60"></canvas>
        <span class="layer-name" title="${t('layerNameTitle')}">${escapeHtml(layer.name)}</span>
        <button type="button" class="lock-toggle" title="${layer.locked ? t('layerUnlock') : t('layerLock')}"><span class="material-symbols-outlined">${layer.locked ? 'lock' : 'lock_open'}</span></button>
        <span class="layer-grip material-symbols-outlined" title="${t('layerDragTitle')}">drag_indicator</span>
      `;
      layersList.appendChild(li);
    }
    enterLayerId = null;
    refreshThumbs();
    syncLayerProps();
    syncTransformUI();
  }

  function refreshThumbs() {
    layersList.querySelectorAll('.layer-item').forEach(li => {
      const layer = layers.find(l => l.id === li.dataset.id);
      const thumb = li.querySelector('.layer-thumb');
      if (!layer || !thumb) return;
      const tctx = thumb.getContext('2d');
      tctx.clearRect(0, 0, thumb.width, thumb.height);
      tctx.drawImage(layer.view || layer.canvas, 0, 0, thumb.width, thumb.height);
    });
  }

  // The settings of the active layer, under the list.
  function syncLayerProps() {
    const layer = getActiveLayer();
    layerProps.classList.toggle('disabled', !layer);
    if (!layer) return;
    const idx = layers.indexOf(layer);
    layerBlend.value = layer.blend;
    layerOpacity.value = layer.opacity;
    layerOpacityVal.textContent = layer.opacity + '%';
    syncRange(layerOpacity);
    layerLockBtn.classList.toggle('on', layer.locked);
    layerLockBtn.title = layer.locked ? t('layerUnlock') : t('layerLock');
    layerLockBtn.querySelector('.material-symbols-outlined').textContent = layer.locked ? 'lock' : 'lock_open';
    layerUpBtn.disabled = idx >= layers.length - 1;
    layerDownBtn.disabled = idx <= 0;
    layerMergeBtn.disabled = idx <= 0;
    layerTexture.value = layer.texture ? layer.texture.id : 'none';
    layerTextureControls.hidden = !layer.texture;
    if (layer.texture) {
      layerTextureAmount.value = layer.texture.amount;
      layerTextureScale.value = layer.texture.scale;
      layerTextureAmountVal.textContent = layer.texture.amount + '%';
      layerTextureScaleVal.textContent = layer.texture.scale + '%';
      syncRange(layerTextureAmount);
      syncRange(layerTextureScale);
    }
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

  // A drag that just ended shouldn't also count as a click on whichever row it ended over.
  let justDragged = false;

  layersList.addEventListener('click', (e) => {
    if (justDragged) return;
    const li = e.target.closest('.layer-item');
    if (!li) return;
    const layer = layers.find(l => l.id === li.dataset.id);
    if (!layer) return;
    if (e.target.closest('.vis-toggle')) {
      setLayerProp(layer, 'visible', e.target.closest('.vis-toggle').checked);
      return;
    }
    if (e.target.closest('.lock-toggle')) {
      setLayerProp(layer, 'locked', !layer.locked);
      return;
    }
    if (e.target.closest('.layer-rename')) return;
    selectLayer(layer.id);
  });

  // Double-click a name to rename the layer right in the list.
  layersList.addEventListener('dblclick', (e) => {
    const nameEl = e.target.closest('.layer-name');
    if (!nameEl) return;
    const layer = layers.find(l => l.id === nameEl.closest('.layer-item').dataset.id);
    if (!layer) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'layer-rename';
    input.value = layer.name;
    input.maxLength = 40;
    nameEl.replaceWith(input);
    input.focus();
    input.select();
    let finished = false;
    const finish = (commit) => {
      if (finished) return;
      finished = true;
      const name = input.value.trim().slice(0, 40);
      if (commit && name && name !== layer.name) setLayerProp(layer, 'name', name);
      else renderLayersList();
    };
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') finish(true);
      else if (ev.key === 'Escape') finish(false);
    });
    input.addEventListener('blur', () => finish(true));
  });

  // Drag a row (or its grip) to reorder: a line shows where the layer will land.
  let layerDrag = null;

  layersList.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const li = e.target.closest('.layer-item');
    if (!li || e.target.closest('.vis-toggle, .lock-toggle, .layer-rename')) return;
    const onGrip = !!e.target.closest('.layer-grip');
    if (e.pointerType === 'touch' && !onGrip) return;   // touch scrolls the list instead
    layerDrag = { id: li.dataset.id, li, startY: e.clientY, pointerId: e.pointerId, active: false, before: null };
    if (onGrip) beginLayerDrag();
  });

  function beginLayerDrag() {
    layerDrag.active = true;
    layerDrag.li.classList.add('drag-src');
    layersList.classList.add('reordering');
  }

  function updateLayerDrop(y) {
    const rows = Array.from(layersList.querySelectorAll('.layer-item')).filter(r => r !== layerDrag.li);
    layersList.querySelectorAll('.drop-before').forEach(r => r.classList.remove('drop-before'));
    layersList.classList.remove('drop-end');
    layerDrag.before = rows.find(r => {
      const box = r.getBoundingClientRect();
      return y < box.top + box.height / 2;
    }) || null;
    if (layerDrag.before) layerDrag.before.classList.add('drop-before');
    else layersList.classList.add('drop-end');
  }

  window.addEventListener('pointermove', (e) => {
    if (!layerDrag || e.pointerId !== layerDrag.pointerId) return;
    if (!layerDrag.active) {
      if (Math.abs(e.clientY - layerDrag.startY) < 5) return;
      beginLayerDrag();
    }
    updateLayerDrop(e.clientY);
  });

  function endLayerDrag(e, cancelled) {
    if (!layerDrag || e.pointerId !== layerDrag.pointerId) return;
    const drag = layerDrag;
    layerDrag = null;
    layersList.classList.remove('reordering', 'drop-end');
    layersList.querySelectorAll('.drop-before').forEach(r => r.classList.remove('drop-before'));
    drag.li.classList.remove('drag-src');
    if (!drag.active) return;
    justDragged = true;
    setTimeout(() => { justDragged = false; }, 0);
    if (cancelled) return;
    // The list shows the top layer first, so build the new order top-down and flip it.
    const ids = Array.from(layersList.querySelectorAll('.layer-item')).map(r => r.dataset.id).filter(id => id !== drag.id);
    const at = drag.before ? ids.indexOf(drag.before.dataset.id) : ids.length;
    ids.splice(at, 0, drag.id);
    const byId = new Map(layers.map(l => [l.id, l]));
    reorderLayers(ids.map(id => byId.get(id)).reverse());
  }
  window.addEventListener('pointerup', (e) => endLayerDrag(e, false));
  window.addEventListener('pointercancel', (e) => endLayerDrag(e, true));

  // ---- Settings of the active layer ----
  layerBlend.addEventListener('change', () => {
    const layer = getActiveLayer();
    if (layer) setLayerProp(layer, 'blend', blendOf(layerBlend.value));
    layerBlend.blur();   // so the tool shortcuts keep working
  });

  let opacityGesture = null;   // { layer, from } while the slider is being dragged
  layerOpacity.addEventListener('input', () => {
    const layer = getActiveLayer();
    if (!layer) return;
    if (!opacityGesture || opacityGesture.layer !== layer) opacityGesture = { layer, from: layer.opacity };
    layer.opacity = +layerOpacity.value;
    layerOpacityVal.textContent = layer.opacity + '%';
    applyLayerStyles();
  });
  layerOpacity.addEventListener('change', () => {
    const gesture = opacityGesture;
    opacityGesture = null;
    if (!gesture || gesture.layer.opacity === gesture.from) return;
    const { layer, from } = gesture;
    const to = layer.opacity;
    const apply = (v) => {
      layer.opacity = v;
      renderLayersList();
      scheduleAutoSave();
    };
    pushCommand({ undo: () => apply(from), redo: () => apply(to) });
    scheduleAutoSave();
    layerOpacity.blur();
  });

  layerLockBtn.addEventListener('click', () => {
    const layer = getActiveLayer();
    if (layer) setLayerProp(layer, 'locked', !layer.locked);
  });
  layerUpBtn.addEventListener('click', () => { const l = getActiveLayer(); if (l) moveLayerBy(l.id, 1); });
  layerDownBtn.addEventListener('click', () => { const l = getActiveLayer(); if (l) moveLayerBy(l.id, -1); });
  document.getElementById('layerDupBtn').addEventListener('click', () => { const l = getActiveLayer(); if (l) duplicateLayer(l.id); });
  layerMergeBtn.addEventListener('click', () => { const l = getActiveLayer(); if (l) mergeDown(l.id); });
  document.getElementById('layerFlipHBtn').addEventListener('click', () => flipLayer(getActiveLayer(), true));
  document.getElementById('layerFlipVBtn').addEventListener('click', () => flipLayer(getActiveLayer(), false));
  document.getElementById('layerDelBtn').addEventListener('click', () => { const l = getActiveLayer(); if (l) deleteLayer(l.id); });

  // ---- Textures ----
  // A texture is a setting of the layer, like its blend mode: the layer's own pixels stay
  // exactly as drawn, and a "view" canvas next to the layer shows them with the texture on
  // (see js/textures.js). Change or remove it any time.
  const layerTexture = document.getElementById('layerTexture');
  const layerTextureControls = document.getElementById('layerTextureControls');
  const layerTextureAmount = document.getElementById('layerTextureAmount');
  const layerTextureAmountVal = document.getElementById('layerTextureAmountVal');
  const layerTextureScale = document.getElementById('layerTextureScale');
  const layerTextureScaleVal = document.getElementById('layerTextureScaleVal');

  function ensureView(layer) {
    if (layer.view) return;
    layer.view = document.createElement('canvas');
    layer.view.width = WIDTH;
    layer.view.height = HEIGHT;
    layer.view.style.pointerEvents = 'none';
    if (layers.includes(layer)) syncStageOrder();
  }

  function dropView(layer) {
    if (layer.view) layer.view.remove();
    layer.view = null;
  }

  function refreshView(layer) {
    if (layer.view) window.AuraTexture.renderInto(layer.view, layer.canvas, layer.texture);
  }

  function refreshViews() {
    layers.forEach(refreshView);
  }

  // While a layer changes live (erasing, dragging) its view follows on the next frame.
  function requestViewRefresh(layer) {
    if (!layer || !layer.view || layer.viewQueued) return;
    layer.viewQueued = true;
    requestAnimationFrame(() => {
      layer.viewQueued = false;
      refreshView(layer);
    });
  }

  function setTexture(layer, next) {
    const from = layer.texture ? { ...layer.texture } : null;
    const to = window.AuraTexture.clean(next);
    if (JSON.stringify(from) === JSON.stringify(to)) return;
    const apply = (spec) => {
      layer.texture = spec ? { ...spec } : null;
      if (layer.texture) ensureView(layer); else dropView(layer);
      renderLayersList();
      scheduleAutoSave();
    };
    apply(to);
    pushCommand({ undo: () => apply(from), redo: () => apply(to) });
  }

  // A texture sits on what the layer holds, so an empty layer shows nothing yet.
  function layerIsEmpty(layer) {
    const data = layer.ctx.getImageData(0, 0, WIDTH, HEIGHT).data;
    for (let i = 3; i < data.length; i += 4) if (data[i]) return false;
    return true;
  }

  layerTexture.addEventListener('change', () => {
    const layer = getActiveLayer();
    if (layer) {
      setTexture(layer, window.AuraTexture.defaults(layerTexture.value));
      // Say why nothing seems to happen, instead of looking broken.
      if (layer.texture && layerIsEmpty(layer)) window.showToast(t('textureEmptyHint'), '');
    }
    layerTexture.blur();       // so the tool shortcuts keep working
  });

  // The sliders show the change while you drag; letting go is one undo step.
  let textureGesture = null;     // { layer, from }
  function onTextureSlider() {
    const layer = getActiveLayer();
    if (!layer || !layer.texture) return;
    if (!textureGesture || textureGesture.layer !== layer) textureGesture = { layer, from: { ...layer.texture } };
    layer.texture = window.AuraTexture.clean({ ...layer.texture, amount: +layerTextureAmount.value, scale: +layerTextureScale.value });
    layerTextureAmountVal.textContent = layer.texture.amount + '%';
    layerTextureScaleVal.textContent = layer.texture.scale + '%';
    refreshView(layer);
  }
  function onTextureSliderDone() {
    const gesture = textureGesture;
    textureGesture = null;
    if (!gesture || !gesture.layer.texture) return;
    const { layer, from } = gesture;
    const to = { ...layer.texture };
    if (JSON.stringify(from) === JSON.stringify(to)) return;
    const apply = (spec) => {
      layer.texture = { ...spec };
      ensureView(layer);
      renderLayersList();
      scheduleAutoSave();
    };
    pushCommand({ undo: () => apply(from), redo: () => apply(to) });
    scheduleAutoSave();
  }
  [layerTextureAmount, layerTextureScale].forEach((el) => {
    el.addEventListener('input', onTextureSlider);
    el.addEventListener('change', onTextureSliderDone);
  });

  document.getElementById('addLayerBtn').addEventListener('click', () => {
    addLayerRecorded();
    scheduleAutoSave();
  });


  // ---- Add pictures as layers (button, drag-and-drop) ----
  const addImageFile = document.getElementById('addImageFile');

  // True while the canvas is just the untouched white sheet.
  function isBlankBase() {
    if (layers.length !== 1 || !layers[0].paper) return false;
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
        const layer = addLayerRecorded((file.name || '').replace(/\.[^.]+$/, '').slice(0, 40) || undefined);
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
  // The history holds two kinds of entries: a layer's pixels from before an edit
  // ({layerId, imageData}), and commands that undo and redo a change to the layer
  // stack or to a layer's settings ({undo, redo}).
  const HISTORY_LIMIT = 30;

  function snapshotOf(layer) {
    return { layerId: layer.id, imageData: layer.ctx.getImageData(0, 0, WIDTH, HEIGHT) };
  }

  function pushCommand(entry) {
    undoStack.push(entry);
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
    redoStack = [];
  }

  // Call this just before changing a layer's pixels.
  function saveUndoSnapshot(layer) {
    // Anything but the Move tool's own drags ends its session with the layer.
    if (xform && xform.layer === layer && !inTransformGesture) xform = null;
    pushCommand(snapshotOf(layer));
  }

  // Moves one entry from one stack to the other, applying it on the way.
  function stepHistory(from, to, direction) {
    // Skip past pixel entries for layers that no longer exist, instead of
    // silently consuming a press and doing nothing.
    while (from.length) {
      const entry = from.pop();
      if (entry.undo) {
        entry[direction]();
        to.push(entry);
        return true;
      }
      const layer = layers.find(l => l.id === entry.layerId);
      if (layer) {
        to.push(snapshotOf(layer));
        layer.ctx.putImageData(entry.imageData, 0, 0);
        return true;
      }
    }
    return false;
  }

  function stepAndRefresh(from, to, direction) {
    xform = null;
    if (stepHistory(from, to, direction)) {
      renderLayersList();
      scheduleAutoSave();
    } else {
      syncTransformUI();
    }
  }

  function undo() { stepAndRefresh(undoStack, redoStack, 'undo'); }
  function redo() { stepAndRefresh(redoStack, undoStack, 'redo'); }

  document.getElementById('undoBtn').addEventListener('click', undo);
  document.getElementById('redoBtn').addEventListener('click', redo);

  document.getElementById('clearBtn').addEventListener('click', () => {
    const layer = getActiveLayer();
    if (!layer) return;
    if (layer.locked) { lockedToast(); return; }
    if (!confirm(t('confirmClearLayer'))) return;
    saveUndoSnapshot(layer);
    layer.ctx.clearRect(0, 0, WIDTH, HEIGHT);
    if (layer.paper) {
      layer.ctx.fillStyle = '#ffffff';
      layer.ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
    renderLayersList();
    scheduleAutoSave();
  });

  document.getElementById('clearAllBtn').addEventListener('click', () => {
    if (!confirm(t('confirmClearAll'))) return;
    layers.forEach((layer) => {
      if (layer.locked) return;
      saveUndoSnapshot(layer);
      layer.ctx.clearRect(0, 0, WIDTH, HEIGHT);
      if (layer.paper) {
        layer.ctx.fillStyle = '#ffffff';
        layer.ctx.fillRect(0, 0, WIDTH, HEIGHT);
      }
    });
    renderLayersList();
    scheduleAutoSave();
  });

  function getFlattenedCanvas() {
    refreshViews();
    const temp = document.createElement('canvas');
    temp.width = WIDTH;
    temp.height = HEIGHT;
    const tctx = temp.getContext('2d');
    tctx.fillStyle = '#ffffff';
    tctx.fillRect(0, 0, WIDTH, HEIGHT);
    layers.forEach(l => {
      if (!l.visible) return;
      tctx.globalAlpha = l.opacity / 100;
      tctx.globalCompositeOperation = blendOp(l.blend);
      tctx.drawImage(l.view || l.canvas, 0, 0);
    });
    tctx.globalAlpha = 1;
    tctx.globalCompositeOperation = 'source-over';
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
  // Your drawing is kept in two places: on this device (IndexedDB: instant, works
  // offline, written a moment after each change and again when you leave the page)
  // and, as long as it fits, as a backup in your account (one Firestore document per
  // person; Cloud Storage isn't needed).
  const saveBtn = document.getElementById('saveBtn');
  const saveIcon = document.getElementById('saveIcon');
  const saveStatusLabel = document.getElementById('saveStatusLabel');
  const CLOUD_BUDGET = 900 * 1024;   // characters of picture data; a Firestore document holds 1 MiB in all
  const LOCAL_SAVE_DELAY = 1200;
  const CLOUD_SAVE_DELAY = 6000;
  let localTimer = null;
  let cloudTimer = null;
  let dirty = false;          // changes not yet written to this device
  let cloudDirty = false;     // changes not yet backed up
  let cloudRetryAt = 0;       // automatic backups wait until then after a failure
  let projectReady = false;   // the saved drawing has been looked for; nothing is saved (or drawn) before that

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

  // ---- on this device ----
  let dbPromise = null;
  function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) { reject(new Error('IndexedDB is not available')); return; }
        const request = indexedDB.open('aura-studio', 1);
        request.onupgradeneeded = () => request.result.createObjectStore('projects', { keyPath: 'uid' });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      dbPromise.catch(() => { dbPromise = null; });   // try again next time
    }
    return dbPromise;
  }

  async function idbPut(record) {
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('projects', 'readwrite');
      tx.objectStore('projects').put(record);
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error || new Error('The write was cancelled'));
    });
  }

  async function idbGet(uid) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction('projects').objectStore('projects').get(uid);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }

  function layerMeta(layer) {
    return {
      name: layer.name, visible: layer.visible, opacity: layer.opacity, blend: layer.blend, locked: layer.locked, paper: layer.paper,
      texture: layer.texture ? { ...layer.texture } : null
    };
  }

  function activeIndex() {
    return Math.max(0, layers.findIndex(l => l.id === activeLayerId));
  }

  // Raw pixels, read synchronously, so a save started as the page closes still has everything.
  function localRecord(uid) {
    return {
      uid,
      savedAt: Date.now(),
      active: activeIndex(),
      layers: layers.map((layer) => {
        const { data } = layer.ctx.getImageData(0, 0, WIDTH, HEIGHT);
        let blank = true;
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] !== 0) { blank = false; break; }
        }
        return { ...layerMeta(layer), pixels: blank ? null : data.buffer };
      })
    };
  }

  async function flushLocal() {
    clearTimeout(localTimer);
    const user = firebase.auth().currentUser;
    if (!user || !projectReady || !dirty) return true;
    dirty = false;
    try {
      await idbPut(localRecord(user.uid));
      return true;
    } catch (err) {
      dirty = true;
      console.warn('Could not save on this device:', err);
      return false;
    }
  }

  // ---- the backup in your account ----
  // Each layer is squeezed (lossless PNG first, then WebP, then smaller) until the whole
  // drawing fits into the one document every account is allowed.
  const WEBP_LADDER = [
    { type: 'image/png', scale: 1 },
    { type: 'image/webp', q: 0.92, scale: 1 },
    { type: 'image/webp', q: 0.8, scale: 1 },
    { type: 'image/webp', q: 0.66, scale: 1 },
    { type: 'image/webp', q: 0.8, scale: 0.75 },
    { type: 'image/webp', q: 0.66, scale: 0.75 },
    { type: 'image/webp', q: 0.6, scale: 0.55 },
    { type: 'image/webp', q: 0.5, scale: 0.4 }
  ];
  const PNG_LADDER = [1, 0.85, 0.7, 0.55, 0.4].map(scale => ({ type: 'image/png', scale }));

  let webpSupport = null;
  async function supportsWebp() {
    if (webpSupport === null) {
      const probe = document.createElement('canvas');
      probe.width = probe.height = 1;
      const blob = await new Promise(resolve => probe.toBlob(resolve, 'image/webp', 0.8));
      webpSupport = !!blob && blob.type === 'image/webp';
    }
    return webpSupport;
  }

  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  async function encodeLayer(canvas, step) {
    let source = canvas;
    if (step.scale !== 1) {
      source = document.createElement('canvas');
      source.width = Math.round(WIDTH * step.scale);
      source.height = Math.round(HEIGHT * step.scale);
      const sctx = source.getContext('2d');
      sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(canvas, 0, 0, source.width, source.height);
    }
    const blob = await new Promise(resolve => source.toBlob(resolve, step.type, step.q));
    return blobToDataURL(blob);
  }

  async function encodeProject(copies) {
    const ladder = (await supportsWebp()) ? WEBP_LADDER : PNG_LADDER;
    const levels = copies.map(() => 0);
    const urls = await Promise.all(copies.map(canvas => encodeLayer(canvas, ladder[0])));
    const total = () => urls.reduce((sum, url) => sum + url.length, 0);
    while (total() > CLOUD_BUDGET) {
      // Squeeze the biggest layer that can still be squeezed.
      let pick = -1;
      urls.forEach((url, i) => {
        if (levels[i] < ladder.length - 1 && (pick < 0 || url.length > urls[pick].length)) pick = i;
      });
      if (pick < 0) throw new Error('too-large');
      levels[pick]++;
      urls[pick] = await encodeLayer(copies[pick], ladder[levels[pick]]);
    }
    return urls;
  }

  // Backups run one after another (a manual Save waits for one already under way).
  // Each resolves 'ok', 'skipped', 'too-large' or 'error'.
  let cloudRun = Promise.resolve();
  function syncCloud(manual) {
    clearTimeout(cloudTimer);
    cloudRun = cloudRun.then(() => runCloudSync(manual), () => runCloudSync(manual));
    return cloudRun;
  }

  async function runCloudSync(manual) {
    const user = firebase.auth().currentUser;
    if (!user || !projectReady || (!cloudDirty && !manual)) return 'skipped';
    // After a failure, automatic backups pause for a while instead of re-encoding the
    // whole drawing every few seconds.
    if (!manual && Date.now() < cloudRetryAt) {
      cloudTimer = setTimeout(() => syncCloud(false), cloudRetryAt - Date.now());
      return 'skipped';
    }
    cloudDirty = false;
    try {
      const copies = layers.map(snapshotCanvas);          // one consistent picture, even if you keep drawing
      const metas = layers.map(layerMeta);
      const active = activeIndex();
      const urls = await encodeProject(copies);
      await withTimeout(firebase.firestore().collection('savedDrawings').doc(user.uid).set({
        w: WIDTH,
        h: HEIGHT,
        savedAt: Date.now(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
        active,
        layers: metas.map((meta, i) => ({ ...meta, data: urls[i] }))
      }), 20000, 'Backup timed out');
      return 'ok';
    } catch (err) {
      cloudDirty = true;
      const tooLarge = !!err && err.message === 'too-large';
      cloudRetryAt = Date.now() + (tooLarge ? 60000 : 20000);
      console.warn('Could not back up the drawing:', err);
      return tooLarge ? 'too-large' : 'error';
    } finally {
      // Edits that came in while this ran get their own backup a little later.
      if (cloudDirty) cloudTimer = setTimeout(() => syncCloud(false), Math.max(CLOUD_SAVE_DELAY, cloudRetryAt - Date.now()));
    }
  }

  async function saveProject(manual) {
    const user = firebase.auth().currentUser;
    if (!user || !projectReady) return;
    if (manual) {
      saveIcon.classList.add('spinning');
      setSaveStatus(t('savingStatus'), '');
    }
    try {
      dirty = true;
      const savedHere = await flushLocal();
      const backup = await syncCloud(true);
      if (!manual) return;
      if (backup === 'ok') {
        setSaveStatus(t('savedStatus'), 'success');
        window.showToast(t('savedStatus'), 'success');
      } else if (savedHere) {
        setSaveStatus(t('savedStatus'), 'success');
        window.showToast(t(backup === 'too-large' ? 'savedTooLarge' : 'savedLocalOnly'), '');
      } else {
        throw new Error('Could not save your drawing.');
      }
    } catch (err) {
      setSaveStatus('', '');
      if (manual) window.showToast(t('statusErrorPrefix') + err.message, 'error');
    } finally {
      saveIcon.classList.remove('spinning');
    }
  }

  // Called after every change: refreshes the thumbnails and schedules the two saves.
  function scheduleAutoSave() {
    refreshViews();
    refreshThumbs();
    dirty = true;
    cloudDirty = true;
    clearTimeout(localTimer);
    // A moment after you stop, the drawing is on this device; the chip says so for a couple of seconds.
    localTimer = setTimeout(async () => {
      if (await flushLocal()) setSaveStatus(t('savedStatus'), 'success');
    }, LOCAL_SAVE_DELAY);
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(() => syncCloud(false), CLOUD_SAVE_DELAY);
  }

  // Leaving the page (closing the tab, switching away) saves right away.
  window.addEventListener('pagehide', () => { flushLocal(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    flushLocal();
    syncCloud(false);
  });

  // ---- restoring ----
  // Replaces the layers with `entries`: [{ name, visible, opacity, blend, locked, paper, paint(layer) }].
  async function restoreLayers(entries, active) {
    layers.forEach(removeLayerNodes);
    layers = [];
    for (const [i, entry] of entries.entries()) {
      const layer = createLayer(String(entry.name || '').slice(0, 40) || undefined);
      layer.visible = entry.visible !== false;
      layer.opacity = typeof entry.opacity === 'number' ? clamp(entry.opacity, 0, 100) : 100;
      layer.blend = blendOf(entry.blend);
      layer.locked = !!entry.locked;
      layer.paper = typeof entry.paper === 'boolean' ? entry.paper : i === 0;
      layer.texture = window.AuraTexture.clean(entry.texture);
      await entry.paint(layer);
      if (layer.texture) ensureView(layer);
    }
    if (!layers.length) createLayer(t('background'), true);
    activeLayerId = layers[clamp(Number(active) || 0, 0, layers.length - 1)].id;
    undoStack = [];
    redoStack = [];
    xform = null;
    renderLayersList();
  }

  function localEntries(record) {
    return record.layers.slice(0, 24).map(entry => ({
      ...entry,
      paint: async (layer) => {
        if (entry.pixels && entry.pixels.byteLength === WIDTH * HEIGHT * 4) {
          layer.ctx.putImageData(new ImageData(new Uint8ClampedArray(entry.pixels), WIDTH, HEIGHT), 0, 0);
        }
      }
    }));
  }

  function cloudEntries(record) {
    return record.layers.slice(0, 24).map(entry => ({
      ...entry,
      paint: async (layer) => {
        if (typeof entry.data !== 'string' || !entry.data.startsWith('data:image/')) return;
        try {
          const img = await loadImg(entry.data);
          layer.ctx.imageSmoothingQuality = 'high';
          layer.ctx.drawImage(img, 0, 0, WIDTH, HEIGHT);
        } catch (err) { /* a layer that won't decode stays empty */ }
      }
    }));
  }

  async function fetchCloud(uid) {
    try {
      const doc = await withTimeout(firebase.firestore().collection('savedDrawings').doc(uid).get(), 10000, 'Load timed out');
      const data = doc.exists ? doc.data() : null;
      return data && Array.isArray(data.layers) && data.layers.length ? data : null;
    } catch (err) {
      console.warn('Could not read the backup:', err);
      return null;
    }
  }

  async function loadProject() {
    const user = firebase.auth().currentUser;
    if (!user) { projectReady = true; return false; }
    let local = null;
    try { local = await idbGet(user.uid); } catch (err) { console.warn('Could not read the copy on this device:', err); }
    if (local && !(Array.isArray(local.layers) && local.layers.length)) local = null;

    const cloudRequest = fetchCloud(user.uid);
    let restored = false;
    try {
      if (local) {
        await restoreLayers(localEntries(local), local.active);
        restored = true;
      } else {
        // A new device: wait a moment for the backup (never longer, the canvas is waiting).
        const cloud = await Promise.race([cloudRequest, new Promise(resolve => setTimeout(() => resolve(null), 4000))]);
        if (cloud) {
          await restoreLayers(cloudEntries(cloud), cloud.active);
          restored = true;
        }
      }
    } catch (err) {
      console.error('Failed to restore the saved drawing:', err);
    }
    projectReady = true;
    setSaveStatus('', '');
    if (restored) window.showToast(t('restoredStatus'), 'success');
    if (restored && !local) {   // came from the backup: keep a copy on this device too
      dirty = true;
      flushLocal();
    }

    // A backup that turns up later (saved from another device, or slow to arrive) replaces
    // an untouched canvas.
    cloudRequest.then(async (cloud) => {
      if (!cloud || dirty || undoStack.length) return;
      const newer = restored ? Number(cloud.savedAt) > ((local && local.savedAt) || 0) + 5000 : true;
      if (!newer) return;
      try {
        await restoreLayers(cloudEntries(cloud), cloud.active);
        window.showToast(t('restoredStatus'), 'success');
        dirty = true;
        await flushLocal();
      } catch (err) {
        console.error('Failed to restore the backup:', err);
      }
    });
    return restored;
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
    move: ['movehint', 'scale', 'rotate']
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
    overlayCanvas.style.cursor = '';
    xdrag = null;
    if (tool !== 'move') clearOverlay();
    syncTransformUI();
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
    zoom = Math.min(4, Math.max(0.1, z));
    if (manual) userZoomed = true;
    stage.style.transform = `scale(${zoom})`;
    // The wrapper takes the scaled size so the canvas stays centered (and
    // scrolls correctly) at every zoom level.
    sizer.style.width = Math.round(WIDTH * zoom) + 'px';
    sizer.style.height = Math.round(HEIGHT * zoom) + 'px';
    document.getElementById('zoomVal').textContent = Math.round(zoom * 100) + '%';
    if (xform) drawTransformHandles();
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

  // Ctrl+wheel (or a trackpad pinch) zooms around the pointer; a plain wheel scrolls.
  function zoomAt(z, clientX, clientY) {
    const rect = sizer.getBoundingClientRect();
    const cx = (clientX - rect.left) / zoom;       // the canvas point under the pointer
    const cy = (clientY - rect.top) / zoom;
    setZoom(z);
    const after = sizer.getBoundingClientRect();
    canvasScroll.scrollLeft += after.left + cx * zoom - clientX;
    canvasScroll.scrollTop += after.top + cy * zoom - clientY;
  }
  canvasScroll.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    zoomAt(zoom * Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025)), e.clientX, e.clientY);
  }, { passive: false });

  // Hold Space (or use the middle button) and drag to move around a zoomed-in canvas.
  let spaceDown = false;
  let panning = null;
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(document.activeElement.tagName)) return;
    e.preventDefault();
    spaceDown = true;
    canvasScroll.classList.add('can-pan');
  });
  document.addEventListener('keyup', (e) => {
    if (e.code !== 'Space') return;
    spaceDown = false;
    canvasScroll.classList.remove('can-pan');
  });
  canvasScroll.addEventListener('pointerdown', (e) => {
    if (!spaceDown && e.button !== 1) return;
    e.preventDefault();
    e.stopPropagation();       // no stroke starts underneath
    panning = { x: e.clientX, y: e.clientY, left: canvasScroll.scrollLeft, top: canvasScroll.scrollTop, id: e.pointerId };
    try { canvasScroll.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
    canvasScroll.classList.add('panning');
  }, true);
  canvasScroll.addEventListener('pointermove', (e) => {
    if (!panning || e.pointerId !== panning.id) return;
    canvasScroll.scrollLeft = panning.left - (e.clientX - panning.x);
    canvasScroll.scrollTop = panning.top - (e.clientY - panning.y);
  });
  const endPan = (e) => {
    if (!panning || e.pointerId !== panning.id) return;
    panning = null;
    canvasScroll.classList.remove('panning');
  };
  canvasScroll.addEventListener('pointerup', endPan);
  canvasScroll.addEventListener('pointercancel', endPan);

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
    const owner = layers.find(l => l.ctx === ctx);
    const paintsWhite = isEraser && !!owner && owner.paper;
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

  // Picks what you see (all the visible layers together), not just the active layer.
  function pickColor(x, y) {
    if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return;
    const pixel = getFlattenedCanvas().getContext('2d').getImageData(x, y, 1, 1).data;
    const hex = '#' + [pixel[0], pixel[1], pixel[2]].map(v => v.toString(16).padStart(2, '0')).join('');
    setColor(hex);
  }

  // ---- Move tool: move, resize and rotate the active layer's picture ----
  // The tool keeps one "session" per layer: the layer's pixels from when the session
  // began (src) and how they are placed now. Every drag redraws from src, so resizing
  // back and forth never blurs the picture. The session ends, and the picture simply
  // stays as it looks, when you switch layer or tool or edit the layer some other way.
  const DEG = Math.PI / 180;
  const ROT_OFFSET = 28;    // screen pixels between the top edge and the rotate handle
  const HANDLES = [
    { hx: -1, hy: -1 }, { hx: 1, hy: -1 }, { hx: 1, hy: 1 }, { hx: -1, hy: 1 },   // corners
    { hx: 0, hy: -1 }, { hx: 1, hy: 0 }, { hx: 0, hy: 1 }, { hx: -1, hy: 0 }     // edges
  ];
  const ROTATE_CURSOR = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Cpath d='M17.5 8A7 7 0 1 0 19 12' fill='none' stroke='%23fff' stroke-width='4' stroke-linecap='round'/%3E%3Cpath d='M17.5 8A7 7 0 1 0 19 12' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round'/%3E%3Cpath d='M20 4v5h-5' fill='none' stroke='%23fff' stroke-width='4' stroke-linecap='round' stroke-linejoin='round'/%3E%3Cpath d='M20 4v5h-5' fill='none' stroke='%23000' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\") 12 12, crosshair";

  function snapshotCanvas(layer) {
    const copy = document.createElement('canvas');
    copy.width = WIDTH;
    copy.height = HEIGHT;
    copy.getContext('2d').drawImage(layer.canvas, 0, 0);
    return copy;
  }

  // Redraws a layer from `draw`; the white sheet stays a solid white sheet.
  function repaintLayer(layer, draw) {
    layer.ctx.clearRect(0, 0, WIDTH, HEIGHT);
    if (layer.paper) {
      layer.ctx.fillStyle = '#ffffff';
      layer.ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
    draw(layer.ctx);
    requestViewRefresh(layer);
  }

  // The box around what a layer shows (transparent margins don't count); null if it is empty.
  function contentBox(layer) {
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
    return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  }

  const scaleSlider = document.getElementById('scaleSlider');
  const scaleVal = document.getElementById('scaleVal');
  const rotateSlider = document.getElementById('rotateSlider');
  const rotateVal = document.getElementById('rotateVal');

  function newTransform(layer) {
    const box = contentBox(layer);
    if (!box) return { layer, empty: true };
    return {
      layer, empty: false, src: snapshotCanvas(layer), box,
      px: box.x + box.w / 2, py: box.y + box.h / 2,      // the pivot: middle of the picture
      tx: 0, ty: 0, sx: 1, sy: 1, rot: 0
    };
  }

  // A point in the picture (relative to its pivot) -> canvas coordinates, and back.
  function xPoint(x, lx, ly) {
    const c = Math.cos(x.rot), s = Math.sin(x.rot);
    return { x: x.px + x.tx + c * x.sx * lx - s * x.sy * ly, y: x.py + x.ty + s * x.sx * lx + c * x.sy * ly };
  }
  function xLocal(x, p) {
    const c = Math.cos(x.rot), s = Math.sin(x.rot);
    const dx = p.x - (x.px + x.tx), dy = p.y - (x.py + x.ty);
    return { x: (c * dx + s * dy) / x.sx, y: (-s * dx + c * dy) / x.sy };
  }
  function rotHandlePos(x) {
    const top = xPoint(x, 0, -x.box.h / 2);
    const gap = ROT_OFFSET / zoom;
    return { x: top.x + Math.sin(x.rot) * gap, y: top.y - Math.cos(x.rot) * gap };
  }

  function renderTransform() {
    const x = xform;
    if (!x || x.empty) return;
    repaintLayer(x.layer, (ctx) => {
      ctx.save();
      ctx.translate(x.px + x.tx, x.py + x.ty);
      ctx.rotate(x.rot);
      ctx.scale(x.sx, x.sy);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(x.src, -x.px, -x.py);
      ctx.restore();
    });
    drawTransformHandles();
    syncTransformSliders();
  }

  function drawTransformHandles() {
    clearOverlay();
    const x = xform;
    if (!x || x.empty || currentTool !== 'move') return;
    const hw = x.box.w / 2, hh = x.box.h / 2;
    const corners = [xPoint(x, -hw, -hh), xPoint(x, hw, -hh), xPoint(x, hw, hh), xPoint(x, -hw, hh)];
    const rp = rotHandlePos(x);
    const top = xPoint(x, 0, -hh);
    const half = 4.5 / zoom;
    const c = overlayCtx;
    c.save();
    c.lineWidth = 1.5 / zoom;
    c.strokeStyle = '#0071e3';
    c.beginPath();
    corners.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
    c.closePath();
    c.moveTo(top.x, top.y);
    c.lineTo(rp.x, rp.y);
    c.stroke();
    c.fillStyle = '#fff';
    const wide = x.box.w * x.sx * zoom, tall = x.box.h * x.sy * zoom;
    HANDLES.forEach((h) => {
      if (!handleUsable(h, wide, tall)) return;
      const p = xPoint(x, h.hx * hw, h.hy * hh);
      c.fillRect(p.x - half, p.y - half, half * 2, half * 2);
      c.strokeRect(p.x - half, p.y - half, half * 2, half * 2);
    });
    c.beginPath();
    c.arc(rp.x, rp.y, half * 1.2, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.restore();
  }

  // What is under the pointer: the rotate handle, a resize handle, or the picture.
  // On a small picture (as it looks on screen) the handles shrink and the ones that
  // would sit on top of the picture drop out, so it can always be grabbed and moved.
  function handleUsable(h, wide, tall) {
    const MIN = 14;
    if (h.hx && h.hy) return wide >= MIN || tall >= MIN;      // corners
    return h.hx ? wide >= MIN : tall >= MIN;                   // edges
  }

  function hitTransform(pos) {
    const x = xform;
    if (!x || x.empty) return null;
    const hw = x.box.w / 2, hh = x.box.h / 2;
    const wide = x.box.w * x.sx * zoom, tall = x.box.h * x.sy * zoom;
    const tol = clamp(0.28 * Math.min(wide, tall), 4, 9) / zoom;
    const rp = rotHandlePos(x);
    if (Math.hypot(pos.x - rp.x, pos.y - rp.y) <= 9 / zoom) return { kind: 'rotate' };
    for (const h of HANDLES) {
      if (!handleUsable(h, wide, tall)) continue;
      const p = xPoint(x, h.hx * hw, h.hy * hh);
      if (Math.hypot(pos.x - p.x, pos.y - p.y) <= tol) return { kind: 'scale', h };
    }
    const l = xLocal(x, pos);
    return { kind: 'move', inside: Math.abs(l.x) <= hw && Math.abs(l.y) <= hh };
  }

  function resizeCursor(h) {
    const x = xform;
    const vx = h.hx, vy = h.hy;   // a corner always shows the diagonal arrow, whatever the picture's proportions
    const angle = Math.atan2(vx * Math.sin(x.rot) + vy * Math.cos(x.rot), vx * Math.cos(x.rot) - vy * Math.sin(x.rot));
    const bucket = ((Math.round(angle / (Math.PI / 4)) % 4) + 4) % 4;
    return ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][bucket];
  }

  function updateTransformCursor(pos) {
    const hit = hitTransform(pos);
    let cursor = '';
    if (hit) {
      if (hit.kind === 'rotate') cursor = ROTATE_CURSOR;
      else if (hit.kind === 'scale') cursor = resizeCursor(hit.h);
      else if (hit.inside) cursor = 'move';
    }
    overlayCanvas.style.cursor = cursor;
  }

  function normalizeDeg(deg) {
    return ((((deg + 180) % 360) + 360) % 360) - 180;
  }

  function syncTransformSliders() {
    const x = xform;
    const live = !!x && !x.empty;
    const pct = live ? Math.round(x.sx * 100) : 100;
    const deg = live ? Math.round(normalizeDeg(x.rot / DEG)) : 0;
    scaleSlider.value = pct;
    scaleVal.textContent = pct + '%';
    rotateSlider.value = deg;
    rotateVal.textContent = deg + '°';
    syncRange(scaleSlider);
    syncRange(rotateSlider);
  }

  // Keeps the Move tool's handles in step with the active layer (called whenever
  // the layer, the tool, the zoom or the layer's pixels change from outside).
  function syncTransformUI() {
    const layer = getActiveLayer();
    if (currentTool !== 'move' || !layer || layer.locked) {
      xform = null;
      if (currentTool === 'move') clearOverlay();
      syncTransformSliders();
      return;
    }
    if (!xform || xform.layer !== layer) xform = newTransform(layer);
    drawTransformHandles();
    syncTransformSliders();
  }

  function beginTransformGesture(pos) {
    const x = xform;
    if (!x || x.empty) return false;
    const hit = hitTransform(pos) || { kind: 'move' };
    inTransformGesture = true;
    saveUndoSnapshot(x.layer);
    inTransformGesture = false;
    xdrag = { kind: hit.kind, h: hit.h, q0: pos, s0: { tx: x.tx, ty: x.ty, sx: x.sx, sy: x.sy, rot: x.rot } };
    // A resize keeps the opposite corner where it is.
    if (hit.kind === 'scale') xdrag.anchor = xPoint(x, -hit.h.hx * x.box.w / 2, -hit.h.hy * x.box.h / 2);
    return true;
  }

  function updateTransformGesture(pos, shift) {
    const x = xform, d = xdrag;
    if (!x || !d) return;
    const s0 = d.s0;
    if (d.kind === 'move') {
      x.tx = s0.tx + pos.x - d.q0.x;
      x.ty = s0.ty + pos.y - d.q0.y;
    } else if (d.kind === 'rotate') {
      const cx = x.px + s0.tx, cy = x.py + s0.ty;
      let rot = s0.rot + Math.atan2(pos.y - cy, pos.x - cx) - Math.atan2(d.q0.y - cy, d.q0.x - cx);
      if (shift) rot = Math.round(rot / (15 * DEG)) * 15 * DEG;
      x.rot = rot;
    } else {
      const hw = x.box.w / 2, hh = x.box.h / 2;
      const c = Math.cos(s0.rot), s = Math.sin(s0.rot);
      const dx = pos.x - d.anchor.x, dy = pos.y - d.anchor.y;
      const lx = c * dx + s * dy;          // the pointer, in the picture's own (rotated) axes
      const ly = -s * dx + c * dy;
      const bx = 2 * d.h.hx * hw, by = 2 * d.h.hy * hh;    // handle-to-anchor distance at scale 1
      let sx = s0.sx, sy = s0.sy;
      if (d.h.hx && d.h.hy) {
        if (shift) {                       // Shift on a corner: stretch freely
          sx = lx / bx;
          sy = ly / by;
        } else {                           // otherwise keep the proportions
          const ux = bx * s0.sx, uy = by * s0.sy;
          const k = (lx * ux + ly * uy) / (ux * ux + uy * uy);
          sx = s0.sx * k;
          sy = s0.sy * k;
        }
      } else if (d.h.hx) {
        sx = lx / bx;
      } else {
        sy = ly / by;
      }
      x.sx = clamp(sx, 0.02, 30);
      x.sy = clamp(sy, 0.02, 30);
      const ax = -d.h.hx * hw, ay = -d.h.hy * hh;
      x.tx = d.anchor.x - x.px - (c * x.sx * ax - s * x.sy * ay);
      x.ty = d.anchor.y - x.py - (s * x.sx * ax + c * x.sy * ay);
    }
    renderTransform();
  }

  function finishTransformGesture() {
    if (!xdrag) return;
    xdrag = null;
    if (xform && !xform.empty) {
      xform.rot = normalizeDeg(xform.rot / DEG) * DEG;
      syncTransformSliders();
    }
    scheduleAutoSave();
  }

  // The Scale and Rotate sliders edit the same placement as the handles do.
  let sliderGesture = false;
  function onTransformSlider(apply) {
    const x = xform;
    if (!x || x.empty) return;
    if (!sliderGesture) {
      sliderGesture = true;
      inTransformGesture = true;
      saveUndoSnapshot(x.layer);
      inTransformGesture = false;
    }
    apply(x);
    renderTransform();
  }
  scaleSlider.addEventListener('input', () => onTransformSlider((x) => { x.sx = x.sy = +scaleSlider.value / 100; }));
  rotateSlider.addEventListener('input', () => onTransformSlider((x) => { x.rot = +rotateSlider.value * DEG; }));
  [scaleSlider, rotateSlider].forEach((el) => el.addEventListener('change', () => {
    sliderGesture = false;
    scheduleAutoSave();
  }));

  // Arrow keys nudge the picture; a burst of presses is one undo step.
  let nudgeTimer = null;
  function nudgeTransform(dx, dy) {
    const x = xform;
    if (!x || x.empty) return;
    if (!nudgeTimer) {
      inTransformGesture = true;
      saveUndoSnapshot(x.layer);
      inTransformGesture = false;
    }
    clearTimeout(nudgeTimer);
    nudgeTimer = setTimeout(() => { nudgeTimer = null; scheduleAutoSave(); }, 600);
    x.tx += dx;
    x.ty += dy;
    renderTransform();
  }

  // ---- Brush strokes ----
  // A stroke is drawn at full strength on a canvas of its own (just above the active
  // layer), shown at the brush's opacity, and only added to the layer when you let go.
  // So the overlapping parts of one stroke never pile up into darker beads, a pen's
  // pressure can vary the width, and the line curves smoothly through the samples.
  let stroke = null;     // { canvas, ctx, layer, pts: [{ x, y, w }] }

  // Pens report pressure; a mouse is treated as steady.
  function strokeWidth(e) {
    return e.pointerType === 'pen' && e.pressure > 0 ? brushSize * (0.2 + 0.8 * e.pressure) : brushSize;
  }

  function beginStroke(layer, pos, e) {
    const canvas = document.createElement('canvas');
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    canvas.style.pointerEvents = 'none';
    canvas.style.opacity = String((layer.opacity / 100) * (opacity / 100));
    canvas.style.mixBlendMode = layer.blend === 'normal' ? '' : layer.blend;
    if (!layer.visible) canvas.style.display = 'none';
    stage.insertBefore(canvas, (layer.view || layer.canvas).nextSibling);
    const sctx = canvas.getContext('2d');
    sctx.lineCap = 'round';
    sctx.lineJoin = 'round';
    sctx.fillStyle = color;
    sctx.strokeStyle = color;
    const w = strokeWidth(e);
    stroke = { canvas, ctx: sctx, layer, pts: [{ x: pos.x, y: pos.y, w }] };
    sctx.beginPath();
    sctx.arc(pos.x, pos.y, w / 2, 0, Math.PI * 2);
    sctx.fill();
  }

  function extendStroke(e) {
    if (!stroke) return;
    // The browser batches fast pointer moves; the batch has the points in between.
    const batch = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const ev of batch.length ? batch : [e]) {
      const p = getPos(ev);
      const last = stroke.pts[stroke.pts.length - 1];
      if (Math.hypot(p.x - last.x, p.y - last.y) < 0.6) continue;      // ignore jitter
      stroke.pts.push({ x: p.x, y: p.y, w: strokeWidth(ev) });
      paintStroke();
    }
  }

  // The newest piece: a curve from the middle of the last two samples to the middle of
  // the next two, bending towards the sample between them (corners round off).
  function paintStroke() {
    const { ctx: c, pts } = stroke;
    const n = pts.length;
    if (n < 2) return;
    const mid = (p, q) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
    const ctrl = pts[n - 2];
    const from = n >= 3 ? mid(pts[n - 3], ctrl) : pts[0];
    const to = mid(ctrl, pts[n - 1]);
    c.lineWidth = ctrl.w;
    c.beginPath();
    c.moveTo(from.x, from.y);
    c.quadraticCurveTo(ctrl.x, ctrl.y, to.x, to.y);
    c.stroke();
  }

  // Finishes the line and lays the whole stroke onto its layer at the brush opacity.
  function endStroke() {
    const s = stroke;
    if (!s) return;
    stroke = null;
    const n = s.pts.length;
    if (n >= 2) {
      const last = s.pts[n - 1], prev = s.pts[n - 2];
      s.ctx.lineWidth = last.w;
      s.ctx.beginPath();
      s.ctx.moveTo((prev.x + last.x) / 2, (prev.y + last.y) / 2);
      s.ctx.lineTo(last.x, last.y);
      s.ctx.stroke();
    }
    const target = s.layer.ctx;
    target.globalAlpha = opacity / 100;
    target.drawImage(s.canvas, 0, 0);
    target.globalAlpha = 1;
    s.canvas.remove();
  }

  // ---- Pointer events ----
  overlayCanvas.addEventListener('pointerdown', (e) => {
    const layer = getActiveLayer();
    if (!layer || !projectReady) return;
    try { overlayCanvas.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
    const pos = getPos(e);
    startX = pos.x; startY = pos.y; lastX = pos.x; lastY = pos.y;

    if (currentTool === 'eyedropper') {
      pickColor(Math.floor(pos.x), Math.floor(pos.y));
      return;
    }

    if (layer.locked) {
      lockedToast();
      return;
    }

    if (currentTool === 'move') {
      if (beginTransformGesture(pos)) {
        isDrawing = true;
        overlayCanvas.classList.add('dragging');
      }
      return;
    }

    saveUndoSnapshot(layer);
    isDrawing = true;

    if (currentTool === 'brush') {
      beginStroke(layer, pos, e);
    } else if (currentTool === 'eraser') {
      drawDot(layer.ctx, pos.x, pos.y, true);
      requestViewRefresh(layer);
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
    const pos = getPos(e);
    if (!isDrawing) {
      if (currentTool === 'move') updateTransformCursor(pos);
      return;
    }
    const layer = getActiveLayer();
    if (!layer) return;

    if (currentTool === 'brush') {
      extendStroke(e);
    } else if (currentTool === 'eraser') {
      drawLineSeg(layer.ctx, lastX, lastY, pos.x, pos.y, true);
      lastX = pos.x; lastY = pos.y;
      requestViewRefresh(layer);
    } else if (currentTool === 'line' || currentTool === 'rect' || currentTool === 'ellipse') {
      clearOverlay();
      drawShape(overlayCtx, currentTool, startX, startY, pos.x, pos.y);
    } else if (currentTool === 'move') {
      updateTransformGesture(pos, e.shiftKey);
    }
  });

  function finishPointer(e) {
    if (!isDrawing) return;
    isDrawing = false;
    overlayCanvas.classList.remove('dragging');
    endStroke();          // a brush stroke is laid down even if the tool was switched mid-stroke
    if (currentTool === 'move') {
      finishTransformGesture();
      return;
    }
    const layer = getActiveLayer();
    if (!layer) return;
    const pos = getPos(e);

    if (currentTool === 'line' || currentTool === 'rect' || currentTool === 'ellipse') {
      clearOverlay();
      drawShape(layer.ctx, currentTool, startX, startY, pos.x, pos.y);
    }
    scheduleAutoSave();
  }
  window.addEventListener('pointerup', finishPointer);
  window.addEventListener('pointercancel', finishPointer);

  // ---- Keyboard shortcuts ----
  const toolKeys = { b: 'brush', e: 'eraser', l: 'line', r: 'rect', o: 'ellipse', g: 'fill', i: 'eyedropper', t: 'text', v: 'move' };
  document.addEventListener('keydown', (e) => {
    const tag = document.activeElement.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const key = e.key.toLowerCase();
    const mod = e.ctrlKey || e.metaKey;

    if (mod && key === 'z' && !e.shiftKey) {
      e.preventDefault();
      undo();
      return;
    }
    if (mod && (key === 'y' || (e.shiftKey && key === 'z'))) {
      e.preventDefault();
      redo();
      return;
    }
    if (mod && key === 'j') {            // duplicate the layer
      e.preventDefault();
      const layer = getActiveLayer();
      if (layer) duplicateLayer(layer.id);
      return;
    }
    if (mod && key === 'e') {            // merge it down
      e.preventDefault();
      const layer = getActiveLayer();
      if (layer) mergeDown(layer.id);
      return;
    }
    if (mod || e.altKey) return;         // leave the browser's own shortcuts alone

    if (key === '[' || key === ']') {    // smaller / bigger brush
      const slider = document.getElementById('sizeSlider');
      slider.value = clamp(+slider.value + (key === ']' ? 5 : -5), +slider.min, +slider.max);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (currentTool === 'move' && key.startsWith('arrow') && xform && !xform.empty) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      nudgeTransform(key === 'arrowleft' ? -step : key === 'arrowright' ? step : 0,
        key === 'arrowup' ? -step : key === 'arrowdown' ? step : 0);
      return;
    }
    const tool = toolKeys[key];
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
      // A texture chosen in AI Draw goes along as a setting (changeable here).
      if (item.texture && window.AuraTexture) {
        layer.texture = window.AuraTexture.clean(item.texture);
        if (layer.texture) ensureView(layer);
      }
      added++;
    }
    if (!added) return;
    renderLayersList();
    scheduleAutoSave();
    window.showToast(added === 1 ? t('importedOne') : t('importedMany').replace('{n}', added), 'success');
  }

  // js/gif.js reads the layers through this instead of owning them.
  window.AuraStudio = { WIDTH, HEIGHT, getLayers: () => layers };

  setSaveStatus(t('loadingDrawing'), '');
  let canvasInitialized = false;
  firebase.auth().onAuthStateChanged(async (user) => {
    if (!user || canvasInitialized) return;
    canvasInitialized = true;
    await loadProject();
    try { await importHandoff(); } catch (err) { console.error('Could not import from AI Draw:', err); }
  });
})();
