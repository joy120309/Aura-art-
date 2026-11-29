// The GIF page: pictures (uploaded, generated, or sent over from AI Draw) become
// layers you can move, resize, rotate and animate, then export as a looping GIF.
(() => {
  const t = window.AuraI18n.t;
  const core = window.GifCore;
  if (!core || !window.GifEnc) return;
  const $ = (id) => document.getElementById(id);
  const { W, H, MOTIONS, NO_STRENGTH, STILL, POOL } = core;

  const SRC_W = 1800;          // layer pictures are kept at 2x, so zooming in stays sharp
  const SRC_H = 1200;
  const MAX_LAYERS = 12;
  const LAYERED_EXTRA = 5;     // a layered AI picture adds a background plus up to 4 elements
  const REQUEST_TIMEOUT_MS = 175000;

  const stage = $('gpStage');
  const ctx = stage.getContext('2d');
  const frameEl = $('gpFrame');
  const emptyEl = $('gpEmpty');
  const resultImg = $('gpResult');
  const fileInput = $('gpFile');
  const layerList = $('gpLayers');
  const inspector = $('gpInspector');
  const scaleEl = $('gpScale'), scaleVal = $('gpScaleVal');
  const rotateEl = $('gpRotate'), rotateVal = $('gpRotateVal');
  const opacityEl = $('gpOpacity'), opacityVal = $('gpOpacityVal');
  const motionEl = $('gpMotion'), speedEl = $('gpSpeed'), strengthEl = $('gpStrength');
  const durationEl = $('gpDuration'), durationVal = $('gpDurationVal');
  const fpsEl = $('gpFps'), sizeEl = $('gpSize');
  const makeBtn = $('gpMakeBtn'), backBtn = $('gpBackBtn'), downloadLink = $('gpDownload');
  const editView = $('gpEdit'), doneView = $('gpDone');
  const bar = $('gpBar'), barFill = bar.firstElementChild;
  const statusEl = $('gpStatus');
  const playBtn = $('gpPlayBtn');
  const promptEl = $('gpPrompt'), layeredEl = $('gpLayered');
  const generateBtn = $('gpGenerateBtn'), genStatus = $('gpGenStatus');
  const blendEl = $('gpBlend'), flipHBtn = $('gpFlipH'), flipVBtn = $('gpFlipV');
  const textBtn = $('gpTextBtn'), textBox = $('gpTextBox'), textValue = $('gpTextValue');
  const textColor = $('gpTextColor'), textFont = $('gpTextFont'), textOutline = $('gpTextOutline');
  const postBtn = $('gpPostBtn');
  const textureEl = $('gpTexture'), textureControls = $('gpTextureControls');
  const textureAmountEl = $('gpTextureAmount'), textureAmountVal = $('gpTextureAmountVal');
  const textureScaleEl = $('gpTextureScale'), textureScaleVal = $('gpTextureScaleVal');

  const layers = [];           // back to front
  let nextId = 1;
  let selectedId = null;
  let seconds = 3;
  let fps = 15;
  let startedAt = performance.now();
  let frozen = null;           // null while the preview runs; otherwise the time (0..1) it is held at
  let userPaused = false;
  let dragging = null;
  let dirty = true;
  let busy = false;
  let generating = false;
  let cancelled = false;
  let resultUrl = null;
  let resultBlob = null;       // the GIF on screen, kept for posting it
  let projectReady = false;    // the saved project has been looked for; nothing is saved before that
  const BLEND_MODES = ['normal', 'multiply', 'screen', 'overlay', 'soft-light', 'hard-light',
    'darken', 'lighten', 'color-dodge', 'color-burn', 'difference', 'exclusion'];
  const newKey = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

  const authReady = new Promise((resolve) => {
    const stop = firebase.auth().onAuthStateChanged((user) => {
      if (user) { stop(); resolve(user); }
    });
  });

  // ---------- Small helpers ----------
  const selected = () => layers.find((l) => l.id === selectedId) || null;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const fillRange = (el) => el.style.setProperty('--fill', ((el.value - el.min) / (el.max - el.min)) * 100 + '%');
  const motionLabel = (m) => t('motion' + m[0].toUpperCase() + m.slice(1));

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  }

  function srcCanvas() {
    const c = document.createElement('canvas');
    c.width = SRC_W;
    c.height = SRC_H;
    return c;
  }

  // A picture, fitted whole inside the layer canvas.
  function canvasFromImage(img) {
    const c = srcCanvas();
    const s = Math.min(SRC_W / img.naturalWidth, SRC_H / img.naturalHeight);
    const w = img.naturalWidth * s;
    const h = img.naturalHeight * s;
    const cx = c.getContext('2d');
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(img, (SRC_W - w) / 2, (SRC_H - h) / 2, w, h);
    return c;
  }

  // Trims a cut-out to what is drawn and fits it into the box the plan gave it.
  function placeElement(img, box) {
    const src = document.createElement('canvas');
    src.width = img.naturalWidth;
    src.height = img.naturalHeight;
    const sctx = src.getContext('2d', { willReadFrequently: true });
    sctx.drawImage(img, 0, 0);
    const data = sctx.getImageData(0, 0, src.width, src.height);
    const px = data.data;
    let minX = src.width, minY = src.height, maxX = -1, maxY = -1;
    for (let y = 0, i = 0; y < src.height; y++) {
      for (let x = 0; x < src.width; x++, i += 4) {
        const a = px[i + 3];
        if (a < 10) { px[i + 3] = 0; continue; }   // stray specks of near-transparent noise
        if (a >= 235) px[i + 3] = 255;             // cut-outs come back very slightly see-through
        if (a > 24) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    sctx.putImageData(data, 0, 0);
    const sw = maxX - minX + 1;
    const sh = maxY - minY + 1;
    const bx = box.x * SRC_W, by = box.y * SRC_H, bw = box.w * SRC_W, bh = box.h * SRC_H;
    const scale = Math.min(bw / sw, bh / sh, 2);
    const dw = sw * scale, dh = sh * scale;
    const out = srcCanvas();
    const octx = out.getContext('2d');
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(src, minX, minY, sw, sh, bx + (bw - dw) / 2, by + (bh - dh) / 2, dw, dh);
    return out;
  }

  function makeThumb(canvas, box) {
    const thumb = document.createElement('canvas');
    thumb.width = 108;
    thumb.height = 72;
    const sx = canvas.width / W, sy = canvas.height / H;
    const fit = Math.min(thumb.width / box.w, thumb.height / box.h);
    const tctx = thumb.getContext('2d');
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(canvas, box.x * sx, box.y * sy, box.w * sx, box.h * sy,
      (thumb.width - box.w * fit) / 2, (thumb.height - box.h * fit) / 2, box.w * fit, box.h * fit);
    return thumb.toDataURL('image/png');
  }

  function toast(key, kind) {
    window.showToast(t(key), kind || '');
  }

  // ---------- Layers ----------
  function addLayer(name, canvas, scale = 1) {
    const pivot = core.contentBox(canvas);
    const layer = {
      id: nextId++,
      name,
      canvas,
      visible: true,
      opacity: 100,
      blend: 'normal',
      texture: null,         // { id, amount, scale }: see js/textures.js
      view: null,            // with a texture: the picture as drawn (the layer's own pixels stay as they are)
      cfg: { ...STILL },
      pivot,
      base: { dx: 0, dy: 0, scale, rot: 0, flipX: false, flipY: false },
      thumb: makeThumb(canvas, pivot.box),
      blobKey: newKey(),     // names the picture when the project is saved
      text: null,            // { value, color, font, outline } for a text layer
      ai: false              // made with AI (the gallery shows a badge)
    };
    layers.push(layer);
    return layer;
  }

  const layerName = (file) => (file.name || '').replace(/\.[^.]+$/, '').slice(0, 30) || `${t('layer')} ${nextId}`;

  // The first picture gets a gentle camera push-in; later ones a motion each.
  function defaultCfg(isFirst, movingCount) {
    return isFirst ? { motion: 'zoom', speed: 1, strength: 30 } : { ...POOL[movingCount % POOL.length] };
  }

  function layersChanged() {
    renderLayers();
    syncInspector();
    dirty = true;
  }

  function select(id) {
    selectedId = id;
    layersChanged();
  }

  function removeLayer(id) {
    const i = layers.findIndex((l) => l.id === id);
    if (i < 0) return;
    layers.splice(i, 1);
    if (selectedId === id) selectedId = layers.length ? layers[Math.min(i, layers.length - 1)].id : null;
    layersChanged();
  }

  function moveLayer(id, step) {
    const i = layers.findIndex((l) => l.id === id);
    const j = i + step;
    if (i < 0 || j < 0 || j >= layers.length) return;
    [layers[i], layers[j]] = [layers[j], layers[i]];
    layersChanged();
  }

  function duplicateLayer(id) {
    const source = layers.find((l) => l.id === id);
    if (!source) return;
    if (layers.length >= MAX_LAYERS) { window.showToast(t('gpLimit').replace('{n}', MAX_LAYERS), 'error'); return; }
    const canvas = srcCanvas();
    canvas.getContext('2d').drawImage(source.canvas, 0, 0);
    const copy = addLayer(`${source.name} ${t('layerCopySuffix')}`.slice(0, 30), canvas, source.base.scale);
    copy.blobKey = source.blobKey;                       // the same picture, stored once
    copy.visible = source.visible;
    copy.opacity = source.opacity;
    copy.blend = source.blend;
    copy.cfg = { ...source.cfg };
    copy.base = { ...source.base, dx: source.base.dx + 30, dy: source.base.dy + 30 };
    copy.text = source.text ? { ...source.text } : null;
    copy.ai = source.ai;
    copy.texture = source.texture ? { ...source.texture } : null;
    refreshView(copy);
    layers.splice(layers.indexOf(copy), 1);              // right above the original
    layers.splice(layers.indexOf(source) + 1, 0, copy);
    selectedId = copy.id;
    layersChanged();
  }

  // ---------- Text layers ----------
  const TEXT_FONTS = {
    bold: { family: 'Impact, "Arial Black", Haettenschweiler, "Malgun Gothic", "Apple SD Gothic Neo", sans-serif', weight: 400 },
    clean: { family: 'Inter, "Segoe UI", "Malgun Gothic", "Apple SD Gothic Neo", Arial, sans-serif', weight: 700 },
    serif: { family: 'Georgia, "Times New Roman", Batang, "Apple Myungjo", serif', weight: 700 },
    hand: { family: '"Comic Sans MS", "Segoe Print", "Bradley Hand", "Malgun Gothic", cursive', weight: 700 },
    mono: { family: 'Consolas, "Courier New", "Malgun Gothic", monospace', weight: 700 }
  };

  const CJK = /[぀-ヿ㐀-鿿가-힯]/;

  function lightness(hex) {
    const n = parseInt(String(hex).slice(1), 16) || 0;
    return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  }

  // The words drawn big on a see-through layer picture (the layer's own scale shrinks them).
  function renderText(spec) {
    const c = srcCanvas();
    const x = c.getContext('2d');
    let font = TEXT_FONTS[spec.font] || TEXT_FONTS.bold;
    // The heavy Latin faces have no Korean, Japanese or Chinese letters, and the fallback
    // would come out thin: use a real bold CJK face for those.
    if (CJK.test(spec.value) && font.weight < 700) {
      font = { family: '"Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", "Yu Gothic", "Microsoft YaHei", sans-serif', weight: 800 };
    }
    const lines = String(spec.value || '').split('\n').slice(0, 4);
    let size = 200;
    const setFont = () => { x.font = `${font.weight} ${size}px ${font.family}`; };
    setFont();
    const widest = Math.max(1, ...lines.map((line) => x.measureText(line).width));
    if (widest > SRC_W * 0.9) {
      size = Math.max(24, Math.floor((size * SRC_W * 0.9) / widest));
      setFont();
    }
    const lineHeight = size * 1.12;
    const top = SRC_H / 2 - ((lines.length - 1) * lineHeight) / 2;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.lineJoin = 'round';
    lines.forEach((line, i) => {
      const y = top + i * lineHeight;
      if (spec.outline) {
        x.lineWidth = Math.max(6, size * 0.14);
        x.strokeStyle = lightness(spec.color) > 0.55 ? '#000000' : '#ffffff';
        x.strokeText(line, SRC_W / 2, y);
      }
      x.fillStyle = spec.color;
      x.fillText(line, SRC_W / 2, y);
    });
    return c;
  }

  function addTextLayer() {
    if (layers.length >= MAX_LAYERS) { window.showToast(t('gpLimit').replace('{n}', MAX_LAYERS), 'error'); return; }
    const spec = { value: t('gpTextDefault'), color: '#ffffff', font: 'bold', outline: true };
    const layer = addLayer(spec.value.slice(0, 30), renderText(spec));
    layer.text = spec;
    if (layers.length > 1) layer.base.dy = H * 0.32;      // a caption sits low, like in a video
    selectedId = layer.id;
    layersChanged();
    resume(true);
    textValue.focus();
    textValue.select();
  }

  function updateText(layer) {
    layer.canvas = renderText(layer.text);
    layer.pivot = core.contentBox(layer.canvas);
    layer.thumb = makeThumb(layer.canvas, layer.pivot.box);
    layer.blobKey = newKey();
    refreshView(layer);
    layer.name = (layer.text.value.split('\n')[0] || t('gpAddText')).trim().slice(0, 30) || t('gpAddText');
    renderLayers();
    dirty = true;
  }

  function renderLayers() {
    layerList.textContent = '';
    layers.slice().reverse().forEach((layer, row) => {
      const li = document.createElement('li');
      li.className = 'gp-layer' + (layer.id === selectedId ? ' selected' : '') + (layer.visible ? '' : ' off');
      const thumb = document.createElement('img');
      thumb.className = 'gp-thumb';
      thumb.src = layer.thumb;
      thumb.alt = '';
      const name = document.createElement('span');
      name.className = 'gp-layer-name';
      name.textContent = layer.name;
      const button = (icon, title, disabled, handler) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'icon-btn';
        b.title = title;
        b.disabled = disabled;
        b.innerHTML = '<span class="material-symbols-outlined"></span>';
        b.firstChild.textContent = icon;
        b.addEventListener('click', (e) => { e.stopPropagation(); handler(); });
        return b;
      };
      li.append(
        thumb, name,
        button(layer.visible ? 'visibility' : 'visibility_off', t('layerVisTitle'), false, () => { layer.visible = !layer.visible; layersChanged(); }),
        button('keyboard_arrow_up', t('gpForward'), row === 0, () => moveLayer(layer.id, 1)),
        button('keyboard_arrow_down', t('gpBackward'), row === layers.length - 1, () => moveLayer(layer.id, -1)),
        button('content_copy', t('gpDuplicateTitle'), layers.length >= MAX_LAYERS, () => duplicateLayer(layer.id)),
        button('delete', t('deleteLayerTitle'), false, () => removeLayer(layer.id))
      );
      li.addEventListener('click', () => select(layer.id));
      layerList.appendChild(li);
    });
    const hasLayers = layers.length > 0;
    emptyEl.hidden = hasLayers || busy;
    makeBtn.disabled = !layers.some((l) => l.visible) || busy;
  }

  // ---------- The selected layer ----------
  function fillMotionOptions() {
    const current = motionEl.value;
    motionEl.textContent = '';
    MOTIONS.forEach((m) => {
      const o = document.createElement('option');
      o.value = m;
      o.textContent = motionLabel(m);
      motionEl.appendChild(o);
    });
    motionEl.value = current || 'none';
  }

  function syncInspector() {
    const layer = selected();
    inspector.hidden = !layer;
    if (!layer) return;
    scaleEl.value = Math.round(layer.base.scale * 100);
    rotateEl.value = Math.round((layer.base.rot * 180) / Math.PI);
    opacityEl.value = layer.opacity;
    motionEl.value = layer.cfg.motion;
    speedEl.value = String(layer.cfg.speed);
    strengthEl.value = layer.cfg.strength;
    scaleVal.textContent = scaleEl.value + '%';
    rotateVal.textContent = rotateEl.value + '°';
    opacityVal.textContent = opacityEl.value + '%';
    strengthEl.hidden = NO_STRENGTH.has(layer.cfg.motion);
    speedEl.hidden = layer.cfg.motion === 'none';
    [scaleEl, rotateEl, opacityEl, strengthEl].forEach(fillRange);
    blendEl.value = layer.blend || 'normal';
    flipHBtn.classList.toggle('on', !!layer.base.flipX);
    flipVBtn.classList.toggle('on', !!layer.base.flipY);
    textureEl.value = layer.texture ? layer.texture.id : 'none';
    textureControls.hidden = !layer.texture;
    if (layer.texture) {
      textureAmountEl.value = layer.texture.amount;
      textureScaleEl.value = layer.texture.scale;
      textureAmountVal.textContent = layer.texture.amount + '%';
      textureScaleVal.textContent = layer.texture.scale + '%';
      fillRange(textureAmountEl);
      fillRange(textureScaleEl);
    }
    textBox.hidden = !layer.text;
    if (layer.text) {
      if (document.activeElement !== textValue) textValue.value = layer.text.value;
      textColor.value = layer.text.color;
      textFont.value = layer.text.font;
      textOutline.checked = !!layer.text.outline;
    }
  }

  scaleEl.addEventListener('input', () => {
    const layer = selected();
    if (!layer) return;
    layer.base.scale = scaleEl.value / 100;
    scaleVal.textContent = scaleEl.value + '%';
    fillRange(scaleEl);
    dirty = true;
  });
  rotateEl.addEventListener('input', () => {
    const layer = selected();
    if (!layer) return;
    layer.base.rot = (rotateEl.value * Math.PI) / 180;
    rotateVal.textContent = rotateEl.value + '°';
    fillRange(rotateEl);
    dirty = true;
  });
  opacityEl.addEventListener('input', () => {
    const layer = selected();
    if (!layer) return;
    layer.opacity = Number(opacityEl.value);
    opacityVal.textContent = opacityEl.value + '%';
    fillRange(opacityEl);
    dirty = true;
  });
  blendEl.addEventListener('change', () => {
    const layer = selected();
    if (layer) {
      layer.blend = BLEND_MODES.includes(blendEl.value) ? blendEl.value : 'normal';
      dirty = true;
    }
    blendEl.blur();
  });
  // ---------- Textures ----------
  function refreshView(layer) {
    if (!layer.texture) {
      layer.view = null;
      return;
    }
    if (!layer.view) layer.view = document.createElement('canvas');
    window.AuraTexture.renderInto(layer.view, layer.canvas, layer.texture);
  }

  textureEl.addEventListener('change', () => {
    const layer = selected();
    if (!layer) return;
    layer.texture = window.AuraTexture.defaults(textureEl.value);
    refreshView(layer);
    syncInspector();
    dirty = true;
    textureEl.blur();
  });

  // Dragging a slider redraws at most once per frame (a big picture takes a moment).
  let textureQueued = false;
  function onTextureSlider() {
    const layer = selected();
    if (!layer || !layer.texture) return;
    layer.texture = window.AuraTexture.clean({ ...layer.texture, amount: +textureAmountEl.value, scale: +textureScaleEl.value });
    textureAmountVal.textContent = layer.texture.amount + '%';
    textureScaleVal.textContent = layer.texture.scale + '%';
    fillRange(textureAmountEl);
    fillRange(textureScaleEl);
    if (textureQueued) return;
    textureQueued = true;
    requestAnimationFrame(() => {
      textureQueued = false;
      const current = selected();
      if (current) { refreshView(current); dirty = true; }
    });
  }
  [textureAmountEl, textureScaleEl].forEach((el) => el.addEventListener('input', onTextureSlider));

  [[flipHBtn, 'flipX'], [flipVBtn, 'flipY']].forEach(([button, key]) => button.addEventListener('click', () => {
    const layer = selected();
    if (!layer) return;
    layer.base[key] = !layer.base[key];
    syncInspector();
    dirty = true;
  }));
  const onTextEdit = () => {
    const layer = selected();
    if (!layer || !layer.text) return;
    layer.text = { value: textValue.value, color: textColor.value, font: textFont.value, outline: textOutline.checked };
    updateText(layer);
  };
  [[textValue, 'input'], [textColor, 'input'], [textFont, 'change'], [textOutline, 'change']]
    .forEach(([el, type]) => el.addEventListener(type, onTextEdit));
  textBtn.addEventListener('click', addTextLayer);

  motionEl.addEventListener('change', () => {
    const layer = selected();
    if (!layer) return;
    layer.cfg.motion = motionEl.value;
    syncInspector();
    resume(true);
  });
  speedEl.addEventListener('change', () => {
    const layer = selected();
    if (layer) layer.cfg.speed = Number(speedEl.value);
  });
  strengthEl.addEventListener('input', () => {
    const layer = selected();
    if (!layer) return;
    layer.cfg.strength = Number(strengthEl.value);
    fillRange(strengthEl);
  });

  // ---------- Looks ----------
  function randomCfg(layer) {
    if (core.covers(layer)) {
      const cameras = ['zoom', 'pan', 'shake'];
      return { motion: cameras[Math.floor(Math.random() * cameras.length)], speed: 1, strength: 25 + Math.round(Math.random() * 25) };
    }
    const pick = POOL[Math.floor(Math.random() * POOL.length)];
    return { motion: pick.motion, speed: Math.random() < 0.4 ? 2 : 1, strength: 25 + Math.round(Math.random() * 35) };
  }

  function applyLook(name, only) {
    const shown = (only || layers).filter((l) => l.visible);
    const n = shown.length;
    if (!n) return;
    let moving = 0;
    shown.forEach((layer, i) => {
      const depth = n > 1 ? i / (n - 1) : 1;      // 0 = the back, 1 = the front
      switch (name) {
        case 'zoom': layer.cfg = { motion: 'zoom', speed: 1, strength: n === 1 ? 35 : Math.round(30 + 30 * depth) }; break;
        case 'pan': layer.cfg = { motion: 'pan', speed: 1, strength: 35 }; break;
        // Nearer layers travel further than far ones: a cheap fake of depth.
        case 'parallax': layer.cfg = { motion: 'pan', speed: 1, strength: n === 1 ? 40 : Math.round(15 + 55 * depth) }; break;
        case 'shake': layer.cfg = { motion: 'shake', speed: 1, strength: 30 }; break;
        case 'float':
          layer.cfg = core.covers(layer) ? { ...STILL } : { ...POOL[moving++ % POOL.length] };
          break;
        default: layer.cfg = randomCfg(layer);
      }
    });
    if (name === 'float' && !moving) shown[shown.length - 1].cfg = { motion: 'zoom', speed: 1, strength: 25 };
    syncInspector();
    resume(true);
  }

  $('gpLooks').addEventListener('click', (e) => {
    const button = e.target.closest('.gp-look');
    if (button) applyLook(button.dataset.look);
  });

  // ---------- The stage ----------
  const now01 = () => (frozen !== null ? frozen : (((performance.now() - startedAt) / 1000) / seconds) % 1);

  function pause() {
    if (frozen === null) frozen = now01();
  }

  // `restart`: begin the loop from its start (after a change of motion or length).
  function resume(restart) {
    if (userPaused) { dirty = true; return; }
    if (restart || frozen === null) startedAt = performance.now();
    else startedAt = performance.now() - frozen * seconds * 1000;
    frozen = null;
  }

  function setUserPaused(on) {
    userPaused = on;
    if (on) pause(); else resume(false);
    $('gpPlayIcon').textContent = on ? 'play_arrow' : 'pause';
    const key = on ? 'gpPlay' : 'gpPause';
    $('gpPlayLabel').setAttribute('data-i18n', key);
    $('gpPlayLabel').textContent = t(key);
    dirty = true;
  }

  function drawOutline(time) {
    const layer = selected();
    if (!layer || !layer.visible) return;
    const pts = core.corners(layer, time);
    const k = stage.width / W;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.lineJoin = 'round';
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x * k, p.y * k) : ctx.moveTo(p.x * k, p.y * k)));
    ctx.closePath();
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.stroke();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#0a84ff';
    ctx.setLineDash([10, 7]);
    ctx.stroke();
    ctx.restore();
  }

  function frame() {
    requestAnimationFrame(frame);
    if (busy || !resultImg.hidden) return;
    if (frozen !== null && !dirty) return;
    dirty = false;
    const time = now01();
    core.drawFrame(ctx, stage.width, stage.height, layers, time);
    drawOutline(time);
  }
  requestAnimationFrame(frame);

  function stagePoint(e) {
    const r = stage.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  }

  stage.addEventListener('pointerdown', (e) => {
    if (busy || !layers.length) return;
    const p = stagePoint(e);
    pause();                                         // freeze the pose being grabbed
    const hit = core.hitTest(layers, p.x, p.y, frozen);
    selectedId = hit ? hit.id : null;
    layersChanged();
    if (hit) {
      dragging = { layer: hit, x: p.x, y: p.y, dx: hit.base.dx, dy: hit.base.dy };
      stage.setPointerCapture(e.pointerId);
      stage.classList.add('dragging');
    } else if (!userPaused) {
      resume(false);
    }
  });
  stage.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const p = stagePoint(e);
    dragging.layer.base.dx = dragging.dx + (p.x - dragging.x);
    dragging.layer.base.dy = dragging.dy + (p.y - dragging.y);
    dirty = true;
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = null;
    stage.classList.remove('dragging');
    if (!userPaused) resume(false);
  };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  document.addEventListener('keydown', (e) => {
    if (!selected() || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeLayer(selectedId);
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {   // duplicate
      e.preventDefault();
      duplicateLayer(selectedId);
    }
  });

  playBtn.addEventListener('click', () => setUserPaused(!userPaused));

  // ---------- Adding pictures ----------
  async function addFiles(fileList) {
    const files = Array.from(fileList).filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(f.name));
    if (!files.length) {
      toast('aiErrFile', 'error');
      return;
    }
    let added = 0;
    for (const file of files) {
      if (layers.length >= MAX_LAYERS) { window.showToast(t('gpLimit').replace('{n}', MAX_LAYERS), 'error'); break; }
      const url = URL.createObjectURL(file);
      try {
        const img = await loadImage(url);
        const first = layers.length === 0;
        const moving = layers.filter((l) => l.cfg.motion !== 'none').length;
        // Later pictures start smaller, so what is underneath stays visible.
        const layer = addLayer(layerName(file), canvasFromImage(img), first ? 1 : 0.55);
        layer.cfg = defaultCfg(first, moving);
        selectedId = layer.id;
        added++;
      } catch (e) { /* not a picture the browser can read: skipped */ } finally {
        URL.revokeObjectURL(url);
      }
    }
    if (!added) toast('aiErrFile', 'error');
    layersChanged();
    resume(true);
  }

  $('gpAddBtn').addEventListener('click', () => fileInput.click());
  emptyEl.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });

  // A picture can be dropped (or pasted) anywhere on the page.
  const hasFiles = (e) => !!e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
  ['dragenter', 'dragover'].forEach((type) => document.addEventListener(type, (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    frameEl.classList.add('drag');
  }));
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) frameEl.classList.remove('drag'); });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    frameEl.classList.remove('drag');
    if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
  });
  document.addEventListener('paste', (e) => {
    if (e.clipboardData && e.clipboardData.files && e.clipboardData.files.length) addFiles(e.clipboardData.files);
  });

  // ---------- Generate with AI ----------
  function errorMessage(code, retryAfter) {
    switch (code) {
      case 'empty': return t('aiErrEmpty');
      case 'blocked': return t('aiErrBlocked');
      case 'busy': return t('aiErrBusy');
      case 'rate_limited':
        // A daily limit can mean hours of waiting; "540 min" would read badly.
        return (retryAfter || 0) >= 5400
          ? t('aiErrRateHours').replace('{n}', Math.ceil(retryAfter / 3600))
          : t('aiErrRate').replace('{n}', Math.max(1, Math.ceil((retryAfter || 60) / 60)));
      case 'capacity': return t('aiErrCapacity');
      case 'auth': return t('aiErrAuth');
      case 'network': return t('aiErrNetwork');
      default: return t('aiErrGeneric');
    }
  }

  // The little "N images left" line under the Generate button (hidden when there is no limit).
  const allowanceEl = $('gpAllowance');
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

  function setGenerating(on) {
    generating = on;
    generateBtn.disabled = on;
    generateBtn.classList.toggle('busy', on);
    $('gpGenerateIcon').textContent = on ? 'progress_activity' : 'auto_awesome';
    $('gpGenerateIcon').classList.toggle('icon-fill', !on);
    const key = on ? 'gpGenerating' : 'gpGenerate';
    $('gpGenerateLabel').setAttribute('data-i18n', key);
    $('gpGenerateLabel').textContent = t(key);
  }

  async function generate() {
    if (generating || busy) return;
    const prompt = promptEl.value.trim();
    const layered = layeredEl.checked;
    genStatus.textContent = '';
    genStatus.className = 'ai-status';
    if (!prompt) {
      genStatus.textContent = t('aiErrEmpty');
      genStatus.className = 'ai-status error';
      promptEl.focus();
      return;
    }
    if (layers.length + (layered ? LAYERED_EXTRA : 1) > MAX_LAYERS) {
      window.showToast(t('gpLimit').replace('{n}', MAX_LAYERS), 'error');
      return;
    }
    setGenerating(true);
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
          body: JSON.stringify({ prompt, ratio: 'landscape', quality: 'standard', lang: window.AuraI18n.getLang() }),
          signal: controller.signal
        });
      } catch (e) {
        throw Object.assign(new Error('network'), { code: 'network' });
      }
      let data = null;
      try { data = await response.json(); } catch (e) { /* not JSON */ }
      const ok = response.ok && data && (layered ? data.background && data.elements : data.image);
      if (!ok) {
        throw Object.assign(new Error('failed'), {
          code: (data && data.code) || (response.status === 401 ? 'auth' : 'failed'),
          retryAfter: Number(response.headers.get('Retry-After')) || (data && data.retry_after)
        });
      }

      showAllowance(data.allowance);
      const wasEmpty = layers.length === 0;
      if (layered) {
        const images = await Promise.all([data.background.image, ...data.elements.map((el) => el.image)].map(loadImage));
        const bg = addLayer(t('background'), canvasFromImage(images[0]));
        bg.ai = true;
        selectedId = bg.id;
        data.elements.forEach((el, i) => {
          const canvas = placeElement(images[i + 1], el.box);
          if (canvas) {
            const piece = addLayer(el.name, canvas);
            piece.ai = true;
            selectedId = piece.id;
          }
        });
        layersChanged();
        // A layered picture is made for parallax; tell the user nothing, just show it moving.
        const added = layers.slice(-(data.elements.length + 1));
        if (wasEmpty) applyLook('parallax');
        else added.forEach((l, i) => { l.cfg = i === 0 ? { ...STILL } : { ...POOL[(i - 1) % POOL.length] }; });
      } else {
        const img = await loadImage(data.image);
        const layer = addLayer(prompt.slice(0, 30), canvasFromImage(img), wasEmpty ? 1 : 0.55);
        layer.ai = true;
        layer.cfg = defaultCfg(wasEmpty, layers.filter((l) => l.cfg.motion !== 'none').length);
        selectedId = layer.id;
        layersChanged();
      }
      resume(true);
      promptEl.value = '';
    } catch (err) {
      genStatus.textContent = errorMessage(err.code, err.retryAfter);
      genStatus.className = 'ai-status error';
      if (err.code === 'rate_limited') loadAllowance();     // the counter now reads 0
    } finally {
      clearTimeout(abortTimer);
      setGenerating(false);
    }
  }

  generateBtn.addEventListener('click', generate);
  promptEl.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      generate();
    }
  });

  // ---------- Export ----------
  const formatBytes = (bytes) => (bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB');

  function setStatus(text, kind) {
    statusEl.textContent = text;
    statusEl.className = 'gif-status' + (kind ? ' ' + kind : '');
  }

  function showEdit() {
    editView.hidden = false;
    doneView.hidden = true;
    resultImg.hidden = true;
    stage.hidden = false;
    bar.hidden = true;
    emptyEl.hidden = layers.length > 0;
    setStatus('', '');
    dirty = true;
  }

  async function makeGif() {
    if (busy || !layers.some((l) => l.visible)) return;
    busy = true;
    cancelled = false;
    const w = Number(sizeEl.value);
    const h = Math.round((w * H) / W);
    makeBtn.disabled = true;
    bar.hidden = false;
    barFill.style.width = '0%';
    setStatus(t('gifMaking'), '');
    try {
      const made = await core.exportGif({
        getLayers: () => layers,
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
      resultBlob = made.blob;
      postBtn.disabled = false;
      resultImg.src = resultUrl;
      downloadLink.href = resultUrl;
      editView.hidden = true;
      doneView.hidden = false;
      stage.hidden = true;
      resultImg.hidden = false;
      emptyEl.hidden = true;
      bar.hidden = true;
      const info = t('gifInfo')
        .replace('{size}', formatBytes(made.blob.size)).replace('{frames}', made.frames).replace('{w}', made.w).replace('{h}', made.h);
      setStatus(made.blob.size > 8 * 1048576 ? info + '\n' + t('gifLarge') : info, '');
    } catch (err) {
      console.error('GIF export failed:', err);
      showEdit();
      setStatus(t('gifErr'), 'error');
    } finally {
      busy = false;
      makeBtn.disabled = !layers.some((l) => l.visible);
    }
  }

  makeBtn.addEventListener('click', makeGif);
  backBtn.addEventListener('click', showEdit);
  durationEl.addEventListener('input', () => {
    seconds = Number(durationEl.value);
    durationVal.textContent = t('gifSecondsFmt').replace('{n}', seconds);
    fillRange(durationEl);
    resume(true);
  });
  fpsEl.addEventListener('change', () => { fps = Number(fpsEl.value); });

  // ---------- Post to the gallery ----------
  const POST_LIMIT = 640 * 1024;     // a post is one Firestore document (1 MiB), and base64 adds a third

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  async function postToGallery() {
    const user = firebase.auth().currentUser;
    if (!user || !resultBlob || busy) return;
    busy = true;
    postBtn.disabled = true;
    const info = statusEl.textContent;
    try {
      let blob = resultBlob;
      let w = Number(sizeEl.value);
      let frames = Math.round(seconds * fps);
      // Too big for a post? Make it smaller, then shorter, until it fits.
      for (let attempt = 0; attempt < 5 && blob.size > POST_LIMIT; attempt++) {
        const ratio = (POST_LIMIT * 0.85) / blob.size;
        if (w > 240) w = Math.max(240, Math.floor((w * Math.sqrt(ratio)) / 2) * 2);
        else frames = Math.max(8, Math.floor(frames * ratio));
        bar.hidden = false;
        barFill.style.width = '0%';
        setStatus(t('gifMaking'), '');
        const made = await core.exportGif({
          getLayers: () => layers,
          w,
          h: Math.round((w * H) / W),
          frames,
          fps,
          onProgress: (p) => { barFill.style.width = Math.round(p * 100) + '%'; },
          isCancelled: () => false
        });
        if (!made) break;
        blob = made.blob;
      }
      bar.hidden = true;
      if (blob.size > POST_LIMIT) throw Object.assign(new Error(t('gpPostTooBig')), { friendly: true });
      setStatus(t('postingStatus'), '');
      const imageUrl = await blobToDataUrl(blob);
      await firebase.firestore().collection('posts').add({
        authorUid: user.uid,
        authorEmail: user.email || '',
        imageUrl,
        usedAI: layers.some((l) => l.ai),
        isGif: true,
        likeCount: 0,
        commentCount: 0,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      window.showToast(t('postedStatus'), 'success');
    } catch (err) {
      console.error('Could not post the GIF:', err);
      window.showToast(err.friendly ? err.message : t('statusErrorPrefix') + err.message, 'error');
    } finally {
      bar.hidden = true;
      setStatus(info, '');
      busy = false;
      postBtn.disabled = false;
    }
  }

  // ---------- Keeping the project ----------
  // The layers and their settings are kept on this device (IndexedDB), so a reload or a
  // closed tab doesn't lose the work. Each picture is stored once; saving after you move
  // things around only rewrites the small settings record.
  let dbPromise = null;
  function openDb() {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        if (!window.indexedDB) { reject(new Error('IndexedDB is not available')); return; }
        const request = indexedDB.open('aura-gif', 1);
        request.onupgradeneeded = () => {
          request.result.createObjectStore('projects', { keyPath: 'uid' });
          request.result.createObjectStore('pictures');
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
  }

  const requestResult = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const transactionDone = (tx) => new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onerror = tx.onabort = () => reject(tx.error || new Error('The write was cancelled'));
  });
  // Lossless WebP where the browser can make it (PNG otherwise).
  const canvasBlob = (canvas) => new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 1));

  const storedKeys = new Set();     // pictures already in the database
  let lastSignature = '';
  let saving = false;

  function signature() {
    return JSON.stringify([seconds, fps, sizeEl.value, layers.findIndex((l) => l.id === selectedId),
      layers.map((l) => [l.blobKey, l.name, l.visible, l.opacity, l.blend, l.texture, l.cfg, l.base, l.text, l.ai])]);
  }

  async function saveProject() {
    const user = firebase.auth().currentUser;
    if (!user || !projectReady || saving) return;
    const sig = signature();
    if (sig === lastSignature) return;
    saving = true;
    try {
      const db = await openDb();
      for (const layer of layers.slice()) {
        if (storedKeys.has(layer.blobKey)) continue;
        const blob = await canvasBlob(layer.canvas);
        const tx = db.transaction('pictures', 'readwrite');
        tx.objectStore('pictures').put(blob, `${user.uid}/${layer.blobKey}`);
        await transactionDone(tx);
        storedKeys.add(layer.blobKey);
      }
      const tx = db.transaction(['projects', 'pictures'], 'readwrite');
      tx.objectStore('projects').put({
        uid: user.uid,
        savedAt: Date.now(),
        seconds,
        fps,
        size: sizeEl.value,
        selected: layers.findIndex((l) => l.id === selectedId),
        layers: layers.map((l) => ({
          key: l.blobKey, name: l.name, visible: l.visible, opacity: l.opacity, blend: l.blend, texture: l.texture,
          cfg: l.cfg, base: l.base, text: l.text, ai: l.ai
        }))
      });
      const used = new Set(layers.map((l) => l.blobKey));
      for (const key of Array.from(storedKeys)) {
        if (used.has(key)) continue;       // a picture no layer uses any more
        tx.objectStore('pictures').delete(`${user.uid}/${key}`);
        storedKeys.delete(key);
      }
      await transactionDone(tx);
      lastSignature = sig;
    } catch (err) {
      console.warn('Could not save the GIF project:', err);
    } finally {
      saving = false;
    }
  }

  const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
  const cleanCfg = (cfg) => ({
    motion: cfg && MOTIONS.includes(cfg.motion) ? cfg.motion : 'none',
    speed: [1, 2, 3].includes(Number(cfg && cfg.speed)) ? Number(cfg.speed) : 1,
    strength: clamp(num(cfg && cfg.strength, 40), 5, 100)
  });
  const cleanBase = (b) => ({
    dx: clamp(num(b && b.dx, 0), -2000, 2000),
    dy: clamp(num(b && b.dy, 0), -2000, 2000),
    scale: clamp(num(b && b.scale, 1), 0.1, 3),
    rot: num(b && b.rot, 0),
    flipX: !!(b && b.flipX),
    flipY: !!(b && b.flipY)
  });
  const cleanText = (x) => (x && typeof x.value === 'string'
    ? { value: x.value.slice(0, 120), color: /^#[0-9a-f]{6}$/i.test(x.color) ? x.color : '#ffffff', font: TEXT_FONTS[x.font] ? x.font : 'bold', outline: !!x.outline }
    : null);

  async function restoreProject() {
    const user = firebase.auth().currentUser || await authReady;
    const db = await openDb();
    const record = await requestResult(db.transaction('projects').objectStore('projects').get(user.uid));
    if (!record || !Array.isArray(record.layers) || !record.layers.length) return;
    for (const item of record.layers.slice(0, MAX_LAYERS)) {
      if (!item || typeof item.key !== 'string') continue;
      const blob = await requestResult(db.transaction('pictures').objectStore('pictures').get(`${user.uid}/${item.key}`));
      if (!(blob instanceof Blob)) continue;
      let bitmap;
      try { bitmap = await createImageBitmap(blob); } catch (e) { continue; }
      const canvas = srcCanvas();
      canvas.getContext('2d').drawImage(bitmap, 0, 0, SRC_W, SRC_H);
      if (bitmap.close) bitmap.close();
      const layer = addLayer(String(item.name || '').slice(0, 30) || `${t('layer')} ${nextId}`, canvas, 1);
      layer.blobKey = item.key;
      storedKeys.add(item.key);
      layer.visible = item.visible !== false;
      layer.opacity = clamp(num(item.opacity, 100), 0, 100);
      layer.blend = BLEND_MODES.includes(item.blend) ? item.blend : 'normal';
      layer.texture = window.AuraTexture.clean(item.texture);
      refreshView(layer);
      layer.cfg = cleanCfg(item.cfg);
      layer.base = cleanBase(item.base);
      layer.text = cleanText(item.text);
      layer.ai = !!item.ai;
    }
    if (!layers.length) return;
    seconds = clamp(Math.round(num(record.seconds, 3)), 1, 6);
    fps = [10, 15, 20].includes(Number(record.fps)) ? Number(record.fps) : 15;
    if (['450', '600', '900'].includes(String(record.size))) sizeEl.value = String(record.size);
    durationEl.value = seconds;
    durationVal.textContent = t('gifSecondsFmt').replace('{n}', seconds);
    fillRange(durationEl);
    fpsEl.value = String(fps);
    selectedId = (layers[num(record.selected, layers.length - 1)] || layers[layers.length - 1]).id;
    layersChanged();
    resume(true);
    lastSignature = signature();
    window.showToast(t('gpRestored'), 'success');
  }

  // ---------- Pictures sent over from AI Draw ----------
  async function importHandoff() {
    await authReady;
    const job = await window.AuraHandoff.take();
    if (!job || !Array.isArray(job.layers)) return;
    const before = layers.length;
    for (const item of job.layers.slice(0, MAX_LAYERS)) {
      if (!item || typeof item.url !== 'string' || !item.url.startsWith('data:image/') || layers.length >= MAX_LAYERS) continue;
      let img;
      try { img = await loadImage(item.url); } catch (e) { continue; }
      const layer = addLayer(String(item.name || '').slice(0, 30) || `${t('layer')} ${nextId}`, canvasFromImage(img));
      layer.visible = item.visible !== false;
      layer.opacity = clamp(Number(item.opacity) || 100, 0, 100);
      // A texture chosen in AI Draw goes along as a setting (changeable here).
      if (item.texture && window.AuraTexture) {
        layer.texture = window.AuraTexture.clean(item.texture);
        if (layer.texture) refreshView(layer);
      }
      layer.ai = true;
      selectedId = layer.id;
    }
    const added = layers.length - before;
    if (!added) return;
    layersChanged();
    applyLook(added > 1 ? 'parallax' : 'zoom', layers.slice(before));
    window.showToast(added === 1 ? t('importedOne') : t('importedMany').replace('{n}', added), 'success');
  }

  // ---------- Start ----------
  document.addEventListener('aura-lang-changed', () => {
    fillMotionOptions();
    renderLayers();
    syncInspector();
    durationVal.textContent = t('gifSecondsFmt').replace('{n}', seconds);
    genStatus.textContent = '';
    showAllowance(lastAllowance);
  });

  fillMotionOptions();
  renderLayers();
  syncInspector();
  fillRange(durationEl);
  loadAllowance();
  postBtn.addEventListener('click', postToGallery);
  // Your last project comes back first; a picture sent from AI Draw is added on top of it.
  restoreProject()
    // if the saved project couldn't be read, don't let an empty page overwrite it
    .catch((err) => { console.error('Could not restore the GIF project:', err); lastSignature = signature(); })
    .then(() => { projectReady = true; return importHandoff(); })
    .catch((err) => console.error('Could not import from AI Draw:', err));
  setInterval(saveProject, 1000);
  window.addEventListener('pagehide', saveProject);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveProject(); });
})();
