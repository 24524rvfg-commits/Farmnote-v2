/**
 * GoodNotes Canvas Engine — Multi-Step Undo Snapshot Integration
 */

window.CanvasEngine = class CanvasEngine {
  constructor(listContainerId, options = {}) {
    this.pagesListContainer = document.getElementById(listContainerId);
    this.viewport = document.getElementById('canvas-viewport');

    this.pages = [];
    this.pageViews = [];

    this.zoom = 1.0;
    this.activePageIndex = 0;
    this.isDrawing = false;
    this.currentPoints = [];
    this.lastPointerTime = 0;

    // Multi-touch Pinch Zoom & 2-Finger Pan states
    this.isPinching = false;
    this.initialPinchDist = 0;
    this.initialZoom = 1.0;
    this.lastMidX = undefined;
    this.lastMidY = undefined;

    // Laser pointer states
    this.laserStrokes = [];
    this.currentLaserStroke = null;
    this.laserPoints = [];
    this.laserState = 'idle';
    this.laserAlpha = 1.0;
    this.laserAnimId = null;
    this.laserActiveView = null;

    // Lasso selection, resizing & rotation states
    this.lassoPolygon = [];
    this.selectedStrokes = [];
    this.selectedImages = [];
    this.selectedTextBoxes = [];
    this.selectionBox = null;
    this.selectionAngle = 0;
    this.isDraggingSelection = false;
    this.isResizingSelection = false;
    this.isRotatingSelection = false;
    this.resizeHandle = null;
    this.dragStartPos = null;
    this.initSelectionState = null;

    // Google Lens Crop states
    this.isResizingLensBox = null;
    this.isDraggingLensBox = false;
    this.initLensBox = null;

    // Interactive Line Endpoint Adjuster state
    this.activeLineStroke = null;
    this.activeLineEndpoints = null;
    this.isAdjustingLineEndpoint = null;

    this.shapeHoldTimer = null;
    this.heldShape = null;

    this._eraserUndoCaptured = false;
    this._hasErasedSomething = false;

    this.bindKeyboardShortcuts();


    this.onBeforePageModified = options.onBeforePageModified || (() => {});
    this.onPageModified = options.onPageModified || (() => {});
    this.onBeforeMultiPageModified = options.onBeforeMultiPageModified || ((indices) => {
      if (indices && indices.length) this.onBeforePageModified(indices[0]);
    });
    this.onMultiPageModified = options.onMultiPageModified || ((indices) => {
      if (indices && indices.length) this.onPageModified(indices[0]);
    });
    this.onActivePageChanged = options.onActivePageChanged || (() => {});
    this.onZoomChanged = options.onZoomChanged || (() => {});

    this.bindViewportScroll();
    this._currentCursorStyle = null;
    this.updateCursorColor();

    // Suppress native browser context menu on canvas viewport
    if (this.viewport) {
      this.viewport.addEventListener('contextmenu', (e) => {
        if (e.target.closest('input, textarea, [contenteditable="true"]')) return;
        e.preventDefault();
        e.stopPropagation();
        return false;
      });
    }

    // Touch Drawing Mode vs Stylus Only (Palm Rejection)
    this.touchDrawingEnabled = localStorage.getItem('farmnotes_touch_drawing') === 'true';
    window.addEventListener('farmnotes-input-mode-changed', (e) => {
      this.touchDrawingEnabled = !!e.detail?.touchDrawing;
    });

    // Left-Handed Stylus Offset & Tilt Compensation
    this.isLeftHanded = localStorage.getItem('farmnotes_handedness') === 'left';
    this.stylusOffsetX = localStorage.getItem('farmnotes_stylus_offset_x') !== null 
      ? parseFloat(localStorage.getItem('farmnotes_stylus_offset_x')) 
      : 5.0;
    this.autoTiltCompensation = localStorage.getItem('farmnotes_auto_tilt') !== 'false';

    window.addEventListener('farmnotes-handedness-changed', (e) => {
      this.isLeftHanded = e.detail?.handedness === 'left';
    });
    window.addEventListener('farmnotes-stylus-offset-changed', (e) => {
      this.stylusOffsetX = parseFloat(e.detail?.offsetX) || 0;
    });
    window.addEventListener('farmnotes-auto-tilt-changed', (e) => {
      this.autoTiltCompensation = !!e.detail?.autoTilt;
    });

    // Eyedropper states
    this.isEyedropperActive = false;
    this._isEyedropperDown = false;
    this._onEyedropperPicked = null;
    this._onEyedropperCanceled = null;
    this._eyedropperLoupeEl = null;
  }

  setTouchDrawing(enabled) {
    this.touchDrawingEnabled = !!enabled;
  }

  updateCursorColor() {
    if (this.isEyedropperActive) {
      const dropperSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M19.35 10.04L13.96 4.65c-.39-.39-1.02-.39-1.41 0l-1.84 1.83 2.12 2.12-1.41 1.41-2.12-2.12-4.24 4.24c-.39.39-.39 1.02 0 1.41l1.41 1.41-5.66 5.66c-.19.19-.3.45-.3.71V21h1.59c.26 0 .52-.11.71-.3l5.66-5.66 1.41 1.41c.39.39 1.02.39 1.41 0l7.07-7.07c.39-.39.39-1.02 0-1.41z" fill="#007AFF" stroke="#FFFFFF" stroke-width="1.5"/></svg>`;
      const cursorStyle = `url("data:image/svg+xml;utf8,${encodeURIComponent(dropperSvg)}") 2 22, crosshair`;
      this._currentCursorStyle = cursorStyle;
      const views = this.pageViews || this.pages || [];
      views.forEach(v => {
        if (v && v.uiCanvas) v.uiCanvas.style.cursor = cursorStyle;
      });
      return;
    }

    const tool = (window.ToolState && window.ToolState.currentTool) || 'pen';
    let cursorStyle = 'crosshair';

    if (tool === 'eraser') {
      cursorStyle = 'crosshair';
    } else if (tool === 'lasso') {
      cursorStyle = 'crosshair';
    } else if (tool === 'text') {
      cursorStyle = 'text';
    } else if (tool === 'highlighter') {
      const hex = (window.ToolState && window.ToolState.highlighterHex) || '#FFD60A';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect x="5" y="7" width="14" height="10" rx="3" fill="${hex}4D" stroke="rgba(0,0,0,0.45)" stroke-width="1.5"/><rect x="5" y="7" width="14" height="10" rx="3" fill="none" stroke="#FFFFFF" stroke-width="1"/><circle cx="12" cy="12" r="3" fill="${hex}"/><circle cx="12" cy="12" r="1" fill="#FFFFFF"/></svg>`;
      cursorStyle = `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 12 12, crosshair`;
    } else if (tool === 'pen' || tool === 'pencil' || tool === 'shape') {
      const color = (tool === 'pencil' ? window.ToolState.pencilColor : window.ToolState.color) || '#1C1C1E';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><circle cx="12" cy="12" r="5.5" fill="none" stroke="rgba(0,0,0,0.4)" stroke-width="2"/><circle cx="12" cy="12" r="5.5" fill="none" stroke="#FFFFFF" stroke-width="1.2"/><circle cx="12" cy="12" r="3.5" fill="${color}"/><circle cx="12" cy="12" r="1" fill="#FFFFFF"/></svg>`;
      cursorStyle = `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 12 12, crosshair`;
    } else if (tool === 'fill') {
      const color = (window.ToolState && window.ToolState.color) || '#1C1C1E';
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><g transform="rotate(-15 14 14)"><path d="M19 10.5L9.5 1 8 2.5l2.4 2.4L5.2 10.1c-.6.6-.6 1.5 0 2.1l5.6 5.6c.3.3.7.4 1.1.4s.8-.1 1.1-.4l5.2-5.2c.6-.6.6-1.5 0-2.1z" fill="none" stroke="#1C1C1E" stroke-width="2.5"/><path d="M19 10.5L9.5 1 8 2.5l2.4 2.4L5.2 10.1c-.6.6-.6 1.5 0 2.1l5.6 5.6c.3.3.7.4 1.1.4s.8-.1 1.1-.4l5.2-5.2c.6-.6.6-1.5 0-2.1z" fill="#FFFFFF"/><path d="M5.5 10.5l4.8-4.8 4.8 4.8H5.5z" fill="${color}"/><path d="M21 13.5c-1.5 1.5-1.5 3 0 4.5 1.5-1.5 1.5-3 0-4.5z" fill="${color}" stroke="#1C1C1E" stroke-width="1.2"/></g></svg>`;
      cursorStyle = `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}") 5 22, crosshair`;
    }

    this._currentCursorStyle = cursorStyle;

    const views = this.pageViews || this.pages || [];
    views.forEach(v => {
      if (v && v.uiCanvas) {
        v.uiCanvas.style.cursor = cursorStyle;
      }
    });
  }

  updateToolUI(toolName) {
    document.querySelectorAll('.tool-btn[data-tool]').forEach(btn => {
      if (btn.dataset.tool === toolName) {
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });
    this.updateCursorColor();
  }

  restorePreviousToolIfEraser() {
    if (this.previousToolBeforeEraser) {
      const restoredTool = this.previousToolBeforeEraser;
      window.ToolState.currentTool = restoredTool;
      this.updateToolUI(restoredTool);
      this.previousToolBeforeEraser = null;
    }
  }

  // ─── EYEDROPPER & LOUPE SYSTEM ──────────────────────────────────────────────

  _getOrCreateLoupe() {
    if (!this._eyedropperLoupeEl) {
      let el = document.getElementById('canvas-eyedropper-loupe');
      if (!el) {
        el = document.createElement('div');
        el.id = 'canvas-eyedropper-loupe';
        el.className = 'canvas-eyedropper-loupe';
        el.innerHTML = `
          <div class="loupe-ring">
            <canvas width="76" height="76"></canvas>
          </div>
          <div class="loupe-label">#FFFFFF</div>
        `;
        document.body.appendChild(el);
      }
      this._eyedropperLoupeEl = el;
    }
    return this._eyedropperLoupeEl;
  }

  _hideLoupe() {
    if (this._eyedropperLoupeEl) {
      this._eyedropperLoupeEl.style.display = 'none';
    }
  }

  sampleColorAtPoint(view, pt) {
    if (!view || !view.width || !view.height) {
      return { hex: '#FFFFFF', r: 255, g: 255, b: 255 };
    }

    const dpr = view.dpr || 1;
    const px = Math.floor(pt.x * dpr);
    const py = Math.floor(pt.y * dpr);
    const cW = Math.round(view.width * dpr);
    const cH = Math.round(view.height * dpr);

    if (px < 0 || px >= cW || py < 0 || py >= cH) {
      return { hex: '#FFFFFF', r: 255, g: 255, b: 255 };
    }

    if (!this._sampleCanvas) {
      this._sampleCanvas = document.createElement('canvas');
      this._sampleCanvas.width = 1;
      this._sampleCanvas.height = 1;
      this._sampleCtx = this._sampleCanvas.getContext('2d', { willReadFrequently: true });
    }
    const sCtx = this._sampleCtx;
    sCtx.clearRect(0, 0, 1, 1);
    sCtx.fillStyle = '#FFFFFF';
    sCtx.fillRect(0, 0, 1, 1);

    // 1. Background (PDF or Grid template)
    if (view.bgCanvas) {
      try {
        sCtx.drawImage(view.bgCanvas, px, py, 1, 1, 0, 0, 1, 1);
      } catch (e) {}
    }

    // 2. Images inserted on page
    if (view.imageOverlays) {
      const imgEls = view.imageOverlays.querySelectorAll('.image-item img, img');
      imgEls.forEach(img => {
        try {
          const item = img.closest('.image-item') || img;
          const left = parseFloat(item.style.left) || 0;
          const top = parseFloat(item.style.top) || 0;
          const w = parseFloat(item.style.width) || item.offsetWidth || 0;
          const h = parseFloat(item.style.height) || item.offsetHeight || 0;
          if (pt.x >= left && pt.x <= left + w && pt.y >= top && pt.y <= top + h) {
            const ix = Math.floor(((pt.x - left) / w) * (img.naturalWidth || w));
            const iy = Math.floor(((pt.y - top) / h) * (img.naturalHeight || h));
            sCtx.drawImage(img, ix, iy, 1, 1, 0, 0, 1, 1);
          }
        } catch (e) {}
      });
    }

    // 3. Committed Strokes
    if (view.strokeCanvas) {
      try {
        sCtx.drawImage(view.strokeCanvas, px, py, 1, 1, 0, 0, 1, 1);
      } catch (e) {}
    }

    // 4. Active drawing
    if (view.activeCanvas) {
      try {
        sCtx.drawImage(view.activeCanvas, px, py, 1, 1, 0, 0, 1, 1);
      } catch (e) {}
    }

    const p = sCtx.getImageData(0, 0, 1, 1).data;
    const hex = '#' + [p[0], p[1], p[2]].map(v => v.toString(16).padStart(2, '0')).join('').toUpperCase();
    return { hex, r: p[0], g: p[1], b: p[2] };
  }

  renderLoupe(view, pt, clientX, clientY) {
    const loupe = this._getOrCreateLoupe();
    loupe.style.display = 'flex';

    // Position loupe offset from pointer/touch point (above by default)
    const loupeW = 90;
    const loupeH = 114;
    let posX = clientX - loupeW / 2;
    let posY = clientY - loupeH - 24;

    if (posY < 16) {
      posY = clientY + 36;
    }
    if (posX < 16) posX = 16;
    if (posX + loupeW > window.innerWidth - 16) posX = window.innerWidth - loupeW - 16;

    loupe.style.transform = `translate3d(${posX}px, ${posY}px, 0)`;

    // Sample center pixel
    const sample = this.sampleColorAtPoint(view, pt);

    // Update ring & label
    const ring = loupe.querySelector('.loupe-ring');
    const label = loupe.querySelector('.loupe-label');
    if (ring) ring.style.borderColor = sample.hex;
    if (label) label.textContent = sample.hex;

    // Magnify 9x9 pixels on loupe canvas
    const lCanvas = loupe.querySelector('canvas');
    if (lCanvas && view) {
      const lCtx = lCanvas.getContext('2d');
      lCtx.imageSmoothingEnabled = false;
      lCtx.clearRect(0, 0, lCanvas.width, lCanvas.height);

      const dpr = view.dpr || 1;
      const px = Math.floor(pt.x * dpr);
      const py = Math.floor(pt.y * dpr);
      const patchSize = 9;
      const half = Math.floor(patchSize / 2);

      if (!this._patchCanvas) {
        this._patchCanvas = document.createElement('canvas');
        this._patchCanvas.width = patchSize;
        this._patchCanvas.height = patchSize;
        this._patchCtx = this._patchCanvas.getContext('2d', { willReadFrequently: true });
      }
      const pCtx = this._patchCtx;
      pCtx.fillStyle = '#FFFFFF';
      pCtx.fillRect(0, 0, patchSize, patchSize);

      const srcX = px - half;
      const srcY = py - half;

      if (view.bgCanvas) {
        try { pCtx.drawImage(view.bgCanvas, srcX, srcY, patchSize, patchSize, 0, 0, patchSize, patchSize); } catch (e) {}
      }
      if (view.imageOverlays) {
        const imgEls = view.imageOverlays.querySelectorAll('.image-item img, img');
        imgEls.forEach(img => {
          try {
            const item = img.closest('.image-item') || img;
            const left = parseFloat(item.style.left) || 0;
            const top = parseFloat(item.style.top) || 0;
            const w = parseFloat(item.style.width) || item.offsetWidth || 0;
            const h = parseFloat(item.style.height) || item.offsetHeight || 0;
            if (pt.x >= left && pt.x <= left + w && pt.y >= top && pt.y <= top + h) {
              const ix = Math.floor(((pt.x - left) / w) * (img.naturalWidth || w));
              const iy = Math.floor(((pt.y - top) / h) * (img.naturalHeight || h));
              pCtx.drawImage(img, ix - half, iy - half, patchSize, patchSize, 0, 0, patchSize, patchSize);
            }
          } catch (e) {}
        });
      }
      if (view.strokeCanvas) {
        try { pCtx.drawImage(view.strokeCanvas, srcX, srcY, patchSize, patchSize, 0, 0, patchSize, patchSize); } catch (e) {}
      }
      if (view.activeCanvas) {
        try { pCtx.drawImage(view.activeCanvas, srcX, srcY, patchSize, patchSize, 0, 0, patchSize, patchSize); } catch (e) {}
      }

      // Draw magnified
      lCtx.drawImage(this._patchCanvas, 0, 0, patchSize, patchSize, 0, 0, lCanvas.width, lCanvas.height);

      // Center crosshair / pixel square
      const cellW = lCanvas.width / patchSize;
      const cellH = lCanvas.height / patchSize;
      const cx = half * cellW;
      const cy = half * cellH;

      lCtx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      lCtx.lineWidth = 2;
      lCtx.strokeRect(cx + 0.5, cy + 0.5, cellW - 1, cellH - 1);

      lCtx.strokeStyle = 'rgba(0, 0, 0, 0.7)';
      lCtx.lineWidth = 1;
      lCtx.strokeRect(cx - 0.5, cy - 0.5, cellW + 1, cellH + 1);
    }
  }

  startEyedropper(onPicked, onCanceled) {
    this.isEyedropperActive = true;
    this._isEyedropperDown = false;
    this._onEyedropperPicked = onPicked || null;
    this._onEyedropperCanceled = onCanceled || null;

    // Update cursor
    const dropperSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M19.35 10.04L13.96 4.65c-.39-.39-1.02-.39-1.41 0l-1.84 1.83 2.12 2.12-1.41 1.41-2.12-2.12-4.24 4.24c-.39.39-.39 1.02 0 1.41l1.41 1.41-5.66 5.66c-.19.19-.3.45-.3.71V21h1.59c.26 0 .52-.11.71-.3l5.66-5.66 1.41 1.41c.39.39 1.02.39 1.41 0l7.07-7.07c.39-.39.39-1.02 0-1.41z" fill="#007AFF" stroke="#FFFFFF" stroke-width="1.5"/></svg>`;
    const cursorStyle = `url("data:image/svg+xml;utf8,${encodeURIComponent(dropperSvg)}") 2 22, crosshair`;

    const views = this.pageViews || this.pages || [];
    views.forEach(v => {
      if (v && v.uiCanvas) {
        v.uiCanvas.style.cursor = cursorStyle;
      }
    });
  }

  stopEyedropper(wasPicked = false) {
    if (!this.isEyedropperActive) return;
    this.isEyedropperActive = false;
    this._isEyedropperDown = false;
    this._hideLoupe();
    this.updateCursorColor();

    if (!wasPicked && typeof this._onEyedropperCanceled === 'function') {
      const cb = this._onEyedropperCanceled;
      this._onEyedropperCanceled = null;
      this._onEyedropperPicked = null;
      cb();
    }
  }

  completeEyedropper(hex) {
    const cb = this._onEyedropperPicked;
    this.stopEyedropper(true);
    if (typeof cb === 'function') {
      this._onEyedropperPicked = null;
      this._onEyedropperCanceled = null;
      cb(hex);
    }
  }

  getSmartFitZoom() {
    if (!this.viewport || !this.pageViews || !this.pageViews.length) return 1.0;
    
    let maxPageW = 794;
    this.pageViews.forEach(v => {
      if (v.width > maxPageW) maxPageW = v.width;
    });

    const vpWidth = this.viewport.clientWidth || window.innerWidth;
    const fitScale = (vpWidth - 60) / maxPageW;
    return Math.max(0.15, Math.min(1.0, fitScale));
  }

  zoomAtPoint(newLevel, focalClientX, focalClientY) {
    const oldZoom = this.zoom || 1.0;
    const nextZoom = Math.max(0.15, Math.min(5.0, newLevel));
    if (Math.abs(oldZoom - nextZoom) < 0.0001) return;

    const viewportRect = this.viewport.getBoundingClientRect();
    const focalVpX = (focalClientX !== undefined) ? (focalClientX - viewportRect.left) : (viewportRect.width  / 2);
    const focalVpY = (focalClientY !== undefined) ? (focalClientY - viewportRect.top)  : (viewportRect.height / 2);

    const scrollX = this.viewport.scrollLeft;
    const scrollY = this.viewport.scrollTop;

    const containerW = this.pagesListContainer.offsetWidth || 16000;
    const halfW = containerW / 2;

    const style = window.getComputedStyle(this.viewport);
    const paddingTop = parseFloat(style.paddingTop) || 300;

    // Unscaled content focal coordinates relative to transform-origin (center top)
    const Px = (focalVpX + scrollX - halfW) / oldZoom;
    const Py = (focalVpY + scrollY - paddingTop) / oldZoom;

    // Apply scale
    this.zoom = nextZoom;
    this.pagesListContainer.style.transform = `scale(${nextZoom})`;
    this.onZoomChanged(this.zoom);

    const { padTop: newPad, padBottom: newPadBottom } = this._getScaledPadding(nextZoom);
    this.viewport.style.paddingTop    = `${newPad}px`;
    this.viewport.style.paddingBottom = `${newPadBottom}px`;

    // Compute exact scroll position to keep focal point locked under cursor/fingers
    const newScrollX = halfW + Px * nextZoom - focalVpX;
    const newScrollY = newPad + Py * nextZoom - focalVpY;

    this.viewport.scrollLeft = Math.max(0, newScrollX);
    this.viewport.scrollTop  = Math.max(0, newScrollY);

    this.scheduleZoomResolutionSettling();
  }

  pinchZoomAndPan(newLevel, currentMidX, currentMidY, lastMidX, lastMidY) {
    const oldZoom = this.zoom || 1.0;
    const nextZoom = Math.max(0.15, Math.min(5.0, newLevel));
    const viewportRect = this.viewport.getBoundingClientRect();

    const prevMidX = (lastMidX !== undefined) ? lastMidX : currentMidX;
    const prevMidY = (lastMidY !== undefined) ? lastMidY : currentMidY;

    const focalVpX = prevMidX - viewportRect.left;
    const focalVpY = prevMidY - viewportRect.top;

    const scrollX = this.viewport.scrollLeft;
    const scrollY = this.viewport.scrollTop;

    const containerW = this.pagesListContainer.offsetWidth || 16000;
    const halfW = containerW / 2;

    const style = window.getComputedStyle(this.viewport);
    const paddingTop = parseFloat(style.paddingTop) || 300;

    // Unscaled content focal coordinates relative to transform-origin (center top)
    const Px = (focalVpX + scrollX - halfW) / oldZoom;
    const Py = (focalVpY + scrollY - paddingTop) / oldZoom;

    // Apply scale
    this.zoom = nextZoom;
    this.pagesListContainer.style.transform = `scale(${nextZoom})`;
    this.onZoomChanged(this.zoom);

    const { padTop: newPad, padBottom: newPadBottom } = this._getScaledPadding(nextZoom);
    this.viewport.style.paddingTop    = `${newPad}px`;
    this.viewport.style.paddingBottom = `${newPadBottom}px`;

    // Current finger midpoint (includes 2-finger panning!)
    const curFocalVpX = currentMidX - viewportRect.left;
    const curFocalVpY = currentMidY - viewportRect.top;

    const newScrollX = halfW + Px * nextZoom - curFocalVpX;
    const newScrollY = newPad + Py * nextZoom - curFocalVpY;

    this.viewport.scrollLeft = Math.max(0, newScrollX);
    this.viewport.scrollTop  = Math.max(0, newScrollY);

    this.scheduleZoomResolutionSettling();
  }

  setZoom(level) {
    if (!this.viewport) {
      this.zoom = Math.max(0.15, Math.min(5.0, level));
      this.pagesListContainer.style.transform = `scale(${this.zoom})`;
      this.onZoomChanged(this.zoom);
      this.scheduleZoomResolutionSettling();
      return;
    }
    const viewportRect = this.viewport.getBoundingClientRect();
    const centerX = viewportRect.left + viewportRect.width / 2;
    const centerY = viewportRect.top + viewportRect.height / 2;
    this.zoomAtPoint(level, centerX, centerY);
    this.scheduleZoomResolutionSettling();
  }

  // Dynamically expands the gray workspace padding so there's always room to rest palm
  // when zoomed in, while preserving exact scrollTop so the view never jumps.
  _getScaledPadding(z) {
    const padTop = Math.round(Math.max(600, 280 * z));
    const unscaledH = this.pagesListContainer ? (this.pagesListContainer.offsetHeight || 0) : 0;
    const scaleOverflowY = Math.max(0, unscaledH * (z - 1));
    const padBottom = Math.round(padTop + scaleOverflowY);
    return { padTop, padBottom };
  }

  _updateViewportPadding() {
    if (!this.viewport) return;
    const style = window.getComputedStyle(this.viewport);
    const oldPad = parseFloat(style.paddingTop) || 300;
    const z = this.zoom || 1.0;
    const { padTop, padBottom } = this._getScaledPadding(z);
    if (padTop !== oldPad) {
      this.viewport.style.paddingTop    = `${padTop}px`;
      this.viewport.scrollTop += (padTop - oldPad);
    }
    this.viewport.style.paddingBottom = `${padBottom}px`;
    this.viewport.style.paddingLeft  = '0';
    this.viewport.style.paddingRight = '0';
  }

  // ── Dynamic Resolution Settling (Crisp Vector & Bezier Strokes on Zoom) ───
  scheduleZoomResolutionSettling() {
    if (this._zoomSettlingTimer) {
      clearTimeout(this._zoomSettlingTimer);
    }

    this._zoomSettlingTimer = setTimeout(async () => {
      this._zoomSettlingTimer = null;
      if (!this.viewport || !this.pageViews || !this.pageViews.length) return;
      if (this.isDrawing || this.isPanning || this.isPinching) {
        this.scheduleZoomResolutionSettling();
        return;
      }

      const deviceDpr = window.devicePixelRatio || 1;
      const currentZoom = this.zoom || 1.0;
      // Cap DPR safely to prevent GPU texture overflow (max 2.75x)
      const targetDpr = Math.min(2.75, Math.max(1.5, Math.round(deviceDpr * Math.max(1.0, currentZoom) * 100) / 100));

      if (this.activeLineEndpoints && this.activeLineStroke) {
        const activeView = this.pageViews[this.activePageIndex || 0];
        if (activeView) this.renderLineEndpoints(activeView);
      }
      if (this.selectionBox) {
        const activeView = this.pageViews[this.activePageIndex || 0];
        if (activeView) this.renderSelectionBoundingBox(activeView);
      }

      this.updateActivePageOnScroll();
      if (typeof this._ensureVisiblePagesInitialized === 'function') {
        this._ensureVisiblePagesInitialized();
      }
      const currentIdx = this.activePageIndex || 0;
      const pagesToUpgrade = [currentIdx];
      if (currentIdx + 1 < this.pageViews.length) pagesToUpgrade.push(currentIdx + 1);
      if (currentIdx - 1 >= 0) pagesToUpgrade.push(currentIdx - 1);

      for (const idx of pagesToUpgrade) {
        const view = this.pageViews[idx];
        if (view && view.canvasReady && Math.abs((view.dpr || 1.5) - targetDpr) >= 0.25) {
          await this._upgradePageResolution(view, targetDpr);
        }
      }
    }, 200);
  }

  async _upgradePageResolution(view, newDpr) {
    if (!view || !view.canvasReady || view.canvasLoading) return;
    if (Math.abs(view.dpr - newDpr) < 0.15) return;

    view._renderSession = (view._renderSession || 0) + 1;
    const session = view._renderSession;

    const { width, height, pageData } = view;

    // ── Phase 1: Pre-render High-Res Background OFFSCREEN (Double Buffering — Zero White Flash!) ──
    let offscreenBg = null;
    let pdfPageNum = pageData.pdfPageNum;
    if (!pdfPageNum && pageData.pdfAssetId) {
      const m = pageData.pdfAssetId.match(/-page-(\d+)$/);
      if (m) pdfPageNum = parseInt(m[1], 10);
    }

    if (pdfPageNum && window.PDFEngine && typeof window.PDFEngine.getPDFDoc === 'function') {
      try {
        const pdfDoc = await window.PDFEngine.getPDFDoc(pageData.notebookId, this.storage);
        if (pdfDoc && pdfPageNum >= 1 && pdfPageNum <= pdfDoc.numPages) {
          const pdfPage = await pdfDoc.getPage(pdfPageNum);
          const unscaledVp = pdfPage.getViewport({ scale: 1.0 });
          const vecScale = (width * newDpr) / unscaledVp.width;
          const vecVp = pdfPage.getViewport({ scale: vecScale });

          const vecCanvas = document.createElement('canvas');
          vecCanvas.width  = Math.round(vecVp.width);
          vecCanvas.height = Math.round(vecVp.height);
          const vCtx = vecCanvas.getContext('2d', { alpha: false });
          vCtx.fillStyle = '#FFFFFF';
          vCtx.fillRect(0, 0, vecCanvas.width, vecCanvas.height);
          await pdfPage.render({ canvasContext: vCtx, viewport: vecVp }).promise;

          if (view._renderSession === session) {
            offscreenBg = vecCanvas;
          }
        }
      } catch (err) {
        console.warn('Dynamic resolution vector upgrade error:', err);
      }
    }

    if (!offscreenBg && view._renderSession === session) {
      if (view._blobUrl) {
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            if (view._renderSession === session) {
              const offCanvas = document.createElement('canvas');
              offCanvas.width  = Math.round(width * newDpr);
              offCanvas.height = Math.round(height * newDpr);
              const oCtx = offCanvas.getContext('2d', { alpha: false });
              oCtx.drawImage(img, 0, 0, offCanvas.width, offCanvas.height);
              offscreenBg = offCanvas;
            }
            resolve();
          };
          img.onerror = resolve;
          img.src = view._blobUrl;
        });
      } else if (pageData.template && this.drawTemplateBackground) {
        const offCanvas = document.createElement('canvas');
        offCanvas.width  = Math.round(width * newDpr);
        offCanvas.height = Math.round(height * newDpr);
        const oCtx = offCanvas.getContext('2d', { alpha: false });
        oCtx.scale(newDpr, newDpr);
        this.drawTemplateBackground(oCtx, pageData.template, width, height);
        offscreenBg = offCanvas;
      }
    }

    // Session invalidated by a newer zoom/pan action -> drop obsolete render
    if (view._renderSession !== session) return;

    // ── Phase 2: Synchronous Atomic Swap (Zero ms White Flash!) ──
    view.dpr = newDpr;

    const resizeCanvas = (canvas, isOpaque = false) => {
      if (!canvas) return null;
      canvas.width  = Math.round(width  * newDpr);
      canvas.height = Math.round(height * newDpr);
      const ctx = canvas.getContext('2d', { alpha: !isOpaque });
      ctx.setTransform(newDpr, 0, 0, newDpr, 0, 0);
      return ctx;
    };

    view.bgCtx     = resizeCanvas(view.bgCanvas, true);
    view.strokeCtx = resizeCanvas(view.strokeCanvas, false);
    view.activeCtx = resizeCanvas(view.activeCanvas, false);
    view.uiCtx     = resizeCanvas(view.uiCanvas, false);

    if (view.bgCtx) {
      if (offscreenBg) {
        view.bgCtx.drawImage(offscreenBg, 0, 0, width, height);
      } else {
        view.bgCtx.fillStyle = '#FFFFFF';
        view.bgCtx.fillRect(0, 0, width, height);
      }
    }

    // Synchronously paint crisp strokes and overlays in the same frame
    this.renderPageStrokes(view);
    this.renderPageTextOverlays(view);
    this.renderPageImages(view);
  }


  clearSelection() {
    this.lassoPolygon = [];
    this.selectedStrokes = [];
    this.selectedImages = [];
    this.selectedTextBoxes = [];
    this.selectionBox = null;
    this.selectionAngle = 0;
    this.isDraggingSelection = false;
    this.isResizingSelection = false;
    this.isRotatingSelection = false;
    this.initSelectionState = null;
    this.activeLineStroke = null;
    this.activeLineEndpoints = null;
    this.isAdjustingLineEndpoint = null;
    this.clearLaser();
    this.pageViews.forEach(v => this.clearLayer(v.uiCtx, v));
  }

  deleteSelectedObjects(view) {
    if (!this.selectionBox || !view) return;

    this.onBeforePageModified(view.index);

    if (this.selectedStrokes.length > 0) {
      const ids = new Set(this.selectedStrokes.map(s => s.id));
      view.pageData.strokes = (view.pageData.strokes || []).filter(s => !ids.has(s.id));
    }

    if (this.selectedImages.length > 0) {
      const ids = new Set(this.selectedImages.map(img => img.id));
      view.pageData.images = (view.pageData.images || []).filter(img => !ids.has(img.id));
    }

    if (this.selectedTextBoxes.length > 0) {
      const ids = new Set(this.selectedTextBoxes.map(tb => tb.id));
      view.pageData.textBoxes = (view.pageData.textBoxes || []).filter(tb => !ids.has(tb.id));
    }

    this.clearSelection();
    this.renderPageStrokes(view);
    this.renderPageImages(view);
    this.renderPageTextOverlays(view);
    this.onPageModified(view.index);
  }

  bindKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
      if (document.activeElement && (document.activeElement.tagName === 'INPUT' || document.activeElement.tagName === 'TEXTAREA' || document.activeElement.isContentEditable)) {
        return;
      }

      if (e.key === 'Escape' && this.isEyedropperActive) {
        this.stopEyedropper(false);
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectionBox) {
        const activeView = this.pageViews[this.activePageIndex] || this.pageViews[0];
        if (activeView) {
          this.deleteSelectedObjects(activeView);
        }
      }
    });
  }




  async loadPages(pages, storage, initialPageIndex = 0) {
    if (this.pageViews && this.pageViews.length) {
      this.pageViews.forEach(v => {
        if (v._blobUrl) {
          try { URL.revokeObjectURL(v._blobUrl); } catch(e) {}
        }
      });
    }

    this.pages = pages;
    this.storage = storage;
    this.pagesListContainer.innerHTML = '';
    this.pageViews = [];

    // Dynamically calculate workspace min-width based on maximum page width (portrait/landscape)
    // scaled to accommodate up to 10x (1000%) zoom at the extreme left/right edges without clamping
    let maxW = 794;
    pages.forEach(p => {
      if (p.width && p.width > maxW) maxW = p.width;
    });
    const containerW = Math.max(16000, maxW * 12 + 4000);
    this.containerWidth = containerW;
    this.pagesListContainer.style.minWidth = `${containerW}px`;

    // Disconnect any previous IntersectionObserver
    if (this._pageObserver) {
      this._pageObserver.disconnect();
      this._pageObserver = null;
    }

    // Phase 1: Create lightweight placeholder containers for ALL pages (no canvas yet!)
    // This is instant — just divs with correct dimensions, no GPU memory allocated at all.
    for (let i = 0; i < pages.length; i++) {
      const pageData = pages[i];
      const view = this._createPagePlaceholder(pageData, i);
      this.pageViews.push(view);
      this.pagesListContainer.appendChild(view.container);
    }

    // Phase 2: Set up IntersectionObserver with Virtual VRAM Memory Recycling.
    // Canvases are created when a page enters viewport and destroyed when far away (>2 pages).
    // rootMargin 400px pre-loads ~1 page above/below without thrashing on wide/landscape docs.
    this._pageObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        const idx = parseInt(entry.target.dataset.pageIndex, 10);
        const view = this.pageViews[idx];
        if (!view) return;

        if (entry.isIntersecting) {
          if (!view.canvasReady && !view.canvasLoading) {
            this._initPageCanvases(view);
          }
        } else {
          const currentIdx = this.activePageIndex || 0;
          const distFromCurrent = Math.abs(idx - currentIdx);
          const vpRect = this.viewport ? this.viewport.getBoundingClientRect() : null;
          let isVisibleInVp = false;
          if (vpRect && view.container) {
            const cRect = view.container.getBoundingClientRect();
            isVisibleInVp = (cRect.bottom >= vpRect.top - 400 && cRect.top <= vpRect.bottom + 400);
          }
          // Recycle VRAM only if truly offscreen AND >2 pages away
          if (!isVisibleInVp && distFromCurrent > 2 && view.canvasReady) {
            this._destroyPageCanvases(view);
          }
        }
      });
    }, {
      root: this.viewport,
      rootMargin: '400px 0px 400px 0px',
      threshold: 0
    });

    // Observe all page containers
    this.pageViews.forEach(view => this._pageObserver.observe(view.container));

    // ── Proactive VRAM Guard & Visible Page Recovery ─────────────────────────────
    // Single bound listener (no leak across loadPages calls) ensures visible pages
    // NEVER stay blank white even when zoomed out or when IntersectionObserver misses.
    this._ensureVisiblePagesInitialized = () => {
      if (!this.viewport || !this.pageViews || !this.pageViews.length) return;
      const currentIdx = this.activePageIndex || 0;
      const keepRange = 2;
      const vpRect = this.viewport.getBoundingClientRect();

      this.pageViews.forEach((v, i) => {
        if (!v || !v.container) return;
        const cRect = v.container.getBoundingClientRect();
        const isNearViewport = (cRect.bottom >= vpRect.top - 500 && cRect.top <= vpRect.bottom + 500);
        if (isNearViewport) {
          if (!v.canvasReady && !v.canvasLoading) {
            this._initPageCanvases(v);
          }
        } else if (v.canvasReady && Math.abs(i - currentIdx) > keepRange) {
          this._destroyPageCanvases(v);
        }
      });
    };

    if (this._onViewportVramScroll) {
      this.viewport.removeEventListener('scroll', this._onViewportVramScroll);
    }
    let _vramGuardTimer = null;
    this._onViewportVramScroll = () => {
      this.updateActivePageOnScroll();
      if (!_vramGuardTimer) {
        _vramGuardTimer = setTimeout(() => {
          _vramGuardTimer = null;
          if (this._ensureVisiblePagesInitialized) this._ensureVisiblePagesInitialized();
        }, 80);
      }
    };
    this.viewport.addEventListener('scroll', this._onViewportVramScroll, { passive: true });
    // ────────────────────────────────────────────────────────────────────────────


    // Phase 3: Eagerly initialize target page (and adjacent pages) RIGHT NOW so screen is never blank
    const startIdx = Math.max(0, Math.min(this.pageViews.length - 1, initialPageIndex || 0));
    if (this.pageViews[startIdx]) {
      await this._initPageCanvases(this.pageViews[startIdx]);
    }
    if (this.pageViews[startIdx + 1]) {
      this._initPageCanvases(this.pageViews[startIdx + 1]); // async, no await
    }
    if (startIdx > 0 && this.pageViews[startIdx - 1]) {
      this._initPageCanvases(this.pageViews[startIdx - 1]); // async, no await
    }

    // Auto-fit zoom if document contains landscape or wide pages
    if (maxW > (this.viewport.clientWidth - 80)) {
      const autoFit = this.getSmartFitZoom();
      this.zoom = autoFit;
      this.pagesListContainer.style.transform = `scale(${this.zoom})`;
      this.onZoomChanged(this.zoom);
    }

    this.activePageIndex = startIdx;

    // Center viewport on target page after layout settles
    requestAnimationFrame(() => {
      if (!this.viewport) return;
      this._updateViewportPadding();

      requestAnimationFrame(() => {
        if (!this.viewport) return;

        // Horizontal: center within the 3600px pages-list → equal gray on left/right
        // scrollWidth ≈ 3600px (min-width), clientWidth ≈ viewport width
        const maxScrollX = this.viewport.scrollWidth - this.viewport.clientWidth;
        this.viewport.scrollLeft = Math.max(0, maxScrollX / 2);

        // Vertical: jump to target page
        if (startIdx === 0) {
          const firstContainer = this.pageViews[0] && this.pageViews[0].container;
          if (firstContainer) {
            const vPad = parseInt(this.viewport.style.paddingTop || '300', 10);
            this.viewport.scrollTop = Math.max(0, vPad - 30);
          }
        }
        if (this._ensureVisiblePagesInitialized) {
          this._ensureVisiblePagesInitialized();
        } else {
          const targetContainer = this.pageViews[startIdx] && this.pageViews[startIdx].container;
          if (targetContainer) {
            const vPad = parseInt(this.viewport.style.paddingTop || '300', 10);
            const targetY = targetContainer.offsetTop;
            this.viewport.scrollTop = Math.max(0, (targetY * this.zoom) + vPad - 30);
            try { targetContainer.scrollIntoView({ behavior: 'auto', block: 'start' }); } catch(e) {}
          }
        }

        this.activePageIndex = startIdx;
        this.onActivePageChanged(startIdx);
      });
    });
  }

  // Ultra-Fast In-Place Page Insertion (Zero DOM Wiping / Instant 60fps)
  async insertPageAt(pageData, index) {
    if (!this.pageViews) this.pageViews = [];
    if (!this.pages) this.pages = [];

    // Dynamically expand workspace container min-width if page is wider
    if (pageData.width && pageData.width > 794) {
      const containerW = Math.max(16000, pageData.width * 12 + 4000);
      if (containerW > this.containerWidth) {
        this.containerWidth = containerW;
        this.pagesListContainer.style.minWidth = `${containerW}px`;
      }
    }

    const safeIndex = Math.max(0, Math.min(this.pages.length, index));
    if (this.pages[safeIndex] !== pageData) {
      this.pages.splice(safeIndex, 0, pageData);
    }
    const view = this._createPagePlaceholder(pageData, safeIndex);
    this.pageViews.splice(safeIndex, 0, view);

    // Insert DOM container at the exact index without touching other 200 nodes
    const nextView = this.pageViews[safeIndex + 1];
    if (nextView && nextView.container) {
      this.pagesListContainer.insertBefore(view.container, nextView.container);
    } else {
      this.pagesListContainer.appendChild(view.container);
    }

    // Update subsequent view indices & tags
    for (let i = safeIndex + 1; i < this.pageViews.length; i++) {
      const v = this.pageViews[i];
      v.index = i;
      if (v.container) {
        v.container.dataset.pageIndex = i;
        const tag = v.container.querySelector('.page-number-tag');
        if (tag) tag.innerText = `หน้า ${i + 1}`;
      }
    }

    // Observe newly added container
    if (this._pageObserver) {
      this._pageObserver.observe(view.container);
    }

    // Initialize canvases for new page
    await this._initPageCanvases(view);
    this._updateViewportPadding();

    // Scroll to new page smoothly
    await this.scrollToPage(safeIndex);
    this.activePageIndex = safeIndex;
    if (typeof this.onActivePageChanged === 'function') {
      this.onActivePageChanged(safeIndex);
    }
  }

  // Ultra-Fast In-Place Page Deletion (Zero DOM Wiping / Clean VRAM Recycle)
  async deletePageAt(index) {
    if (!this.pageViews || index < 0 || index >= this.pageViews.length) return;
    const view = this.pageViews[index];
    if (!view) return;

    if (this._pageObserver && view.container) {
      this._pageObserver.unobserve(view.container);
    }
    this._destroyPageCanvases(view);
    if (view._blobUrl) {
      try { URL.revokeObjectURL(view._blobUrl); } catch(e) {}
    }
    if (view.container && view.container.parentNode) {
      view.container.parentNode.removeChild(view.container);
    }

    this.pages.splice(index, 1);
    this.pageViews.splice(index, 1);

    // Update subsequent indices
    for (let i = index; i < this.pageViews.length; i++) {
      const v = this.pageViews[i];
      v.index = i;
      if (v.container) {
        v.container.dataset.pageIndex = i;
        const tag = v.container.querySelector('.page-number-tag');
        if (tag) tag.innerText = `หน้า ${i + 1}`;
      }
    }

    const newActive = Math.max(0, Math.min(this.pageViews.length - 1, index));
    this.activePageIndex = newActive;
    this._updateViewportPadding();
    await this.scrollToPage(newActive);
    if (typeof this.onActivePageChanged === 'function') {
      this.onActivePageChanged(newActive);
    }
  }

  // Creates a lightweight page placeholder div (no canvas, no GPU memory)
  _createPagePlaceholder(pageData, index) {
    const width  = pageData.width  || 794;
    const height = pageData.height || 1123;
    const isLandscape = width > height;
    const deviceDpr = window.devicePixelRatio || 1;

    const currentZoom = this.zoom || 1.0;
    const effectiveDpr = deviceDpr * Math.max(1.0, currentZoom);

    // Cap DPR dynamically so max canvas texture dimension NEVER exceeds 2800px.
    // This allows ultra-sharp Retina/4K rendering without GPU thrashing.
    const maxDim = Math.max(width, height);
    const maxAllowedDim = 2800;
    const autoCapDpr = maxDim > 0 ? (maxAllowedDim / maxDim) : 2.5;

    let dpr = Math.min(autoCapDpr, Math.max(1.5, Math.min(2.75, effectiveDpr)));
    dpr = Math.round(dpr * 100) / 100;

    const container = document.createElement('div');
    container.className = 'page-container';
    container.dataset.pageIndex = index;
    container.style.width  = `${width}px`;
    container.style.height = `${height}px`;
    // Show a white background so the placeholder looks like a blank page while canvas loads
    container.style.backgroundColor = '#FFFFFF';

    const imageOverlays = document.createElement('div');
    imageOverlays.className = 'image-overlays-container';

    const textOverlays = document.createElement('div');
    textOverlays.className = 'text-overlays-container';

    const pageTag = document.createElement('div');
    pageTag.className = 'page-number-tag';
    pageTag.innerText = `หน้า ${index + 1}`;

    container.appendChild(imageOverlays);
    container.appendChild(textOverlays);
    container.appendChild(pageTag);

    const view = {
      index,
      pageData,
      width,
      height,
      dpr,
      container,
      imageOverlays,
      textOverlays,
      bgCanvas: null, strokeCanvas: null, activeCanvas: null, uiCanvas: null,
      bgCtx: null,    strokeCtx: null,    activeCtx: null,    uiCtx: null,
      canvasReady:   false,
      canvasLoading: false,
    };

    this.bindPagePointerEvents(view); // safe: bindPagePointerEvents checks if uiCanvas exists
    return view;
  }

  // Lazily creates the 4 canvas elements for a page when it enters the viewport.
  // Safe to call multiple times — guarded by canvasReady / canvasLoading flags and renderSession token.
  async _initPageCanvases(view) {
    if (!view || view.canvasReady || view.canvasLoading) return;
    view.canvasLoading = true;
    view._renderSession = (view._renderSession || 0) + 1;
    const session = view._renderSession;

    try {
      const { width, height, dpr, pageData, container } = view;

      const setupCanvas = (cls, isOpaque = false) => {
        const c = document.createElement('canvas');
        c.className = cls;
        c.width  = Math.round(width  * dpr);
        c.height = Math.round(height * dpr);
        c.style.width  = '100%';
        c.style.height = '100%';
        // Setting alpha: false for bgCanvas eliminates alpha blending overhead in browser compositor
        const ctx = c.getContext('2d', { alpha: !isOpaque });
        ctx.scale(dpr, dpr);
        return { c, ctx };
      };

      const { c: bgCanvas,     ctx: bgCtx     } = setupCanvas('bg-canvas', true);
      const { c: strokeCanvas, ctx: strokeCtx } = setupCanvas('stroke-canvas', false);
      const { c: activeCanvas, ctx: activeCtx } = setupCanvas('active-canvas', false);
      const { c: uiCanvas,     ctx: uiCtx     } = setupCanvas('ui-canvas', false);

      // Immediately fill background canvas with solid white so there is NEVER a black flash or transparent gap
      bgCtx.save();
      bgCtx.fillStyle = '#FFFFFF';
      bgCtx.fillRect(0, 0, width, height);
      bgCtx.restore();

      // Insert canvases before overlays - KEEP container white background for safety
      container.insertBefore(bgCanvas,     view.imageOverlays);
      container.insertBefore(strokeCanvas, view.imageOverlays);
      container.insertBefore(activeCanvas, view.imageOverlays);
      container.insertBefore(uiCanvas,     view.imageOverlays);
      container.style.backgroundColor = '#FFFFFF';

      view.bgCanvas     = bgCanvas;
      view.strokeCanvas = strokeCanvas;
      view.activeCanvas = activeCanvas;
      view.uiCanvas     = uiCanvas;
      view.bgCtx        = bgCtx;
      view.strokeCtx    = strokeCtx;
      view.activeCtx    = activeCtx;
      view.uiCtx        = uiCtx;

      // Draw background
      if (pageData.pdfAssetId && this.storage) {
        try {
          let imgUrl = view._blobUrl;
          if (!imgUrl) {
            const blob = await this.storage.getAsset(pageData.pdfAssetId);
            if (blob) {
              imgUrl = URL.createObjectURL(blob);
              view._blobUrl = imgUrl;
              // Persistent CSS background shield: instant visibility when scrolling, zero white flash
              container.style.backgroundImage = `url("${imgUrl}")`;
              container.style.backgroundSize = '100% 100%';
              container.style.backgroundRepeat = 'no-repeat';
            }
          }

          if (view._renderSession !== session || !view.bgCanvas) return;

          if (imgUrl) {
            // ─── PHASE 1: Draw cached image instantly (zero white flash) ───
            await new Promise((resolve) => {
              const img = new Image();
              img.onload = () => {
                if (view._renderSession === session && view.bgCtx) {
                  view.bgCtx.drawImage(img, 0, 0, width, height);
                }
                resolve();
              };
              img.onerror = resolve;
              img.src = imgUrl;
            });

            // ─── PHASE 2: Re-render from PDF.js vectors for true sharpness ───
            // Runs async after Phase 1 so the page already looks OK while we upgrade.
            // PDF.js renders at full DPR — no rasterization artifacts, no WebP blur.
            ;(async () => {
              try {
                let pdfPageNum = pageData.pdfPageNum;
                if (!pdfPageNum && pageData.pdfAssetId) {
                  const m = pageData.pdfAssetId.match(/-page-(\d+)$/);
                  if (m) pdfPageNum = parseInt(m[1], 10);
                }
                if (!pdfPageNum) return; // Non-PDF page: never overwrite with PDF!

                const pdfDoc = window.PDFEngine && typeof window.PDFEngine.getPDFDoc === 'function'
                  ? await window.PDFEngine.getPDFDoc(pageData.notebookId, this.storage)
                  : null;

                if (!pdfDoc || view._renderSession !== session || !view.bgCtx) return;
                if (pdfPageNum < 1 || pdfPageNum > pdfDoc.numPages) return;

                const pdfPage   = await pdfDoc.getPage(pdfPageNum);
                const unscaledVp = pdfPage.getViewport({ scale: 1.0 });
                const vecScale  = (width * dpr) / unscaledVp.width;
                const vecVp     = pdfPage.getViewport({ scale: vecScale });

                const vecCanvas = document.createElement('canvas');
                vecCanvas.width  = Math.round(vecVp.width);
                vecCanvas.height = Math.round(vecVp.height);
                const vCtx = vecCanvas.getContext('2d', { alpha: false });
                vCtx.fillStyle = '#FFFFFF';
                vCtx.fillRect(0, 0, vecCanvas.width, vecCanvas.height);
                await pdfPage.render({ canvasContext: vCtx, viewport: vecVp }).promise;

                if (view._renderSession !== session || !view.bgCtx) return;

                // Overwrite Phase 1 raster with pixel-perfect vector render
                view.bgCtx.drawImage(vecCanvas, 0, 0, width, height);

                // Refresh strokes/overlays on top of the new sharp background
                this.renderPageStrokes(view);
                this.renderPageTextOverlays(view);
                this.renderPageImages(view);
              } catch (e) {
                // Phase 1 already visible — silent fallback, user sees no difference
              }
            })();

          } else {
            // ─── No cached image at all → pure on-demand render ───
            let renderedOnDemand = false;
            try {
              let pdfPageNum = pageData.pdfPageNum;
              if (!pdfPageNum && pageData.pdfAssetId) {
                const m = pageData.pdfAssetId.match(/-page-(\d+)$/);
                if (m) pdfPageNum = parseInt(m[1], 10);
              }

              if (pdfPageNum) {
                const pdfDoc = window.PDFEngine && typeof window.PDFEngine.getPDFDoc === 'function'
                  ? await window.PDFEngine.getPDFDoc(pageData.notebookId, this.storage)
                  : null;

                if (view._renderSession !== session || !view.bgCanvas) return;

                if (pdfDoc && pdfPageNum >= 1 && pdfPageNum <= pdfDoc.numPages) {
                  const pdfPage = await pdfDoc.getPage(pdfPageNum);
                  const unscaledVp = pdfPage.getViewport({ scale: 1.0 });
                  // Full DPR-scale: no artificial cap — matches the import resolution exactly
                  const fitScale = (width * dpr) / unscaledVp.width;
                  const renderVp = pdfPage.getViewport({ scale: fitScale });
                  const rW = Math.round(renderVp.width);
                  const rH = Math.round(renderVp.height);

                  const renderCanvas = document.createElement('canvas');
                  renderCanvas.width = rW;
                  renderCanvas.height = rH;
                  const rCtx = renderCanvas.getContext('2d', { alpha: false });
                  rCtx.fillStyle = '#FFFFFF';
                  rCtx.fillRect(0, 0, renderCanvas.width, renderCanvas.height);
                  await pdfPage.render({ canvasContext: rCtx, viewport: renderVp }).promise;

                  if (view._renderSession === session && view.bgCtx) {
                    view.bgCtx.drawImage(renderCanvas, 0, 0, width, height);
                  }

                  let newBlob = await new Promise(r => renderCanvas.toBlob(r, 'image/webp', 0.98));
                  if (!newBlob) {
                    newBlob = await new Promise(r => renderCanvas.toBlob(r, 'image/png'));
                  }
                  if (newBlob) {
                    await this.storage.saveAsset(pageData.pdfAssetId, newBlob);
                    if (!view._blobUrl) {
                      view._blobUrl = URL.createObjectURL(newBlob);
                      container.style.backgroundImage = `url("${view._blobUrl}")`;
                      container.style.backgroundSize = '100% 100%';
                      container.style.backgroundRepeat = 'no-repeat';
                    }
                  }
                  renderedOnDemand = true;
                }
              }
            } catch (e) {
              console.warn('On-demand PDF render failed:', e);
            }

            if (view._renderSession !== session || !view.bgCanvas) return;

            if (!renderedOnDemand) {
              this.drawTemplateBackground(bgCtx, pageData.template || 'grid', width, height);
            }
          }
        } catch(e) {
          if (view._renderSession !== session || !view.bgCanvas) return;
          this.drawTemplateBackground(bgCtx, pageData.template || 'grid', width, height);
        }
      } else {
        this.drawTemplateBackground(bgCtx, pageData.template || 'grid', width, height);
      }

      if (view._renderSession !== session || !view.bgCanvas) return;

      this.renderPageStrokes(view);
      this.renderPageTextOverlays(view);
      this.renderPageImages(view);

      // Bind pointer events NOW that uiCanvas exists
      this.bindPagePointerEvents(view);

      if (this._currentCursorStyle && view.uiCanvas) {
        view.uiCanvas.style.cursor = this._currentCursorStyle;
      }

      view.canvasReady = true;
    } finally {
      view.canvasLoading = false;
    }
  }

  // Safely destroys canvas DOM elements and releases GPU VRAM backing store memory
  // when a page scrolls far outside the active viewport (>2 pages away).
  _destroyPageCanvases(view) {
    if (!view) return;
    view._renderSession = (view._renderSession || 0) + 1; // Invalidate any in-flight async render
    view.canvasReady   = false;
    view.canvasLoading = false;

    if (view.bgCanvas)     { view.bgCanvas.remove();     view.bgCanvas = null;     view.bgCtx = null; }
    if (view.strokeCanvas) { view.strokeCanvas.remove(); view.strokeCanvas = null; view.strokeCtx = null; }
    if (view.activeCanvas) { view.activeCanvas.remove(); view.activeCanvas = null; view.activeCtx = null; }
    if (view.uiCanvas)     { view.uiCanvas.remove();     view.uiCanvas = null;     view.uiCtx = null; }

    // Preserve container background image so off-screen page stays seamless when scrolling back
    view.container.style.backgroundColor = '#FFFFFF';
  }

  // Legacy alias kept for any internal callers (zoom, addPage, etc.)
  async createPageView(pageData, index, storage) {
    const view = this._createPagePlaceholder(pageData, index);
    await this._initPageCanvases(view);
    return view;
  }


  drawTemplateBackground(ctx, templateType, width, height) {
    ctx.save();
    if (templateType === 'dark-grid') {
      ctx.fillStyle = '#1C1C1E';
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = '#2C2C2E';
      ctx.lineWidth = 1;
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = '#E5E5EA';
      ctx.lineWidth = 1;
    }

    const gridSpacing = 28;

    if (templateType === 'lined') {
      for (let y = 80; y < height - 40; y += gridSpacing) {
        ctx.beginPath(); ctx.moveTo(40, y); ctx.lineTo(width - 40, y); ctx.stroke();
      }
      ctx.strokeStyle = '#FF2D55';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(80, 0); ctx.lineTo(80, height); ctx.stroke();

    } else if (templateType === 'grid' || templateType === 'dark-grid') {
      for (let x = 0; x < width; x += gridSpacing) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
      }
      for (let y = 0; y < height; y += gridSpacing) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
      }

    } else if (templateType === 'dotted') {
      ctx.fillStyle = templateType === 'dark-grid' ? '#545458' : '#C7C7CC';
      for (let x = 20; x < width; x += gridSpacing) {
        for (let y = 20; y < height; y += gridSpacing) {
          ctx.beginPath(); ctx.arc(x, y, 1.2, 0, Math.PI * 2); ctx.fill();
        }
      }

    } else if (templateType === 'cornell') {
      ctx.strokeStyle = '#007AFF';
      ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(220, 80); ctx.lineTo(220, height - 140); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(40, height - 140); ctx.lineTo(width - 40, height - 140); ctx.stroke();
      
      ctx.strokeStyle = '#E5E5EA';
      ctx.lineWidth = 1;
      for (let y = 90; y < height - 150; y += gridSpacing) {
        ctx.beginPath(); ctx.moveTo(230, y); ctx.lineTo(width - 40, y); ctx.stroke();
      }
    }

    ctx.restore();
  }

  getCanvasCoords(e, view) {
    const el = view.uiCanvas || view.container;
    const rect = el.getBoundingClientRect();
    const tiltX = e.tiltX || 0;
    const tiltY = e.tiltY || 0;
    const tilt = Math.hypot(tiltX, tiltY);

    // Left-Handed Stylus Offset & Tilt Compensation:
    // When left-handed writers tilt the pen leftward (negative tiltX), digitizers and glass parallax
    // misplace the detected center to the left of the actual physical tip.
    // We compensate by shifting X to the right in physical screen space, scaled relative to pen size.
    let compX_screen = 0;
    if (e.pointerType === 'pen' && this.isLeftHanded) {
      const curTool = window.ToolState ? window.ToolState.currentTool : 'pen';
      const curSize = window.ToolState ? (
        curTool === 'highlighter' ? (window.ToolState.highlighterSize || 20) :
        curTool === 'pencil' ? (window.ToolState.pencilSize || 1.2) :
        (window.ToolState.size || 2.0)
      ) : 2.0;

      // Scale offset dynamically relative to 2.0px baseline so fine pens don't overshoot
      const sizeScale = curTool === 'highlighter'
        ? 1.0 
        : Math.max(0.35, Math.min(1.5, Math.sqrt(curSize / 2.0)));

      compX_screen += (this.stylusOffsetX || 0) * sizeScale;

      if (this.autoTiltCompensation && tiltX < 0) {
        // tiltX is negative (-10 to -70 deg), add proportional offset based on tilt angle
        const tiltIntensity = Math.min(1.8, Math.abs(tiltX) / 30);
        compX_screen += (tiltIntensity * 2.5 * sizeScale);
      }
    }

    const currentZoom = this.zoom || 1.0;

    return {
      x: (e.clientX - rect.left + compX_screen) / currentZoom,
      y: (e.clientY - rect.top) / currentZoom,
      pressure: (e.pressure !== undefined && e.pressure > 0) ? e.pressure : 0.5,
      tilt,
      tiltX,
      tiltY
    };
  }

  bindPagePointerEvents(view) {
    // uiCanvas must exist before binding pointer events!
    const target = view.uiCanvas;
    if (!target) return;

    // Suppress native browser context menu (e.g. from long-press, stylus barrel button, or right-click)
    target.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      return false;
    });

    if (view.container) {
      view.container.addEventListener('contextmenu', (e) => {
        if (e.target.closest('input, textarea, [contenteditable="true"]')) return;
        e.preventDefault();
        e.stopPropagation();
        return false;
      });
    }

    target.addEventListener('touchstart', (e) => {
      if (e.touches.length >= 2) {
        this.isPinching = true;
        this.isDrawing = false;
        this.currentPoints = [];
        this.clearLayer(view.activeCtx, view);

        const t1 = e.touches[0];
        const t2 = e.touches[1];
        this.initialPinchDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
        this.initialZoom = this.zoom;

        this.lastMidX = (t1.clientX + t2.clientX) / 2;
        this.lastMidY = (t1.clientY + t2.clientY) / 2;

        // Clear any single-touch scroll state when pinch starts
        this._touchScrollStart = null;
        return;
      }

      // Single finger on canvas → track for manual scrolling (only if Touch Drawing is disabled)
      // Only start scroll tracking if pen is NOT currently drawing and not in eyedropper mode or dismissing popovers
      const isPopoverOpen = !!(
        (document.getElementById('color-wheel-popover') && !document.getElementById('color-wheel-popover').classList.contains('hidden')) ||
        (document.getElementById('tool-popover') && !document.getElementById('tool-popover').classList.contains('hidden'))
      );
      if (!this.touchDrawingEnabled && e.touches.length === 1 && !this.isPinching && !this.isDrawing && !this.isEyedropperActive && !isPopoverOpen) {
        this._touchScrollStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }
    }, { passive: true });

    target.addEventListener('touchmove', (e) => {
      if (e.touches.length >= 2) {
        this.isPinching = true;
        this.isDrawing = false;
        this.currentPoints = [];
        this.clearLayer(view.activeCtx, view);

        const t1 = e.touches[0];
        const t2 = e.touches[1];

        const currentMidX = (t1.clientX + t2.clientX) / 2;
        const currentMidY = (t1.clientY + t2.clientY) / 2;
        const currentDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);

        if (this.initialPinchDist > 0) {
          const scale = currentDist / this.initialPinchDist;
          const newZoom = this.initialZoom * scale;
          this.pinchZoomAndPan(newZoom, currentMidX, currentMidY, this.lastMidX, this.lastMidY);

          this.lastMidX = currentMidX;
          this.lastMidY = currentMidY;
        }

        // Clear single-touch scroll when pinching
        this._touchScrollStart = null;

        if (e.cancelable) e.preventDefault();
        return;
      }

      // Single finger → manually scroll the viewport (only if Touch Drawing is disabled)
      // Guard: isDrawing=true means stylus is active — do NOT scroll while pen is drawing!
      if (!this.touchDrawingEnabled && !this.isEyedropperActive && e.touches.length === 1 && this._touchScrollStart && !this.isPinching && !this.isDrawing) {
        const dx = this._touchScrollStart.x - e.touches[0].clientX;
        const dy = this._touchScrollStart.y - e.touches[0].clientY;
        this.viewport.scrollBy(dx, dy);
        this._touchScrollStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }
    }, { passive: true });

    target.addEventListener('touchend', (e) => {
      // Clear single-touch scroll state
      this._touchScrollStart = null;

      if (e.touches.length < 2) {
        // Reset pinch state with a short delay so any lingering pointerdown from
        // the last finger lift doesn't get blocked by isPinching still being true
        setTimeout(() => {
          this.isPinching = false;
          this.initialPinchDist = 0;
          this.lastMidX = undefined;
          this.lastMidY = undefined;
        }, 60);
      }
    });

    target.addEventListener('touchcancel', () => {
      this.isPinching = false;
      this.initialPinchDist = 0;
      this.lastMidX = undefined;
      this.lastMidY = undefined;
    });

    target.addEventListener('pointerdown', (e) => {
      // Prevent browser right click / barrel button popup
      if (e.button === 2) {
        e.preventDefault();
      }

      // Stylus Eraser Tail Detection (Chromebook USI / EMR Eraser tail end)
      const isEraserTail = (e.pointerType === 'eraser') || (e.button === 5) || ((e.buttons & 32) === 32);
      if (isEraserTail) {
        if (window.ToolState.currentTool !== 'eraser') {
          this.previousToolBeforeEraser = window.ToolState.currentTool;
          window.ToolState.currentTool = 'eraser';
          this.updateToolUI('eraser');
        }
      }

      // Dismiss popovers cleanly without drawing any dot or starting any stroke
      const cwPopover = document.getElementById('color-wheel-popover');
      const toolPopover = document.getElementById('tool-popover');
      let dismissedPopover = false;

      if (cwPopover && !cwPopover.classList.contains('hidden')) {
        cwPopover.classList.add('hidden');
        const cwBtn = document.getElementById('btn-custom-color');
        if (cwBtn) cwBtn.classList.remove('active');
        dismissedPopover = true;
      }

      if (toolPopover && !toolPopover.classList.contains('hidden')) {
        toolPopover.classList.add('hidden');
        dismissedPopover = true;
      }

      if (dismissedPopover) {
        this._touchScrollStart = null;
        if (e.cancelable) e.preventDefault();
        return;
      }

      const pt = this.getCanvasCoords(e, view);


      // Text Box -> Lasso Tool Bounding Box integration
      if (view.pageData && view.pageData.textBoxes && view.pageData.textBoxes.length > 0) {
        const editingBox = view.pageData.textBoxes.find(tb => tb.state === 'editing');
        if (editingBox) {
          const txt = (editingBox.text || '').trim();
          if (!txt || txt === 'พิมพ์ข้อความที่นี่...') {
            view.pageData.textBoxes = view.pageData.textBoxes.filter(tb => tb.id !== editingBox.id);
            this.renderPageTextOverlays(view);
          } else {
            editingBox.text = txt;
            this.selectTextBoxInLasso(view, editingBox);
          }
          this.onPageModified(view.index);
          return;
        }
      }


      const handleHit = (this.activePageIndex === view.index) ? this.hitTestSelectionHandles(pt) : null;
      if (handleHit) {
        if (handleHit === 'crop') {
          if (e.cancelable) e.preventDefault();
          this.isDrawing = false;
          const targetImg = this.selectedImages ? this.selectedImages[0] : null;
          if (targetImg && window.imageCropper) {
            window.imageCropper.open(targetImg.src, (croppedDataUrl) => {
              this.onBeforePageModified(view.index);
              const imgEl = new Image();
              imgEl.onload = () => {
                const oldW = targetImg.w;
                targetImg.src = croppedDataUrl;
                targetImg.naturalWidth = imgEl.naturalWidth;
                targetImg.naturalHeight = imgEl.naturalHeight;
                targetImg.h = Math.round(oldW * (imgEl.naturalHeight / imgEl.naturalWidth));
                this.computeSelectionBoundingBox();
                this.renderPageImages(view);
                this.renderSelectionBoundingBox(view);
                this.onPageModified(view.index);
              };
              imgEl.src = croppedDataUrl;
            });
          }
          return;
        }
        if (handleHit === 'copy') {
          if (e.cancelable) e.preventDefault();
          this.isDrawing = false;
          this.copySelectedObjects(view);
          return;
        }
        if (handleHit === 'delete') {
          if (e.cancelable) e.preventDefault();
          this.isDrawing = false;
          this.deleteSelectedObjects(view);
          return;
        }


        this.onBeforePageModified(view.index);
        this.activePageIndex = view.index;
        this.isDrawing = true;
        if (handleHit === 'line-p1' || handleHit === 'line-p2') {
          this.isAdjustingLineEndpoint = handleHit;
        } else if (handleHit === 'rotate') {
          this.isRotatingSelection = true;
        } else {
          this.isResizingSelection = true;
          this.resizeHandle = handleHit;
        }
        this.dragStartPos = pt;
        this.snapshotInitSelectionState();
        target.setPointerCapture(e.pointerId);
        if (e.cancelable) e.preventDefault();
        return;
      }

      if (this.activeLineEndpoints) {
        // Confirm line edit & hide endpoint handles 🔵 when clicking elsewhere without starting a new line!
        this.activeLineEndpoints = null;
        this.activeLineStroke = null;
        this.clearLayer(view.uiCtx, view);
        if (e.cancelable) e.preventDefault();
        return;
      }

      if (this.selectionBox) {
        // Only interact with selection box if this pointer event is on the same page the selection belongs to
        if (this.activePageIndex === view.index) {
          const cx = this.selectionBox.x + this.selectionBox.w / 2;
          const cy = this.selectionBox.y + this.selectionBox.h / 2;
          const cos = Math.cos(-this.selectionAngle || 0);
          const sin = Math.sin(-this.selectionAngle || 0);
          const localPtX = cx + (pt.x - cx) * cos - (pt.y - cy) * sin;
          const localPtY = cy + (pt.x - cx) * sin + (pt.y - cy) * cos;

          if (localPtX >= this.selectionBox.x && localPtX <= this.selectionBox.x + this.selectionBox.w &&
              localPtY >= this.selectionBox.y && localPtY <= this.selectionBox.y + this.selectionBox.h) {
            this.onBeforePageModified(view.index);
            this.activePageIndex = view.index;
            this.isDrawing = true;
            this.isDraggingSelection = true;
            this.dragStartPos = pt;
            this.snapshotInitSelectionState();
            this.initSelectionDragGhost(view, e.clientX, e.clientY);
            target.setPointerCapture(e.pointerId);
            if (e.cancelable) e.preventDefault();
            return;
          }
        }

        // Tapping outside commits/dismisses the bounding box without immediately drawing a new shape/stroke!
        this.clearSelection();
        if (e.cancelable) e.preventDefault();
        return;
      }

      if (window.ToolState.currentTool === 'lasso') {
        // Hit-test images on this page to select/drag immediately
        if (view.pageData && view.pageData.images && view.pageData.images.length > 0) {
          for (let i = view.pageData.images.length - 1; i >= 0; i--) {
            const img = view.pageData.images[i];
            if (pt.x >= img.x && pt.x <= img.x + img.w && pt.y >= img.y && pt.y <= img.y + img.h) {
              this.selectImageInLasso(view, img);
              this.onBeforePageModified(view.index);
              this.activePageIndex = view.index;
              this.isDrawing = true;
              this.isDraggingSelection = true;
              this.dragStartPos = pt;
              this.snapshotInitSelectionState();
              this.initSelectionDragGhost(view, e.clientX, e.clientY);
              target.setPointerCapture(e.pointerId);
              if (e.cancelable) e.preventDefault();
              return;
            }
          }
        }

        // Hit-test text boxes on this page to select/drag immediately
        if (view.pageData && view.pageData.textBoxes && view.pageData.textBoxes.length > 0) {
          for (let i = view.pageData.textBoxes.length - 1; i >= 0; i--) {
            const tb = view.pageData.textBoxes[i];
            const charW = (tb.fontSize || 18) * 0.6;
            const tbW = Math.max(50, (tb.text || '').length * charW + 20);
            const tbH = Math.max(24, (tb.fontSize || 18) * 1.5);
            if (pt.x >= tb.x && pt.x <= tb.x + tbW && pt.y >= tb.y && pt.y <= tb.y + tbH) {
              this.selectTextBoxInLasso(view, tb);
              this.onBeforePageModified(view.index);
              this.activePageIndex = view.index;
              this.isDrawing = true;
              this.isDraggingSelection = true;
              this.dragStartPos = pt;
              this.snapshotInitSelectionState();
              this.initSelectionDragGhost(view, e.clientX, e.clientY);
              target.setPointerCapture(e.pointerId);
              if (e.cancelable) e.preventDefault();
              return;
            }
          }
        }
      }

      if (this.isEyedropperActive) {
        if (e.cancelable) e.preventDefault();
        try { target.setPointerCapture(e.pointerId); } catch (err) {}
        this._isEyedropperDown = true;
        const activeView = this.findPageViewAtClientPoint(e.clientX, e.clientY) || view;
        const targetPt = this.getCanvasCoords(e, activeView);
        this.renderLoupe(activeView, targetPt, e.clientX, e.clientY);
        return;
      }

      if (window.ToolState.currentTool === 'text') {
        this.addTextBox(view, pt.x, pt.y);
        return;
      }

      if (window.ToolState.currentTool === 'fill') {
        if (e.cancelable) e.preventDefault();
        this.applyFloodFill(view, pt);
        return;
      }

      if (e.pointerType === 'touch') {
        if (!this.touchDrawingEnabled) {
          return;
        }
        // In Touch Drawing Mode: single finger draws on canvas!
        this._touchScrollStart = null;
      }

      // Pen/Stylus: always clear any stale isPinching state immediately
      // (stylus doesn't go through touchend so isPinching might be stuck true)
      if (e.pointerType === 'pen' || e.pointerType === 'eraser') {
        this.isPinching = false;
        this.initialPinchDist = 0;
        // Also clear any lingering touch-scroll state — stylus fired touchstart on some ChromeOS
        // devices which would set _touchScrollStart; wipe it so page doesn't scroll while drawing
        this._touchScrollStart = null;
      }

      if (this.isPinching) return;
      if (e.cancelable) e.preventDefault();
      target.setPointerCapture(e.pointerId);


      this.activePageIndex = view.index;
      this.onActivePageChanged(view.index);

      this.isDrawing = true;
      this.currentPoints = [pt];
      this._lastRawPt = pt;
      this._smoothPt = { x: pt.x, y: pt.y, pressure: pt.pressure, tilt: pt.tilt, tiltX: pt.tiltX, tiltY: pt.tiltY };
      this.lastPointerTime = Date.now();
      if (this.shapeHoldTimer) clearTimeout(this.shapeHoldTimer);
      this.heldShape = null;


      // SAVE UNDO SNAPSHOT BEFORE NEW DRAWING ACTION BEGINS!
      // (Eraser is handled lazily inside eraseStrokesAndImagesAtPoint to prevent synchronous freeze!)
      if (window.ToolState.currentTool === 'pen' || 
          window.ToolState.currentTool === 'highlighter' || 
          window.ToolState.currentTool === 'pencil' || 
          window.ToolState.currentTool === 'shape') {
        this.onBeforePageModified(view.index);
      }

      if (window.ToolState.currentTool === 'laser') {
        if (this.laserAnimId) {
          cancelAnimationFrame(this.laserAnimId);
          this.laserAnimId = null;
        }

        // If drawn on a different page, clear old page's laser layer
        if (this.laserActiveView && this.laserActiveView !== view) {
          if (this.laserActiveView.uiCtx) {
            this.clearLayer(this.laserActiveView.uiCtx, this.laserActiveView);
          }
          this.laserStrokes = [];
        }
        this.laserActiveView = view;

        // If previously idle, start clean list; if still active or fading within time limit, KEEP existing strokes!
        if (!this.laserStrokes || this.laserState === 'idle') {
          this.laserStrokes = [];
        }

        this.laserState = 'drawing';
        this.laserAlpha = 1.0;
        this.currentLaserStroke = [pt];
        this.laserStrokes.push(this.currentLaserStroke);
        this.laserPoints = this.currentLaserStroke;
        this.renderLaserLine(view);
        return;
      }

      if (window.ToolState.currentTool === 'lasso') {
        this.lassoPolygon = [pt];
        this.selectedStrokes = [];
        this.selectedImages = [];
        this.selectedTextBoxes = [];
        this.selectionBox = null;
        this.clearLayer(view.uiCtx, view);
        return;
      }

      if (window.ToolState.currentTool === 'lens') {
        if (this.lensCropBox) {
          let { x, y, w, h } = this.lensCropBox;
          const realX = w < 0 ? x + w : x;
          const realY = h < 0 ? y + h : y;
          const realW = Math.abs(w);
          const realH = Math.abs(h);

          // 1. Check if clicking the actual Search Pill Button ONLY!
          if (realW >= 50 && realH >= 30) {
            const btnW = Math.min(realW - 16, 210);
            const btnH = 36;
            const btnX = realX + (realW - btnW) / 2;
            const btnY = realY + (realH - btnH) / 2;

            if (pt.x >= btnX && pt.x <= btnX + btnW && pt.y >= btnY && pt.y <= btnY + btnH) {
              if (e.cancelable) e.preventDefault();
              this.searchWithGoogleLens(view);
              return;
            }
          }

          // 2. Check if clicking any of the 4 corner handles for resizing
          const handleRadius = 24;
          const corners = [
            { id: 'tl', cx: realX, cy: realY },
            { id: 'tr', cx: realX + realW, cy: realY },
            { id: 'br', cx: realX + realW, cy: realY + realH },
            { id: 'bl', cx: realX, cy: realY + realH }
          ];

          let hitCorner = null;
          for (const c of corners) {
            if (Math.hypot(pt.x - c.cx, pt.y - c.cy) <= handleRadius) {
              hitCorner = c.id;
              break;
            }
          }

          if (hitCorner) {
            this.isResizingLensBox = hitCorner;
            this.initLensBox = { x: realX, y: realY, w: realW, h: realH };
            this.dragStartPos = pt;
            this.activePageIndex = view.index;
            this.isDrawing = true;
            target.setPointerCapture(e.pointerId);
            if (e.cancelable) e.preventDefault();
            return;
          }

          // 3. Check if clicking inside the box to drag/move the box
          if (pt.x >= realX && pt.x <= realX + realW && pt.y >= realY && pt.y <= realY + realH) {
            this.isDraggingLensBox = true;
            this.initLensBox = { x: realX, y: realY, w: realW, h: realH };
            this.dragStartPos = pt;
            this.activePageIndex = view.index;
            this.isDrawing = true;
            target.setPointerCapture(e.pointerId);
            if (e.cancelable) e.preventDefault();
            return;
          }
        }

        // 4. Otherwise, start dragging a new Google Lens crop box from this point
        this.lensCropBox = { x: pt.x, y: pt.y, w: 0, h: 0 };
        this.isResizingLensBox = null;
        this.isDraggingLensBox = false;
        this.activePageIndex = view.index;
        this.isDrawing = true;
        target.setPointerCapture(e.pointerId);
        if (e.cancelable) e.preventDefault();
        return;
      }

      if (window.ToolState.currentTool === 'eraser') {
        this._eraserUndoCaptured = false;
        this._hasErasedSomething = false;
        this.activePageIndex = view.index;
        this.isDrawing = true;
        target.setPointerCapture(e.pointerId);
        if (e.cancelable) e.preventDefault();
        this.eraseStrokesAndImagesAtPoint(view, pt);
        if (window.ToolState.eraserMode === 'pixel') {
          this.pixelErase(view, pt);
        }
        this.drawEraserCursor(view, pt);
        return;
      }
    }, { passive: false });

    target.addEventListener('pointermove', (e) => {
      if (this.isPinching) return;

      const pt = this.getCanvasCoords(e, view);

      if (this.isEyedropperActive) {
        if (e.cancelable) e.preventDefault();
        const activeView = this.findPageViewAtClientPoint(e.clientX, e.clientY) || view;
        const targetPt = this.getCanvasCoords(e, activeView);
        this.renderLoupe(activeView, targetPt, e.clientX, e.clientY);
        return;
      }

      if (this.isAdjustingLineEndpoint && this.activeLineEndpoints && this.activeLineStroke) {
        if (e.cancelable) e.preventDefault();

        const anchor = (this.isAdjustingLineEndpoint === 'line-p1') ? this.activeLineEndpoints.p2 : this.activeLineEndpoints.p1;
        const snapped = this.snapLineAngle(anchor.x, anchor.y, pt.x, pt.y);

        if (this.isAdjustingLineEndpoint === 'line-p1') {
          this.activeLineEndpoints.p1 = { x: snapped.x2, y: snapped.y2 };
        } else {
          this.activeLineEndpoints.p2 = { x: snapped.x2, y: snapped.y2 };
        }

        const p1 = this.activeLineEndpoints.p1;
        const p2 = this.activeLineEndpoints.p2;
        const steps = 20;
        const newPoints = [];
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          newPoints.push({
            x: p1.x + (p2.x - p1.x) * t,
            y: p1.y + (p2.y - p1.y) * t,
            pressure: 0.8
          });
        }
        this.activeLineStroke.points = newPoints;

        this.renderPageStrokes(view);
        this.renderLineEndpoints(view);
        return;
      }

      if (this.isResizingSelection || this.isDraggingSelection || this.isRotatingSelection) {

        if (e.cancelable) e.preventDefault();

        if (this.isRotatingSelection && this.dragStartPos && this.initSelectionState && this.selectionBox) {
          const centerX = this.initSelectionState.box.x + this.initSelectionState.box.w / 2;
          const centerY = this.initSelectionState.box.y + this.initSelectionState.box.h / 2;

          const initAngle = Math.atan2(this.dragStartPos.y - centerY, this.dragStartPos.x - centerX);
          const currentAngle = Math.atan2(pt.y - centerY, pt.x - centerX);
          const angleRad = currentAngle - initAngle;

          this.applySelectionRotate(angleRad, centerX, centerY, view);
          return;
        }

        if (this.isResizingSelection && this.dragStartPos && this.initSelectionState) {
          const dx = pt.x - this.dragStartPos.x;
          const dy = pt.y - this.dragStartPos.y;
          this.applySelectionResize(dx, dy, view);
          return;
        }

        if (this.isDraggingSelection && this.dragStartPos && this.selectionBox && this.initSelectionState) {
          if (this._dragGhostCanvas) {
            this.updateSelectionDragGhost(e.clientX, e.clientY);
          } else {
            const dx = pt.x - this.dragStartPos.x;
            const dy = pt.y - this.dragStartPos.y;

            this.selectionBox.x = this.initSelectionState.box.x + dx;
            this.selectionBox.y = this.initSelectionState.box.y + dy;

            this.selectedImages.forEach((img, idx) => {
              const initImg = this.initSelectionState.images[idx];
              img.x = initImg.x + dx;
              img.y = initImg.y + dy;
              if (img._el) {
                img._el.style.left = `${img.x}px`;
                img._el.style.top = `${img.y}px`;
              }
            });

            this.selectedTextBoxes.forEach((tb, idx) => {
              const initTb = this.initSelectionState.textBoxes[idx];
              tb.x = initTb.x + dx;
              tb.y = initTb.y + dy;
              if (tb._el) {
                tb._el.style.left = `${tb.x}px`;
                tb._el.style.top = `${tb.y}px`;
              }
            });

            this.renderSelectionDragPreview(view, dx, dy);
          }
          return;
        }
      }


      if ((e.pointerType === 'touch' && !this.touchDrawingEnabled) || window.ToolState.currentTool === 'text') return;
      if (!this.isDrawing || this.activePageIndex !== view.index) return;
      if (e.cancelable) e.preventDefault();

      if (window.ToolState.currentTool === 'laser') {
        if (this.currentLaserStroke) {
          this.currentLaserStroke.push(pt);
          this.renderLaserLine(view);
        }
        return;
      }

      if (window.ToolState.currentTool === 'lasso') {
        const last = this.lassoPolygon[this.lassoPolygon.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 3) {
          this.lassoPolygon.push(pt);
          this.renderLassoFreehandPath(view);
        }
        return;
      }

      if (window.ToolState.currentTool === 'lens' && this.isDrawing && this.lensCropBox) {
        if (this.isResizingLensBox && this.initLensBox && this.dragStartPos) {
          const dx = pt.x - this.dragStartPos.x;
          const dy = pt.y - this.dragStartPos.y;
          const init = this.initLensBox;

          let newX = init.x;
          let newY = init.y;
          let newW = init.w;
          let newH = init.h;

          if (this.isResizingLensBox === 'br') {
            newW = Math.max(20, init.w + dx);
            newH = Math.max(20, init.h + dy);
          } else if (this.isResizingLensBox === 'tr') {
            newW = Math.max(20, init.w + dx);
            newH = Math.max(20, init.h - dy);
            newY = init.y + (init.h - newH);
          } else if (this.isResizingLensBox === 'bl') {
            newW = Math.max(20, init.w - dx);
            newH = Math.max(20, init.h + dy);
            newX = init.x + (init.w - newW);
          } else if (this.isResizingLensBox === 'tl') {
            newW = Math.max(20, init.w - dx);
            newH = Math.max(20, init.h - dy);
            newX = init.x + (init.w - newW);
            newY = init.y + (init.h - newH);
          }

          this.lensCropBox = { x: newX, y: newY, w: newW, h: newH };
          this.renderLensCropBox(view);
          return;
        }

        if (this.isDraggingLensBox && this.initLensBox && this.dragStartPos) {
          const dx = pt.x - this.dragStartPos.x;
          const dy = pt.y - this.dragStartPos.y;
          this.lensCropBox.x = this.initLensBox.x + dx;
          this.lensCropBox.y = this.initLensBox.y + dy;
          this.renderLensCropBox(view);
          return;
        }

        this.lensCropBox.w = pt.x - this.lensCropBox.x;
        this.lensCropBox.h = pt.y - this.lensCropBox.y;
        this.renderLensCropBox(view);
        return;
      }

      if (window.ToolState.currentTool === 'eraser') {
        if (this.isDrawing) {
          this.eraseStrokesAndImagesAtPoint(view, pt);
          if (window.ToolState.eraserMode === 'pixel') {
            this.pixelErase(view, pt);
          }
        }

        // Draw premium Clean Frosted Glass eraser cursor
        this.drawEraserCursor(view, pt);
        return;
      }


      // Coalesced events tracking for ultra-responsive 120Hz/240Hz digitizer polling
      const rawEvents = (e.getCoalescedEvents && e.getCoalescedEvents().length > 0)
        ? e.getCoalescedEvents()
        : [e];

      for (let ei = 0; ei < rawEvents.length; ei++) {
        const subEvt = rawEvents[ei];
        const rawPt = this.getCanvasCoords(subEvt, view);

        if (this.currentPoints.length === 0) {
          this.currentPoints.push(rawPt);
          this._lastRawPt = rawPt;
          this._smoothPt = { x: rawPt.x, y: rawPt.y, pressure: rawPt.pressure, tilt: rawPt.tilt, tiltX: rawPt.tiltX, tiltY: rawPt.tiltY };
          continue;
        }

        const lastRaw = this._lastRawPt || this.currentPoints[this.currentPoints.length - 1];
        const dx = rawPt.x - lastRaw.x;
        const dy = rawPt.y - lastRaw.y;
        const dist = Math.hypot(dx, dy);

        // 1. Hardware Jitter Deadzone: ignore sub-pixel digitizer quantization while preserving tiny Thai accents
        const deadzone = Math.max(0.15, 0.4 / (this.zoom || 1.0));
        if (dist < deadzone && this.currentPoints.length > 1) {
          continue;
        }
        this._lastRawPt = rawPt;

        // 2. Adaptive StreamLine Filter for Tilt Compensation:
        // Chromebook USI pens suffer severe centroid hopping when tilted (> 20°).
        // Adapt alpha dynamically: upright = 0.75 (instantaneous), heavy tilt = down to 0.40 (smooth & stable)
        const tiltDeg = rawPt.tilt || 0;
        let alpha = 0.75;
        if (tiltDeg > 20) {
          const tiltRatio = Math.min(1.0, (tiltDeg - 20) / 50); // 0 at 20°, 1 at 70°
          alpha = 0.75 - (tiltRatio * 0.35); // Smoothly transitions from 0.75 down to 0.40
        }

        const prevSmooth = this._smoothPt || lastRaw;
        const smoothX = prevSmooth.x + alpha * (rawPt.x - prevSmooth.x);
        const smoothY = prevSmooth.y + alpha * (rawPt.y - prevSmooth.y);

        // 3. Pressure Low-Pass Filter: dampens erratic side-load friction spikes
        const prevPr = (prevSmooth.pressure !== undefined && prevSmooth.pressure > 0) ? prevSmooth.pressure : 0.5;
        const smoothPr = prevPr * 0.70 + (rawPt.pressure || 0.5) * 0.30;

        this._smoothPt = {
          x: smoothX,
          y: smoothY,
          pressure: smoothPr,
          tilt: rawPt.tilt,
          tiltX: rawPt.tiltX,
          tiltY: rawPt.tiltY
        };

        this.currentPoints.push(this._smoothPt);
      }

      if (this.shapeHoldTimer) clearTimeout(this.shapeHoldTimer);

      const tool = window.ToolState.currentTool;
      if (tool === 'highlighter' || tool === 'pen' || tool === 'pencil' || tool === 'shape') {
        this.shapeHoldTimer = setTimeout(() => {
          if (this.isDrawing && this.currentPoints.length >= 2) {
            if (tool === 'highlighter' || tool === 'pen' || tool === 'pencil') {
              const startPt = this.currentPoints[0];
              const endPt = this.currentPoints[this.currentPoints.length - 1];
              this.heldShape = {
                type: 'line',
                x1: startPt.x, y1: startPt.y,
                x2: endPt.x, y2: endPt.y
              };
              this.renderShapePreview(view, this.heldShape);
            } else if (tool === 'shape') {
              const detected = window.detectShape(this.currentPoints);
              if (detected) {
                this.heldShape = detected;
                this.renderShapePreview(view, detected);
              }
            }
          }
        }, 300);
      }

      if (!this.heldShape) {
        this.renderLiveStroke(view);
      } else if (tool === 'highlighter' || tool === 'pen' || tool === 'pencil') {
        // Raw un-snapped line during first gesture!
        const startPt = this.currentPoints[0];
        this.heldShape = {
          type: 'line',
          x1: startPt.x, y1: startPt.y,
          x2: pt.x, y2: pt.y
        };
        this.renderShapePreview(view, this.heldShape);
      }



    }, { passive: false });




    target.addEventListener('pointerup', (e) => {
      const pt = this.getCanvasCoords(e, view);

      if (this.isEyedropperActive) {
        if (e.cancelable) e.preventDefault();
        try { target.releasePointerCapture(e.pointerId); } catch (err) {}
        this._isEyedropperDown = false;
        const activeView = this.findPageViewAtClientPoint(e.clientX, e.clientY) || view;
        const targetPt = this.getCanvasCoords(e, activeView);
        const sample = this.sampleColorAtPoint(activeView, targetPt);
        this.completeEyedropper(sample.hex);
        return;
      }

      if (this.isAdjustingLineEndpoint) {
        if (e.cancelable) e.preventDefault();
        this.isAdjustingLineEndpoint = null;
        this.isDrawing = false;
        this.onPageModified(view.index);
        return;
      }

      if (this.isDraggingSelection || this.isResizingSelection || this.isRotatingSelection) {
        if (e.cancelable) e.preventDefault();

        const wasDragging = this.isDraggingSelection;
        this.cleanupSelectionDragGhost();

        // Finalize stroke points positions on pointerup
        if (this.initSelectionState) {
          if (wasDragging && this.dragStartPos) {
            // Use canvas-space delta (dragStartPos is already in canvas coords from getCanvasCoords)
            // This is immune to auto-scroll affecting clientY/clientX
            const dx = pt.x - this.dragStartPos.x;
            const dy = pt.y - this.dragStartPos.y;

            const sourceView = this._sourceView || view;

            // For target page detection, use ghost canvas center in client space
            // _startBoxClient stores where box started on screen; add client delta to find where it landed
            const clientDeltaX = this._dragStartClient ? (e.clientX - this._dragStartClient.x) : 0;
            const clientDeltaY = this._dragStartClient ? (e.clientY - this._dragStartClient.y) : 0;
            const boxCenterClientX = this._startBoxClient
              ? (this._startBoxClient.x + (this._startBoxClient.w / 2) + clientDeltaX)
              : e.clientX;
            const boxCenterClientY = this._startBoxClient
              ? (this._startBoxClient.y + (this._startBoxClient.h / 2) + clientDeltaY)
              : e.clientY;

            const targetView = this.findPageViewAtClientPoint(boxCenterClientX, boxCenterClientY) ||
                               this.findPageViewAtClientPoint(e.clientX, e.clientY) ||
                               this.findClosestPageView(boxCenterClientY) ||
                               sourceView;

            if (targetView && targetView.index !== sourceView.index) {
              // ── Cross-Page Move! ───────────────────────────────────
              if (!targetView.canvasReady) {
                this._initPageCanvases(targetView);
              }
              if (!targetView.pageData.strokes) targetView.pageData.strokes = [];
              if (!targetView.pageData.images) targetView.pageData.images = [];
              if (!targetView.pageData.textBoxes) targetView.pageData.textBoxes = [];

              this.onBeforeMultiPageModified([sourceView.index, targetView.index]);

              const sourceRect = sourceView.container.getBoundingClientRect();
              const targetRect = targetView.container.getBoundingClientRect();
              const offsetToTargetX = (sourceRect.left - targetRect.left) / this.zoom;
              const offsetToTargetY = (sourceRect.top - targetRect.top) / this.zoom;
              const finalShiftX = dx + offsetToTargetX;
              const finalShiftY = dy + offsetToTargetY;

              // Move strokes
              if (this.selectedStrokes && this.selectedStrokes.length) {
                const selSet = new Set(this.selectedStrokes);
                sourceView.pageData.strokes = (sourceView.pageData.strokes || []).filter(s => !selSet.has(s));
                this.selectedStrokes.forEach((s, idx) => {
                  const initPts = this.initSelectionState.strokes[idx];
                  if (initPts) {
                    s.points.forEach((p, pIdx) => {
                      p.x = initPts[pIdx].x + finalShiftX;
                      p.y = initPts[pIdx].y + finalShiftY;
                    });
                  }
                  if (s.tool === 'fill' && s.bounds && this.initSelectionState.strokeBounds && this.initSelectionState.strokeBounds[idx]) {
                    const initB = this.initSelectionState.strokeBounds[idx];
                    s.bounds.x = initB.x + finalShiftX;
                    s.bounds.y = initB.y + finalShiftY;
                  }
                  s._box = null;
                });
                targetView.pageData.strokes.push(...this.selectedStrokes);
              }

              // Move images
              if (this.selectedImages && this.selectedImages.length) {
                const selSet = new Set(this.selectedImages);
                sourceView.pageData.images = (sourceView.pageData.images || []).filter(img => !selSet.has(img));
                this.selectedImages.forEach((img, idx) => {
                  const initImg = this.initSelectionState.images[idx];
                  if (initImg) {
                    img.x = initImg.x + finalShiftX;
                    img.y = initImg.y + finalShiftY;
                  }
                });
                targetView.pageData.images.push(...this.selectedImages);
              }

              // Move text boxes
              if (this.selectedTextBoxes && this.selectedTextBoxes.length) {
                const selSet = new Set(this.selectedTextBoxes);
                sourceView.pageData.textBoxes = (sourceView.pageData.textBoxes || []).filter(tb => !selSet.has(tb));
                this.selectedTextBoxes.forEach((tb, idx) => {
                  const initTb = this.initSelectionState.textBoxes[idx];
                  if (initTb) {
                    tb.x = initTb.x + finalShiftX;
                    tb.y = initTb.y + finalShiftY;
                  }
                });
                targetView.pageData.textBoxes.push(...this.selectedTextBoxes);
              }

              // Update selection box on target view
              this.selectionBox.x = this.initSelectionState.box.x + finalShiftX;
              this.selectionBox.y = this.initSelectionState.box.y + finalShiftY;

              this.activePageIndex = targetView.index;
              this.onActivePageChanged(targetView.index);

              // Re-render source page cleanly
              this.clearLayer(sourceView.uiCtx, sourceView);
              this.renderPageStrokes(sourceView);
              this.renderPageImages(sourceView);
              this.renderPageTextOverlays(sourceView);

              // Re-render target page cleanly
              this.renderPageStrokes(targetView);
              this.renderPageImages(targetView);
              this.renderPageTextOverlays(targetView);
              this.renderSelectionBoundingBox(targetView);

              this.onMultiPageModified([sourceView.index, targetView.index]);
            } else {
              // ── Same-Page Move ────────────────────────────────────
              if (this.selectedStrokes) {
                this.selectedStrokes.forEach((s, idx) => {
                  const initPts = this.initSelectionState.strokes[idx];
                  if (!initPts) return;
                  s.points.forEach((p, pIdx) => {
                    p.x = initPts[pIdx].x + dx;
                    p.y = initPts[pIdx].y + dy;
                  });
                  if (s.tool === 'fill' && s.bounds && this.initSelectionState.strokeBounds && this.initSelectionState.strokeBounds[idx]) {
                    const initB = this.initSelectionState.strokeBounds[idx];
                    s.bounds.x = initB.x + dx;
                    s.bounds.y = initB.y + dy;
                  }
                  s._box = null;
                });
              }
              if (this.selectedImages) {
                this.selectedImages.forEach((img, idx) => {
                  const initImg = this.initSelectionState.images[idx];
                  if (initImg) {
                    img.x = initImg.x + dx;
                    img.y = initImg.y + dy;
                  }
                });
              }
              if (this.selectedTextBoxes) {
                this.selectedTextBoxes.forEach((tb, idx) => {
                  const initTb = this.initSelectionState.textBoxes[idx];
                  if (initTb) {
                    tb.x = initTb.x + dx;
                    tb.y = initTb.y + dy;
                  }
                });
              }
              this.selectionBox.x = this.initSelectionState.box.x + dx;
              this.selectionBox.y = this.initSelectionState.box.y + dy;

              this.renderPageStrokes(sourceView);
              this.renderPageImages(sourceView);
              this.renderPageTextOverlays(sourceView);
              this.renderSelectionBoundingBox(sourceView);
              this.onPageModified(sourceView.index);
            }
          } else if (this.isResizingSelection) {
            const initBox = this.initSelectionState.box;
            const scale = this.selectionBox.w / (initBox.w || 1);
            const newX = this.selectionBox.x;
            const newY = this.selectionBox.y;
            this.selectedStrokes.forEach((s, idx) => {
              const initPts = this.initSelectionState.strokes[idx];
              if (!initPts) return;
              s.points.forEach((p, pIdx) => {
                const initPt = initPts[pIdx];
                p.x = newX + (initPt.x - initBox.x) * scale;
                p.y = newY + (initPt.y - initBox.y) * scale;
              });
              if (s.tool === 'fill' && s.bounds && this.initSelectionState.strokeBounds && this.initSelectionState.strokeBounds[idx]) {
                const initB = this.initSelectionState.strokeBounds[idx];
                s.bounds.x = newX + (initB.x - initBox.x) * scale;
                s.bounds.y = newY + (initB.y - initBox.y) * scale;
                s.bounds.w = Math.max(1, initB.w * scale);
                s.bounds.h = Math.max(1, initB.h * scale);
              }
              s._box = null;
            });
            this.selectedTextBoxes.forEach((tb, idx) => {
              const initTb = this.initSelectionState.textBoxes[idx];
              if (initTb) {
                tb.fontSize = Math.max(10, Math.round((initTb.fontSize || 18) * scale));
                tb.x = newX + (initTb.x - initBox.x) * scale;
                tb.y = newY + (initTb.y - initBox.y) * scale;
              }
            });
            this.renderPageStrokes(view);
            this.renderPageImages(view);
            this.renderPageTextOverlays(view);
            this.renderSelectionBoundingBox(view);
            this.onPageModified(view.index);
          } else if (this.isRotatingSelection) {
            const centerX = this.initSelectionState.box.x + this.initSelectionState.box.w / 2;
            const centerY = this.initSelectionState.box.y + this.initSelectionState.box.h / 2;
            const effectiveDeltaRad = (this.selectionAngle || 0) - (this.initSelectionState.angle || 0);
            const cos = Math.cos(effectiveDeltaRad);
            const sin = Math.sin(effectiveDeltaRad);
            this.selectedStrokes.forEach((s, idx) => {
              const initPts = this.initSelectionState.strokes[idx];
              if (!initPts) return;
              s.points.forEach((p, pIdx) => {
                const initPt = initPts[pIdx];
                const pdx = initPt.x - centerX;
                const pdy = initPt.y - centerY;
                p.x = centerX + pdx * cos - pdy * sin;
                p.y = centerY + pdx * sin + pdy * cos;
              });
              if (s.tool === 'fill' && s.bounds && this.initSelectionState.strokeBounds && this.initSelectionState.strokeBounds[idx]) {
                const initB = this.initSelectionState.strokeBounds[idx];
                const initRot = (this.initSelectionState.strokeRotations && this.initSelectionState.strokeRotations[idx]) || 0;
                const bCenterX = initB.x + initB.w / 2;
                const bCenterY = initB.y + initB.h / 2;
                const pdx = bCenterX - centerX;
                const pdy = bCenterY - centerY;
                const newCenterX = centerX + pdx * cos - pdy * sin;
                const newCenterY = centerY + pdx * sin + pdy * cos;
                s.bounds.x = newCenterX - initB.w / 2;
                s.bounds.y = newCenterY - initB.h / 2;
                s.rotation = (initRot + (effectiveDeltaRad * 180 / Math.PI)) % 360;
              }
              s._box = null;
            });
            this.renderPageStrokes(view);
            this.renderPageImages(view);
            this.renderPageTextOverlays(view);
            this.renderSelectionBoundingBox(view);
            this.onPageModified(view.index);
          }
        }

        this.isDraggingSelection = false;
        this.isResizingSelection = false;
        this.isRotatingSelection = false;
        this.isDrawing = false;
        this.initSelectionState = null;
        this._dragStartClient = null;
        this._startBoxClient = null;
        this._sourceView = null;
        if (this.selectedStrokes) {
          this.selectedStrokes.forEach(s => { s._box = null; });
        }
        return;
      }


      if ((e.pointerType === 'touch' && !this.touchDrawingEnabled) || window.ToolState.currentTool === 'text') return;
      if (this.isPinching) {
        this.isDrawing = false;
        this.currentPoints = [];
        this.clearLayer(view.activeCtx, view);
        return;
      }

      if (!this.isDrawing || this.activePageIndex !== view.index) return;
      this.isDrawing = false;

      if (this.shapeHoldTimer) clearTimeout(this.shapeHoldTimer);

      if (window.ToolState.currentTool === 'laser') {
        this.currentLaserStroke = null;
        this.startLaserFadeOut(view);
        return;
      }

      if (window.ToolState.currentTool === 'lasso') {
        this.findStrokesInLasso(view);
        if (this.selectedStrokes.length > 0 || this.selectedImages.length > 0 || this.selectedTextBoxes.length > 0) {
          this.computeSelectionBoundingBox();
          this.renderSelectionBoundingBox(view);
        } else {
          this.selectionBox = null;
          this.clearLayer(view.uiCtx, view);
        }
        return;
      }

      if (window.ToolState.currentTool === 'lens') {
        if (this.lensCropBox) {
          let { x, y, w, h } = this.lensCropBox;
          if (w < 0) { x += w; w = Math.abs(w); }
          if (h < 0) { y += h; h = Math.abs(h); }
          this.lensCropBox = { x, y, w, h };
          if (w < 15 || h < 15) {
            this.lensCropBox = null;
            this.clearLayer(view.uiCtx, view);
          } else {
            this.renderLensCropBox(view);
          }
        }
        this.isDrawing = false;
        this.isResizingLensBox = null;
        this.isDraggingLensBox = false;
        this.initLensBox = null;
        return;
      }

      if (window.ToolState.currentTool === 'eraser') {
        this.clearLayer(view.uiCtx, view); // Clear eraser cursor circle
        this.isDrawing = false;
        if (this._hasErasedSomething) {
          this.renderPageStrokes(view); // Synchronous final render
          this.onPageModified(view.index);
          this._hasErasedSomething = false;
        }
        this._eraserUndoCaptured = false;
        this.restorePreviousToolIfEraser();
        return;
      }

      if (window.ToolState.currentTool === 'shape') {
        const detected = this.heldShape || window.detectShape(this.currentPoints);
        if (detected) {
          this.commitShape(view, detected);
          this.heldShape = null;
        }
        this.restorePreviousToolIfEraser();
        this.clearLayer(view.activeCtx, view);
        this.currentPoints = [];
        return;
      }

      if (this.heldShape) {
        this.commitShape(view, this.heldShape);
        this.heldShape = null;
      } else if (this.currentPoints.length > 1) {
        const smoothedPoints = window.catmullRomSpline(this.currentPoints);
        const newStroke = {
          id: 'stroke-' + Date.now() + '-' + Math.random().toString(36).substr(2, 5),
          tool: window.ToolState.currentTool,
          penStyle: window.ToolState.penStyle,
          color: window.ToolState.currentTool === 'highlighter' ? window.ToolState.highlighterColor : 
                 window.ToolState.currentTool === 'pencil' ? window.ToolState.pencilColor : window.ToolState.color,
          size: window.ToolState.currentTool === 'highlighter' ? window.ToolState.highlighterSize :
                window.ToolState.currentTool === 'pencil' ? window.ToolState.pencilSize : window.ToolState.size,
          points: smoothedPoints
        };

        if (!view.pageData.strokes) view.pageData.strokes = [];
        view.pageData.strokes.push(newStroke);
        this.drawSingleStroke(view.strokeCtx, newStroke);
        this.onPageModified(view.index);
      }

      this.restorePreviousToolIfEraser();

      this.clearLayer(view.activeCtx, view);
      this.currentPoints = [];
      this._lastRawPt = null;
      this._smoothPt = null;
      // Pen lifted — clear any scroll state that may have accumulated via touchstart
      this._touchScrollStart = null;
      this.isDrawing = false;
    });

    target.addEventListener('pointercancel', (e) => {
      this.cleanupSelectionDragGhost();
      this.isDraggingSelection = false;
      if (this.isEyedropperActive) {
        this._isEyedropperDown = false;
        this.stopEyedropper(false);
      }
      if (window.ToolState.currentTool === 'laser' && this.currentLaserStroke) {
        this.currentLaserStroke = null;
        this.startLaserFadeOut(view);
      }
      this.restorePreviousToolIfEraser();
      this.isDrawing = false;
      this._touchScrollStart = null;
      this._lastRawPt = null;
      this._smoothPt = null;
      this.clearLayer(view.activeCtx, view);
      this.currentPoints = [];
    });

    target.addEventListener('pointerleave', (e) => {
      if (this.isEyedropperActive && !this._isEyedropperDown) {
        this._hideLoupe();
      }
      if (!this.isDrawing) {
        this.restorePreviousToolIfEraser();
      }
      // Always clear eraser cursor on leave
      if (window.ToolState.currentTool === 'eraser') {
        this.clearLayer(view.uiCtx, view);
      }
    });
  }



  hitTestSelectionHandles(pt) {
    const currentZoom = Math.max(0.1, this.zoom || 1.0);

    if (this.activeLineEndpoints) {
      const lineRadius = 22 / currentZoom; // ~22 screen pixels touch area
      if (Math.hypot(pt.x - this.activeLineEndpoints.p1.x, pt.y - this.activeLineEndpoints.p1.y) <= lineRadius) {
        return 'line-p1';
      }
      if (Math.hypot(pt.x - this.activeLineEndpoints.p2.x, pt.y - this.activeLineEndpoints.p2.y) <= lineRadius) {
        return 'line-p2';
      }
    }

    if (!this.selectionBox) return null;

    const { x, y, w, h } = this.selectionBox;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const angle = this.selectionAngle || 0;

    // Un-rotate click coordinates into local box space
    const cos = Math.cos(-angle);
    const sin = Math.sin(-angle);
    const dx = pt.x - cx;
    const dy = pt.y - cy;
    const localX = cx + dx * cos - dy * sin;
    const localY = cy + dx * sin + dy * cos;

    const topOffset = 26 / currentZoom;
    const btnSpacing = 30 / currentZoom;
    const radius = 18 / currentZoom;

    // Crop Handle at Top Right (Orange Scissors ✂️) when exactly 1 image is selected
    if (this.selectedImages && this.selectedImages.length === 1 && (!this.selectedStrokes || !this.selectedStrokes.length) && (!this.selectedTextBoxes || !this.selectedTextBoxes.length)) {
      const cropX = x + w - (btnSpacing * 2);
      const cropY = y - topOffset;
      if (Math.hypot(localX - cropX, localY - cropY) <= radius + (6 / currentZoom)) {
        return 'crop';
      }
    }

    // Copy Handle at Top Right (Green Copy Icon 📋)
    const copyX = x + w - btnSpacing;
    const copyY = y - topOffset;
    if (Math.hypot(localX - copyX, localY - copyY) <= radius + (6 / currentZoom)) {
      return 'copy';
    }

    // Delete Handle at Top Right (Red Trash Can 🗑️)
    const delX = x + w;
    const delY = y - topOffset;
    if (Math.hypot(localX - delX, localY - delY) <= radius + (6 / currentZoom)) {
      return 'delete';
    }

    // Rotation Handle at top center
    const rotX = x + w / 2;
    const rotY = y - topOffset;
    if (Math.hypot(localX - rotX, localY - rotY) <= radius) {
      return 'rotate';
    }


    const corners = [
      { id: 'tl', cx: x, cy: y },
      { id: 'tr', cx: x + w, cy: y },
      { id: 'br', cx: x + w, cy: y + h },
      { id: 'bl', cx: x, cy: y + h }
    ];

    for (const c of corners) {
      if (Math.hypot(localX - c.cx, localY - c.cy) <= radius) {
        return c.id;
      }
    }
    return null;
  }



  snapshotInitSelectionState() {
    if (!this.selectionBox) return;

    this.initSelectionState = {
      box: { ...this.selectionBox },
      angle: this.selectionAngle || 0,
      strokes: this.selectedStrokes.map(s => s.points.map(p => ({ ...p }))),
      strokeBounds: this.selectedStrokes.map(s => s.bounds ? { ...s.bounds } : null),
      strokeRotations: this.selectedStrokes.map(s => s.rotation || 0),
      images: this.selectedImages.map(img => ({ ...img })),
      textBoxes: this.selectedTextBoxes.map(tb => ({ ...tb }))
    };

    const view = this.pageViews[this.activePageIndex];
    if (view) {
      this.renderUnselectedPageStrokes(view);
    }
  }

  renderUnselectedPageStrokes(view) {
    this.clearLayer(view.strokeCtx, view);
    if (!view.pageData || !view.pageData.strokes) return;
    const selectedSet = new Set(this.selectedStrokes);
    view.pageData.strokes.forEach(s => {
      if (!selectedSet.has(s)) {
        this.drawSingleStroke(view.strokeCtx, s);
      }
    });
  }

  renderSelectionDragPreview(view, dx = 0, dy = 0, scale = 1, angleRad = 0, cx = 0, cy = 0) {
    this.clearLayer(view.uiCtx, view);
    if (!this.selectionBox) return;

    const ctx = view.uiCtx;
    ctx.save();

    if (this.selectedStrokes && this.selectedStrokes.length > 0 && this.initSelectionState) {
      const cos = Math.cos(angleRad);
      const sin = Math.sin(angleRad);
      const initBox = this.initSelectionState.box;

      this.selectedStrokes.forEach((s, sIdx) => {
        const initPts = this.initSelectionState.strokes[sIdx];
        if (!initPts || initPts.length < 2) return;

        const tempPts = initPts.map(pt => {
          let x = pt.x;
          let y = pt.y;
          if (scale !== 1) {
            x = initBox.x + (pt.x - initBox.x) * scale + (this.selectionBox.x - initBox.x);
            y = initBox.y + (pt.y - initBox.y) * scale + (this.selectionBox.y - initBox.y);
          } else if (angleRad !== 0) {
            const px = pt.x - cx;
            const py = pt.y - cy;
            x = cx + px * cos - py * sin;
            y = cy + px * sin + py * cos;
          } else {
            x = pt.x + dx;
            y = pt.y + dy;
          }
          return { ...pt, x, y };
        });

        const tempStroke = { ...s, points: tempPts };
        if (s.tool === 'fill' && this.initSelectionState.strokeBounds && this.initSelectionState.strokeBounds[sIdx]) {
          const initB = this.initSelectionState.strokeBounds[sIdx];
          const initRot = (this.initSelectionState.strokeRotations && this.initSelectionState.strokeRotations[sIdx]) || 0;
          if (scale !== 1) {
            tempStroke.bounds = {
              x: initBox.x + (initB.x - initBox.x) * scale + (this.selectionBox.x - initBox.x),
              y: initBox.y + (initB.y - initBox.y) * scale + (this.selectionBox.y - initBox.y),
              w: Math.max(1, initB.w * scale),
              h: Math.max(1, initB.h * scale)
            };
            tempStroke.rotation = initRot;
          } else if (angleRad !== 0) {
            const bCenterX = initB.x + initB.w / 2;
            const bCenterY = initB.y + initB.h / 2;
            const px = bCenterX - cx;
            const py = bCenterY - cy;
            const rx = cx + px * cos - py * sin;
            const ry = cy + px * sin + py * cos;
            tempStroke.bounds = {
              ...initB,
              x: rx - initB.w / 2,
              y: ry - initB.h / 2
            };
            tempStroke.rotation = (initRot + (angleRad * 180 / Math.PI)) % 360;
          } else {
            tempStroke.bounds = {
              ...initB,
              x: initB.x + dx,
              y: initB.y + dy
            };
            tempStroke.rotation = initRot;
          }
        }
        this.drawSingleStroke(ctx, tempStroke);
      });
    }

    ctx.restore();
    this.renderSelectionBoundingBox(view, true);
  }

  applySelectionResize(dx, dy, view) {
    if (!this.initSelectionState || !this.selectionBox) return;

    const initBox = this.initSelectionState.box;
    const aspectRatio = initBox.w / (initBox.h || 1);

    let newW = initBox.w;
    let newH = initBox.h;

    if (this.resizeHandle === 'br' || this.resizeHandle === 'tr') {
      newW = Math.max(40, initBox.w + dx);
      newH = newW / aspectRatio;
    } else if (this.resizeHandle === 'bl' || this.resizeHandle === 'tl') {
      newW = Math.max(40, initBox.w - dx);
      newH = newW / aspectRatio;
    }

    let newX = initBox.x;
    let newY = initBox.y;

    if (this.resizeHandle === 'tl' || this.resizeHandle === 'bl') {
      newX = initBox.x + (initBox.w - newW);
    }
    if (this.resizeHandle === 'tl' || this.resizeHandle === 'tr') {
      newY = initBox.y + (initBox.h - newH);
    }

    const scale = newW / (initBox.w || 1);

    this.selectedImages.forEach((img, idx) => {
      const initImg = this.initSelectionState.images[idx];
      img.w = Math.max(20, initImg.w * scale);
      img.h = Math.max(20, initImg.h * scale);
      img.x = newX + (initImg.x - initBox.x) * scale;
      img.y = newY + (initImg.y - initBox.y) * scale;
      if (img._el) {
        img._el.style.left = `${img.x}px`;
        img._el.style.top = `${img.y}px`;
        img._el.style.width = `${img.w}px`;
        img._el.style.height = `${img.h}px`;
      }
    });

    this.selectedTextBoxes.forEach((tb, idx) => {
      const initTb = this.initSelectionState.textBoxes[idx];
      const scaledSize = Math.max(10, Math.round((initTb.fontSize || 18) * scale));
      tb.fontSize = scaledSize;
      tb.x = newX + (initTb.x - initBox.x) * scale;
      tb.y = newY + (initTb.y - initBox.y) * scale;
      if (tb._el) {
        tb._el.style.left = `${tb.x}px`;
        tb._el.style.top = `${tb.y}px`;
        tb._el.style.fontSize = `${scaledSize}px`;
      }
    });

    this.selectionBox.x = newX;
    this.selectionBox.y = newY;
    this.selectionBox.w = newW;
    this.selectionBox.h = newH;

    this.renderSelectionDragPreview(view, 0, 0, scale);
  }

  applySelectionRotate(angleRad, centerX, centerY, view) {
    if (!this.initSelectionState) return;

    let rawTotalRad = (this.initSelectionState.angle || 0) + angleRad;
    let deg = (rawTotalRad * 180 / Math.PI) % 360;
    if (deg < 0) deg += 360;

    const snapTargets = [0, 45, 90, 135, 180, 225, 270, 315, 360];
    const snapThreshold = 8;

    let finalTotalRad = rawTotalRad;
    for (let target of snapTargets) {
      if (Math.abs(deg - target) <= snapThreshold) {
        const snappedDeg = (target === 360) ? 0 : target;
        const diffDeg = snappedDeg - deg;
        finalTotalRad = rawTotalRad + (diffDeg * Math.PI / 180);
        break;
      }
    }

    const effectiveDeltaRad = finalTotalRad - (this.initSelectionState.angle || 0);
    const cos = Math.cos(effectiveDeltaRad);
    const sin = Math.sin(effectiveDeltaRad);

    const rotatePoint = (p) => {
      const dx = p.x - centerX;
      const dy = p.y - centerY;
      return {
        x: centerX + dx * cos - dy * sin,
        y: centerY + dx * sin + dy * cos
      };
    };

    this.selectedImages.forEach((img, idx) => {
      const initImg = this.initSelectionState.images[idx];
      const imgCenterX = initImg.x + (initImg.w || 100) / 2;
      const imgCenterY = initImg.y + (initImg.h || 100) / 2;
      const rotatedCenter = rotatePoint({ x: imgCenterX, y: imgCenterY });
      img.x = rotatedCenter.x - (img.w || 100) / 2;
      img.y = rotatedCenter.y - (img.h || 100) / 2;
      img.rotation = (initImg.rotation || 0) + (effectiveDeltaRad * 180 / Math.PI);
      if (img._el) {
        img._el.style.left = `${img.x}px`;
        img._el.style.top = `${img.y}px`;
        img._el.style.transform = `rotate(${img.rotation}deg)`;
      }
    });

    this.selectedTextBoxes.forEach((tb, idx) => {
      const initTb = this.initSelectionState.textBoxes[idx];
      const rotated = rotatePoint({ x: initTb.x, y: initTb.y });
      tb.x = rotated.x;
      tb.y = rotated.y;
      if (tb._el) {
        tb._el.style.left = `${tb.x}px`;
        tb._el.style.top = `${tb.y}px`;
      }
    });

    this.selectionAngle = finalTotalRad;

    this.renderSelectionDragPreview(view, 0, 0, 1, effectiveDeltaRad, centerX, centerY);
  }




  bindViewportScroll() {
    this.viewport.addEventListener('scroll', () => {
      this.updateActivePageOnScroll();
    });

    this.viewport.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const delta = -e.deltaY;
        const factor = delta > 0 ? 1.08 : 0.92;
        this.zoomAtPoint(this.zoom * factor, e.clientX, e.clientY);
      }
    }, { passive: false });

    // Viewport-Level Pinch Zoom & Pan Handler (Prevents browser whole-page zoom)
    this.viewport.addEventListener('touchstart', (e) => {
      if (e.touches.length >= 2) {
        if (e.cancelable) e.preventDefault();
        this.isPinching = true;
        this.isDrawing = false;
        this.currentPoints = [];

        const t1 = e.touches[0];
        const t2 = e.touches[1];
        this.initialPinchDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
        this.initialZoom = this.zoom;

        this.lastMidX = (t1.clientX + t2.clientX) / 2;
        this.lastMidY = (t1.clientY + t2.clientY) / 2;
      }
    }, { passive: false });

    this.viewport.addEventListener('touchmove', (e) => {
      if (e.touches.length >= 2) {
        if (e.cancelable) e.preventDefault();
        this.isPinching = true;
        this.isDrawing = false;
        this.currentPoints = [];

        const t1 = e.touches[0];
        const t2 = e.touches[1];

        const currentMidX = (t1.clientX + t2.clientX) / 2;
        const currentMidY = (t1.clientY + t2.clientY) / 2;
        const currentDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);

        if (this.initialPinchDist > 0) {
          const scale = currentDist / this.initialPinchDist;
          const newZoom = this.initialZoom * scale;
          this.pinchZoomAndPan(newZoom, currentMidX, currentMidY, this.lastMidX, this.lastMidY);

          this.lastMidX = currentMidX;
          this.lastMidY = currentMidY;
        }
      }
    }, { passive: false });

    this.viewport.addEventListener('touchend', (e) => {
      if (e.touches.length < 2) {
        // Small delay so last-finger pointerdown isn't blocked by isPinching still true
        setTimeout(() => {
          this.isPinching = false;
          this.initialPinchDist = 0;
          this.lastMidX = undefined;
          this.lastMidY = undefined;
        }, 60);
      }
    });

    this.viewport.addEventListener('touchcancel', () => {
      this.isPinching = false;
      this.initialPinchDist = 0;
      this.lastMidX = undefined;
      this.lastMidY = undefined;
    });

    // Keyboard shortcuts for Lasso Delete & Copy/Paste
    document.addEventListener('keydown', (e) => {
      const activeTag = document.activeElement ? document.activeElement.tagName.toLowerCase() : '';
      if (activeTag === 'input' || activeTag === 'textarea' || document.activeElement.isContentEditable) return;

      const view = this.pageViews[this.activePageIndex];
      if (!view) return;

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (this.selectionBox) {
          e.preventDefault();
          this.deleteSelectedObjects(view);
        }
      } else if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C' || e.key === 'v' || e.key === 'V' || e.key === 'd' || e.key === 'D')) {
        if (this.selectionBox) {
          e.preventDefault();
          this.copySelectedObjects(view);
        }
      }
    });

    // Prevent browser native Safari/Chromium gesture zoom on page toolbar
    document.addEventListener('gesturestart', (e) => e.preventDefault(), { passive: false });
    document.addEventListener('gesturechange', (e) => e.preventDefault(), { passive: false });
    document.addEventListener('gestureend', (e) => e.preventDefault(), { passive: false });
  }




  updateActivePageOnScroll() {
    if (this.pageViews.length === 0) return;
    const viewportRect = this.viewport.getBoundingClientRect();
    const viewportCenter = viewportRect.top + viewportRect.height / 2;

    let closestIndex = 0;
    let minDistance = Infinity;

    this.pageViews.forEach((view, idx) => {
      const pageRect = view.container.getBoundingClientRect();
      const pageCenter = pageRect.top + pageRect.height / 2;
      const dist = Math.abs(viewportCenter - pageCenter);
      if (dist < minDistance) {
        minDistance = dist;
        closestIndex = idx;
      }
    });

    if (closestIndex !== this.activePageIndex) {
      this.activePageIndex = closestIndex;
      this.onActivePageChanged(closestIndex);
    }
  }

  async scrollToPage(index) {
    if (index >= 0 && index < this.pageViews.length) {
      const targetView = this.pageViews[index];
      if (targetView) {
        if (!targetView.canvasReady && !targetView.canvasLoading) {
          await this._initPageCanvases(targetView);
        }
        targetView.container.scrollIntoView({ behavior: 'smooth', block: 'start' });
        this.activePageIndex = index;
        this.onActivePageChanged(index);
      }
    }
  }

  clearLayer(ctx, view) {
    ctx.clearRect(0, 0, view.width, view.height);
  }

  renderLiveStroke(view) {
    this.clearLayer(view.activeCtx, view);
    if (this.currentPoints.length < 2) return;

    const stroke = {
      tool: window.ToolState.currentTool,
      penStyle: window.ToolState.penStyle,
      color: window.ToolState.currentTool === 'highlighter' ? window.ToolState.highlighterColor :
             window.ToolState.currentTool === 'pencil' ? window.ToolState.pencilColor : window.ToolState.color,
      size: window.ToolState.currentTool === 'highlighter' ? window.ToolState.highlighterSize :
            window.ToolState.currentTool === 'pencil' ? window.ToolState.pencilSize : window.ToolState.size,
      points: this.currentPoints
    };

    this.drawSingleStroke(view.activeCtx, stroke);
  }

  drawSingleStroke(ctx, stroke) {
    if (!stroke) return;
    if (stroke.tool === 'fill') {
      const b = stroke.bounds || stroke.bbox;
      if (b) {
        ctx.save();
        const cx = b.x + b.w / 2;
        const cy = b.y + b.h / 2;
        if (stroke.rotation) {
          ctx.translate(cx, cy);
          ctx.rotate((stroke.rotation * Math.PI) / 180);
          ctx.translate(-cx, -cy);
        }
        if (stroke.dataUrl) {
          if (!stroke._img) {
            const img = new Image();
            img.onload = () => {
              if (ctx && ctx.canvas) {
                ctx.save();
                if (stroke.rotation) {
                  ctx.translate(cx, cy);
                  ctx.rotate((stroke.rotation * Math.PI) / 180);
                  ctx.translate(-cx, -cy);
                }
                ctx.drawImage(img, b.x, b.y, b.w, b.h);
                ctx.restore();
              }
            };
            img.src = stroke.dataUrl;
            stroke._img = img;
          }
          if (stroke._img.complete && stroke._img.naturalWidth > 0) {
            ctx.drawImage(stroke._img, b.x, b.y, b.w, b.h);
          }
        }
        ctx.restore();
      }
      return;
    }

    const { points, tool, penStyle, color, size } = stroke;
    if (!points || points.length === 0) return;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.lineCap  = 'round';
    ctx.lineJoin = 'round';

    if (points.length === 1) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(points[0].x, points[0].y, Math.max(0.05, size / 2), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    if (stroke.isShape || stroke.shapeType) {
      ctx.strokeStyle = color;
      ctx.lineWidth   = size;
      ctx.lineCap  = 'round';
      ctx.lineJoin = (stroke.shapeType === 'rectangle' || stroke.shapeType === 'triangle') ? 'miter' : 'round';
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) {
        ctx.lineTo(points[i].x, points[i].y);
      }
      ctx.stroke();
      ctx.restore();
      return;
    }

    if (tool === 'highlighter') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.strokeStyle = color;
      ctx.lineWidth   = size;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length - 1; i++) {
        const xc = (points[i].x + points[i + 1].x) / 2;
        const yc = (points[i].y + points[i + 1].y) / 2;
        ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
      }
      ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
      ctx.stroke();

    } else if (tool === 'pencil') {
      ctx.strokeStyle = color;
      ctx.lineWidth   = size;
      ctx.globalAlpha = 0.8;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length - 1; i++) {
        const xc = (points[i].x + points[i + 1].x) / 2;
        const yc = (points[i].y + points[i + 1].y) / 2;
        ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
      }
      ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
      ctx.stroke();

    } else {
      if (penStyle === 'ballpoint' || points.length < 3) {
        ctx.strokeStyle = color;
        ctx.lineWidth = size;
        ctx.beginPath();
        ctx.moveTo(points[0].x, points[0].y);
        for (let i = 1; i < points.length - 1; i++) {
          const xc = (points[i].x + points[i + 1].x) / 2;
          const yc = (points[i].y + points[i + 1].y) / 2;
          ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
        }
        ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
        ctx.stroke();
      } else {
        // Continuous Smooth Ribbon Contour for Fountain & Brush Pen (Zero Scalloping / Zero Beading)
        const n = points.length;
        const widths = new Float32Array(n);
        const pr0 = (points[0].pressure !== undefined && !isNaN(points[0].pressure) && points[0].pressure > 0) ? points[0].pressure : 0.5;
        let curW = Math.max(0.08, size * (penStyle === 'brush' ? (0.25 + pr0 * 1.35) : (0.45 + pr0 * 0.85)));
        widths[0] = curW;
        for (let i = 1; i < n; i++) {
          const pr = (points[i].pressure !== undefined && !isNaN(points[i].pressure) && points[i].pressure > 0) ? points[i].pressure : 0.5;
          const factor = penStyle === 'brush' ? (0.25 + pr * 1.35) : (0.45 + pr * 0.85);
          const targetW = Math.max(0.08, size * factor);
          curW = curW * 0.65 + targetW * 0.35;
          widths[i] = curW;
        }

        const leftPts = [];
        const rightPts = [];
        const angles = new Float32Array(n);

        for (let i = 0; i < n; i++) {
          let tx = 0, ty = 0;
          if (i === 0) {
            tx = points[1].x - points[0].x;
            ty = points[1].y - points[0].y;
          } else if (i === n - 1) {
            tx = points[n - 1].x - points[n - 2].x;
            ty = points[n - 1].y - points[n - 2].y;
          } else {
            tx = points[i + 1].x - points[i - 1].x;
            ty = points[i + 1].y - points[i - 1].y;
          }
          const len = Math.hypot(tx, ty) || 1e-4;
          const ux = tx / len;
          const uy = ty / len;
          angles[i] = Math.atan2(ty, tx);

          const nx = -uy;
          const ny = ux;
          const hw = widths[i] / 2;

          leftPts.push({ x: points[i].x + nx * hw, y: points[i].y + ny * hw });
          rightPts.push({ x: points[i].x - nx * hw, y: points[i].y - ny * hw });
        }

        ctx.fillStyle = color;
        ctx.beginPath();

        // Start at left 0
        ctx.moveTo(leftPts[0].x, leftPts[0].y);

        // Left edge forward with midpoint quadratic curves
        for (let i = 0; i < n - 1; i++) {
          const midLx = (leftPts[i].x + leftPts[i + 1].x) / 2;
          const midLy = (leftPts[i].y + leftPts[i + 1].y) / 2;
          ctx.quadraticCurveTo(leftPts[i].x, leftPts[i].y, midLx, midLy);
        }
        ctx.lineTo(leftPts[n - 1].x, leftPts[n - 1].y);

        // End round cap
        const endAngle = angles[n - 1];
        const endHw = widths[n - 1] / 2;
        ctx.arc(points[n - 1].x, points[n - 1].y, endHw, endAngle + Math.PI / 2, endAngle - Math.PI / 2, true);

        // Right edge backward with midpoint quadratic curves
        for (let i = n - 1; i > 0; i--) {
          const midRx = (rightPts[i].x + rightPts[i - 1].x) / 2;
          const midRy = (rightPts[i].y + rightPts[i - 1].y) / 2;
          ctx.quadraticCurveTo(rightPts[i].x, rightPts[i].y, midRx, midRy);
        }
        ctx.lineTo(rightPts[0].x, rightPts[0].y);

        // Start round cap
        const startAngle = angles[0];
        const startHw = widths[0] / 2;
        ctx.arc(points[0].x, points[0].y, startHw, startAngle - Math.PI / 2, startAngle - 3 * Math.PI / 2, true);

        ctx.closePath();
        ctx.fill();
      }
    }

    ctx.restore();
  }

  getStrokeAABB(s) {
    if (s._box) return s._box;
    if (s.tool === 'fill' && s.bounds) {
      if (s.rotation) {
        const cx = s.bounds.x + s.bounds.w / 2;
        const cy = s.bounds.y + s.bounds.h / 2;
        const rad = (s.rotation * Math.PI) / 180;
        const cos = Math.abs(Math.cos(rad));
        const sin = Math.abs(Math.sin(rad));
        const hw = (s.bounds.w * cos + s.bounds.h * sin) / 2;
        const hh = (s.bounds.w * sin + s.bounds.h * cos) / 2;
        s._box = { minX: cx - hw, maxX: cx + hw, minY: cy - hh, maxY: cy + hh };
      } else {
        s._box = { minX: s.bounds.x, maxX: s.bounds.x + s.bounds.w, minY: s.bounds.y, maxY: s.bounds.y + s.bounds.h };
      }
      return s._box;
    }
    if (!s.points || s.points.length === 0) return null;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const pts = s.points;
    for (let i = 0; i < pts.length; i++) {
      const px = pts[i].x;
      const py = pts[i].y;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
    s._box = { minX, maxX, minY, maxY };
    return s._box;
  }

  applyFloodFill(view, pt) {
    if (!view || !view.strokeCanvas || !view.strokeCtx) return;
    const dpr = view.dpr || 1;
    const canvasW = view.strokeCanvas.width;
    const canvasH = view.strokeCanvas.height;

    const clickX = Math.round(pt.x * dpr);
    const clickY = Math.round(pt.y * dpr);
    if (clickX < 0 || clickX >= canvasW || clickY < 0 || clickY >= canvasH) return;

    // Get pixel buffer from strokeCanvas
    const imgData = view.strokeCtx.getImageData(0, 0, canvasW, canvasH);
    const data32 = new Uint32Array(imgData.data.buffer);

    let startX = clickX;
    let startY = clickY;
    let startIdx = startY * canvasW + startX;
    let startAlpha = (data32[startIdx] >>> 24) & 0xFF;

    // If user clicked directly on a stroke boundary, look for empty pixel nearby
    if (startAlpha >= 40) {
      let found = false;
      for (let r = 1; r <= 6 && !found; r++) {
        const offsets = [
          [0, -r], [0, r], [-r, 0], [r, 0],
          [-r, -r], [r, -r], [-r, r], [r, r]
        ];
        for (const [dx, dy] of offsets) {
          const nx = clickX + dx;
          const ny = clickY + dy;
          if (nx >= 0 && nx < canvasW && ny >= 0 && ny < canvasH) {
            const nAlpha = (data32[ny * canvasW + nx] >>> 24) & 0xFF;
            if (nAlpha < 40) {
              startX = nx;
              startY = ny;
              startIdx = startY * canvasW + startX;
              found = true;
              break;
            }
          }
        }
      }
      if (!found) return; // Completely solid area
    }

    const totalPixels = canvasW * canvasH;
    const visited = new Uint8Array(totalPixels);
    const queue = new Int32Array(totalPixels);
    let head = 0;
    let tail = 0;

    queue[tail++] = startIdx;
    visited[startIdx] = 1;

    let minX = startX, maxX = startX;
    let minY = startY, maxY = startY;
    let isLeaking = false;
    const edgeMargin = 2;
    const maxPixelsAllowed = Math.floor(totalPixels * 0.75); // 75% of page max

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % canvasW;
      const cy = (cur / canvasW) | 0;

      // Leak Check: If fill touches edge of canvas or exceeds 75% of page, it's not enclosed!
      if (cx <= edgeMargin || cx >= canvasW - 1 - edgeMargin ||
          cy <= edgeMargin || cy >= canvasH - 1 - edgeMargin ||
          tail > maxPixelsAllowed) {
        isLeaking = true;
        break;
      }

      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      // 4-way neighbors
      const neighbors = [
        cur + 1,        // right
        cur - 1,        // left
        cur + canvasW,  // down
        cur - canvasW   // up
      ];

      for (let i = 0; i < 4; i++) {
        const nIdx = neighbors[i];
        if (nIdx >= 0 && nIdx < totalPixels) {
          // Horizontal boundary wrapping check
          if (i === 0 && (cur % canvasW === canvasW - 1)) continue;
          if (i === 1 && (cur % canvasW === 0)) continue;

          if (!visited[nIdx]) {
            const nAlpha = (data32[nIdx] >>> 24) & 0xFF;
            if (nAlpha < 40) {
              visited[nIdx] = 1;
              queue[tail++] = nIdx;
            }
          }
        }
      }
    }

    // IF LEAKING: Cancel immediately and alert user!
    if (isLeaking) {
      if (window.CustomDialog && window.CustomDialog.toast) {
        window.CustomDialog.toast('พื้นที่นี้ไม่มีกรอบปิดสนิท ไม่สามารถเทสีได้', 2200);
      }
      return;
    }

    // SUCCESS: Region is enclosed!
    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    if (boxW <= 0 || boxH <= 0) return;

    // Create offscreen canvas for filled mask
    const fillCanvas = document.createElement('canvas');
    fillCanvas.width = boxW;
    fillCanvas.height = boxH;
    const fillCtx = fillCanvas.getContext('2d');
    const fillImgData = fillCtx.createImageData(boxW, boxH);
    const fillData32 = new Uint32Array(fillImgData.data.buffer);

    // Parse Fill Color
    const fillColor = (window.ToolState && window.ToolState.color) || '#1C1C1E';
    let r = 28, g = 28, b = 30;
    if (fillColor.startsWith('#')) {
      let hex = fillColor.slice(1);
      if (hex.length === 3) hex = hex.split('').map(c => c + c).join('');
      if (hex.length >= 6) {
        r = parseInt(hex.substr(0, 2), 16) || 0;
        g = parseInt(hex.substr(2, 2), 16) || 0;
        b = parseInt(hex.substr(4, 2), 16) || 0;
      }
    } else if (fillColor.startsWith('rgb')) {
      const parts = fillColor.match(/\d+/g);
      if (parts && parts.length >= 3) {
        r = parseInt(parts[0], 10);
        g = parseInt(parts[1], 10);
        b = parseInt(parts[2], 10);
      }
    }
    const color32 = (255 << 24) | (b << 16) | (g << 8) | r;

    // Fill visited pixels and perform 1.5px dilation into boundary anti-aliasing
    for (let y = minY; y <= maxY; y++) {
      const rowOffset = y * canvasW;
      const localRowOffset = (y - minY) * boxW;
      for (let x = minX; x <= maxX; x++) {
        const idx = rowOffset + x;
        if (visited[idx]) {
          fillData32[localRowOffset + (x - minX)] = color32;
        } else {
          // Boundary dilation check: if next to a visited pixel and has stroke alpha > 0,
          // extend color slightly into the stroke so there is zero white gap!
          const hasVisitedNeighbor = (
            (x > minX && visited[idx - 1]) ||
            (x < maxX && visited[idx + 1]) ||
            (y > minY && visited[idx - canvasW]) ||
            (y < maxY && visited[idx + canvasW])
          );
          if (hasVisitedNeighbor && ((data32[idx] >>> 24) & 0xFF) > 0) {
            fillData32[localRowOffset + (x - minX)] = color32;
          }
        }
      }
    }

    fillCtx.putImageData(fillImgData, 0, 0);

    // Save Undo snapshot BEFORE modifying strokes
    this.onBeforePageModified(view.index);

    const fillStroke = {
      id: 'fill-' + Date.now() + '-' + Math.random().toString(36).substr(2, 6),
      tool: 'fill',
      color: fillColor,
      opacity: 1.0,
      bounds: {
        x: minX / dpr,
        y: minY / dpr,
        w: boxW / dpr,
        h: boxH / dpr
      },
      dataUrl: fillCanvas.toDataURL('image/png'),
      points: [
        { x: minX / dpr, y: minY / dpr },
        { x: (minX + boxW) / dpr, y: (minY + boxH) / dpr },
        { x: (minX + boxW / 2) / dpr, y: (minY + boxH / 2) / dpr }
      ]
    };

    if (!view.pageData.strokes) view.pageData.strokes = [];

    // Place fill stroke behind pen line-art so outlines stay super sharp on top!
    const firstNonFillIdx = view.pageData.strokes.findIndex(s => s.tool !== 'fill');
    if (firstNonFillIdx !== -1) {
      view.pageData.strokes.splice(firstNonFillIdx, 0, fillStroke);
    } else {
      view.pageData.strokes.push(fillStroke);
    }

    // Re-render strokes on canvas & notify state changed
    this.renderPageStrokes(view);
    this.onPageModified(view.index);
  }

  scheduleStrokeRedraw(view) {
    if (view._strokeRedrawScheduled) return;
    view._strokeRedrawScheduled = true;
    requestAnimationFrame(() => {
      view._strokeRedrawScheduled = false;
      this.renderPageStrokes(view);
    });
  }

  renderPageStrokes(view) {
    this.clearLayer(view.strokeCtx, view);
    if (!view.pageData || !view.pageData.strokes) return;
    view.pageData.strokes.forEach(s => this.drawSingleStroke(view.strokeCtx, s));
  }

  // Returns eraser radius in page coordinates so that its visual screen size remains constant regardless of zoom level
  getEffectiveEraserRadius() {
    const baseSize = window.ToolState.eraserSize || 20;
    const currentZoom = Math.max(0.1, this.zoom || 1.0);
    return baseSize / currentZoom;
  }

  // Renders premium Clean Frosted Glass eraser cursor (GoodNotes 6 / iPad style)
  drawEraserCursor(view, pt) {
    if (!view || !view.uiCtx) return;
    this.clearLayer(view.uiCtx, view);
    const ctx = view.uiCtx;
    const r = this.getEffectiveEraserRadius();
    const z = Math.max(0.1, this.zoom || 1.0);
    const isErasing = !!this.isDrawing;

    ctx.save();

    // 1. Soft Frosted Inner Tint — clearly marks the active deletion zone without obscuring content beneath
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.fillStyle = isErasing ? 'rgba(0, 0, 0, 0.08)' : 'rgba(0, 0, 0, 0.035)';
    ctx.fill();

    // 2. Outer White Contrast Halo — ensures crystal-clear visibility on dark PDFs, images, or dark mode
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r + (0.6 / z), 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.lineWidth = 1.0 / z;
    ctx.stroke();

    // 3. Crisp Solid Ring — premium minimal border (no ugly dashed dots)
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2);
    ctx.strokeStyle = isErasing ? 'rgba(20, 24, 30, 0.88)' : 'rgba(50, 54, 62, 0.68)';
    ctx.lineWidth = (isErasing ? 1.4 : 1.2) / z;
    ctx.stroke();

    // 4. Center Precision Dot — tiny targeting pip for pixel-exact pen/finger orientation
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 1.0 / z, 0, Math.PI * 2);
    ctx.fillStyle = isErasing ? 'rgba(20, 24, 30, 0.85)' : 'rgba(50, 54, 62, 0.65)';
    ctx.fill();

    ctx.restore();
  }

  pixelErase(view, pt) {
    if (!this._eraserUndoCaptured) {
      this._eraserUndoCaptured = true;
      this.onBeforePageModified(view.index);
    }
    this._hasErasedSomething = true;
    const ctx = view.strokeCtx;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, this.getEffectiveEraserRadius(), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  eraseStrokesAndImagesAtPoint(view, pt) {
    if (!view.pageData) return;
    const radius = this.getEffectiveEraserRadius();
    const r2 = radius * radius;
    let strokesModified = false;
    let imagesModified = false;
    let textModified = false;

    if (view.pageData.strokes && view.pageData.strokes.length > 0) {
      const initialCount = view.pageData.strokes.length;
      view.pageData.strokes = view.pageData.strokes.filter(s => {
        // 1. Fast AABB Bounding Box pre-check: rejects ~99% of non-colliding strokes instantly
        const box = this.getStrokeAABB(s);
        if (box) {
          if (pt.x < box.minX - radius || pt.x > box.maxX + radius ||
              pt.y < box.minY - radius || pt.y > box.maxY + radius) {
            return true; // Keep stroke, outside bounds
          }
        }
        // Fill stroke eraser hit check
        if (s.tool === 'fill' && s.bounds) {
          const b = s.bounds;
          const cx = b.x + b.w / 2;
          const cy = b.y + b.h / 2;
          const rot = -(s.rotation || 0) * Math.PI / 180;
          const cos = Math.cos(rot);
          const sin = Math.sin(rot);
          const dx = pt.x - cx;
          const dy = pt.y - cy;
          const lx = dx * cos - dy * sin;
          const ly = dx * sin + dy * cos;
          const hit = (Math.abs(lx) <= b.w / 2 + radius && Math.abs(ly) <= b.h / 2 + radius);
          return !hit;
        }
        // 2. Exact squared distance check on points (avoids heavy Math.hypot / sqrt)
        const pts = s.points;
        for (let i = 0; i < pts.length; i++) {
          const dx = pts[i].x - pt.x;
          const dy = pts[i].y - pt.y;
          if (dx * dx + dy * dy <= r2) {
            return false; // Hit! Delete stroke
          }
        }
        return true;
      });
      if (view.pageData.strokes.length !== initialCount) {
        strokesModified = true;
      }
    }

    if (view.pageData.images && view.pageData.images.length > 0) {
      const initialImgCount = view.pageData.images.length;
      view.pageData.images = view.pageData.images.filter(img => {
        const hit = (pt.x >= img.x - radius && pt.x <= img.x + img.w + radius && 
                     pt.y >= img.y - radius && pt.y <= img.y + img.h + radius);
        return !hit;
      });
      if (view.pageData.images.length !== initialImgCount) {
        imagesModified = true;
      }
    }

    if (view.pageData.textBoxes && view.pageData.textBoxes.length > 0) {
      const initialBoxCount = view.pageData.textBoxes.length;
      view.pageData.textBoxes = view.pageData.textBoxes.filter(tb => {
        if (tb.state === 'editing') return true; // Don't erase text box while user is typing inside

        // Avoid layout thrashing: use cached tb.w / tb.h or lightweight formula
        const w = tb.w || (tb._el ? (tb._el.offsetWidth || 100) : 100);
        const h = tb.h || (tb._el ? (tb._el.offsetHeight || 40) : 40);
        
        const hit = (pt.x >= tb.x - radius && pt.x <= tb.x + w + radius && 
                     pt.y >= tb.y - radius && pt.y <= tb.y + h + radius);
        return !hit;
      });
      if (view.pageData.textBoxes.length !== initialBoxCount) {
        textModified = true;
      }
    }

    if (strokesModified || imagesModified || textModified) {
      // Lazy Undo Capture: only snapshot when something is actually deleted!
      if (!this._eraserUndoCaptured) {
        this._eraserUndoCaptured = true;
        this.onBeforePageModified(view.index);
      }
      this._hasErasedSomething = true;

      if (strokesModified) {
        this.scheduleStrokeRedraw(view);
      }
      if (imagesModified) {
        this.renderPageImages(view);
      }
      if (textModified) {
        this.renderPageTextOverlays(view);
      }
    }
  }

  renderLassoFreehandPath(view) {
    this.clearLayer(view.uiCtx, view);
    if (this.lassoPolygon.length < 2) return;

    const ctx = view.uiCtx;
    const currentZoom = Math.max(0.1, this.zoom || 1.0);
    ctx.save();
    ctx.strokeStyle = '#007AFF';
    ctx.lineWidth = 1.5 / currentZoom;
    ctx.setLineDash([6 / currentZoom, 4 / currentZoom]);
    ctx.beginPath();
    ctx.moveTo(this.lassoPolygon[0].x, this.lassoPolygon[0].y);
    for (let i = 1; i < this.lassoPolygon.length; i++) {
      ctx.lineTo(this.lassoPolygon[i].x, this.lassoPolygon[i].y);
    }
    ctx.stroke();
    ctx.restore();
  }

  findStrokesInLasso(view) {
    if (!view.pageData || this.lassoPolygon.length < 3) return;

    // Fast Bounding Box calculation for Lasso polygon (AABB)
    let lMinX = Infinity, lMaxX = -Infinity, lMinY = Infinity, lMaxY = -Infinity;
    for (let i = 0; i < this.lassoPolygon.length; i++) {
      const p = this.lassoPolygon[i];
      if (p.x < lMinX) lMinX = p.x;
      if (p.x > lMaxX) lMaxX = p.x;
      if (p.y < lMinY) lMinY = p.y;
      if (p.y > lMaxY) lMaxY = p.y;
    }

    // Subsample polygon if points > 80 for instant collision check
    let poly = this.lassoPolygon;
    if (poly.length > 80) {
      const step = Math.ceil(poly.length / 80);
      const sampled = [];
      for (let i = 0; i < poly.length; i += step) {
        sampled.push(poly[i]);
      }
      sampled.push(poly[poly.length - 1]);
      poly = sampled;
    }

    // 1. Select Strokes inside Lasso
    if (view.pageData.strokes) {
      this.selectedStrokes = view.pageData.strokes.filter(s => {
        // Special check for fill stroke (flood fill)
        if (s.tool === 'fill' && s.bounds) {
          const b = s.bounds;
          // AABB Rejection
          if (b.x + b.w < lMinX - 5 || b.x > lMaxX + 5 || b.y + b.h < lMinY - 5 || b.y > lMaxY + 5) {
            return false;
          }
          // 1. If any test point of the fill (corners + center) is in polygon
          const testPts = [
            { x: b.x, y: b.y },
            { x: b.x + b.w, y: b.y },
            { x: b.x, y: b.y + b.h },
            { x: b.x + b.w, y: b.y + b.h },
            { x: b.x + b.w / 2, y: b.y + b.h / 2 }
          ];
          for (let p of testPts) {
            if (window.isPointInPolygon(p, poly)) return true;
          }
          // 2. If any point of the lasso polygon is inside fill bounds
          for (let i = 0; i < poly.length; i += 2) {
            const lp = poly[i];
            if (lp.x >= b.x && lp.x <= b.x + b.w && lp.y >= b.y && lp.y <= b.y + b.h) {
              return true;
            }
          }
          return false;
        }

        if (!s.points || s.points.length === 0) return false;
        let sMinX = Infinity, sMaxX = -Infinity, sMinY = Infinity, sMaxY = -Infinity;
        for (let j = 0; j < s.points.length; j++) {
          const pt = s.points[j];
          if (pt.x < sMinX) sMinX = pt.x;
          if (pt.x > sMaxX) sMaxX = pt.x;
          if (pt.y < sMinY) sMinY = pt.y;
          if (pt.y > sMaxY) sMaxY = pt.y;
        }
        // AABB Rejection (with 5px safety padding)
        if (sMaxX < lMinX - 5 || sMinX > lMaxX + 5 || sMaxY < lMinY - 5 || sMinY > lMaxY + 5) {
          return false;
        }
        // Point-in-polygon test: check every 1-3 points (never skip stroke segments!)
        const step = Math.max(1, Math.min(3, Math.floor(s.points.length / 80)));
        for (let j = 0; j < s.points.length; j += step) {
          if (window.isPointInPolygon(s.points[j], poly)) return true;
        }
        return false;
      });
    } else {
      this.selectedStrokes = [];
    }

    // 2. Select Images inside Lasso
    if (view.pageData.images) {
      this.selectedImages = view.pageData.images.filter(img => {
        const center = { x: img.x + img.w / 2, y: img.y + img.h / 2 };
        return (center.x >= lMinX && center.x <= lMaxX && center.y >= lMinY && center.y <= lMaxY) &&
               window.isPointInPolygon(center, poly);
      });
    } else {
      this.selectedImages = [];
    }

    // 3. Select Text Boxes inside Lasso
    if (view.pageData.textBoxes) {
      this.selectedTextBoxes = view.pageData.textBoxes.filter(tb => {
        const center = { x: tb.x + 40, y: tb.y + 15 };
        return (center.x >= lMinX && center.x <= lMaxX && center.y >= lMinY && center.y <= lMaxY) &&
               window.isPointInPolygon(center, poly);
      });
    } else {
      this.selectedTextBoxes = [];
    }
  }

  clearSelection() {
    const view = this.pageViews ? this.pageViews[this.activePageIndex] : null;
    this.selectedStrokes = [];
    this.selectedImages = [];
    this.selectedTextBoxes = [];
    this.selectionBox = null;
    this.lensCropBox = null;
    this.lassoPolygon = [];
    if (view) {
      this.clearLayer(view.uiCtx, view);
      this.renderPageStrokes(view);
    }
  }

  computeSelectionBoundingBox() {
    if (this.selectedStrokes.length === 0 && 
        this.selectedImages.length === 0 && 
        this.selectedTextBoxes.length === 0) {
      this.selectionBox = null;
      return;
    }

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

    this.selectedStrokes.forEach(s => {
      if (s.tool === 'fill' && s.bounds) {
        minX = Math.min(minX, s.bounds.x);
        maxX = Math.max(maxX, s.bounds.x + s.bounds.w);
        minY = Math.min(minY, s.bounds.y);
        maxY = Math.max(maxY, s.bounds.y + s.bounds.h);
      } else if (s.points) {
        s.points.forEach(p => {
          minX = Math.min(minX, p.x);
          maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y);
          maxY = Math.max(maxY, p.y);
        });
      }
    });

    this.selectedImages.forEach(img => {
      minX = Math.min(minX, img.x);
      maxX = Math.max(maxX, img.x + img.w);
      minY = Math.min(minY, img.y);
      maxY = Math.max(maxY, img.y + img.h);
    });

    this.selectedTextBoxes.forEach(tb => {
      let boxW = 50;
      let boxH = Math.round((tb.fontSize || 18) * 1.4);
      if (tb._el) {
        const rect = tb._el.getBoundingClientRect();
        boxW = Math.max(30, Math.round(rect.width / (this.zoom || 1)));
        boxH = Math.max(20, Math.round(rect.height / (this.zoom || 1)));
      } else {
        const charWidth = (tb.fontSize || 18) * 0.6;
        boxW = Math.max(50, (tb.text || '').length * charWidth + 16);
      }
      minX = Math.min(minX, tb.x);
      maxX = Math.max(maxX, tb.x + boxW);
      minY = Math.min(minY, tb.y);
      maxY = Math.max(maxY, tb.y + boxH);
    });

    const isSingleText = (this.selectedTextBoxes.length === 1 && !this.selectedStrokes.length && !this.selectedImages.length);
    const padding = isSingleText ? 4 : 10;
    this.selectionBox = {
      x: minX - padding,
      y: minY - padding,
      w: (maxX - minX) + padding * 2,
      h: (maxY - minY) + padding * 2
    };
    this.selectionAngle = 0;
  }


  renderSelectionBoundingBox(view, skipClear = false) {
    if (!skipClear) this.clearLayer(view.uiCtx, view);
    if (!this.selectionBox) return;
    const isSingleImg = (this.selectedImages && this.selectedImages.length === 1 && (!this.selectedStrokes || !this.selectedStrokes.length) && (!this.selectedTextBoxes || !this.selectedTextBoxes.length));
    this.renderBoundingBoxOnCtx(view.uiCtx, this.selectionBox, this.selectionAngle || 0, isSingleImg);
  }

  renderBoundingBoxOnCtx(ctx, box, angle = 0, isSingleImage = false) {
    if (!ctx || !box) return;
    const { x, y, w, h } = box;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const currentZoom = Math.max(0.1, this.zoom || 1.0);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);

    const lx = -w / 2;
    const ly = -h / 2;

    // 1. Light blue highlight background
    ctx.fillStyle = 'rgba(0, 122, 255, 0.06)';
    ctx.fillRect(lx, ly, w, h);

    // 2. Dashed rotated border
    ctx.strokeStyle = '#007AFF';
    ctx.lineWidth = 1.5 / currentZoom;
    ctx.setLineDash([6 / currentZoom, 4 / currentZoom]);
    ctx.strokeRect(lx, ly, w, h);

    // 3. Stem line connecting top-center to rotation handle
    const topOffset = 26 / currentZoom;
    const btnSpacing = 30 / currentZoom;
    const rotX = 0;
    const rotY = ly - topOffset;

    ctx.beginPath();
    ctx.moveTo(0, ly);
    ctx.lineTo(rotX, rotY);
    ctx.stroke();

    // 4. Four Corner Handles
    ctx.setLineDash([]);
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#007AFF';
    ctx.lineWidth = 2 / currentZoom;

    const handleRadius = 5 / currentZoom;
    const corners = [
      { cx: lx, cy: ly },
      { cx: lx + w, cy: ly },
      { cx: lx + w, cy: ly + h },
      { cx: lx, cy: ly + h }
    ];

    corners.forEach(c => {
      ctx.beginPath();
      ctx.arc(c.cx, c.cy, handleRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    });

    const btnRadius = 11 / currentZoom;
    const btnBorder = 2 / currentZoom;
    const iconWidth = 1.5 / currentZoom;

    // 5. Rotation Handle Circle with Rotation Arrow Icon 🔄
    ctx.beginPath();
    ctx.arc(rotX, rotY, btnRadius, 0, Math.PI * 2);
    ctx.fillStyle = '#007AFF';
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = btnBorder;
    ctx.stroke();

    // Curved rotation arrow path
    const arcR = 5.5 / currentZoom;
    ctx.beginPath();
    ctx.arc(rotX, rotY, arcR, -Math.PI * 0.75, Math.PI * 0.75, false);
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.8 / currentZoom;
    ctx.stroke();

    // Arrow tip on arc end
    const tipAngle = -Math.PI * 0.75;
    const tx = rotX + Math.cos(tipAngle) * arcR;
    const ty = rotY + Math.sin(tipAngle) * arcR;
    ctx.beginPath();
    ctx.moveTo(tx - (3 / currentZoom), ty + (2 / currentZoom));
    ctx.lineTo(tx, ty);
    ctx.lineTo(tx + (2 / currentZoom), ty - (3 / currentZoom));
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 1.8 / currentZoom;
    ctx.stroke();

    // 5.5 Crop Button Handle (Orange Circle with Scissors Icon ✂️)
    if (isSingleImage) {
      const cropX = lx + w - (btnSpacing * 2);
      const cropY = ly - topOffset;
      ctx.beginPath();
      ctx.arc(cropX, cropY, btnRadius, 0, Math.PI * 2);
      ctx.fillStyle = '#FF9500';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = btnBorder;
      ctx.stroke();

      // Scissors Icon ✂️
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.4 / currentZoom;
      ctx.beginPath();
      ctx.arc(cropX - (3 / currentZoom), cropY + (3 / currentZoom), 2.5 / currentZoom, 0, Math.PI * 2);
      ctx.arc(cropX + (3 / currentZoom), cropY + (3 / currentZoom), 2.5 / currentZoom, 0, Math.PI * 2);
      ctx.moveTo(cropX - (2 / currentZoom), cropY + (1 / currentZoom)); ctx.lineTo(cropX + (3 / currentZoom), cropY - (4 / currentZoom));
      ctx.moveTo(cropX + (2 / currentZoom), cropY + (1 / currentZoom)); ctx.lineTo(cropX - (3 / currentZoom), cropY - (4 / currentZoom));
      ctx.stroke();
    }

    // 6. Copy / Duplicate Button Handle (Green Circle with Copy Icon 📋)
    const copyX = lx + w - btnSpacing;
    const copyY = ly - topOffset;
    ctx.beginPath();
    ctx.arc(copyX, copyY, btnRadius, 0, Math.PI * 2);
    ctx.fillStyle = '#34C759';
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = btnBorder;
    ctx.stroke();

    // Copy Icon 📋
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = iconWidth;
    ctx.strokeRect(copyX - (4 / currentZoom), copyY - (2 / currentZoom), 6 / currentZoom, 7 / currentZoom);
    ctx.strokeRect(copyX - (1 / currentZoom), copyY - (5 / currentZoom), 6 / currentZoom, 7 / currentZoom);

    // 7. Delete Button Handle (Red Circle with Trash Can Icon 🗑️)
    const delX = lx + w;
    const delY = ly - topOffset;
    ctx.beginPath();
    ctx.arc(delX, delY, btnRadius, 0, Math.PI * 2);
    ctx.fillStyle = '#FF3B30';
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = btnBorder;
    ctx.stroke();

    // Trash Can Icon
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = iconWidth;
    ctx.beginPath();
    ctx.moveTo(delX - (4 / currentZoom), delY - (3 / currentZoom)); ctx.lineTo(delX + (4 / currentZoom), delY - (3 / currentZoom));
    ctx.moveTo(delX - (2 / currentZoom), delY - (3 / currentZoom)); ctx.lineTo(delX - (2 / currentZoom), delY - (5 / currentZoom)); ctx.lineTo(delX + (2 / currentZoom), delY - (5 / currentZoom)); ctx.lineTo(delX + (2 / currentZoom), delY - (3 / currentZoom));
    ctx.moveTo(delX - (3.5 / currentZoom), delY - (1 / currentZoom)); ctx.lineTo(delX - (2.5 / currentZoom), delY + (4 / currentZoom)); ctx.lineTo(delX + (2.5 / currentZoom), delY + (4 / currentZoom)); ctx.lineTo(delX + (3.5 / currentZoom), delY - (1 / currentZoom));
    ctx.moveTo(delX - (1 / currentZoom), delY + (1 / currentZoom)); ctx.lineTo(delX - (1 / currentZoom), delY + (3 / currentZoom));
    ctx.moveTo(delX + (1 / currentZoom), delY + (1 / currentZoom)); ctx.lineTo(delX + (1 / currentZoom), delY + (3 / currentZoom));
    ctx.stroke();

    ctx.restore();
  }

  initSelectionDragGhost(view, clientX, clientY) {
    if (!this.selectionBox) return;

    this._dragStartClient = { x: clientX, y: clientY };
    this._sourceView = view;

    const sourceRect = view.container.getBoundingClientRect();
    const startBoxClientX = sourceRect.left + (this.selectionBox.x * this.zoom);
    const startBoxClientY = sourceRect.top + (this.selectionBox.y * this.zoom);
    const startBoxClientW = this.selectionBox.w * this.zoom;
    const startBoxClientH = this.selectionBox.h * this.zoom;

    this._startBoxClient = {
      x: startBoxClientX,
      y: startBoxClientY,
      w: startBoxClientW,
      h: startBoxClientH
    };

    if (this._dragGhostCanvas && this._dragGhostCanvas.parentNode) {
      this._dragGhostCanvas.parentNode.removeChild(this._dragGhostCanvas);
    }

    const padding = 50;
    const ghostW = Math.ceil(this.selectionBox.w + padding * 2);
    const ghostH = Math.ceil(this.selectionBox.h + padding * 2);
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    const canvas = document.createElement('canvas');
    canvas.className = 'lasso-drag-ghost-canvas';
    canvas.width = Math.ceil(ghostW * this.zoom * dpr);
    canvas.height = Math.ceil(ghostH * this.zoom * dpr);
    canvas.style.width = `${ghostW * this.zoom}px`;
    canvas.style.height = `${ghostH * this.zoom}px`;
    canvas.style.position = 'fixed';
    canvas.style.pointerEvents = 'none';
    canvas.style.zIndex = '10000';
    canvas.style.left = '0px';
    canvas.style.top = '0px';
    canvas.style.willChange = 'transform';
    canvas.style.transform = `translate3d(${startBoxClientX - padding * this.zoom}px, ${startBoxClientY - padding * this.zoom}px, 0)`;

    const gCtx = canvas.getContext('2d');
    gCtx.save();
    gCtx.scale(this.zoom * dpr, this.zoom * dpr);
    gCtx.translate(-this.selectionBox.x + padding, -this.selectionBox.y + padding);

    // Draw strokes
    if (this.selectedStrokes && this.selectedStrokes.length) {
      this.selectedStrokes.forEach(s => {
        this.drawSingleStroke(gCtx, s);
      });
    }

    // Draw images
    if (this.selectedImages && this.selectedImages.length) {
      this.selectedImages.forEach(img => {
        const el = img._el ? img._el.querySelector('img') : null;
        if (el && el.complete && el.naturalWidth) {
          gCtx.drawImage(el, img.x, img.y, img.w, img.h);
        } else if (img.src) {
          const tmpImg = new Image();
          tmpImg.onload = () => {
            if (this._dragGhostCanvas === canvas) {
              gCtx.drawImage(tmpImg, img.x, img.y, img.w, img.h);
            }
          };
          tmpImg.src = img.src;
        }
      });
    }

    // Draw text boxes
    if (this.selectedTextBoxes && this.selectedTextBoxes.length) {
      this.selectedTextBoxes.forEach(tb => {
        gCtx.save();
        gCtx.font = `${tb.fontSize || 18}px sans-serif`;
        gCtx.fillStyle = tb.color || '#1C1C1E';
        gCtx.textBaseline = 'top';
        gCtx.fillText(tb.text || '', tb.x + 8, tb.y + 4);
        gCtx.restore();
      });
    }

    // Draw selection bounding box and handles
    const isSingleImg = (this.selectedImages && this.selectedImages.length === 1 && (!this.selectedStrokes || !this.selectedStrokes.length) && (!this.selectedTextBoxes || !this.selectedTextBoxes.length));
    this.renderBoundingBoxOnCtx(gCtx, this.selectionBox, this.selectionAngle || 0, isSingleImg);

    gCtx.restore();

    document.body.appendChild(canvas);
    this._dragGhostCanvas = canvas;
    this._ghostPadding = padding;

    // Temporarily hide elements on source page
    this.clearLayer(view.uiCtx, view);
    if (this.selectedImages) {
      this.selectedImages.forEach(img => {
        if (img._el) img._el.style.opacity = '0';
      });
    }
    if (this.selectedTextBoxes) {
      this.selectedTextBoxes.forEach(tb => {
        if (tb._el) tb._el.style.opacity = '0';
      });
    }
  }

  updateSelectionDragGhost(clientX, clientY) {
    if (!this._dragGhostCanvas || !this._dragStartClient || !this._startBoxClient || !this._sourceView) return;
    const deltaX = clientX - this._dragStartClient.x;
    const deltaY = clientY - this._dragStartClient.y;

    // Account for viewport scroll: re-read source container rect to get its current screen position
    const currentSourceRect = this._sourceView.container.getBoundingClientRect();
    const currentBoxScreenX = currentSourceRect.left + (this.initSelectionState ? this.initSelectionState.box.x * this.zoom : 0);
    const currentBoxScreenY = currentSourceRect.top + (this.initSelectionState ? this.initSelectionState.box.y * this.zoom : 0);

    const currentX = currentBoxScreenX - this._ghostPadding * this.zoom + deltaX;
    const currentY = currentBoxScreenY - this._ghostPadding * this.zoom + deltaY;
    this._dragGhostCanvas.style.transform = `translate3d(${currentX}px, ${currentY}px, 0)`;

    // Auto-scroll near edges
    if (this.viewport) {
      const vpRect = this.viewport.getBoundingClientRect();
      const edge = 70;
      const speed = 14;
      if (clientY < vpRect.top + edge) {
        this.viewport.scrollTop -= speed;
      } else if (clientY > vpRect.bottom - edge) {
        this.viewport.scrollTop += speed;
      }
    }
  }

  cleanupSelectionDragGhost() {
    if (this._dragGhostCanvas) {
      if (this._dragGhostCanvas.parentNode) {
        this._dragGhostCanvas.parentNode.removeChild(this._dragGhostCanvas);
      }
      this._dragGhostCanvas = null;
    }
    if (this.selectedImages) {
      this.selectedImages.forEach(img => {
        if (img._el) img._el.style.opacity = '1';
      });
    }
    if (this.selectedTextBoxes) {
      this.selectedTextBoxes.forEach(tb => {
        if (tb._el) tb._el.style.opacity = '1';
      });
    }
  }

  findPageViewAtClientPoint(clientX, clientY) {
    if (!this.pageViews || !this.pageViews.length) return null;
    for (const v of this.pageViews) {
      if (!v || !v.container) continue;
      const rect = v.container.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right &&
          clientY >= rect.top && clientY <= rect.bottom) {
        return v;
      }
    }
    return null;
  }

  findClosestPageView(clientY) {
    if (!this.pageViews || !this.pageViews.length) return null;
    let closest = this.pageViews[0];
    let minDist = Infinity;
    for (const v of this.pageViews) {
      if (!v || !v.container) continue;
      const rect = v.container.getBoundingClientRect();
      let dist = 0;
      if (clientY < rect.top) dist = rect.top - clientY;
      else if (clientY > rect.bottom) dist = clientY - rect.bottom;
      if (dist < minDist) {
        minDist = dist;
        closest = v;
      }
    }
    return closest;
  }

  copySelectedObjects(view) {
    if (!this.selectionBox || !view || !view.pageData) return;

    this.onBeforePageModified(view.index);

    const newStrokes = [];
    const newImages = [];
    const newTextBoxes = [];
    const offset = 24;

    if (this.selectedStrokes && this.selectedStrokes.length > 0) {
      this.selectedStrokes.forEach(s => {
        const cloned = JSON.parse(JSON.stringify(s));
        cloned.id = 'stroke-' + Date.now() + '-' + Math.random().toString(36).substr(2, 5);
        cloned.points.forEach(p => {
          p.x += offset;
          p.y += offset;
        });
        if (cloned.tool === 'fill' && cloned.bounds) {
          cloned.bounds.x += offset;
          cloned.bounds.y += offset;
        }
        if (!view.pageData.strokes) view.pageData.strokes = [];
        view.pageData.strokes.push(cloned);
        newStrokes.push(cloned);
      });
    }

    if (this.selectedImages && this.selectedImages.length > 0) {
      this.selectedImages.forEach(img => {
        const cloned = JSON.parse(JSON.stringify(img));
        cloned.id = 'img-' + Date.now() + '-' + Math.random().toString(36).substr(2, 5);
        cloned.x += offset;
        cloned.y += offset;
        if (!view.pageData.images) view.pageData.images = [];
        view.pageData.images.push(cloned);
        newImages.push(cloned);
      });
    }

    if (this.selectedTextBoxes && this.selectedTextBoxes.length > 0) {
      this.selectedTextBoxes.forEach(tb => {
        const cloned = JSON.parse(JSON.stringify(tb));
        cloned.id = 'text-' + Date.now() + '-' + Math.random().toString(36).substr(2, 5);
        cloned.x += offset;
        cloned.y += offset;
        cloned.state = 'selected';
        if (!view.pageData.textBoxes) view.pageData.textBoxes = [];
        view.pageData.textBoxes.push(cloned);
        newTextBoxes.push(cloned);
      });
    }

    this.selectedStrokes = newStrokes;
    this.selectedImages = newImages;
    this.selectedTextBoxes = newTextBoxes;

    this.computeSelectionBoundingBox();
    this.renderPageStrokes(view);
    this.renderPageImages(view);
    this.renderPageTextOverlays(view);
    this.renderSelectionBoundingBox(view);
    this.onPageModified(view.index);
  }


  renderLensCropBox(view) {
    this.clearLayer(view.uiCtx, view);
    if (!this.lensCropBox) return;

    const ctx = view.uiCtx;
    let { x, y, w, h } = this.lensCropBox;

    const realX = w < 0 ? x + w : x;
    const realY = h < 0 ? y + h : y;
    const realW = Math.abs(w);
    const realH = Math.abs(h);

    if (realW < 2 || realH < 2) return;

    ctx.save();

    // 1. Light dim overlay around crop area
    ctx.fillStyle = 'rgba(0, 0, 0, 0.2)';
    ctx.fillRect(0, 0, view.width, view.height);

    // Clear inside crop box so page content is sharp and clear
    ctx.clearRect(realX, realY, realW, realH);

    // Redraw strokes and images inside the clear region with exact DPR scaling
    const dpr = view.dpr || 1;
    if (view.bgCanvas) {
      ctx.drawImage(
        view.bgCanvas,
        Math.round(realX * dpr), Math.round(realY * dpr),
        Math.round(realW * dpr), Math.round(realH * dpr),
        realX, realY, realW, realH
      );
    }
    if (view.strokeCanvas) {
      ctx.drawImage(
        view.strokeCanvas,
        Math.round(realX * dpr), Math.round(realY * dpr),
        Math.round(realW * dpr), Math.round(realH * dpr),
        realX, realY, realW, realH
      );
    }

    // 2. White outer border & Google Blue dashed crop border
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(realX, realY, realW, realH);

    ctx.strokeStyle = '#1A73E8';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(realX - 1, realY - 1, realW + 2, realH + 2);
    ctx.setLineDash([]);

    // 3. Four White Handles with Blue border at 4 corners
    const handleRadius = 5;
    const corners = [
      { cx: realX, cy: realY },
      { cx: realX + realW, cy: realY },
      { cx: realX + realW, cy: realY + realH },
      { cx: realX, cy: realY + realH }
    ];

    corners.forEach(c => {
      ctx.beginPath();
      ctx.arc(c.cx, c.cy, handleRadius, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.strokeStyle = '#1A73E8';
      ctx.lineWidth = 2;
      ctx.stroke();
    });

    // 4. Center Rounded Pill Button: "📷 ค้นหาด้วย Google Lens" (as requested in user's design photo!)
    if (realW >= 50 && realH >= 30) {
      const btnW = Math.min(realW - 16, 210);
      const btnH = 36;
      const btnX = realX + (realW - btnW) / 2;
      const btnY = realY + (realH - btnH) / 2;

      // Soft shadow
      ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
      ctx.shadowBlur = 12;
      ctx.shadowOffsetY = 3;

      // Pill shape fill (Light Blue background like Google UI)
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(btnX, btnY, btnW, btnH, 18);
      } else {
        ctx.rect(btnX, btnY, btnW, btnH);
      }
      ctx.fillStyle = '#D2E3FC'; // Google Lens light blue pill background
      ctx.fill();

      ctx.shadowColor = 'transparent';

      // Border
      ctx.strokeStyle = '#185ABC';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Icon & Text
      ctx.fillStyle = '#174EA6';
      ctx.font = '500 13px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('📷  ค้นหาด้วย Google Lens', btnX + btnW / 2, btnY + btnH / 2 + 1);
    }

    ctx.restore();
  }


  // ── Google Lens Search via modern lens.google.com/uploadbyurl ─────────────
  async searchWithGoogleLens(view) {
    const box = this.lensCropBox || this.selectionBox;
    if (!box || !view) return;

    let { x, y, w, h } = box;
    if (w < 0) { x += w; w = Math.abs(w); }
    if (h < 0) { y += h; h = Math.abs(h); }
    if (w < 5 || h < 5) return;

    const dpr = view.dpr || 1;

    // Composite all visible canvas layers into a temporary canvas
    const tmp = document.createElement('canvas');
    tmp.width  = Math.max(1, Math.round(w * dpr));
    tmp.height = Math.max(1, Math.round(h * dpr));
    const ctx = tmp.getContext('2d');
    ctx.scale(dpr, dpr);

    for (const cvs of [view.bgCanvas, view.strokeCanvas, view.activeCanvas]) {
      if (!cvs) continue;
      ctx.drawImage(cvs,
        Math.round(x * dpr), Math.round(y * dpr),
        Math.round(w * dpr), Math.round(h * dpr),
        0, 0, w, h
      );
    }

    tmp.toBlob(async (blob) => {
      if (!blob) return;

      // Copy image to clipboard for instant Ctrl+V convenience
      try {
        if (navigator.clipboard && window.ClipboardItem) {
          navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]).catch(() => {});
        }
      } catch (e) {}

      // Open new tab synchronously to bypass popup blocker
      const lensWindow = window.open('', '_blank');
      if (!lensWindow) {
        alert('กรุณาอนุญาต Pop-up หรือแท็บใหม่ในเบราว์เซอร์เพื่อแสดงผล Google Lens');
        return;
      }

      const previewUrl = URL.createObjectURL(blob);

      lensWindow.document.open();
      lensWindow.document.write(`<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <title>Google Lens — กำลังส่งรูปภาพ...</title>
  <style>
    body { margin: 0; display: flex; flex-direction: column; align-items: center;
           justify-content: center; min-height: 100vh; font-family: 'Google Sans', -apple-system, BlinkMacSystemFont, Roboto, sans-serif;
           background: #202124; color: #e8eaed; text-align: center; padding: 20px; box-sizing: border-box; }
    .logo { font-size: 28px; font-weight: 700; margin-bottom: 12px; }
    .logo .g { color: #4285f4; }
    .logo .o1 { color: #ea4335; }
    .logo .o2 { color: #fbbc05; }
    .logo .g2 { color: #4285f4; }
    .logo .l { color: #34a853; }
    .logo .e { color: #ea4335; }
    p { font-size: 15px; color: #9aa0a6; margin: 8px 0; line-height: 1.5; }
    .spinner { width: 36px; height: 36px; border: 3px solid #3c4043;
               border-top-color: #8ab4f8; border-radius: 50%;
               animation: spin 0.8s linear infinite; margin: 12px auto; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .preview-img { max-width: 90%; max-height: 220px; border-radius: 8px; border: 1px solid #3c4043; box-shadow: 0 4px 16px rgba(0,0,0,0.5); margin: 12px 0; object-fit: contain; }
    .btn-action { display: inline-block; margin: 8px 6px; padding: 10px 20px; background: #8ab4f8;
                  color: #202124; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 14px; transition: transform 0.15s; }
    .btn-action:hover { transform: scale(1.03); background: #aecbfa; }
    .btn-ocr { background: #34a853; color: #fff; }
    .btn-ocr:hover { background: #46bb66; }
    .tip { font-size: 13px; color: #80868b; margin-top: 10px; }
    .ocr-box { margin-top: 15px; padding: 12px; background: #2d2e30; border-radius: 8px; max-width: 480px; width: 100%; box-sizing: border-box; }
  </style>
</head>
<body>
  <div class="logo">
    <span class="g">G</span><span class="o1">o</span><span class="o2">o</span><span class="g2">g</span><span class="l">l</span><span class="e">e</span> Lens
  </div>
  <div class="spinner" id="spin"></div>
  <p id="msg">กำลังส่งรูปภาพไปยัง Google Lens…</p>
  <img class="preview-img" id="img-preview" src="${previewUrl}" alt="Crop Preview" />
  
  <div id="ocr-area" class="ocr-box" style="display:none;">
    <p style="font-size:13px;color:#bdc1c6;margin-bottom:6px;">ข้อความที่ตรวจพบในภาพ:</p>
    <p id="ocr-text" style="font-size:14px;color:#8ab4f8;font-weight:500;margin-bottom:8px;"></p>
    <a id="btn-ocr" class="btn-action btn-ocr" href="#" target="_blank">🔍 ค้นหาคำตอบของโจทย์นี้บน Google</a>
  </div>

  <div id="action-area" style="display:none;margin-top:10px;">
    <a id="btn-fb" class="btn-action" href="https://images.google.com" target="_blank">🔍 เปิด Google Images (กด Ctrl+V เพื่อค้นหา)</a>
    <p class="tip">💡 หรือคลิกขวาที่รูปภาพด้านบน แล้วเลือก <b>"ค้นหาภาพด้วย Google"</b> ได้ทันที!</p>
  </div>
</body>
</html>`);
      lensWindow.document.close();

      // OCR background scan for instant question search
      if (window.Tesseract) {
        try {
          window.Tesseract.recognize(blob, 'eng+tha').then(res => {
            if (res && res.data && res.data.text && res.data.text.trim()) {
              const ocrText = res.data.text.trim().replace(/\s+/g, ' ');
              if (ocrText.length > 2) {
                try {
                  const ocrArea = lensWindow.document.getElementById('ocr-area');
                  const ocrBtn = lensWindow.document.getElementById('btn-ocr');
                  const ocrTxt = lensWindow.document.getElementById('ocr-text');
                  if (ocrArea && ocrBtn && ocrTxt) {
                    ocrTxt.innerText = ocrText.length > 90 ? ocrText.substring(0, 90) + '...' : ocrText;
                    ocrBtn.href = `https://www.google.com/search?q=${encodeURIComponent(ocrText)}`;
                    ocrArea.style.display = 'block';
                  }
                } catch (e) {}
              }
            }
          }).catch(() => {});
        } catch (e) {}
      }

      // Upload image to direct image host (sxcu.net) and redirect to lens.google.com/uploadbyurl
      let uploadedUrl = null;

      // Provider 1: sxcu.net (Returns direct raw PNG image URL with CORS)
      try {
        const ctrl = new AbortController();
        const timeout = setTimeout(() => ctrl.abort(), 4000);
        const fd = new FormData();
        fd.append('file', blob, 'crop.png');
        const res = await fetch('https://sxcu.net/api/files/create', {
          method: 'POST',
          body: fd,
          signal: ctrl.signal
        });
        clearTimeout(timeout);
        if (res.ok) {
          const json = await res.json();
          if (json && json.id) {
            uploadedUrl = `https://sxcu.net/${json.id}.png`;
          }
        }
      } catch (e) {}

      if (uploadedUrl) {
        const targetLensUrl = `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(uploadedUrl)}`;
        lensWindow.location.replace(targetLensUrl);
      } else {
        // Fallback: Show manual paste and context search
        try {
          const msgEl = lensWindow.document.getElementById('msg');
          const spinEl = lensWindow.document.getElementById('spin');
          const actEl = lensWindow.document.getElementById('action-area');
          if (spinEl) spinEl.style.display = 'none';
          if (msgEl) msgEl.innerHTML = '📋 ระบบได้คัดลอกรูปภาพลงคลิปบอร์ดเรียบร้อยแล้ว!';
          if (actEl) actEl.style.display = 'block';
        } catch (e) {}
      }

      // Clear crop box overlay on canvas
      this.lensCropBox = null;
      this.clearLayer(view.uiCtx, view);
    }, 'image/png');
  }




  renderLineEndpoints(view) {
    if (!this.activeLineEndpoints || !this.activeLineStroke) return;

    this.clearLayer(view.uiCtx, view);
    const ctx = view.uiCtx;
    const { p1, p2 } = this.activeLineEndpoints;
    const currentZoom = Math.max(0.1, this.zoom || 1.0);

    // Screen-space constant handle size: stays compact and precise at any zoom level
    const outerRadius = 7.0 / currentZoom;
    const innerRadius = 2.2 / currentZoom;
    const strokeWidth = 1.8 / currentZoom;

    ctx.save();

    // Render ONLY 2 interactive endpoint handles 🔵 (No dashed line)
    [p1, p2].forEach(p => {
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(p.x, p.y, outerRadius, 0, Math.PI * 2);
      ctx.fillStyle = '#007AFF';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = strokeWidth;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(p.x, p.y, innerRadius, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
    });

    ctx.restore();
  }





  renderLaserLine(view) {
    if (!view || !view.uiCtx) return;
    this.clearLayer(view.uiCtx, view);
    if (!this.laserStrokes || this.laserStrokes.length === 0) return;

    const ctx = view.uiCtx;
    const currentZoom = Math.max(0.1, this.zoom || 1.0);

    // Screen-space constant thickness: line remains consistent on physical screen at any zoom level
    const outerWidth = 8.0 / currentZoom;
    const innerWidth = 3.5 / currentZoom;
    const blurRadius = 15.0 / currentZoom;

    ctx.save();

    // Outer neon glow and trail
    ctx.strokeStyle = `rgba(255, 45, 85, ${0.9 * this.laserAlpha})`;
    ctx.shadowColor = '#FF2D55';
    ctx.shadowBlur = blurRadius;
    ctx.lineWidth = outerWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    for (const stroke of this.laserStrokes) {
      if (!stroke || stroke.length === 0) continue;
      ctx.moveTo(stroke[0].x, stroke[0].y);
      if (stroke.length === 1) {
        ctx.lineTo(stroke[0].x + 0.01, stroke[0].y);
      } else {
        for (let i = 1; i < stroke.length; i++) {
          ctx.lineTo(stroke[i].x, stroke[i].y);
        }
      }
    }
    ctx.stroke();

    // Inner crisp white core
    ctx.strokeStyle = `rgba(255, 255, 255, ${0.95 * this.laserAlpha})`;
    ctx.shadowBlur = 0;
    ctx.lineWidth = innerWidth;
    ctx.stroke();

    ctx.restore();
  }

  startLaserFadeOut(view) {
    if (this.laserAnimId) {
      cancelAnimationFrame(this.laserAnimId);
      this.laserAnimId = null;
    }
    this.laserState = 'fading';

    const startTime = performance.now();
    const holdDuration = 400;   // Hold solid for 400ms (0 - 400ms)
    const totalDuration = 800;  // Fully gone at exactly 800ms (400ms - 800ms fade)
    const fadeDuration = totalDuration - holdDuration; // 400ms fade duration

    const fadeStep = (now) => {
      // If user resumed writing, exit fade loop immediately
      if (this.laserState === 'drawing') {
        this.laserAnimId = null;
        return;
      }

      const currentTime = (typeof now === 'number' && now > 0) ? now : performance.now();
      const elapsed = currentTime - startTime;

      if (elapsed < holdDuration) {
        this.laserAlpha = 1.0;
        this.laserAnimId = requestAnimationFrame(fadeStep);
      } else if (elapsed < totalDuration) {
        const progress = (elapsed - holdDuration) / fadeDuration;
        this.laserAlpha = Math.max(0, 1.0 - progress);
        this.renderLaserLine(view);
        this.laserAnimId = requestAnimationFrame(fadeStep);
      } else {
        this.clearLayer(view.uiCtx, view);
        this.laserStrokes = [];
        this.laserPoints = [];
        this.currentLaserStroke = null;
        this.laserState = 'idle';
        this.laserAlpha = 1.0;
        this.laserAnimId = null;
        this.laserActiveView = null;
      }
    };

    this.laserAnimId = requestAnimationFrame(fadeStep);
  }

  clearLaser() {
    if (this.laserAnimId) {
      cancelAnimationFrame(this.laserAnimId);
      this.laserAnimId = null;
    }
    if (this.laserActiveView && this.laserActiveView.uiCtx) {
      this.clearLayer(this.laserActiveView.uiCtx, this.laserActiveView);
    }
    this.laserStrokes = [];
    this.currentLaserStroke = null;
    this.laserPoints = [];
    this.laserState = 'idle';
    this.laserAlpha = 1.0;
    this.laserActiveView = null;
  }

  snapLineAngle(x1, y1, x2, y2) {

    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 6) return { x2, y2 };

    let angleRad = Math.atan2(dy, dx);
    let angleDeg = (angleRad * 180 / Math.PI) % 360;
    if (angleDeg < 0) angleDeg += 360;

    // Snapping targets: 0 (Horizontal right), 45, 90 (Vertical down), 135, 180 (Horizontal left), 225, 270, 315, 360
    const snapTargets = [0, 45, 90, 135, 180, 225, 270, 315, 360];
    const snapThreshold = 12;

    for (let target of snapTargets) {
      if (Math.abs(angleDeg - target) <= snapThreshold) {
        const snappedRad = target * Math.PI / 180;
        return {
          x2: x1 + Math.cos(snappedRad) * len,
          y2: y1 + Math.sin(snappedRad) * len
        };
      }
    }

    return { x2, y2 };
  }

  renderShapePreview(view, shape) {

    this.clearLayer(view.activeCtx, view);
    const ctx = view.activeCtx;
    ctx.save();

    const tool = window.ToolState.currentTool;
    if (tool === 'highlighter') {
      ctx.globalCompositeOperation = 'multiply';
      ctx.strokeStyle = window.ToolState.highlighterColor;
      ctx.lineWidth   = window.ToolState.highlighterSize;
    } else if (tool === 'pencil') {
      ctx.strokeStyle = window.ToolState.pencilColor;
      ctx.lineWidth   = window.ToolState.pencilSize;
      ctx.globalAlpha = 0.8;
    } else {
      ctx.strokeStyle = window.ToolState.color;
      ctx.lineWidth   = window.ToolState.size;
    }
    ctx.lineCap  = 'round';
    ctx.lineJoin = 'round';

    if (shape.type === 'line') {
      ctx.beginPath(); ctx.moveTo(shape.x1, shape.y1); ctx.lineTo(shape.x2, shape.y2); ctx.stroke();
    } else if (shape.type === 'circle') {
      ctx.beginPath(); ctx.arc(shape.cx, shape.cy, shape.r, 0, Math.PI * 2); ctx.stroke();
    } else if (shape.type === 'rectangle') {
      ctx.strokeRect(shape.x, shape.y, shape.w, shape.h);
    } else if (shape.type === 'triangle') {
      ctx.beginPath();
      ctx.moveTo(shape.p1.x, shape.p1.y);
      ctx.lineTo(shape.p2.x, shape.p2.y);
      ctx.lineTo(shape.p3.x, shape.p3.y);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  }

  commitShape(view, shape) {
    const points = [];
    if (shape.type === 'line') {
      const steps = 20;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        points.push({
          x: shape.x1 + (shape.x2 - shape.x1) * t,
          y: shape.y1 + (shape.y2 - shape.y1) * t,
          pressure: 0.8
        });
      }
    } else if (shape.type === 'rectangle') {

      points.push(
        { x: shape.x, y: shape.y },
        { x: shape.x + shape.w, y: shape.y },
        { x: shape.x + shape.w, y: shape.y + shape.h },
        { x: shape.x, y: shape.y + shape.h },
        { x: shape.x, y: shape.y }
      );
    } else if (shape.type === 'circle') {
      const step = 0.08;
      for (let a = 0; a <= Math.PI * 2 + step; a += step) {
        points.push({ x: shape.cx + Math.cos(a) * shape.r, y: shape.cy + Math.sin(a) * shape.r });
      }
      points.push({ x: shape.cx + shape.r, y: shape.cy });
    } else if (shape.type === 'triangle') {
      points.push(
        { x: shape.p1.x, y: shape.p1.y },
        { x: shape.p2.x, y: shape.p2.y },
        { x: shape.p3.x, y: shape.p3.y },
        { x: shape.p1.x, y: shape.p1.y }
      );
    }

    const tool = window.ToolState.currentTool;
    const isHighlighter = (tool === 'highlighter');
    const isPencil = (tool === 'pencil');

    const stroke = {
      id: 'shape-' + Date.now(),
      tool: tool === 'shape' ? 'pen' : tool,
      isShape: true,
      shapeType: shape.type,
      penStyle: isHighlighter ? 'highlighter' : isPencil ? 'pencil' : window.ToolState.penStyle,
      color: isHighlighter ? window.ToolState.highlighterColor : isPencil ? window.ToolState.pencilColor : window.ToolState.color,
      size:  isHighlighter ? window.ToolState.highlighterSize  : isPencil ? window.ToolState.pencilSize  : window.ToolState.size,
      points
    };

    if (!view.pageData.strokes) view.pageData.strokes = [];
    view.pageData.strokes.push(stroke);
    this.renderPageStrokes(view);

    if (shape.type === 'line') {
      this.activeLineStroke = stroke;
      this.activeLineEndpoints = {
        p1: { x: shape.x1, y: shape.y1 },
        p2: { x: shape.x2, y: shape.y2 }
      };
      this.renderLineEndpoints(view);
    }

    // Only auto-select bounding box if using shape tool
    if (tool === 'shape' && shape.type !== 'line') {
      this.selectedStrokes = [stroke];
      this.selectedImages = [];
      this.selectedTextBoxes = [];
      this.computeSelectionBoundingBox();
      this.renderSelectionBoundingBox(view);
    }

    this.onPageModified(view.index);
  }




  addTextBox(view, x, y, text = '') {
    if (!view.pageData.textBoxes) view.pageData.textBoxes = [];

    // Debounce: If there is an active editing text box created in the last 600ms, keep it focused
    const recentEditing = view.pageData.textBoxes.find(tb => tb.state === 'editing' && tb.createdAt && (Date.now() - tb.createdAt < 600));
    if (recentEditing) {
      return;
    }

    // Clean up any existing empty text boxes first
    view.pageData.textBoxes = view.pageData.textBoxes.filter(tb => {
      if (tb.state === 'editing' && (!tb.text || tb.text.trim() === '' || tb.text === 'พิมพ์ข้อความที่นี่...')) {
        return false;
      }
      if (tb.state === 'editing') tb.state = 'confirmed';
      return true;
    });

    this.onBeforePageModified(view.index);

    const newBox = {
      id: 'text-' + Date.now(),
      x, y,
      text: text || '',
      fontSize: window.ToolState.textFontSize || 18,
      color: window.ToolState.textColor || '#1C1C1E',
      state: 'editing',
      createdAt: Date.now()
    };

    view.pageData.textBoxes.push(newBox);
    this.renderPageTextOverlays(view);
    this.onPageModified(view.index);
  }


  selectTextBoxInLasso(view, tb) {
    if (!view || !tb) return;
    tb.state = 'confirmed';
    this.renderPageTextOverlays(view);

    // Auto-switch active toolbar tool to Lasso tool when text box is confirmed/placed!
    if (window.selectTool) {
      window.selectTool('lasso');
    }

    this.selectedTextBoxes = [tb];
    this.selectedStrokes   = [];
    this.selectedImages    = [];
    this.activePageIndex   = view.index;
    this.computeSelectionBoundingBox();
    this.renderSelectionBoundingBox(view);
  }

  selectImageInLasso(view, img) {
    if (!view || !img) return;
    img.state = 'confirmed';
    this.renderPageImages(view);

    // Auto-switch active toolbar tool to Lasso tool when image is selected!
    if (window.selectTool) {
      window.selectTool('lasso');
    }

    this.selectedImages    = [img];
    this.selectedStrokes   = [];
    this.selectedTextBoxes = [];
    this.activePageIndex   = view.index;
    this.computeSelectionBoundingBox();
    this.renderSelectionBoundingBox(view);
  }

  renderPageTextOverlays(view) {
    view.textOverlays.innerHTML = '';
    if (!view.pageData || !view.pageData.textBoxes) return;

    view.pageData.textBoxes.forEach((tb) => {
      if (!tb.state) tb.state = 'confirmed';

      const el = document.createElement('div');
      el.className = `text-box-element ${tb.state}`;
      el.style.left = `${tb.x}px`;
      el.style.top = `${tb.y}px`;
      el.style.fontSize = `${tb.fontSize}px`;
      el.style.color = tb.color;

      if (tb.state === 'editing') {
        const textarea = document.createElement('textarea');
        textarea.className = 'text-box-textarea';
        textarea.value = (tb.text === 'พิมพ์ข้อความที่นี่...') ? '' : tb.text;
        textarea.placeholder = 'พิมพ์ข้อความที่นี่...';
        textarea.setAttribute('inputmode', 'text');
        textarea.setAttribute('enterkeyhint', 'done');
        textarea.setAttribute('autocomplete', 'off');
        textarea.setAttribute('autocorrect', 'off');
        textarea.setAttribute('autocapitalize', 'off');
        textarea.setAttribute('tabindex', '0');
        textarea.style.fontSize = `${tb.fontSize}px`;
        textarea.style.color = tb.color;

        const stopEvent = (e) => {
          e.stopPropagation();
        };

        textarea.addEventListener('pointerdown', stopEvent);
        textarea.addEventListener('touchstart', (e) => {
          e.stopPropagation();
          textarea.focus();
        }, { passive: false });
        textarea.addEventListener('click', stopEvent);

        textarea.addEventListener('input', () => {
          tb.text = textarea.value;
          this.onPageModified(view.index);
        });

        let isBlurred = false;
        textarea.addEventListener('blur', () => {
          if (isBlurred) return;

          // Ignore premature blur event triggered by trailing touch/click event right after creation
          if (tb.createdAt && (Date.now() - tb.createdAt < 500)) {
            textarea.focus();
            return;
          }

          isBlurred = true;

          const trimmed = (textarea.value || '').trim();
          if (!trimmed || trimmed === 'พิมพ์ข้อความที่นี่...') {
            // Remove empty text box if user blurred without typing
            view.pageData.textBoxes = view.pageData.textBoxes.filter(t => t.id !== tb.id);
            this.renderPageTextOverlays(view);
            this.onPageModified(view.index);
          } else {
            tb.text = trimmed;
            this.selectTextBoxInLasso(view, tb);
            this.onPageModified(view.index);
          }
        });

        el.appendChild(textarea);

        // Immediate synchronous focus while within active user gesture stack for ChromeOS VK
        textarea.focus();
        try {
          textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        } catch(e) {}

        requestAnimationFrame(() => {
          if (document.body.contains(textarea)) {
            textarea.focus();
          }
        });
      } else {
        el.innerText = tb.text;
        tb._el = el; // Reference element for Lasso bounding box measurement

        const handleBoxTap = (e) => {
          e.stopPropagation();
          // If Eraser tool is active, erase this text box immediately!
          if (window.ToolState.currentTool === 'eraser') {
            this.onBeforePageModified(view.index);
            view.pageData.textBoxes = view.pageData.textBoxes.filter(t => t.id !== tb.id);
            this.renderPageTextOverlays(view);
            this.onPageModified(view.index);
            return;
          }
          // If Text Tool is active, single tap opens editing mode & triggers virtual keyboard immediately!
          if (window.ToolState.currentTool === 'text') {
            tb.state = 'editing';
            this.renderPageTextOverlays(view);
          } else {
            this.selectTextBoxInLasso(view, tb);
          }
        };

        const dblEdit = (e) => {
          e.stopPropagation();
          tb.state = 'editing';
          this.renderPageTextOverlays(view);
        };

        el.addEventListener('click', handleBoxTap);
        el.addEventListener('dblclick', dblEdit);

        // Chromebook touch handling
        let _lastTap = 0;
        el.addEventListener('touchend', (e) => {
          const now = Date.now();
          if (window.ToolState.currentTool === 'text') {
            e.preventDefault();
            e.stopPropagation();
            tb.state = 'editing';
            this.renderPageTextOverlays(view);
          } else if (now - _lastTap < 350) {
            // Double-tap in non-text tool mode switches to editing
            e.preventDefault();
            e.stopPropagation();
            tb.state = 'editing';
            this.renderPageTextOverlays(view);
          }
          _lastTap = now;
        }, { passive: false });
      }


      ['tl', 'tr', 'bl', 'br'].forEach(pos => {
        const handle = document.createElement('div');
        handle.className = `box-handle ${pos}`;
        el.appendChild(handle);
      });

      let isDraggingBox = false;
      let boxDragStart = null;

      el.addEventListener('pointerdown', (e) => {
        if (tb.state === 'confirmed') return;

        e.stopPropagation();

        if (tb.state === 'selected') {
          this.onBeforePageModified(view.index);
          isDraggingBox = true;
          boxDragStart = { x: e.clientX, y: e.clientY, initX: tb.x, initY: tb.y };
          el.setPointerCapture(e.pointerId);
        }
      });

      el.addEventListener('pointermove', (e) => {
        if (isDraggingBox && boxDragStart) {
          const dx = (e.clientX - boxDragStart.x) / this.zoom;
          const dy = (e.clientY - boxDragStart.y) / this.zoom;
          tb.x = boxDragStart.initX + dx;
          tb.y = boxDragStart.initY + dy;
          el.style.left = `${tb.x}px`;
          el.style.top = `${tb.y}px`;
        }
      });

      el.addEventListener('pointerup', (e) => {
        if (isDraggingBox) {
          isDraggingBox = false;
          boxDragStart = null;
          this.onPageModified(view.index);
        }
      });

      view.textOverlays.appendChild(el);

    });
  }

  insertImageOverlay(viewIndex, dataUrl) {
    const view = this.pageViews[viewIndex || this.activePageIndex || 0];
    if (!view) return;

    if (!view.pageData.images) view.pageData.images = [];

    const imgObj = new Image();
    imgObj.onload = () => {
      let w = imgObj.naturalWidth || 400;
      let h = imgObj.naturalHeight || 300;

      const maxW = 420;
      if (w > maxW) {
        h = Math.round((h * maxW) / w);
        w = maxW;
      }

      const newImg = {
        id: 'img-' + Date.now(),
        src: dataUrl,
        x: 120,
        y: 120,
        w,
        h,
        naturalWidth: imgObj.naturalWidth,
        naturalHeight: imgObj.naturalHeight,
        state: 'confirmed'
      };

      view.pageData.images.push(newImg);
      this.renderPageImages(view);
      this.selectImageInLasso(view, newImg);
      this.onPageModified(view.index);
    };
    imgObj.src = dataUrl;
  }

  renderPageImages(view) {
    view.imageOverlays.innerHTML = '';
    if (!view.pageData || !view.pageData.images) return;

    view.pageData.images.forEach((imgObj) => {
      if (!imgObj.state) imgObj.state = 'confirmed';

      const container = document.createElement('div');
      container.className = `image-box-element ${imgObj.state}`;
      container.style.left = `${imgObj.x}px`;
      container.style.top = `${imgObj.y}px`;
      container.style.width = `${imgObj.w}px`;
      container.style.height = `${imgObj.h}px`;
      imgObj._el = container;

      const imgEl = document.createElement('img');
      imgEl.src = imgObj.src;
      container.appendChild(imgEl);

      ['tl', 'tr', 'bl', 'br'].forEach(pos => {
        const handle = document.createElement('div');
        handle.className = `box-handle ${pos}`;
        container.appendChild(handle);

        let isResizing = false;
        let resizeStart = null;

        handle.addEventListener('pointerdown', (e) => {
          e.stopPropagation();
          this.onBeforePageModified(view.index);
          isResizing = true;
          resizeStart = { x: e.clientX, y: e.clientY, initW: imgObj.w, initH: imgObj.h, initX: imgObj.x, initY: imgObj.y };
          handle.setPointerCapture(e.pointerId);
        });

        handle.addEventListener('pointermove', (e) => {
          if (isResizing && resizeStart) {
            const dx = (e.clientX - resizeStart.x) / this.zoom;
            const aspect = resizeStart.initW / (resizeStart.initH || 1);

            let newW = resizeStart.initW;
            let newH = resizeStart.initH;
            let newX = resizeStart.initX;
            let newY = resizeStart.initY;

            if (pos === 'br' || pos === 'tr') {
              newW = Math.max(40, resizeStart.initW + dx);
            } else {
              newW = Math.max(40, resizeStart.initW - dx);
            }
            
            newH = Math.round(newW / aspect);

            if (pos === 'tl' || pos === 'bl') {
              newX = resizeStart.initX + (resizeStart.initW - newW);
            }
            if (pos === 'tl' || pos === 'tr') {
              newY = resizeStart.initY + (resizeStart.initH - newH);
            }

            imgObj.w = newW;
            imgObj.h = newH;
            imgObj.x = newX;
            imgObj.y = newY;

            container.style.left = `${imgObj.x}px`;
            container.style.top = `${imgObj.y}px`;
            container.style.width = `${imgObj.w}px`;
            container.style.height = `${imgObj.h}px`;
          }
        });

        handle.addEventListener('pointerup', (e) => {
          if (isResizing) {
            isResizing = false;
            resizeStart = null;
            this.onPageModified(view.index);
          }
        });
      });

      let isDraggingImg = false;
      let imgDragStart = null;

      container.addEventListener('pointerdown', (e) => {
        if (imgObj.state === 'confirmed') return;

        e.stopPropagation();

        if (imgObj.state === 'selected') {
          this.onBeforePageModified(view.index);
          isDraggingImg = true;
          imgDragStart = { x: e.clientX, y: e.clientY, initX: imgObj.x, initY: imgObj.y };
          container.setPointerCapture(e.pointerId);
        }
      });

      container.addEventListener('pointermove', (e) => {
        if (isDraggingImg && imgDragStart) {
          const dx = (e.clientX - imgDragStart.x) / this.zoom;
          const dy = (e.clientY - imgDragStart.y) / this.zoom;
          imgObj.x = imgDragStart.initX + dx;
          imgObj.y = imgDragStart.initY + dy;
          container.style.left = `${imgObj.x}px`;
          container.style.top = `${imgObj.y}px`;
        }
      });

      container.addEventListener('pointerup', (e) => {
        if (isDraggingImg) {
          isDraggingImg = false;
          imgDragStart = null;
          this.onPageModified(view.index);
        }
      });

      view.imageOverlays.appendChild(container);
    });
  }
};
