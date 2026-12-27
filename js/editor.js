/**
 * Editor Controller — Unlimited Multi-Step Undo/Redo Engine (Strokes, Shapes, Images & Text)
 */

window.EditorController = class EditorController {
  constructor(app) {
    this.app = app;
    this.currentNotebook = null;
    this.pages = [];
    this.currentPageIndex = 0;
    this._dirtyPages = new Set();
    this._dbSaveTimer = null;

    this.undoStack = [];
    this.redoStack = [];

    this.titleInput = document.getElementById('doc-title-input');
    this.pageCounterText = document.getElementById('page-counter-text');
    this.zoomLevelText = document.getElementById('zoom-level-text');
    this.saveStatus = document.getElementById('save-status');
    this.toolPopover = document.getElementById('tool-popover');
    this.thumbnailSidebar = document.getElementById('thumbnail-sidebar');
    this.thumbnailList = document.getElementById('thumbnail-list');

    this.toolPopoverTimer = null;

    if (this.toolPopover) {
      ['pointermove', 'pointerdown', 'click', 'mouseover', 'touchstart'].forEach(evt => {
        this.toolPopover.addEventListener(evt, () => this.resetToolPopoverAutoFade());
      });
    }

    window.editorApp = this;
    this.lastLensBlob = null;
    this.bindInstantTap = window.bindInstantTap || function(el, cb) {
      if (el) el.addEventListener('click', cb);
    };

    this.canvasEngine = new window.CanvasEngine('canvas-pages-list', {
      onBeforePageModified: (pageIndex) => this.saveUndoState(pageIndex),
      onPageModified: (pageIndex) => this.handlePageModified(pageIndex),
      onBeforeMultiPageModified: (pageIndices) => this.saveMultiPageUndoState(pageIndices),
      onMultiPageModified: (pageIndices) => this.handleMultiPageModified(pageIndices),
      onActivePageChanged: (pageIndex) => this.handleActivePageChanged(pageIndex),
      onZoomChanged: (zoom) => {
        this.zoomLevelText.innerText = `${Math.round(zoom * 100)}%`;
      }
    });

    this.initEvents();
  }

  updatePageCounter() {
    if (this.pageCounterText) {
      const current = (this.currentPageIndex !== undefined ? this.currentPageIndex : 0) + 1;
      const total = (this.pages && this.pages.length) ? this.pages.length : 1;
      this.pageCounterText.innerText = `หน้า ${current} / ${total}`;
    }
  }



  async openNotebook(notebookId) {
    this.currentNotebook = await window.Storage.getNotebook(notebookId);
    if (!this.currentNotebook) return;

    this.titleInput.value = this.currentNotebook.title;
    this.pages = await window.Storage.getPagesForNotebook(notebookId);

    // Disable automatic File System Access handle & permission popups on open
    this.activeFileHandle = null;

    if (this.pages.length === 0) {
      const page = {
        id: `page-${notebookId}-1`,
        notebookId,
        index: 0,
        width: 794,
        height: 1123,
        template: this.currentNotebook.template || 'grid',
        strokes: [],
        textBoxes: [],
        images: []
      };
      await window.Storage.savePage(page);
      this.pages = [page];
    }

    let savedPageIndex = 0;
    try {
      const lsVal = localStorage.getItem(`farmnotes_last_page_${notebookId}`);
      if (lsVal !== null) {
        savedPageIndex = parseInt(lsVal, 10);
      } else if (this.currentNotebook.lastPageIndex !== undefined) {
        savedPageIndex = this.currentNotebook.lastPageIndex;
      }
    } catch (e) {}

    const targetPageIndex = (!isNaN(savedPageIndex) && savedPageIndex >= 0 && savedPageIndex < this.pages.length) ? savedPageIndex : 0;
    this.currentPageIndex = targetPageIndex;
    this.pageCounterText.innerText = `หน้า ${targetPageIndex + 1} / ${this.pages.length}`;
    this.undoStack = [];
    this.redoStack = [];
    this.updateUndoRedoButtons();

    await this.canvasEngine.loadPages(this.pages, window.Storage, targetPageIndex);
    this.renderThumbnails();
    this.highlightActiveThumbnail(targetPageIndex);

    // Restore and visually highlight the remembered tool
    const activeTool = (window.ToolState && window.ToolState.currentTool && window.ToolState.currentTool !== 'image') ? window.ToolState.currentTool : 'pen';
    if (typeof window.selectTool === 'function') {
      window.selectTool(activeTool);
    }
  }

  handleActivePageChanged(pageIndex) {
    this.currentPageIndex = pageIndex;
    this.pageCounterText.innerText = `หน้า ${pageIndex + 1} / ${this.pages.length}`;
    this.highlightActiveThumbnail(pageIndex);
    if (this.currentNotebook && this.currentNotebook.id) {
      try {
        localStorage.setItem(`farmnotes_last_page_${this.currentNotebook.id}`, pageIndex);
        this.currentNotebook.lastPageIndex = pageIndex;
      } catch (e) {}
    }
  }

  // Reuse identical serialized items (strokes, images, textBoxes) across history entries.
  // Items can be mutated in place, so compare their current contents before sharing.
  snapshotList(items = []) {
    this.undoItemHistory ||= new WeakMap();
    return (items || []).map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return JSON.stringify(item);
      const keys = Object.keys(item);
      const points = item.points;
      if (Array.isArray(points) && points.length && keys.every(key => key === 'points' || typeof item[key] !== 'object')) {
        const previous = this.undoItemHistory.get(item);
        if (!points[0]) return JSON.stringify(item);
        const fields = Object.keys(points[0]);
        const count = fields.length;
        const coords = previous?.coords;
        let same = coords?.length === points.length * count &&
          keys.length === previous.keys.length && keys.every((key, i) =>
            key === previous.keys[i] && (key === 'points' || Object.is(item[key], previous.values[i])));
        const values = coords?.length === points.length * count ? coords : new Float64Array(points.length * count);
        for (let i = 0; i < points.length; i++) {
          const point = points[i];
          const names = Object.keys(point || {});
          if (names.length !== count || names.some((name, j) => name !== fields[j] || typeof point[name] !== 'number')) {
            this.undoItemHistory.delete(item);
            return JSON.stringify(item);
          }
          for (let j = 0; j < count; j++) {
            const index = i * count + j;
            const value = point[fields[j]];
            if (!Object.is(values[index], value)) same = false;
            values[index] = value;
          }
        }
        if (same && fields.every((field, i) => field === previous.fields[i]) && count === previous.fields.length) return previous.json;
        const json = JSON.stringify(item);
        this.undoItemHistory.set(item, { keys, fields, coords: values, values: keys.map(key => key === 'points' ? null : item[key]), json });
        return json;
      }
      if (keys.some(key => item[key] !== null && typeof item[key] === 'object')) {
        this.undoItemHistory.delete(item);
        return JSON.stringify(item);
      }
      const previous = this.undoItemHistory.get(item);
      if (previous && !previous.coords && keys.length === previous.keys.length &&
          keys.every((key, index) => key === previous.keys[index] && Object.is(item[key], previous.values[index]))) {
        return previous.json;
      }
      const json = JSON.stringify(item);
      this.undoItemHistory.set(item, { keys, values: keys.map(key => item[key]), json });
      return json;
    });
  }

  snapshotStrokes(strokes = []) {
    return this.snapshotList(strokes);
  }

  saveUndoState(pageIndex) {
    if (Array.isArray(pageIndex)) {
      return this.saveMultiPageUndoState(pageIndex);
    }
    const idx = pageIndex !== undefined ? pageIndex : this.currentPageIndex;
    const page = this.pages[idx];
    if (!page) return;

    const snapshot = {
      pageIndex: idx,
      strokes: this.snapshotList(page.strokes),
      images: this.snapshotList(page.images),
      textBoxes: this.snapshotList(page.textBoxes)
    };

    this.undoStack.push(snapshot);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.updateUndoRedoButtons();
  }

  saveMultiPageUndoState(pageIndices) {
    if (!Array.isArray(pageIndices) || pageIndices.length === 0) return;
    const multiPages = pageIndices.map(idx => {
      const p = this.pages[idx];
      return {
        pageIndex: idx,
        strokes: this.snapshotList(p?.strokes),
        images: this.snapshotList(p?.images),
        textBoxes: this.snapshotList(p?.textBoxes)
      };
    });
    this.undoStack.push({ multiPages });
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
    this.updateUndoRedoButtons();
  }

  handlePageModified(pageIndex) {
    const idx = pageIndex !== undefined ? pageIndex : this.currentPageIndex;
    if (this.pages && this.pages[idx]) {
      this._dirtyPages.add(idx);
    }

    // Silent, fast background save to local IndexedDB (keeps work saved on F5 refresh, 0% lag, 0 popups)
    if (this._dbSaveTimer) {
      clearTimeout(this._dbSaveTimer);
    }
    this._dbSaveTimer = setTimeout(async () => {
      await this.flushPendingSaves();
    }, 150);
  }

  handleMultiPageModified(pageIndices) {
    if (!Array.isArray(pageIndices)) return;
    pageIndices.forEach(idx => {
      if (this.pages && this.pages[idx]) {
        this._dirtyPages.add(idx);
      }
    });
    if (this._dbSaveTimer) {
      clearTimeout(this._dbSaveTimer);
    }
    this._dbSaveTimer = setTimeout(async () => {
      await this.flushPendingSaves();
    }, 150);
  }

  async flushPendingSaves() {
    if (this._dbSaveTimer) {
      clearTimeout(this._dbSaveTimer);
      this._dbSaveTimer = null;
    }

    if (!this.pages || this.pages.length === 0) return;

    // Ensure active page is included if present
    if (this.currentPageIndex !== undefined && this.pages[this.currentPageIndex]) {
      this._dirtyPages.add(this.currentPageIndex);
    }

    const indices = Array.from(this._dirtyPages);
    this._dirtyPages.clear();

    for (const idx of indices) {
      const page = this.pages[idx];
      if (page) {
        try {
          await window.Storage.savePage(page);
        } catch (e) {
          console.warn('Failed to save page to IndexedDB:', idx, e);
        }
      }
    }

    if (this.currentNotebook) {
      try {
        this.currentNotebook.pageCount = this.pages.length;
        this.currentNotebook.lastPageIndex = this.currentPageIndex;
        await window.Storage.saveNotebook(this.currentNotebook);
      } catch (e) {
        console.warn('Failed to update notebook metadata:', e);
      }
    }
  }

  async autoSave() {
    await this.flushPendingSaves();
  }

  updateUndoRedoButtons() {
    document.getElementById('btn-undo').disabled = this.undoStack.length === 0;
    document.getElementById('btn-redo').disabled = this.redoStack.length === 0;
  }

  undo() {
    if (this.undoStack.length === 0) return;

    // Pop last state from Undo stack
    const previousState = this.undoStack.pop();

    if (previousState.multiPages) {
      // Snapshot current state for all these pages for Redo
      const redoSnapshot = {
        multiPages: previousState.multiPages.map(item => {
          const p = this.pages[item.pageIndex];
          return {
            pageIndex: item.pageIndex,
            strokes: this.snapshotList(p?.strokes),
            images: this.snapshotList(p?.images),
            textBoxes: this.snapshotList(p?.textBoxes)
          };
        })
      };
      this.redoStack.push(redoSnapshot);

      const modifiedIndices = [];
      previousState.multiPages.forEach(item => {
        const targetPage = this.pages[item.pageIndex];
        if (targetPage) {
          targetPage.strokes = item.strokes.map(value => JSON.parse(value));
          targetPage.images = item.images.map(value => JSON.parse(value));
          targetPage.textBoxes = item.textBoxes.map(value => JSON.parse(value));
          const view = this.canvasEngine.pageViews[item.pageIndex];
          if (view) {
            this.canvasEngine.renderPageStrokes(view);
            this.canvasEngine.renderPageImages(view);
            this.canvasEngine.renderPageTextOverlays(view);
          }
          modifiedIndices.push(item.pageIndex);
        }
      });
      this.canvasEngine.clearSelection();
      this.updateUndoRedoButtons();
      this.handleMultiPageModified(modifiedIndices);
      return;
    }

    const pageIndex = previousState.pageIndex;
    const page = this.pages[pageIndex];
    if (!page) return;

    // Snapshot current state for Redo
    const currentState = {
      pageIndex,
      strokes: this.snapshotList(page.strokes),
      images: this.snapshotList(page.images),
      textBoxes: this.snapshotList(page.textBoxes)
    };
    this.redoStack.push(currentState);

    const targetPage = this.pages[previousState.pageIndex];
    if (!targetPage) return;

    targetPage.strokes = previousState.strokes.map(value => JSON.parse(value));
    targetPage.images = previousState.images.map(value => JSON.parse(value));
    targetPage.textBoxes = previousState.textBoxes.map(value => JSON.parse(value));

    const view = this.canvasEngine.pageViews[previousState.pageIndex];
    if (view) {
      this.canvasEngine.renderPageStrokes(view);
      this.canvasEngine.renderPageImages(view);
      this.canvasEngine.renderPageTextOverlays(view);
      this.canvasEngine.clearSelection();
    }

    this.updateUndoRedoButtons();
    this.handlePageModified(previousState.pageIndex);
  }

  redo() {
    if (this.redoStack.length === 0) return;

    // Pop next state from Redo stack
    const nextState = this.redoStack.pop();

    if (nextState.multiPages) {
      // Snapshot current state for Undo
      const undoSnapshot = {
        multiPages: nextState.multiPages.map(item => {
          const p = this.pages[item.pageIndex];
          return {
            pageIndex: item.pageIndex,
            strokes: this.snapshotList(p?.strokes),
            images: this.snapshotList(p?.images),
            textBoxes: this.snapshotList(p?.textBoxes)
          };
        })
      };
      this.undoStack.push(undoSnapshot);

      const modifiedIndices = [];
      nextState.multiPages.forEach(item => {
        const targetPage = this.pages[item.pageIndex];
        if (targetPage) {
          targetPage.strokes = item.strokes.map(value => JSON.parse(value));
          targetPage.images = item.images.map(value => JSON.parse(value));
          targetPage.textBoxes = item.textBoxes.map(value => JSON.parse(value));
          const view = this.canvasEngine.pageViews[item.pageIndex];
          if (view) {
            this.canvasEngine.renderPageStrokes(view);
            this.canvasEngine.renderPageImages(view);
            this.canvasEngine.renderPageTextOverlays(view);
          }
          modifiedIndices.push(item.pageIndex);
        }
      });
      this.canvasEngine.clearSelection();
      this.updateUndoRedoButtons();
      this.handleMultiPageModified(modifiedIndices);
      return;
    }

    const pageIndex = nextState.pageIndex;
    const page = this.pages[pageIndex];
    if (!page) return;

    // Snapshot current state for Undo
    const currentState = {
      pageIndex,
      strokes: this.snapshotList(page.strokes),
      images: this.snapshotList(page.images),
      textBoxes: this.snapshotList(page.textBoxes)
    };
    this.undoStack.push(currentState);

    const targetPage = this.pages[nextState.pageIndex];
    if (!targetPage) return;

    targetPage.strokes = nextState.strokes.map(value => JSON.parse(value));
    targetPage.images = nextState.images.map(value => JSON.parse(value));
    targetPage.textBoxes = nextState.textBoxes.map(value => JSON.parse(value));

    const view = this.canvasEngine.pageViews[nextState.pageIndex];
    if (view) {
      this.canvasEngine.renderPageStrokes(view);
      this.canvasEngine.renderPageImages(view);
      this.canvasEngine.renderPageTextOverlays(view);
      this.canvasEngine.clearSelection();
    }

    this.updateUndoRedoButtons();
    this.handlePageModified(nextState.pageIndex);
  }

  initGoogleLensDrawer() {
    const drawer    = document.getElementById('google-lens-drawer');
    const resizer   = document.getElementById('lens-drawer-resizer');
    const btnClose  = document.getElementById('btn-lens-close');
    const btnExpand = document.getElementById('btn-lens-expand');
    const btnOpen   = document.getElementById('btn-lens-open-tab');

    if (!drawer || !resizer) return;

    let isResizing = false;
    let startX = 0;
    let startWidth = 0;

    resizer.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      isResizing = true;
      startX = e.clientX;
      startWidth = drawer.offsetWidth;
      resizer.classList.add('is-resizing');
      drawer.style.transition = 'none';
      try { resizer.setPointerCapture(e.pointerId); } catch(err){}
    });

    resizer.addEventListener('pointermove', (e) => {
      if (!isResizing) return;
      e.preventDefault();
      const dx = startX - e.clientX;
      const newW = Math.max(320, Math.min(window.innerWidth - 80, startWidth + dx));
      drawer.style.width = `${newW}px`;
    });

    const endResize = (e) => {
      if (!isResizing) return;
      isResizing = false;
      resizer.classList.remove('is-resizing');
      drawer.style.transition = '';
      try { resizer.releasePointerCapture(e.pointerId); } catch(err){}
    };

    resizer.addEventListener('pointerup', endResize);
    resizer.addEventListener('pointercancel', endResize);

    let isExpanded = false;
    if (btnExpand) {
      btnExpand.addEventListener('click', () => {
        isExpanded = !isExpanded;
        if (isExpanded) {
          drawer.style.width = `${Math.min(880, window.innerWidth - 80)}px`;
          btnExpand.innerHTML = '<i class="fa-solid fa-compress"></i>';
        } else {
          drawer.style.width = '480px';
          btnExpand.innerHTML = '<i class="fa-solid fa-expand"></i>';
        }
      });
    }

    if (btnClose) {
      btnClose.addEventListener('click', () => {
        drawer.classList.add('hidden');
      });
    }

    const launchDirectLens = async () => {
      if (!this.lastLensBlob) return;
      const newTab = window.open('', '_blank');
      if (!newTab) return;

      const previewUrl = URL.createObjectURL(this.lastLensBlob);

      newTab.document.open();
      newTab.document.write(`<!DOCTYPE html>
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
  <div class="spinner" id="sp"></div>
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
      newTab.document.close();

      // Copy to clipboard
      try {
        if (navigator.clipboard && window.ClipboardItem) {
          navigator.clipboard.write([new ClipboardItem({ 'image/png': this.lastLensBlob })]).catch(() => {});
        }
      } catch (e) {}

      // OCR background scan
      if (await window.loadFarmNotesLibrary('Tesseract').catch(() => null)) {
        try {
          window.Tesseract.recognize(this.lastLensBlob, 'eng+tha').then(res => {
            if (res && res.data && res.data.text && res.data.text.trim()) {
              const ocrText = res.data.text.trim().replace(/\s+/g, ' ');
              if (ocrText.length > 2) {
                try {
                  const ocrArea = newTab.document.getElementById('ocr-area');
                  const ocrBtn = newTab.document.getElementById('btn-ocr');
                  const ocrTxt = newTab.document.getElementById('ocr-text');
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

      let uploadedUrl = null;

      // Provider 1: sxcu.net (Returns direct raw PNG image URL with CORS)
      try {
        const ctrl = new AbortController();
        const timeout = setTimeout(() => ctrl.abort(), 4000);
        const fd = new FormData();
        fd.append('file', this.lastLensBlob, 'crop.png');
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
        newTab.location.replace(`https://lens.google.com/uploadbyurl?url=${encodeURIComponent(uploadedUrl)}`);
      } else {
        try {
          const spEl = newTab.document.getElementById('sp');
          const msgEl = newTab.document.getElementById('msg');
          const actEl = newTab.document.getElementById('action-area');
          if (spEl) spEl.style.display = 'none';
          if (msgEl) msgEl.innerHTML = '📋 ระบบได้คัดลอกรูปภาพลงคลิปบอร์ดเรียบร้อยแล้ว!';
          if (actEl) actEl.style.display = 'block';
        } catch (e) {}
      }
    };

    if (btnOpen) {
      btnOpen.addEventListener('click', () => {
        if (this.lastLensUrl) {
          window.open(this.lastLensUrl, '_blank');
        } else if (this.lastLensBlob) {
          launchDirectLens();
        }
      });
    }
  }

  async loadGoogleLensInIframe(blob) {
    const drawer     = document.getElementById('google-lens-drawer');
    const overlay    = document.getElementById('lens-status-overlay');
    const statusText = document.getElementById('lens-status-text');
    const iframeMain = document.getElementById('lens-iframe-main');

    if (!drawer || !iframeMain) return;

    drawer.classList.remove('hidden');
    if (overlay) overlay.classList.remove('hidden');
    if (statusText) statusText.innerText = 'กำลังประมวลผลรูปภาพและค้นหาบน Google...';

    // Hide spinner after 1.5s max
    setTimeout(() => {
      if (overlay) overlay.classList.add('hidden');
    }, 1500);

    // 1. Try OCR text extraction for search query
    let recognizedText = '';
    if (await window.loadFarmNotesLibrary('Tesseract').catch(() => null)) {
      try {
        const worker = await window.Tesseract.createWorker('tha+eng');
        const ret = await worker.recognize(blob);
        await worker.terminate();
        if (ret && ret.data && ret.data.text) {
          recognizedText = ret.data.text.trim().replace(/\s+/g, ' ');
        }
      } catch (e) {}
    }

    // Fallback text check from current page text boxes
    if (!recognizedText && this.pages && this.pages[this.currentPageIndex]) {
      const page = this.pages[this.currentPageIndex];
      if (page.textBoxes && page.textBoxes.length) {
        recognizedText = page.textBoxes.map(t => t.text).join(' ');
      }
    }

    // 2. Upload image blob in background for direct Google Lens link
    const formData = new FormData();
    formData.append('file', blob, 'selection.png');

    fetch('https://tmpfiles.org/api/v1/upload', { method: 'POST', body: formData })
      .then(res => res.json())
      .then(json => {
        if (json && json.data && json.data.url) {
          const imgUrl = json.data.url.replace('tmpfiles.org/', 'tmpfiles.org/dl/');
          this.lastLensUrl = `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(imgUrl)}`;
        }
      }).catch(err => {});

    // 3. Load interactive Google search with igu=1 (Interactive Google UI, 100% iframe allowed!)
    const query = recognizedText || 'UPBEAT 5 Student Book';
    const embedUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}&igu=1`;

    iframeMain.src = embedUrl;

    iframeMain.onload = () => {
      if (overlay) overlay.classList.add('hidden');
    };
  }

  initEvents() {
    // Helper: Immediate response on pointerdown for stylus/touch (eliminates jitter-induced click drops)
    const bindInstantTap = window.bindInstantTap || function(el, callback) {
      if (!el || typeof callback !== 'function') return;
      let lastTrigger = 0;
      const execute = (e) => {
        const now = Date.now();
        if (now - lastTrigger < 280) return;
        lastTrigger = now;
        callback(e);
      };
      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 && e.button !== undefined) return;
        execute(e);
      });
      el.addEventListener('click', (e) => {
        execute(e);
      });
    };
    this.bindInstantTap = bindInstantTap;

    // Suppress browser default right-click / stylus long-press context menu on canvas & editor
    window.addEventListener('contextmenu', (e) => {
      // Allow right-click menu only if user explicitly right-clicks on an editable text input or textarea
      if (e.target.closest('input, textarea, [contenteditable="true"]')) {
        return;
      }
      // If inside editor, canvas, pages, toolbar, calculator widget, etc.
      if (e.target.closest('.editor-container, .canvas-viewport, .page-container, canvas, .calculator-widget, .editor-toolbar, .editor-header, #pages-container')) {
        e.preventDefault();
        e.stopPropagation();
        return false;
      }
    }, { capture: true });

    this.initGoogleLensDrawer();
    this.initCalculator();
    this.initInputModeToggle();

    window.addEventListener('beforeunload', () => {
      const page = this.pages && this.pages[this.currentPageIndex];
      if (page) {
        window.Storage.savePage(page);
      }
      if (this.currentNotebook) {
        this.currentNotebook.lastPageIndex = this.currentPageIndex;
        window.Storage.saveNotebook(this.currentNotebook);
      }
    });

    document.getElementById('btn-back-library').addEventListener('click', async () => {
      if (this.currentNotebook) {
        this.currentNotebook.lastPageIndex = this.currentPageIndex;
        try {
          localStorage.setItem(`farmnotes_last_page_${this.currentNotebook.id}`, this.currentPageIndex);
        } catch (e) {}

        // Guarantee all pending and current page changes are written to IndexedDB
        await this.flushPendingSaves();

        if (this.canvasEngine && this.canvasEngine.pageViews && this.canvasEngine.pageViews[0]) {
          try {
            const v0 = this.canvasEngine.pageViews[0];
            if (v0.canvasReady && v0.bgCanvas) {
              const thumbCanvas = document.createElement('canvas');
              const scale = Math.min(1, 480 / Math.max(v0.width, v0.height));
              thumbCanvas.width = Math.round(v0.width * scale);
              thumbCanvas.height = Math.round(v0.height * scale);
              const tCtx = thumbCanvas.getContext('2d');
              tCtx.fillStyle = '#FFFFFF';
              tCtx.fillRect(0, 0, thumbCanvas.width, thumbCanvas.height);
              tCtx.drawImage(v0.bgCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
              if (v0.strokeCanvas) {
                tCtx.drawImage(v0.strokeCanvas, 0, 0, thumbCanvas.width, thumbCanvas.height);
              }
              this.currentNotebook.coverImage = thumbCanvas.toDataURL('image/jpeg', 0.88);
            }
          } catch (err) {}
        }
        try {
          await window.Storage.saveNotebook(this.currentNotebook);
        } catch (err) {}
      }
      this.app.showLibrary();
    });

    this.titleInput.addEventListener('change', async () => {
      if (this.currentNotebook) {
        this.currentNotebook.title = this.titleInput.value.trim() || 'ไม่มีชื่อ';
        await window.Storage.saveNotebook(this.currentNotebook);
      }
    });

    bindInstantTap(document.getElementById('btn-undo'), () => this.undo());
    bindInstantTap(document.getElementById('btn-redo'), () => this.redo());

    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.key === 'z') { e.preventDefault(); this.undo(); }
      if (e.ctrlKey && e.key === 'y') { e.preventDefault(); this.redo(); }
      if ((e.key === 'i' || e.key === 'I') && !e.ctrlKey && !e.altKey && !e.metaKey) {
        if (!document.activeElement || (document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA' && !document.activeElement.isContentEditable)) {
          e.preventDefault();
          this.activateEyedropper();
        }
      }
    });

    bindInstantTap(document.getElementById('btn-prev-page'), async () => {
      if (this.currentPageIndex > 0) {
        await this.flushPendingSaves();
        this.canvasEngine.scrollToPage(this.currentPageIndex - 1);
      }
    });

    bindInstantTap(document.getElementById('btn-next-page'), async () => {
      if (this.currentPageIndex < this.pages.length - 1) {
        await this.flushPendingSaves();
        this.canvasEngine.scrollToPage(this.currentPageIndex + 1);
      }
    });

    const addPageHandler = async () => {
      this.saveUndoState(this.currentPageIndex);

      const curPage = (this.pages && this.pages.length > 0) ? this.pages[this.currentPageIndex] : null;
      const isLandscape = curPage
        ? (curPage.width > curPage.height)
        : ((this.currentNotebook && this.currentNotebook.orientation === 'landscape') || false);
      const width  = curPage ? curPage.width  : (isLandscape ? 1123 : 794);
      const height = curPage ? curPage.height : (isLandscape ? 794  : 1123);
      let template = 'blank';
      if (this.currentNotebook && this.currentNotebook.template && this.currentNotebook.template !== 'pdf' && this.currentNotebook.template !== 'html') {
        template = this.currentNotebook.template;
      } else if (curPage && curPage.template && curPage.template !== 'pdf' && curPage.template !== 'html') {
        template = curPage.template;
      }

      // Insert immediately after current page!
      const insertIndex = (this.pages && this.pages.length > 0) ? (this.currentPageIndex + 1) : 0;

      const newPage = {
        id: `page-${this.currentNotebook.id}-${Date.now()}`,
        notebookId: this.currentNotebook.id,
        index: insertIndex,
        width,
        height,
        template,
        pdfAssetId: null,
        pdfPageNum: null,
        strokes: [],
        textBoxes: [],
        images: []
      };

      this.pages.splice(insertIndex, 0, newPage);
      this.pages.forEach((p, idx) => p.index = idx);

      // Persist shifted pages in 1 single lightning-fast batch transaction
      if (window.Storage && window.Storage.savePagesBatch) {
        await window.Storage.savePagesBatch(this.pages.slice(insertIndex));
      } else {
        await window.Storage.savePage(newPage);
      }

      if (this.currentNotebook) {
        this.currentNotebook.pageCount = this.pages.length;
        await window.Storage.saveNotebook(this.currentNotebook);
      }

      // In-place DOM insertion: avoids destroying & recreating 200 page views!
      if (this.canvasEngine && this.canvasEngine.insertPageAt) {
        await this.canvasEngine.insertPageAt(newPage, insertIndex);
      } else {
        await this.canvasEngine.loadPages(this.pages, window.Storage, insertIndex);
      }

      this.renderThumbnails();
      this.updatePageCounter();
      // Only render heavy overview grid if modal is actually open
      const overviewModal = document.getElementById('modal-page-overview');
      if (overviewModal && !overviewModal.classList.contains('hidden')) {
        this.renderPageOverviewGrid();
      }
      this.handleActivePageChanged(insertIndex);

      if (window.CustomDialog && window.CustomDialog.toast) {
        window.CustomDialog.toast(`แทรกหน้า ${insertIndex + 1} จากทั้งหมด ${this.pages.length} หน้าสำเร็จ`, 1800);
      }

      // No auto-save — user saves manually
      if (this.saveStatus) {
        this.saveStatus.innerHTML = '<i class="fa-solid fa-circle-dot" style="color:#FF9500"></i> ยังไม่ได้บันทึก';
      }
    };

    const addPageMenu = document.getElementById('menu-add-page-top');
    const btnAddPageTop = document.getElementById('btn-add-page-top');
    const optAddBlank = document.getElementById('opt-add-blank-page');
    const optAddImage = document.getElementById('opt-add-image-page');
    const optAddDriveImage = document.getElementById('opt-add-drive-image-page');
    const addPageImageInput = document.getElementById('add-page-image-input');

    const closeAddPageMenu = () => {
      if (addPageMenu) addPageMenu.classList.add('hidden');
    };

    const addPagesFromImageFiles = async (rawFiles) => {
      const files = Array.from(rawFiles || []).filter(f => (f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || ''));
      if (!files.length || !this.currentNotebook) return;

      this.saveUndoState(this.currentPageIndex);
      let insertIndex = (this.pages && this.pages.length > 0) ? (this.currentPageIndex + 1) : 0;
      const firstInsertedIdx = insertIndex;
      const insertedPages = [];

      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const dataUrl = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.readAsDataURL(file);
        });
        const dims = await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            const nw = img.naturalWidth || 794;
            const nh = img.naturalHeight || 1123;
            const w = nw > nh ? 1123 : 794;
            const h = Math.max(200, Math.round(w * (nh / nw)));
            resolve({ w, h });
          };
          img.onerror = () => resolve({ w: 794, h: 1123 });
          img.src = dataUrl;
        });

        const bgAssetId = `asset-${this.currentNotebook.id}-imgbg-${Date.now()}-${i}`;
        if (window.Storage && window.Storage.saveAsset) {
          await window.Storage.saveAsset(bgAssetId, file);
        }

        const newPage = {
          id: `page-${this.currentNotebook.id}-${Date.now()}-${i}`,
          notebookId: this.currentNotebook.id,
          index: insertIndex,
          width: dims.w,
          height: dims.h,
          template: 'blank',
          pdfAssetId: bgAssetId,
          pdfPageNum: null,
          strokes: [],
          textBoxes: [],
          images: []
        };
        this.pages.splice(insertIndex, 0, newPage);
        insertedPages.push({ page: newPage, index: insertIndex });
        insertIndex++;
      }

      this.pages.forEach((p, idx) => p.index = idx);

      if (window.Storage && window.Storage.savePagesBatch) {
        await window.Storage.savePagesBatch(this.pages.slice(firstInsertedIdx));
      } else {
        for (const item of insertedPages) {
          await window.Storage.savePage(item.page);
        }
      }

      this.currentNotebook.pageCount = this.pages.length;
      await window.Storage.saveNotebook(this.currentNotebook);

      for (const item of insertedPages) {
        if (this.canvasEngine && this.canvasEngine.insertPageAt) {
          await this.canvasEngine.insertPageAt(item.page, item.index);
        }
      }
      if (!this.canvasEngine || !this.canvasEngine.insertPageAt) {
        await this.canvasEngine.loadPages(this.pages, window.Storage, firstInsertedIdx);
      }

      this.renderThumbnails();
      this.updatePageCounter();
      const overviewModal = document.getElementById('modal-page-overview');
      if (overviewModal && !overviewModal.classList.contains('hidden')) {
        this.renderPageOverviewGrid();
      }
      this.handleActivePageChanged(firstInsertedIdx);

      if (window.CustomDialog && window.CustomDialog.toast) {
        window.CustomDialog.toast(`เพิ่ม ${insertedPages.length} หน้าจากรูปภาพสำเร็จ`, 2000);
      }
      if (this.saveStatus) {
        this.saveStatus.innerHTML = '<i class="fa-solid fa-circle-dot" style="color:#FF9500"></i> ยังไม่ได้บันทึก';
      }
    };

    bindInstantTap(btnAddPageTop, (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      if (addPageMenu) {
        addPageMenu.classList.toggle('hidden');
      } else {
        addPageHandler();
      }
    });

    if (optAddBlank) {
      optAddBlank.addEventListener('click', () => {
        closeAddPageMenu();
        addPageHandler();
      });
    }
    if (optAddImage) {
      optAddImage.addEventListener('click', () => {
        closeAddPageMenu();
        if (addPageImageInput) addPageImageInput.click();
      });
    }
    if (optAddDriveImage) {
      optAddDriveImage.addEventListener('click', () => {
        closeAddPageMenu();
        if (window.ClassroomExplorer && typeof window.ClassroomExplorer.openForImagePick === 'function') {
          window.ClassroomExplorer.openForImagePick(async (file) => {
            await addPagesFromImageFiles([file]);
          });
        }
      });
    }
    document.addEventListener('click', (e) => {
      if (addPageMenu && !addPageMenu.classList.contains('hidden') && !e.target.closest('#wrap-add-page-menu')) {
        addPageMenu.classList.add('hidden');
      }
    });

    bindInstantTap(document.getElementById('btn-add-page-thumb'), addPageHandler);

    if (addPageImageInput) {
      addPageImageInput.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []);
        addPageImageInput.value = '';
        await addPagesFromImageFiles(files);
      });
    }

    document.getElementById('btn-zoom-in').addEventListener('click', () => {
      this.canvasEngine.setZoom(this.canvasEngine.zoom + 0.15);
    });

    document.getElementById('btn-zoom-out').addEventListener('click', () => {
      this.canvasEngine.setZoom(this.canvasEngine.zoom - 0.15);
    });

    document.getElementById('btn-zoom-reset').addEventListener('click', () => {
      const fitZoom = this.canvasEngine.getSmartFitZoom();
      this.canvasEngine.setZoom(fitZoom);
    });

    // ── Fullscreen Toggle (also works on tablet mode Chromebook without F4 key) ──
    const btnFullscreen = document.getElementById('btn-fullscreen');
    const fullscreenIcon = document.getElementById('fullscreen-icon');

    this.wasFullscreen = false;

    const updateFullscreenIcon = () => {
      const isFs = !!document.fullscreenElement;
      fullscreenIcon.className = isFs ? 'fa-solid fa-compress' : 'fa-solid fa-maximize';
      btnFullscreen.title = isFs ? 'ออกจากเต็มหน้าจอ (F11)' : 'เต็มหน้าจอ (F11)';
      if (isFs) {
        this.wasFullscreen = true;
      }
    };

    btnFullscreen.addEventListener('click', () => {
      if (!document.fullscreenElement) {
        this.wasFullscreen = true;
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        this.wasFullscreen = false;
        document.exitFullscreen().catch(() => {});
      }
    });

    document.addEventListener('fullscreenchange', updateFullscreenIcon);

    // Auto-restore Fullscreen when user switches back to GoodNotes tab
    const restoreFullscreenOnTabReturn = () => {
      if (this.wasFullscreen && !document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {
          // If browser blocks non-user-gesture fullscreen on tab switch,
          // restore fullscreen on the next tap/click inside the app automatically!
          const restoreOnClick = () => {
            if (this.wasFullscreen && !document.fullscreenElement) {
              document.documentElement.requestFullscreen().catch(() => {});
            }
            window.removeEventListener('click', restoreOnClick, true);
            window.removeEventListener('pointerdown', restoreOnClick, true);
          };
          window.addEventListener('click', restoreOnClick, true);
          window.addEventListener('pointerdown', restoreOnClick, true);
        });
      }
    };

    window.addEventListener('focus', restoreFullscreenOnTabReturn);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        restoreFullscreenOnTabReturn();
      }
    });

    // F11 key support as well
    window.addEventListener('keydown', (e) => {
      if (e.key === 'F11') {
        e.preventDefault();
        btnFullscreen.click();
      }
    });

    // ── Export Dropdown Menu (Clean & Compact) ──────────────────────────────
    const btnExportDropdown  = document.getElementById('btn-export-dropdown');
    const menuExportDropdown = document.getElementById('menu-export-dropdown');
    const exportChevron      = document.getElementById('export-chevron');

    if (btnExportDropdown && menuExportDropdown) {
      btnExportDropdown.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const isHidden = menuExportDropdown.classList.contains('hidden');
        menuExportDropdown.classList.toggle('hidden', !isHidden);
        if (exportChevron) exportChevron.classList.toggle('open', isHidden);
      });

      document.addEventListener('click', (e) => {
        if (!menuExportDropdown.classList.contains('hidden') && !e.target.closest('#wrap-export-menu')) {
          menuExportDropdown.classList.add('hidden');
          if (exportChevron) exportChevron.classList.remove('open');
        }
      });
    }

    const closeExportMenu = () => {
      if (menuExportDropdown) menuExportDropdown.classList.add('hidden');
      if (exportChevron) exportChevron.classList.remove('open');
    };

    document.getElementById('btn-export').addEventListener('click', async () => {
      closeExportMenu();
      try {
        await window.PDFEngine.exportNotebookToPDF(this.currentNotebook, this.pages, this.canvasEngine);
      } catch (err) {
        console.error('Export error:', err);
      }
    });

    document.getElementById('btn-export-native-drive').addEventListener('click', () => {
      closeExportMenu();
      if (this.currentNotebook) window.ClassroomExplorer.exportToDrive(this.currentNotebook.id, this);
    });
    const btnExportNative = document.getElementById('btn-export-native');
    if (btnExportNative) {
      btnExportNative.addEventListener('click', async () => {
        closeExportMenu();
        if (!this.currentNotebook) return;
        try {
          await this.flushPendingSaves();
          if (window.CustomDialog && window.CustomDialog.toast) {
            window.CustomDialog.toast(`กำลังส่งออกสมุดแบบเวกเตอร์ (.farmnotes)...`);
          }
          await window.Storage.exportSingleNotebook(this.currentNotebook.id);
          if (window.CustomDialog && window.CustomDialog.toast) {
            window.CustomDialog.toast(`ส่งออกไฟล์สมุดสำเร็จ! (สามารถนำเข้าและลบ/แก้ไขได้ 100%)`, 3000);
          }
        } catch (err) {
          console.error('Export native error:', err);
          if (window.CustomDialog && window.CustomDialog.alert) {
            window.CustomDialog.alert('เกิดข้อผิดพลาด', 'ไม่สามารถส่งออกสมุดได้: ' + err.message);
          } else {
            alert('ไม่สามารถส่งออกสมุดได้: ' + err.message);
          }
        }
      });
    }

    document.getElementById('btn-save-pdf').addEventListener('click', async () => {
      const btn        = document.getElementById('btn-save-pdf');
      const saveStatus = document.getElementById('save-status');

      btn.classList.add('saving');
      btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังบันทึก...';

      try {
        const result = await window.PDFEngine.savePDFToFile(
          this.currentNotebook, this.pages, this.canvasEngine,
          (statusText) => {
            btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${statusText}`;
          }
        );

        if (result && result.cancelled) {
          btn.classList.remove('saving');
          btn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> บันทึก';
          return;
        }

        btn.classList.remove('saving');
        btn.innerHTML = '<i class="fa-solid fa-check"></i> บันทึกแล้ว!';
        if (saveStatus) saveStatus.innerHTML = '<i class="fa-solid fa-check"></i> บันทึกลงไฟล์แล้ว';

        setTimeout(() => {
          btn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> บันทึก';
          if (saveStatus) saveStatus.innerHTML = '<i class="fa-solid fa-check"></i> บันทึกแล้ว';
        }, 3000);

      } catch (err) {
        btn.classList.remove('saving');
        btn.innerHTML = '<i class="fa-solid fa-floppy-disk"></i> บันทึก';
        alert('เกิดข้อผิดพลาดในการสร้างไฟล์ PDF: ' + err.message);
        console.error('Save PDF error:', err);
      }
    });

    document.querySelectorAll('#main-toolbar .tool-btn[data-tool]').forEach(btn => {
      bindInstantTap(btn, () => {
        const tool = btn.dataset.tool;
        if (!tool) return;

        if (tool === 'image') {
          document.getElementById('image-file-input').click();
          return;
        }

        if (this.canvasEngine) {
          this.canvasEngine.clearSelection();
          if (this.canvasEngine.isEyedropperActive) {
            this.canvasEngine.stopEyedropper(false);
          }
        }

        document.querySelectorAll('#main-toolbar .tool-btn[data-tool]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        window.ToolState.currentTool = tool;
        try { localStorage.setItem('farmnotes_last_tool', tool); } catch (e) {}

        this.updateToolbarSizeDots();
        this.updateToolColorIndicators();
        if (tool !== 'highlighter') {
          this.showToolPopover(tool, btn);
        } else {
          this.toolPopover.classList.add('hidden');
        }
      });
    });

    window.selectTool = (tool) => {
      if (!tool || tool === 'image') return;
      if (this.canvasEngine && this.canvasEngine.isEyedropperActive) {
        this.canvasEngine.stopEyedropper(false);
      }
      window.ToolState.currentTool = tool;
      try { localStorage.setItem('farmnotes_last_tool', tool); } catch (e) {}
      document.querySelectorAll('#main-toolbar .tool-btn[data-tool]').forEach(b => b.classList.remove('active'));
      const btn = document.querySelector(`#main-toolbar .tool-btn[data-tool="${tool}"]`);
      if (btn) btn.classList.add('active');
      this.updateToolbarSizeDots();
      this.updateToolColorIndicators();
    };

    document.querySelectorAll('#quick-colors .color-dot').forEach(dot => {
      bindInstantTap(dot, () => {
        const hex = dot.dataset.color;
        const tool = window.ToolState.currentTool;
        if (tool === 'highlighter') {
          window.ToolState.highlighterHex = hex;
          window.ToolState.highlighterColor = window.hexToRgba ? window.hexToRgba(hex, 0.4) : hex;
          try { localStorage.setItem('farmnotes_last_hl_hex', hex); } catch (e) {}
        } else {
          window.ToolState.color = hex;
          try { localStorage.setItem('farmnotes_last_color', hex); } catch (e) {}
        }
        this.updateToolColorIndicators();
      });
    });

    const quickDropperBtn = document.getElementById('btn-quick-eyedropper');
    if (quickDropperBtn) {
      bindInstantTap(quickDropperBtn, () => {
        this.activateEyedropper();
      });
    }

    const nativeColorPicker = document.getElementById('native-color-picker');
    if (nativeColorPicker) {
      nativeColorPicker.addEventListener('input', (e) => {
        const hex = e.target.value;
        const tool = window.ToolState.currentTool;
        if (tool === 'highlighter') {
          window.ToolState.highlighterHex = hex;
          window.ToolState.highlighterColor = window.hexToRgba ? window.hexToRgba(hex, 0.4) : hex;
          try { localStorage.setItem('farmnotes_last_hl_hex', hex); } catch (e) {}
        } else {
          window.ToolState.color = hex;
          try { localStorage.setItem('farmnotes_last_color', hex); } catch (e) {}
        }
        this.updateToolColorIndicators();
      });
    }

    // Color Wheel
    this.initColorWheel();
    this.updateToolColorIndicators();


    document.querySelectorAll('#quick-sizes .size-dot').forEach((dot, dotIdx) => {
      bindInstantTap(dot, () => {
        const tool = window.ToolState.currentTool;
        const slots = this.getToolSizeSlots(tool);
        const wasActive = dot.classList.contains('active');

        document.querySelectorAll('#quick-sizes .size-dot').forEach(d => d.classList.remove('active'));
        dot.classList.add('active');

        if (wasActive) {
          // Tapped active dot -> open precision GoodNotes-style size slider popover!
          this.showSizePopover(dotIdx, dot);
          return;
        }

        // Apply slot size
        const chosenSize = slots[dotIdx];
        this.setToolSize(tool, chosenSize);
        this.updateToolbarSizeDots();
      });
    });

    if (window.ToolState.size === 0.4 || window.ToolState.size < 0.6) {
      this.setToolSize('pen', 1.0);
    }

    this.updateToolbarSizeDots();
    // Activate the saved tool on initial setup
    const initialTool = (window.ToolState.currentTool && window.ToolState.currentTool !== 'image') ? window.ToolState.currentTool : 'pen';
    window.selectTool(initialTool);

    // ── Draggable Toolbar with Magnetic Snap Zones ───────────────────────────
    this.initToolbarDraggable();

    document.getElementById('btn-toggle-thumbnails').addEventListener('click', () => {
      const modal = document.getElementById('modal-page-overview');
      if (modal) modal.classList.remove('hidden');
      this.renderPageOverviewGrid(true);
    });

    document.getElementById('btn-close-overview').addEventListener('click', () => {
      document.getElementById('modal-page-overview').classList.add('hidden');
    });

    document.getElementById('btn-overview-add-page').addEventListener('click', () => {
      addPageHandler();
    });

    document.getElementById('btn-overview-realign-notes')?.addEventListener('click', () => {
      this.openRealignNotesModal();
    });

    this.initRealignNotesModalEvents();

    const modalOverview = document.getElementById('modal-page-overview');
    modalOverview.addEventListener('click', (e) => {
      if (e.target === modalOverview) {
        modalOverview.classList.add('hidden');
      }
    });


    document.getElementById('image-file-input').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (evt) => {
        const dataUrl = evt.target.result;
        if (window.imageCropper) {
          window.imageCropper.open(dataUrl, (croppedUrl) => {
            if (this.canvasEngine) {
              this.saveUndoState(this.currentPageIndex);
              this.canvasEngine.insertImageOverlay(this.canvasEngine.activePageIndex, croppedUrl);
            }
          });
        } else if (this.canvasEngine) {
          this.saveUndoState(this.currentPageIndex);
          this.canvasEngine.insertImageOverlay(this.canvasEngine.activePageIndex, dataUrl);
        }
      };
      reader.readAsDataURL(file);
      e.target.value = '';
    });

    // Camera Capture & Direct Insert Initialization
    this.initCameraCapture();
  }

  // ─── CAMERA CAPTURE & DIRECT INSERT SYSTEM ────────────────────────────────────

  initCameraCapture() {
    const btnCamera = document.getElementById('btn-camera-capture');
    const cameraModal = document.getElementById('camera-modal');
    const btnClose = document.getElementById('btn-close-camera');
    const btnShutter = document.getElementById('btn-camera-shutter');
    const btnSwitch = document.getElementById('btn-camera-switch');
    const btnNative = document.getElementById('btn-camera-native');
    const btnFallbackNative = document.getElementById('btn-camera-fallback-native');
    const btnFallbackFile = document.getElementById('btn-camera-fallback-file');
    const fallbackMsg = document.getElementById('camera-fallback-msg');
    const cameraNativeInput = document.getElementById('camera-native-input');
    const videoEl = document.getElementById('camera-video');
    const snapshotCanvas = document.getElementById('camera-snapshot-canvas');

    if (!btnCamera || !cameraModal) return;

    let mediaStream = null;
    let currentFacingMode = 'environment';
    let modalOpenedAt = 0;
    let backdropPointerDown = false;
    let cameraSessionId = 0;

    const stopStream = () => {
      cameraSessionId++; // Invalidate any ongoing stream attempts
      if (mediaStream) {
        mediaStream.getTracks().forEach(track => {
          try { track.stop(); } catch (e) {}
        });
        mediaStream = null;
      }
      if (videoEl) videoEl.srcObject = null;
    };

    const showFallback = () => {
      stopStream();
      if (videoEl) videoEl.style.display = 'none';
      if (fallbackMsg) fallbackMsg.style.display = 'flex';
      if (btnShutter) btnShutter.style.display = 'none';
      if (btnSwitch) btnSwitch.style.display = 'none';
    };

    const showLiveStream = () => {
      if (videoEl) videoEl.style.display = 'block';
      if (fallbackMsg) fallbackMsg.style.display = 'none';
      if (btnShutter) btnShutter.style.display = 'inline-flex';
      if (btnSwitch) btnSwitch.style.display = 'inline-flex';
    };

    const startCamera = async (facingMode = 'environment') => {
      stopStream();
      const currentSession = cameraSessionId;
      showLiveStream();

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        console.warn('getUserMedia is not supported on this browser/context');
        showFallback();
        return;
      }

      // Progressive Constraints Fallback:
      // 1. Ideal facingMode at 720p (broadly supported across Chromebooks & webcams)
      // 2. Ideal facingMode with no resolution restrictions
      // 3. Any video source available { video: true }
      const attempts = [
        { video: { facingMode: { ideal: facingMode }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false },
        { video: { facingMode: { ideal: facingMode } }, audio: false },
        { video: true, audio: false }
      ];

      let stream = null;
      let lastErr = null;

      for (const constraints of attempts) {
        if (currentSession !== cameraSessionId || cameraModal.classList.contains('hidden')) {
          return;
        }
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
          if (stream) break;
        } catch (err) {
          lastErr = err;
          console.warn('getUserMedia attempt failed with constraints:', constraints, err);
        }
      }

      // If user closed the modal while camera was loading, terminate the stream immediately
      if (currentSession !== cameraSessionId || cameraModal.classList.contains('hidden')) {
        if (stream) {
          stream.getTracks().forEach(track => {
            try { track.stop(); } catch (e) {}
          });
        }
        return;
      }

      if (stream && videoEl) {
        mediaStream = stream;
        videoEl.srcObject = mediaStream;
        try {
          await videoEl.play();
        } catch (playErr) {
          console.warn('video play warning:', playErr);
        }
      } else {
        console.error('All camera stream attempts failed:', lastErr);
        showFallback();
      }
    };

    const handleCapturedImage = (dataUrl) => {
      stopStream();
      cameraModal.classList.add('hidden');

      if (window.imageCropper) {
        window.imageCropper.open(dataUrl, (croppedUrl) => {
          if (this.canvasEngine) {
            this.saveUndoState(this.currentPageIndex);
            this.canvasEngine.insertImageOverlay(this.canvasEngine.activePageIndex, croppedUrl);
            
            if (window.ToolState) window.ToolState.currentTool = 'lasso';
            document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
            const lassoBtn = document.querySelector('.tool-btn[data-tool="lasso"]');
            if (lassoBtn) lassoBtn.classList.add('active');

            if (window.showToast) window.showToast('ครอบตัดและแทรกลงในโน้ตแล้ว');
          }
        });
      } else if (this.canvasEngine) {
        this.saveUndoState(this.currentPageIndex);
        this.canvasEngine.insertImageOverlay(this.canvasEngine.activePageIndex, dataUrl);
        
        if (window.ToolState) window.ToolState.currentTool = 'lasso';
        document.querySelectorAll('.tool-btn').forEach(b => b.classList.remove('active'));
        const lassoBtn = document.querySelector('.tool-btn[data-tool="lasso"]');
        if (lassoBtn) lassoBtn.classList.add('active');

        if (window.showToast) window.showToast('ถ่ายภาพและแทรกลงในโน้ตแล้ว');
      }
    };

    // Camera Native Input listener (Device Camera App or File intent)
    if (cameraNativeInput) {
      cameraNativeInput.addEventListener('change', (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = (evt) => {
          handleCapturedImage(evt.target.result);
        };
        reader.readAsDataURL(file);
        e.target.value = '';
      });
    }

    if (btnNative) {
      this.bindInstantTap(btnNative, () => {
        if (cameraNativeInput) cameraNativeInput.click();
      });
    }

    if (btnFallbackNative) {
      this.bindInstantTap(btnFallbackNative, () => {
        if (cameraNativeInput) cameraNativeInput.click();
      });
    }

    if (btnFallbackFile) {
      this.bindInstantTap(btnFallbackFile, () => {
        stopStream();
        cameraModal.classList.add('hidden');
        const imgInput = document.getElementById('image-file-input');
        if (imgInput) imgInput.click();
      });
    }

    const openCameraModal = (e) => {
      if (e) {
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
      }
      modalOpenedAt = Date.now();
      backdropPointerDown = false;
      cameraModal.classList.remove('hidden');
      startCamera(currentFacingMode);
    };

    this.openCameraCapture = openCameraModal;

    this.bindInstantTap(btnCamera, (e) => {
      openCameraModal(e);
    });

    if (btnClose) {
      this.bindInstantTap(btnClose, (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        stopStream();
        cameraModal.classList.add('hidden');
      });
    }

    // Stop click events inside the card from bubbling to backdrop
    const cameraCard = cameraModal.querySelector('.camera-modal-card');
    if (cameraCard) {
      cameraCard.addEventListener('pointerdown', (e) => e.stopPropagation());
      cameraCard.addEventListener('click', (e) => e.stopPropagation());
    }

    cameraModal.addEventListener('pointerdown', (e) => {
      if (e.target === cameraModal) {
        backdropPointerDown = true;
      } else {
        backdropPointerDown = false;
      }
    });

    cameraModal.addEventListener('click', (e) => {
      // 1. Ignore click if modal was opened within 400ms (filters out tap-through / click-bleed)
      if (Date.now() - modalOpenedAt < 400) {
        e.stopPropagation();
        return;
      }
      // 2. Only close if BOTH pointerdown AND click originated on the backdrop
      if (backdropPointerDown && e.target === cameraModal) {
        stopStream();
        cameraModal.classList.add('hidden');
      }
      backdropPointerDown = false;
    });

    if (btnSwitch) {
      this.bindInstantTap(btnSwitch, (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        currentFacingMode = currentFacingMode === 'environment' ? 'user' : 'environment';
        startCamera(currentFacingMode);
      });
    }

    if (btnShutter) {
      this.bindInstantTap(btnShutter, (e) => {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        if (!videoEl || !videoEl.videoWidth || !videoEl.videoHeight) return;

        snapshotCanvas.width = videoEl.videoWidth;
        snapshotCanvas.height = videoEl.videoHeight;

        const ctx = snapshotCanvas.getContext('2d');
        ctx.drawImage(videoEl, 0, 0, snapshotCanvas.width, snapshotCanvas.height);

        const dataUrl = snapshotCanvas.toDataURL('image/png');
        handleCapturedImage(dataUrl);
      });
    }
  }

  // ─── DRAGGABLE TOOLBAR WITH MAGNETIC SNAP ZONES ────────────────────────────

  initToolbarDraggable() {
    const toolbarEl = document.getElementById('main-toolbar');
    const handleBtn = document.getElementById('btn-toggle-toolbar-pos');
    if (!toolbarEl || !handleBtn) return;

    handleBtn.style.touchAction = 'none';

    // Create magnetic snap zone indicator overlay in body if missing
    let indicator = document.getElementById('toolbar-snap-indicator');
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.id = 'toolbar-snap-indicator';
      indicator.className = 'toolbar-snap-indicator';
      const bodyWorkspace = document.querySelector('.editor-body') || document.body;
      bodyWorkspace.appendChild(indicator);
    }

    let isDragging = false;
    let startX = 0, startY = 0;
    let moveDist = 0;
    let targetZone = 'top';
    let activePointerId = null;

    const getClosestZone = (clientX, clientY) => {
      const W = window.innerWidth;
      const H = window.innerHeight;

      // Top Snap Zone: upper 38% of viewport OR top 200px OR central upper half
      if (clientY < 200 || (clientY < H * 0.38 && clientX > W * 0.15 && clientX < W * 0.85)) {
        return 'top';
      }

      // Split remaining lower space into Left vs Right
      if (clientX < W * 0.5) {
        return 'left';
      }
      return 'right';
    };

    const startDrag = (e) => {
      e.stopPropagation();
      if (e.cancelable) e.preventDefault();

      isDragging = true;
      moveDist = 0;

      const clientX = e.clientX || (e.touches && e.touches[0] ? e.touches[0].clientX : 0);
      const clientY = e.clientY || (e.touches && e.touches[0] ? e.touches[0].clientY : 0);

      startX = clientX;
      startY = clientY;
      activePointerId = e.pointerId !== undefined ? e.pointerId : null;

      if (activePointerId !== null) {
        try { handleBtn.setPointerCapture(activePointerId); } catch(err){}
      }
    };

    const onMove = (e) => {
      if (!isDragging) return;
      if (e.cancelable) e.preventDefault();

      const clientX = e.clientX || (e.touches && e.touches[0] ? e.touches[0].clientX : 0);
      const clientY = e.clientY || (e.touches && e.touches[0] ? e.touches[0].clientY : 0);

      const dx = clientX - startX;
      const dy = clientY - startY;
      moveDist = Math.hypot(dx, dy);

      if (moveDist >= 5) {
        toolbarEl.classList.add('is-dragging');
        toolbarEl.style.transition = 'none';

        // Center the 54x54px circle EXACTLY under the finger/stylus tip! (27px = radius)
        const parentRect = toolbarEl.parentElement.getBoundingClientRect();
        const currentLeft = clientX - parentRect.left - 27;
        const currentTop  = clientY - parentRect.top - 27;

        toolbarEl.style.left = `${currentLeft}px`;
        toolbarEl.style.top  = `${currentTop}px`;
        toolbarEl.style.right = 'auto';
        toolbarEl.style.transform = 'none';

        // Calculate magnetic snap zone
        targetZone = getClosestZone(clientX, clientY);
        indicator.className = `toolbar-snap-indicator visible snap-${targetZone}`;
      }
    };

    const endDrag = (e) => {
      if (!isDragging) return;
      isDragging = false;

      if (activePointerId !== null) {
        try { handleBtn.releasePointerCapture(activePointerId); } catch(err){}
        activePointerId = null;
      }

      indicator.className = 'toolbar-snap-indicator';

      // Clear inline style overrides immediately so CSS position class takes effect cleanly
      toolbarEl.style.left = '';
      toolbarEl.style.top = '';
      toolbarEl.style.right = '';
      toolbarEl.style.transform = '';
      toolbarEl.style.transition = '';

      toolbarEl.classList.remove('is-dragging');

      if (moveDist < 5) {
        // Simple click without dragging -> cycle positions (top -> right -> left -> top)
        if (toolbarEl.classList.contains('pos-top')) {
          toolbarEl.className = 'editor-toolbar pos-right';
        } else if (toolbarEl.classList.contains('pos-right')) {
          toolbarEl.className = 'editor-toolbar pos-left';
        } else {
          toolbarEl.className = 'editor-toolbar pos-top';
        }
      } else {
        // Dragged -> Apply target snap zone immediately without any jitter!
        toolbarEl.className = `editor-toolbar pos-${targetZone}`;
      }

      if (this.toolPopover) {
        this.toolPopover.classList.add('hidden');
      }
    };

    // Listen to start events on handle button
    handleBtn.addEventListener('pointerdown', startDrag);
    handleBtn.addEventListener('touchstart', startDrag, { passive: false });

    // Listen to move & release events globally on window to prevent Chromebook touch locks
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('touchmove', onMove, { passive: false });

    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('touchend', endDrag);
    window.addEventListener('touchcancel', endDrag);

    handleBtn.addEventListener('lostpointercapture', endDrag);
  }

  // ─── COLOR WHEEL PICKER ─────────────────────────────────────────────────────

  initColorWheel() {
    const btn       = document.getElementById('btn-custom-color');
    const popover   = document.getElementById('color-wheel-popover');
    const canvas    = document.getElementById('color-wheel-canvas');
    const preview   = document.getElementById('cw-preview-box');
    const hexInput  = document.getElementById('cw-hex-input');
    const applyBtn  = document.getElementById('cw-apply-btn');
    const brightSl  = document.getElementById('cw-brightness-slider');
    const alphaSl   = document.getElementById('cw-alpha-slider');

    if (!btn || !canvas) return;

    const SIZE    = 200;
    const cx      = SIZE / 2;
    const cy      = SIZE / 2;
    const R       = SIZE / 2 - 2;

    let selectedHue = 0;
    let selectedSat = 100;
    let brightness  = 50;
    let alpha       = 100;

    // ── Helpers ──────────────────────────────────────────────────────────────

    function hslToRgb(h, s, l) {
      s /= 100; l /= 100;
      const k = n => (n + h / 30) % 12;
      const a = s * Math.min(l, 1 - l);
      const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
      return [Math.round(f(0)*255), Math.round(f(8)*255), Math.round(f(4)*255)];
    }

    function rgbToHex(r, g, b) {
      return '#' + [r,g,b].map(v => v.toString(16).padStart(2,'0')).join('');
    }

    function hexToRgb(hex) {
      const r = parseInt(hex.slice(1,3),16);
      const g = parseInt(hex.slice(3,5),16);
      const b = parseInt(hex.slice(5,7),16);
      return [r,g,b];
    }

    // ── Draw wheel ───────────────────────────────────────────────────────────

    const drawWheel = () => {
      const ctx  = canvas.getContext('2d');
      const L    = Math.max(5, Math.min(95, brightness));
      const imgData = ctx.createImageData(SIZE, SIZE);
      const data    = imgData.data;

      for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
          const dx   = x - cx;
          const dy   = y - cy;
          const dist = Math.sqrt(dx * dx + dy * dy);

          if (dist > R) {
            // Outside circle — transparent
            const idx = (y * SIZE + x) * 4;
            data[idx+3] = 0;
            continue;
          }

          const hue = ((Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360;
          const sat = Math.min(100, (dist / R) * 100);
          const [r,g,b] = hslToRgb(hue, sat, L);
          const idx = (y * SIZE + x) * 4;
          data[idx]   = r;
          data[idx+1] = g;
          data[idx+2] = b;
          data[idx+3] = 255;
        }
      }

      ctx.putImageData(imgData, 0, 0);

      // Draw selection indicator
      const rad = (selectedHue * Math.PI) / 180;
      const ix  = cx + Math.cos(rad) * (selectedSat / 100) * R;
      const iy  = cy + Math.sin(rad) * (selectedSat / 100) * R;

      ctx.beginPath();
      ctx.arc(ix, iy, 7, 0, Math.PI * 2);
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(ix, iy, 7, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(0,0,0,0.4)';
      ctx.lineWidth = 1;
      ctx.stroke();
    };

    // ── Update preview & ToolState ────────────────────────────────────────────

    const applyColor = () => {
      const L   = Math.max(5, Math.min(95, brightness));
      const [r,g,b] = hslToRgb(selectedHue, selectedSat, L);
      const hex = rgbToHex(r, g, b);
      const a   = alpha / 100;

      preview.style.background = hex;
      hexInput.value = hex;

      // Update alpha background gradient
      alphaSl.style.background = `linear-gradient(to right, transparent, ${hex}),
        repeating-conic-gradient(#ccc 0% 25%, #fff 0% 50%) 0 0 / 12px 12px`;

      // Apply to ToolState
      const tool = window.ToolState.currentTool;
      if (tool === 'highlighter') {
        window.ToolState.highlighterHex = hex;
        window.ToolState.highlighterColor = window.hexToRgba
          ? window.hexToRgba(hex, a * 0.4)
          : `rgba(${r},${g},${b},${a * 0.4})`;
        try { localStorage.setItem('farmnotes_last_hl_hex', hex); } catch (e) {}
      } else {
        window.ToolState.color = hex;
        try { localStorage.setItem('farmnotes_last_color', hex); } catch (e) {}
      }
      this.updateToolColorIndicators();

      // Update rainbow trigger to show selected hue
      // (keep rainbow but add an orange ring)
    };

    // ── Pick from canvas ─────────────────────────────────────────────────────

    const pickAt = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      const px   = (clientX - rect.left) * (SIZE / rect.width);
      const py   = (clientY - rect.top)  * (SIZE / rect.height);
      const dx   = px - cx;
      const dy   = py - cy;
      const dist = Math.sqrt(dx*dx + dy*dy);

      if (dist > R) return;

      selectedHue = ((Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360;
      selectedSat = Math.min(100, (dist / R) * 100);

      drawWheel();
      applyColor();
    };

    let dragging = false;
    canvas.addEventListener('pointerdown', e => {
      e.preventDefault();
      dragging = true;
      try { canvas.setPointerCapture(e.pointerId); } catch(err){}
      pickAt(e.clientX, e.clientY);
    });
    canvas.addEventListener('pointermove', e => {
      if (dragging) {
        e.preventDefault();
        pickAt(e.clientX, e.clientY);
      }
    });
    canvas.addEventListener('pointerup', (e) => {
      dragging = false;
      try { canvas.releasePointerCapture(e.pointerId); } catch(err){}
    });
    canvas.addEventListener('pointercancel', (e) => {
      dragging = false;
      try { canvas.releasePointerCapture(e.pointerId); } catch(err){}
    });

    // ── Sliders ──────────────────────────────────────────────────────────────

    brightSl.addEventListener('input', () => {
      brightness = parseInt(brightSl.value, 10);
      drawWheel();
      applyColor();
    });

    alphaSl.addEventListener('input', () => {
      alpha = parseInt(alphaSl.value, 10);
      applyColor();
    });

    // ── Hex input ────────────────────────────────────────────────────────────

    applyBtn.addEventListener('click', () => {
      const hex = hexInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(hex)) {
        const [r,g,b] = hexToRgb(hex);
        // Convert RGB → HSL to update wheel position
        const rn = r/255, gn = g/255, bn = b/255;
        const max = Math.max(rn,gn,bn), min = Math.min(rn,gn,bn);
        const l   = (max + min) / 2;
        let h = 0, s = 0;
        if (max !== min) {
          const d = max - min;
          s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
          switch(max) {
            case rn: h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6; break;
            case gn: h = ((bn - rn) / d + 2) / 6; break;
            case bn: h = ((rn - gn) / d + 4) / 6; break;
          }
        }
        selectedHue = h * 360;
        selectedSat = s * 100;
        brightness  = l * 100;
        brightSl.value = Math.round(brightness);
        drawWheel();
        applyColor();
      }
    });

    // ── Preset dots ──────────────────────────────────────────────────────────

    document.querySelectorAll('.cw-preset-dot').forEach(dot => {
      this.bindInstantTap(dot, () => {
        const hex = dot.dataset.color;
        hexInput.value = hex;
        applyBtn.click();
      });
    });

    const cwDropperBtn = document.getElementById('cw-eyedropper-btn');
    if (cwDropperBtn) {
      this.bindInstantTap(cwDropperBtn, (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        this.activateEyedropper();
      });
    }

    // ── Toggle popover ────────────────────────────────────────────────────────

    this.bindInstantTap(btn, (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      const isHidden = popover.classList.contains('hidden');

      if (isHidden) {
        // Sync color wheel variables to active tool's color when opened
        const isHl = window.ToolState.currentTool === 'highlighter';
        const activeHex = isHl ? (window.ToolState.highlighterHex || '#FFD60A') : (window.ToolState.color || '#1C1C1E');
        hexInput.value = activeHex;
        const [r,g,b] = hexToRgb(activeHex);
        const rn = r/255, gn = g/255, bn = b/255;
        const max = Math.max(rn,gn,bn), min = Math.min(rn,gn,bn);
        const l   = (max + min) / 2;
        let h = 0, s = 0;
        if (max !== min) {
          const d = max - min;
          s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
          switch(max) {
            case rn: h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6; break;
            case gn: h = ((bn - rn) / d + 2) / 6; break;
            case bn: h = ((rn - gn) / d + 4) / 6; break;
          }
        }
        selectedHue = h * 360;
        selectedSat = s * 100;
        brightness  = Math.max(5, Math.min(95, l * 100));

        // Show temporarily to get accurate element dimensions
        popover.classList.remove('hidden');
        drawWheel();
        applyColor();

        const btnRect       = btn.getBoundingClientRect();
        const popoverWidth  = popover.offsetWidth || 256;
        const popoverHeight = popover.offsetHeight || 440;
        const toolbarEl     = document.getElementById('main-toolbar');

        popover.style.top       = '';
        popover.style.bottom    = '';
        popover.style.left      = '';
        popover.style.right     = '';
        popover.style.transform = '';

        if (toolbarEl.classList.contains('pos-right')) {
          // Center vertically with button, clamped strictly within viewport bounds
          let top = (btnRect.top + btnRect.height / 2) - (popoverHeight / 2);
          top = Math.max(12, Math.min(window.innerHeight - popoverHeight - 12, top));
          popover.style.top   = `${top}px`;
          popover.style.right = '76px';
        } else if (toolbarEl.classList.contains('pos-left')) {
          let top = (btnRect.top + btnRect.height / 2) - (popoverHeight / 2);
          top = Math.max(12, Math.min(window.innerHeight - popoverHeight - 12, top));
          popover.style.top  = `${top}px`;
          popover.style.left = '76px';
        } else {
          // pos-top (toolbar floating at top)
          let top = btnRect.bottom + 10;
          if (top + popoverHeight > window.innerHeight - 12) {
            top = btnRect.top - popoverHeight - 10;
          }
          top = Math.max(12, Math.min(window.innerHeight - popoverHeight - 12, top));
          popover.style.top = `${top}px`;

          let left = (btnRect.left + btnRect.width / 2) - (popoverWidth / 2);
          left = Math.max(12, Math.min(window.innerWidth - popoverWidth - 12, left));
          popover.style.left = `${left}px`;
        }

        btn.classList.add('active');
      } else {
        popover.classList.add('hidden');
        btn.classList.remove('active');
      }
    });

    // Close when tapping/clicking outside
    const dismissColorWheel = (e) => {
      if (!popover.classList.contains('hidden') && !popover.contains(e.target) && e.target !== btn && !btn.contains(e.target)) {
        popover.classList.add('hidden');
        btn.classList.remove('active');
      }
    };
    document.addEventListener('pointerdown', dismissColorWheel);
    document.addEventListener('click', dismissColorWheel);

    // Initial draw (draw wheel without overwriting ToolState.color on page load)
    drawWheel();
  }

  resetToolPopoverAutoFade() {
    if (this.toolPopoverTimer) clearTimeout(this.toolPopoverTimer);

    if (this.toolPopover) {
      this.toolPopover.classList.remove('fading-out');

      if (!this.toolPopover.classList.contains('hidden')) {
        this.toolPopoverTimer = setTimeout(() => {
          this.toolPopover.classList.add('fading-out');
          setTimeout(() => {
            if (this.toolPopover.classList.contains('fading-out')) {
              this.toolPopover.classList.add('hidden');
              this.toolPopover.classList.remove('fading-out');
            }
          }, 350);
        }, 1500);
      }
    }
  }


  getToolSizeSlots(tool) {
    try {
      if (tool === 'highlighter') {
        const s = localStorage.getItem('farmnotes_hl_size_slots');
        return s ? JSON.parse(s) : [10, 20, 32];
      } else if (tool === 'pencil') {
        const s = localStorage.getItem('farmnotes_pencil_size_slots');
        return s ? JSON.parse(s) : [0.6, 1.2, 2.5];
      } else if (tool === 'eraser') {
        const s = localStorage.getItem('farmnotes_eraser_size_slots');
        return s ? JSON.parse(s) : [10, 22, 44];
      } else {
        const s = localStorage.getItem('farmnotes_pen_size_slots');
        if (s) {
          const parsed = JSON.parse(s);
          if (parsed && parsed.length >= 3) {
            if (parsed[0] === 0.4 || parsed[0] < 0.6) {
              parsed[0] = 1.0;
              this.saveToolSizeSlots('pen', parsed);
            }
            return parsed;
          }
        }
        return [1.0, 2.0, 4.0];
      }
    } catch (e) {
      return [1.0, 2.0, 4.0];
    }
  }

  saveToolSizeSlots(tool, slots) {
    try {
      if (tool === 'highlighter') {
        localStorage.setItem('farmnotes_hl_size_slots', JSON.stringify(slots));
      } else if (tool === 'pencil') {
        localStorage.setItem('farmnotes_pencil_size_slots', JSON.stringify(slots));
      } else if (tool === 'eraser') {
        localStorage.setItem('farmnotes_eraser_size_slots', JSON.stringify(slots));
      } else {
        localStorage.setItem('farmnotes_pen_size_slots', JSON.stringify(slots));
      }
    } catch (e) {}
  }

  setToolSize(tool, size) {
    size = parseFloat(size);
    if (tool === 'highlighter') {
      window.ToolState.highlighterSize = size;
      try { localStorage.setItem('farmnotes_last_hl_size', size); } catch (e) {}
    } else if (tool === 'pencil') {
      window.ToolState.pencilSize = size;
    } else if (tool === 'eraser') {
      window.ToolState.eraserSize = size;
    } else {
      window.ToolState.size = size;
      try { localStorage.setItem('farmnotes_last_size', size); } catch (e) {}
    }
  }

  updateToolbarSizeDots() {
    const tool = window.ToolState.currentTool;
    const dots = document.querySelectorAll('#quick-sizes .size-dot');
    if (!dots || dots.length < 3) return;

    const slots = this.getToolSizeSlots(tool);
    const activeSize = (tool === 'highlighter') 
      ? (window.ToolState.highlighterSize || slots[1])
      : (tool === 'pencil')
        ? (window.ToolState.pencilSize || slots[1])
        : (tool === 'eraser')
          ? (window.ToolState.eraserSize || slots[1])
          : (window.ToolState.size || slots[0]);

    dots.forEach((d, idx) => {
      d.classList.remove('active');
      const sz = slots[idx];
      d.title = `ขนาด ${sz}px (กดซ้ำเพื่อปรับ)`;

      // Update inner dot visual diameter proportionally
      const span = d.querySelector('span');
      if (span) {
        let displayD = 3;
        if (idx === 0) displayD = 3;
        else if (idx === 1) displayD = 7;
        else displayD = 12;
        span.style.width = `${displayD}px`;
        span.style.height = `${displayD}px`;
      }

      // Check if this slot matches current active tool size
      if (Math.abs(sz - activeSize) < 0.15) {
        d.classList.add('active');
      }
    });

    // If none matched, mark closest
    const hasActive = Array.from(dots).some(d => d.classList.contains('active'));
    if (!hasActive && dots[0]) {
      let closestIdx = 0;
      let minDiff = 9999;
      slots.forEach((s, i) => {
        const diff = Math.abs(s - activeSize);
        if (diff < minDiff) {
          minDiff = diff;
          closestIdx = i;
        }
      });
      dots[closestIdx].classList.add('active');
    }
  }

  showSizePopover(dotIdx, dotEl) {
    if (!this.toolPopover) return;
    this.toolPopover.classList.remove('fading-out');

    const toolbarEl = document.getElementById('main-toolbar');
    this.toolPopover.style.top = '';
    this.toolPopover.style.bottom = '';
    this.toolPopover.style.left = '';
    this.toolPopover.style.right = '';
    this.toolPopover.style.transform = '';

    if (toolbarEl.classList.contains('pos-top')) {
      this.toolPopover.style.top = '76px';
      this.toolPopover.style.left = '50%';
      this.toolPopover.style.transform = 'translateX(-50%)';
    } else if (toolbarEl.classList.contains('pos-right')) {
      this.toolPopover.style.top = '16px';
      this.toolPopover.style.right = '76px';
    } else {
      this.toolPopover.style.top = '16px';
      this.toolPopover.style.left = '76px';
    }

    const tool = window.ToolState.currentTool;
    const slots = this.getToolSizeSlots(tool);
    let curSize = slots[dotIdx] || 1.0;
    const isPenLike = (tool === 'pen' || tool === 'pencil');
    const isHL = (tool === 'highlighter');
    const isEraser = (tool === 'eraser');

    const minVal = isHL ? 4 : isEraser ? 6 : 0.2;
    const maxVal = isHL ? 50 : isEraser ? 60 : 8.0;
    const stepVal = isPenLike ? 0.1 : 1;

    const quickPills = isPenLike 
      ? [0.5, 0.8, 1.0, 1.5, 2.0, 2.8, 4.0, 6.0] 
      : isHL 
        ? [8, 14, 20, 26, 34, 44]
        : [8, 16, 24, 36, 48, 64];

    const toolName = tool === 'highlighter' ? 'ไฮไลท์' : tool === 'pencil' ? 'ดินสอ' : tool === 'eraser' ? 'ยางลบ' : 'ปากกา';

    this.toolPopover.innerHTML = `
      <div class="form-group" style="margin-bottom:0;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
          <label style="margin-bottom:0; font-weight:600; font-size:12.5px; color:var(--gn-text-primary);">ขนาดหัว${toolName} (ช่องที่ ${dotIdx + 1})</label>
          <span id="pop-size-badge" style="font-weight:700; color:var(--gn-orange); font-size:13px; background:rgba(255,149,0,0.12); padding:2px 8px; border-radius:6px;">${curSize} px</span>
        </div>

        <div style="display:flex; align-items:center; justify-content:center; height:34px; background:#F2F2F7; border-radius:8px; margin-bottom:12px; border:1px solid var(--gn-border);">
          <div id="pop-size-preview" style="width:${Math.max(1, curSize * (isHL ? 0.7 : 2.5))}px; height:${Math.max(1, curSize * (isHL ? 0.7 : 2.5))}px; max-height:28px; max-width:28px; background:var(--gn-text-primary); border-radius:50%; transition:all 0.1s ease;"></div>
        </div>

        <div style="margin-bottom:12px;">
          <input type="range" id="pop-size-slider" min="${minVal}" max="${maxVal}" step="${stepVal}" value="${curSize}" style="width:100%; accent-color:var(--gn-orange); cursor:pointer;">
        </div>

        <div class="option-chips-group" style="flex-wrap:wrap; gap:5px; margin-top:0;">
          ${quickPills.map(v => `<button class="option-chip ${Math.abs(v - curSize) < 0.05 ? 'active' : ''}" data-val="${v}" style="flex:0 0 auto; padding:5px 9px; font-size:11.5px;">${v}px</button>`).join('')}
        </div>
      </div>
    `;

    this.toolPopover.classList.remove('hidden');

    const slider = this.toolPopover.querySelector('#pop-size-slider');
    const badge = this.toolPopover.querySelector('#pop-size-badge');
    const preview = this.toolPopover.querySelector('#pop-size-preview');
    const chips = this.toolPopover.querySelectorAll('.option-chip');

    const updateSize = (newVal) => {
      newVal = parseFloat(newVal);
      curSize = newVal;
      slots[dotIdx] = newVal;
      this.saveToolSizeSlots(tool, slots);
      this.setToolSize(tool, newVal);
      badge.textContent = `${newVal} px`;
      const pSz = Math.max(1, newVal * (isHL ? 0.7 : 2.5));
      preview.style.width = `${Math.min(28, pSz)}px`;
      preview.style.height = `${Math.min(28, pSz)}px`;
      if (slider) slider.value = newVal;

      chips.forEach(c => {
        if (Math.abs(parseFloat(c.dataset.val) - newVal) < 0.05) {
          c.classList.add('active');
        } else {
          c.classList.remove('active');
        }
      });

      this.updateToolbarSizeDots();
      this.resetToolPopoverAutoFade();
    };

    if (slider) {
      slider.addEventListener('input', (e) => updateSize(e.target.value));
    }

    chips.forEach(c => {
      c.addEventListener('click', () => updateSize(c.dataset.val));
    });

    this.resetToolPopoverAutoFade();
  }

  updateToolColorIndicators() {
    const penTip = document.querySelector('.pen-color-tip');
    if (penTip) {
      penTip.style.background = window.ToolState.color || '#1C1C1E';
    }

    const hlTip = document.querySelector('.hl-color-tip');
    if (hlTip) {
      hlTip.style.background = window.ToolState.highlighterHex || '#FFD60A';
    }

    const fillTip = document.querySelector('.fill-color-tip');
    if (fillTip) {
      fillTip.style.background = window.ToolState.color || '#1C1C1E';
    }

    const currentTool = window.ToolState.currentTool;
    const activeColor = (currentTool === 'highlighter'
      ? (window.ToolState.highlighterHex || '#FFD60A')
      : (window.ToolState.color || '#1C1C1E')).toLowerCase();

    document.querySelectorAll('#quick-colors .color-dot').forEach(dot => {
      const dotColor = (dot.dataset.color || '').toLowerCase();
      dot.classList.toggle('active', dotColor === activeColor);
    });

    if (this.canvasEngine && typeof this.canvasEngine.updateCursorColor === 'function') {
      this.canvasEngine.updateCursorColor();
    }
  }

  // ─── EYEDROPPER INTEGRATION ──────────────────────────────────────────────────

  async activateEyedropper() {
    const quickBtn = document.getElementById('btn-quick-eyedropper');
    const cwDropperBtn = document.getElementById('cw-eyedropper-btn');

    // If already active, toggle off
    if (this.canvasEngine && this.canvasEngine.isEyedropperActive) {
      this.canvasEngine.stopEyedropper(false);
      if (quickBtn) quickBtn.classList.remove('active');
      if (cwDropperBtn) cwDropperBtn.classList.remove('active');
      return;
    }

    // Close color wheel popover if open so it doesn't obstruct view
    const cwPopover = document.getElementById('color-wheel-popover');
    if (cwPopover && !cwPopover.classList.contains('hidden')) {
      cwPopover.classList.add('hidden');
      const cwBtn = document.getElementById('btn-custom-color');
      if (cwBtn) cwBtn.classList.remove('active');
    }

    // In-App Canvas Loupe Eyedropper (Stylus drag-and-lift / Touch / Mouse)
    if (this.canvasEngine) {
      if (quickBtn) quickBtn.classList.add('active');
      if (cwDropperBtn) cwDropperBtn.classList.add('active');

      if (window.CustomDialog && window.CustomDialog.toast) {
        window.CustomDialog.toast('โหมดดูดสี: จิ้มปากกาแล้วลากเพื่อดูดสี ยกปากกาเพื่อเลือกสี (กด Esc เพื่อยกเลิก)', 2400);
      }

      this.canvasEngine.startEyedropper(
        (hex) => {
          if (quickBtn) quickBtn.classList.remove('active');
          if (cwDropperBtn) cwDropperBtn.classList.remove('active');
          this.applySampledColor(hex);
        },
        () => {
          if (quickBtn) quickBtn.classList.remove('active');
          if (cwDropperBtn) cwDropperBtn.classList.remove('active');
        }
      );
    }
  }

  applySampledColor(hex) {
    if (!hex) return;
    hex = hex.toUpperCase();

    const tool = window.ToolState.currentTool;
    if (tool === 'highlighter') {
      window.ToolState.highlighterHex = hex;
      window.ToolState.highlighterColor = window.hexToRgba
        ? window.hexToRgba(hex, 0.4)
        : hex;
      try { localStorage.setItem('farmnotes_last_hl_hex', hex); } catch (e) {}
    } else {
      window.ToolState.color = hex;
      if (tool === 'pencil') {
        window.ToolState.pencilColor = hex;
      }
      try { localStorage.setItem('farmnotes_last_color', hex); } catch (e) {}
    }

    this.updateToolColorIndicators();

    // Update Color Wheel Popover elements if open or initialized
    const cwPreview = document.getElementById('cw-preview-box');
    const cwHexInput = document.getElementById('cw-hex-input');
    if (cwPreview) cwPreview.style.background = hex;
    if (cwHexInput) cwHexInput.value = hex;

    // Toast feedback
    if (window.CustomDialog && window.CustomDialog.toast) {
      window.CustomDialog.toast(`ดูดสีสำเร็จ: ${hex}`, 2000);
    }
  }

  // ─── TOOL POPOVER ────────────────────────────────────────────────────────────

  showToolPopover(tool, targetBtn) {
    this.toolPopover.classList.remove('fading-out');

    const toolbarEl = document.getElementById('main-toolbar');
    
    this.toolPopover.style.top = '';
    this.toolPopover.style.bottom = '';
    this.toolPopover.style.left = '';
    this.toolPopover.style.right = '';
    this.toolPopover.style.transform = '';

    if (toolbarEl.classList.contains('pos-top')) {
      this.toolPopover.style.top = '76px';
      this.toolPopover.style.left = '50%';
      this.toolPopover.style.transform = 'translateX(-50%)';
    } else if (toolbarEl.classList.contains('pos-right')) {
      this.toolPopover.style.top = '16px';
      this.toolPopover.style.right = '76px';
    } else {
      this.toolPopover.style.top = '16px';
      this.toolPopover.style.left = '76px';
    }

    if (tool === 'pen') {
      this.toolPopover.innerHTML = `
        <div class="form-group" style="margin-bottom:0;">
          <label>ชนิดหัวปากกา (PEN STYLE)</label>
          <div class="option-chips-group">
            <button class="option-chip ${window.ToolState.penStyle === 'fountain' ? 'active' : ''}" data-style="fountain">หมึกซึม</button>
            <button class="option-chip ${window.ToolState.penStyle === 'ballpoint' ? 'active' : ''}" data-style="ballpoint">ลูกลื่น</button>
            <button class="option-chip ${window.ToolState.penStyle === 'brush' ? 'active' : ''}" data-style="brush">พู่กัน</button>
          </div>
        </div>
      `;
      this.toolPopover.classList.remove('hidden');

      this.toolPopover.querySelectorAll('.option-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          this.toolPopover.querySelectorAll('.option-chip').forEach(c => c.classList.remove('active'));
          chip.classList.add('active');
          window.ToolState.penStyle = chip.dataset.style;
          try { localStorage.setItem('farmnotes_last_pen_style', chip.dataset.style); } catch (e) {}
          this.resetToolPopoverAutoFade();
        });
      });

    } else if (tool === 'eraser') {
      this.toolPopover.innerHTML = `
        <div class="form-group" style="margin-bottom:0;">
          <label>โหมดยางลบ (ERASER MODE)</label>
          <div class="option-chips-group">
            <button class="option-chip ${window.ToolState.eraserMode === 'pixel' ? 'active' : ''}" data-mode="pixel">ลบพิกเซล</button>
            <button class="option-chip ${window.ToolState.eraserMode === 'object' ? 'active' : ''}" data-mode="object">ลบทั้งเส้น</button>
          </div>
        </div>
      `;
      this.toolPopover.classList.remove('hidden');

      this.toolPopover.querySelectorAll('.option-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          this.toolPopover.querySelectorAll('.option-chip').forEach(c => c.classList.remove('active'));
          chip.classList.add('active');
          window.ToolState.eraserMode = chip.dataset.mode;
          try { localStorage.setItem('farmnotes_last_eraser_mode', chip.dataset.mode); } catch (e) {}
          this.resetToolPopoverAutoFade();
        });
      });

    } else if (tool === 'shape') {
      this.toolPopover.innerHTML = `
        <div class="form-group" style="margin-bottom:0;">
          <label>โหมดรูปทรง (SHAPE DETECT MODE)</label>
          <div class="option-chips-group" style="flex-wrap: wrap;">
            <button class="option-chip ${window.ToolState.shapeType === 'auto' ? 'active' : ''}" data-shape="auto">⚡ อัตโนมัติ</button>
            <button class="option-chip ${window.ToolState.shapeType === 'line' ? 'active' : ''}" data-shape="line">📏 เส้นตรง</button>
            <button class="option-chip ${window.ToolState.shapeType === 'triangle' ? 'active' : ''}" data-shape="triangle">🔺 สามเหลี่ยม</button>
            <button class="option-chip ${window.ToolState.shapeType === 'rectangle' ? 'active' : ''}" data-shape="rectangle">⬜ สี่เหลี่ยม</button>
            <button class="option-chip ${window.ToolState.shapeType === 'circle' ? 'active' : ''}" data-shape="circle">⚪ วงกลม</button>
          </div>
        </div>
      `;
      this.toolPopover.classList.remove('hidden');

      this.toolPopover.querySelectorAll('.option-chip').forEach(chip => {
        chip.addEventListener('click', () => {
          this.toolPopover.querySelectorAll('.option-chip').forEach(c => c.classList.remove('active'));
          chip.classList.add('active');
          window.ToolState.shapeType = chip.dataset.shape;
          try { localStorage.setItem('farmnotes_last_shape_type', chip.dataset.shape); } catch (e) {}
          this.resetToolPopoverAutoFade();
        });
      });

    } else {
      this.toolPopover.classList.add('hidden');
    }

    if (!this.toolPopover.classList.contains('hidden')) {
      this.resetToolPopoverAutoFade();
    }
  }



  async renderOverviewCardSnapshot(page, idx, snapshotCanvas, pWidth, pHeight) {
    if (!snapshotCanvas) return;
    const sCtx = snapshotCanvas.getContext('2d', { alpha: false });
    if (!sCtx) return;

    const origW = page.width || 794;
    const origH = page.height || 1123;
    const scaleX = pWidth / origW;
    const scaleY = pHeight / origH;

    // 1. Fill white canvas background
    sCtx.fillStyle = '#FFFFFF';
    sCtx.fillRect(0, 0, pWidth, pHeight);

    const view = this.canvasEngine.pageViews ? this.canvasEngine.pageViews[idx] : null;

    // 2. Render from active canvas if in memory (Instant Blit)
    if (view && view.canvasReady && view.bgCanvas && view.strokeCanvas) {
      try {
        sCtx.drawImage(view.bgCanvas, 0, 0, pWidth, pHeight);
        sCtx.drawImage(view.strokeCanvas, 0, 0, pWidth, pHeight);
        return;
      } catch(err) {}
    }

    // 3. Offscreen / VRAM recycled page: Fetch PDF background asset from IndexedDB
    const storage = window.Storage || this.canvasEngine.storage;
    if (page.pdfAssetId && storage) {
      let imgUrl = page._cachedPdfUrl;
      const drawPdf = (url) => {
        const img = new Image();
        img.onload = () => {
          sCtx.drawImage(img, 0, 0, pWidth, pHeight);
          if (page.strokes && this.canvasEngine.drawSingleStroke) {
            sCtx.save();
            sCtx.scale(scaleX, scaleY);
            page.strokes.forEach(s => this.canvasEngine.drawSingleStroke(sCtx, s));
            sCtx.restore();
          }
        };
        img.src = url;
      };

      if (imgUrl) {
        drawPdf(imgUrl);
      } else {
        storage.getAsset(page.pdfAssetId).then(async blob => {
          if (blob) {
            imgUrl = URL.createObjectURL(blob);
            page._cachedPdfUrl = imgUrl;
            drawPdf(imgUrl);
          } else if (await window.PDFEngine.renderUncachedPage(page, snapshotCanvas)) {
            sCtx.save();
            sCtx.scale(scaleX, scaleY);
            page.strokes?.forEach(stroke => this.canvasEngine.drawSingleStroke(sCtx, stroke));
            sCtx.restore();
          } else {
            if (this.canvasEngine.drawTemplateBackground) {
              sCtx.save();
              sCtx.scale(scaleX, scaleY);
              this.canvasEngine.drawTemplateBackground(sCtx, page.template || 'grid', origW, origH);
              sCtx.restore();
            }
          }
        }).catch(() => {
          if (this.canvasEngine.drawTemplateBackground) {
            sCtx.save();
            sCtx.scale(scaleX, scaleY);
            this.canvasEngine.drawTemplateBackground(sCtx, page.template || 'grid', origW, origH);
            sCtx.restore();
          }
        });
      }
    } else {
      if (this.canvasEngine.drawTemplateBackground) {
        sCtx.save();
        sCtx.scale(scaleX, scaleY);
        this.canvasEngine.drawTemplateBackground(sCtx, page.template || 'grid', origW, origH);
        sCtx.restore();
      }
      // 4. Draw strokes on top
      if (page.strokes && this.canvasEngine.drawSingleStroke) {
        sCtx.save();
        sCtx.scale(scaleX, scaleY);
        page.strokes.forEach(s => this.canvasEngine.drawSingleStroke(sCtx, s));
        sCtx.restore();
      }
    }
  }

  renderPageOverviewGrid(force = false) {
    const modal = document.getElementById('modal-page-overview');
    if (!force && modal && modal.classList.contains('hidden')) {
      // Modal is closed — DO NOT render any thumbnails! Saves 100% VRAM!
      return;
    }

    const gridEl = document.getElementById('page-overview-grid');
    if (!gridEl) return;

    // Disconnect any existing thumbnail observer
    if (this._overviewThumbnailObserver) {
      this._overviewThumbnailObserver.disconnect();
      this._overviewThumbnailObserver = null;
    }

    gridEl.innerHTML = '';

    const cardsToObserve = [];

    this.pages.forEach((page, idx) => {
      const card = document.createElement('div');
      card.className = `overview-card-item ${idx === this.currentPageIndex ? 'active' : ''}`;
      card.dataset.pageIndex = idx;
      card.style.cursor = 'pointer';

      // Render Page Snapshot Card Box
      const thumbBox = document.createElement('div');
      thumbBox.className = 'overview-thumb-box';

      const view = this.canvasEngine.pageViews ? this.canvasEngine.pageViews[idx] : null;
      let pWidth = 794;
      let pHeight = 1123;
      if (view && view.width && view.height) {
        pWidth = view.width;
        pHeight = view.height;
      } else if (page && page.width && page.height) {
        pWidth = page.width;
        pHeight = page.height;
      }

      thumbBox.style.aspectRatio = `${pWidth} / ${pHeight}`;

      // Scaled down thumbnail canvas (Max width 160px) — cuts VRAM from 3.5MB to 140KB per page!
      const thumbWidth = 160;
      const thumbHeight = Math.round(160 * (pHeight / pWidth));

      const snapshotCanvas = document.createElement('canvas');
      snapshotCanvas.width = thumbWidth;
      snapshotCanvas.height = thumbHeight;
      snapshotCanvas.className = 'overview-thumb-canvas-img';
      snapshotCanvas.dataset.rendered = 'false';

      thumbBox.appendChild(snapshotCanvas);

      // Card Meta: Page Number (Left) + Dropdown Button ∨ (Right)
      const meta = document.createElement('div');
      meta.className = 'overview-card-meta';
      meta.innerHTML = `
        <span class="overview-page-num">${idx + 1}</span>
        <button class="btn-page-dropdown" title="เมนูตัวเลือกหน้านี้"><i class="fa-solid fa-chevron-down"></i></button>
      `;

      const dropdownBtn = meta.querySelector('.btn-page-dropdown');
      dropdownBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.togglePageDropdownMenu(card, page, idx, dropdownBtn);
      });
      dropdownBtn.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });

      card.appendChild(thumbBox);
      card.appendChild(meta);

      // Attach Click Event Listener to the WHOLE CARD container
      card.addEventListener('click', async (e) => {
        if (e.target.closest('.btn-page-dropdown') || e.target.closest('.page-dropdown-menu')) return;
        const modal = document.getElementById('modal-page-overview');
        if (modal) modal.classList.add('hidden');
        await this.flushPendingSaves();
        if (this.canvasEngine && this.canvasEngine.scrollToPage) {
          this.canvasEngine.scrollToPage(idx);
        }
      });

      gridEl.appendChild(card);
      cardsToObserve.push({ card, page, idx, canvas: snapshotCanvas, thumbWidth, thumbHeight });
    });

    // Lazy load thumbnails with IntersectionObserver (only renders the ~8-12 cards on screen!)
    const gridContainer = document.querySelector('.page-overview-grid-container') || null;
    this._overviewThumbnailObserver = new IntersectionObserver((entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          const cardEl = entry.target;
          const canvas = cardEl.querySelector('.overview-thumb-canvas-img');
          if (canvas && canvas.dataset.rendered !== 'true') {
            canvas.dataset.rendered = 'true';
            const pageIdx = parseInt(cardEl.dataset.pageIndex, 10);
            const pageObj = this.pages[pageIdx];
            if (pageObj) {
              this.renderOverviewCardSnapshot(pageObj, pageIdx, canvas, canvas.width, canvas.height);
            }
          }
        }
      });
    }, {
      root: gridContainer,
      rootMargin: '200px 0px 200px 0px',
      threshold: 0.01
    });

    // Eagerly render first visible thumbnails (~12 pages) immediately for instant display
    const eagerCount = Math.min(cardsToObserve.length, 12);
    for (let i = 0; i < eagerCount; i++) {
      const item = cardsToObserve[i];
      if (item.canvas && item.canvas.dataset.rendered !== 'true') {
        item.canvas.dataset.rendered = 'true';
        this.renderOverviewCardSnapshot(item.page, item.idx, item.canvas, item.thumbWidth, item.thumbHeight);
      }
    }

    cardsToObserve.forEach(item => {
      this._overviewThumbnailObserver.observe(item.card);
    });
  }

  togglePageDropdownMenu(cardEl, page, pageIndex, dropdownBtn) {
    const existingMenu = document.querySelector('.page-dropdown-menu');
    if (existingMenu) {
      const wasForThisBtn = existingMenu._forBtn === dropdownBtn;
      if (typeof existingMenu._cleanup === 'function') {
        existingMenu._cleanup();
      }
      existingMenu.remove();
      if (wasForThisBtn) return; // Clicked same button -> toggle closed
    }

    const menu = document.createElement('div');
    menu.className = 'page-dropdown-menu';
    menu._forBtn = dropdownBtn;
    menu.innerHTML = `
      <button class="page-dropdown-item" data-action="add"><i class="fa-solid fa-plus" style="color:var(--gn-orange)"></i> แทรกหน้าต่อจากนี้</button>
      <button class="page-dropdown-item" data-action="duplicate"><i class="fa-solid fa-copy"></i> คัดลอกหน้านี้</button>
      <button class="page-dropdown-item" data-action="realign"><i class="fa-solid fa-arrows-left-right-to-line" style="color:#3E6AE1"></i> ย้าย/จัดตำแหน่งลายมือ...</button>
      <button class="page-dropdown-item danger" data-action="delete"><i class="fa-solid fa-trash-can"></i> ลบหน้านี้</button>
    `;

    const cleanupListeners = () => {
      document.removeEventListener('pointerdown', closeDropdownHandler, true);
      const gridContainer = document.querySelector('.page-overview-grid-container');
      if (gridContainer) gridContainer.removeEventListener('scroll', closeDropdownHandler);
    };
    menu._cleanup = cleanupListeners;

    menu.querySelectorAll('.page-dropdown-item').forEach(btn => {
      btn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const action = btn.dataset.action;
        cleanupListeners();
        menu.remove();

        if (action === 'add') {
          await this.insertPageAfter(pageIndex);
        } else if (action === 'duplicate') {
          await this.duplicatePage(pageIndex);
        } else if (action === 'realign') {
          this.openRealignNotesModal(pageIndex);
        } else if (action === 'delete') {
          await this.deletePageAtIndex(pageIndex);
        }
      });
    });

    document.body.appendChild(menu);

    if (dropdownBtn) {
      const rect = dropdownBtn.getBoundingClientRect();
      const menuHeight = menu.offsetHeight || 130;
      const menuWidth = menu.offsetWidth || 175;

      let top;
      if (rect.bottom + menuHeight + 12 > window.innerHeight && rect.top > menuHeight) {
        top = rect.top - menuHeight - 6;
        menu.style.transformOrigin = 'bottom right';
      } else {
        top = rect.bottom + 6;
        menu.style.transformOrigin = 'top right';
      }
      top = Math.max(12, Math.min(top, window.innerHeight - menuHeight - 12));

      let left = rect.right - menuWidth;
      left = Math.max(12, Math.min(left, window.innerWidth - menuWidth - 12));

      menu.style.position = 'fixed';
      menu.style.top = `${top}px`;
      menu.style.left = `${left}px`;
      menu.style.zIndex = '100050';
    }

    const closeDropdownHandler = (evt) => {
      if (menu.contains(evt.target)) return;
      if (dropdownBtn && dropdownBtn.contains(evt.target)) return;
      cleanupListeners();
      menu.remove();
    };

    // Arm dismiss listener on next event tick so opening tap doesn't immediately dismiss it
    requestAnimationFrame(() => {
      setTimeout(() => {
        document.addEventListener('pointerdown', closeDropdownHandler, true);
        const gridContainer = document.querySelector('.page-overview-grid-container');
        if (gridContainer) gridContainer.addEventListener('scroll', closeDropdownHandler, { passive: true });
      }, 50);
    });
  }

  async insertPageAfter(pageIndex) {
    const curPage = this.pages[pageIndex];
    const isLandscape = curPage ? (curPage.width > curPage.height) : false;
    const width  = isLandscape ? (curPage.width  || 1123) : 794;
    const height = isLandscape ? (curPage.height || 794)  : 1123;

    let template = 'blank';
    if (this.currentNotebook && this.currentNotebook.template && this.currentNotebook.template !== 'pdf' && this.currentNotebook.template !== 'html') {
      template = this.currentNotebook.template;
    } else if (curPage && curPage.template && curPage.template !== 'pdf' && curPage.template !== 'html') {
      template = curPage.template;
    }

    const newPage = {
      id: `page-${this.currentNotebook.id}-${Date.now()}`,
      notebookId: this.currentNotebook.id,
      index: pageIndex + 1,
      width,
      height,
      template,
      pdfAssetId: null,
      pdfPageNum: null,
      strokes: [],
      textBoxes: [],
      images: []
    };
    this.pages.splice(pageIndex + 1, 0, newPage);
    this.pages.forEach((p, idx) => p.index = idx);

    // Persist shifted pages in 1 single fast batch transaction
    if (window.Storage && window.Storage.savePagesBatch) {
      await window.Storage.savePagesBatch(this.pages.slice(pageIndex + 1));
    } else {
      await window.Storage.savePage(newPage);
    }

    if (this.currentNotebook) {
      this.currentNotebook.pageCount = this.pages.length;
      await window.Storage.saveNotebook(this.currentNotebook);
    }

    // Ultra-fast in-place DOM insertion
    if (this.canvasEngine && this.canvasEngine.insertPageAt) {
      await this.canvasEngine.insertPageAt(newPage, pageIndex + 1);
    } else {
      await this.canvasEngine.loadPages(this.pages, window.Storage, pageIndex + 1);
    }

    this.renderThumbnails();
    this.updatePageCounter();
    const overviewModal = document.getElementById('modal-page-overview');
    if (overviewModal && !overviewModal.classList.contains('hidden')) {
      this.renderPageOverviewGrid();
    }
    this.handleActivePageChanged(pageIndex + 1);
    this.autoSave();
  }

  async duplicatePage(pageIndex) {
    const target = this.pages[pageIndex];
    if (!target) return;

    const clonedPage = JSON.parse(JSON.stringify(target));
    clonedPage.id = `page-${this.currentNotebook.id}-${Date.now()}`;
    clonedPage.index = pageIndex + 1;

    this.pages.splice(pageIndex + 1, 0, clonedPage);
    this.pages.forEach((p, idx) => p.index = idx);

    if (window.Storage && window.Storage.savePagesBatch) {
      await window.Storage.savePagesBatch(this.pages.slice(pageIndex + 1));
    } else {
      await window.Storage.savePage(clonedPage);
    }

    if (this.currentNotebook) {
      this.currentNotebook.pageCount = this.pages.length;
      await window.Storage.saveNotebook(this.currentNotebook);
    }

    if (this.canvasEngine && this.canvasEngine.insertPageAt) {
      await this.canvasEngine.insertPageAt(clonedPage, pageIndex + 1);
    } else {
      await this.canvasEngine.loadPages(this.pages, window.Storage, pageIndex + 1);
    }

    this.renderThumbnails();
    this.updatePageCounter();
    const overviewModal = document.getElementById('modal-page-overview');
    if (overviewModal && !overviewModal.classList.contains('hidden')) {
      this.renderPageOverviewGrid();
    }
    this.handleActivePageChanged(pageIndex + 1);
    this.autoSave();

    if (window.CustomDialog && window.CustomDialog.toast) {
      window.CustomDialog.toast(`คัดลอกหน้า ${pageIndex + 1} แล้ว`);
    }
  }

  async deletePageAtIndex(pageIndex) {
    if (this.pages.length <= 1) {
      if (window.CustomDialog && window.CustomDialog.alert) {
        await window.CustomDialog.alert('ไม่สามารถลบได้', 'สมุดโน้ตต้องมีอย่างน้อย 1 หน้า');
      } else {
        alert('สมุดโน้ตต้องมีอย่างน้อย 1 หน้า');
      }
      return;
    }

    let confirmed = false;
    if (window.CustomDialog && window.CustomDialog.confirm) {
      confirmed = await window.CustomDialog.confirm('ยืนยันลบหน้า', `คุณแน่ใจหรือไม่ว่าต้องการลบ หน้า ${pageIndex + 1}?`);
    } else {
      confirmed = confirm(`คุณแน่ใจหรือไม่ว่าต้องการลบ หน้า ${pageIndex + 1}?`);
    }
    if (!confirmed) return;

    const deleted = this.pages.splice(pageIndex, 1)[0];
    if (deleted && deleted.id) {
      await window.Storage.deletePage(deleted.id);
      if (deleted.pdfAssetId) {
        try { await window.Storage.deleteAsset(deleted.pdfAssetId); } catch(e) {}
      }
    }

    this.pages.forEach((p, idx) => p.index = idx);
    if (window.Storage && window.Storage.savePagesBatch) {
      await window.Storage.savePagesBatch(this.pages.slice(pageIndex));
    } else {
      for (let i = 0; i < this.pages.length; i++) {
        await window.Storage.savePage(this.pages[i]);
      }
    }

    if (this.currentNotebook) {
      this.currentNotebook.pageCount = this.pages.length;
      await window.Storage.saveNotebook(this.currentNotebook);
    }

    if (this.currentPageIndex >= this.pages.length) {
      this.currentPageIndex = Math.max(0, this.pages.length - 1);
    }

    if (this.canvasEngine && this.canvasEngine.deletePageAt) {
      await this.canvasEngine.deletePageAt(pageIndex);
    } else {
      await this.canvasEngine.loadPages(this.pages, window.Storage, this.currentPageIndex);
    }

    this.updatePageCounter();
    const overviewModal = document.getElementById('modal-page-overview');
    if (overviewModal && !overviewModal.classList.contains('hidden')) {
      this.renderPageOverviewGrid();
    }
    this.autoSave();

    if (window.CustomDialog && window.CustomDialog.toast) {
      window.CustomDialog.toast(`ลบหน้า ${pageIndex + 1} เรียบร้อย`);
    }
  }

  // ── Realign / Shift Notes Feature ───────────────────────────────────────────
  initRealignNotesModalEvents() {
    const modal = document.getElementById('modal-realign-notes');
    if (!modal) return;

    // Close buttons & backdrop click
    document.getElementById('btn-close-realign-notes')?.addEventListener('click', () => {
      this.closeRealignNotesModal();
    });
    document.getElementById('btn-cancel-realign')?.addEventListener('click', () => {
      this.closeRealignNotesModal();
    });
    modal.addEventListener('click', (e) => {
      if (e.target === modal) this.closeRealignNotesModal();
    });

    // Tab switching
    const tabBtnShift = document.getElementById('tab-btn-shift-range');
    const tabBtnSwap = document.getElementById('tab-btn-swap-single');
    const tabShiftContent = document.getElementById('realign-tab-shift-range');
    const tabSwapContent = document.getElementById('realign-tab-swap-single');

    tabBtnShift?.addEventListener('click', () => {
      tabBtnShift.classList.add('active');
      tabBtnSwap?.classList.remove('active');
      tabShiftContent?.classList.remove('hidden');
      tabShiftContent?.classList.add('active');
      tabSwapContent?.classList.add('hidden');
      tabSwapContent?.classList.remove('active');
      this.updateRealignPreview();
    });

    tabBtnSwap?.addEventListener('click', () => {
      tabBtnSwap.classList.add('active');
      tabBtnShift?.classList.remove('active');
      tabSwapContent?.classList.remove('hidden');
      tabSwapContent?.classList.add('active');
      tabShiftContent?.classList.add('hidden');
      tabShiftContent?.classList.remove('active');
      this.updateRealignPreview();
    });

    // Quick direction buttons (-1 / +1)
    const btnDirBack = document.getElementById('btn-realign-dir-back');
    const btnDirFwd = document.getElementById('btn-realign-dir-fwd');
    const inputCustom = document.getElementById('realign-delta-custom');

    btnDirBack?.addEventListener('click', () => {
      btnDirBack.classList.add('active');
      btnDirFwd?.classList.remove('active');
      if (inputCustom) inputCustom.value = '-1';
      this.updateRealignPreview();
    });

    btnDirFwd?.addEventListener('click', () => {
      btnDirFwd.classList.add('active');
      btnDirBack?.classList.remove('active');
      if (inputCustom) inputCustom.value = '1';
      this.updateRealignPreview();
    });

    inputCustom?.addEventListener('input', () => {
      const val = parseInt(inputCustom.value, 10);
      if (val === -1) {
        btnDirBack?.classList.add('active');
        btnDirFwd?.classList.remove('active');
      } else if (val === 1) {
        btnDirFwd?.classList.add('active');
        btnDirBack?.classList.remove('active');
      } else {
        btnDirBack?.classList.remove('active');
        btnDirFwd?.classList.remove('active');
      }
      this.updateRealignPreview();
    });

    // Inputs change listeners for preview
    document.getElementById('realign-from-page')?.addEventListener('change', () => this.updateRealignPreview());
    document.getElementById('realign-swap-from')?.addEventListener('change', () => this.updateRealignSwapBadges());
    document.getElementById('realign-swap-to')?.addEventListener('change', () => this.updateRealignSwapBadges());

    // Execute button
    document.getElementById('btn-execute-realign')?.addEventListener('click', async () => {
      await this.handleExecuteRealign();
    });

    // Undo button
    document.getElementById('btn-realign-undo')?.addEventListener('click', async () => {
      await this.undoNotesShift();
    });
  }

  openRealignNotesModal(preferredSourceIndex) {
    const modal = document.getElementById('modal-realign-notes');
    if (!modal) return;

    this.populateRealignModalSelectors(preferredSourceIndex);

    // If preferredSourceIndex was specified from single page context menu, open Tab 2 (Swap/Move)
    if (preferredSourceIndex !== undefined && preferredSourceIndex >= 0) {
      document.getElementById('tab-btn-swap-single')?.click();
    } else {
      document.getElementById('tab-btn-shift-range')?.click();
    }

    const btnUndo = document.getElementById('btn-realign-undo');
    if (btnUndo) {
      btnUndo.classList.toggle('hidden', !(this._notesUndoStack && this._notesUndoStack.length > 0));
    }

    modal.classList.remove('hidden');
  }

  closeRealignNotesModal() {
    const modal = document.getElementById('modal-realign-notes');
    if (modal) modal.classList.add('hidden');
  }

  _getPageNotesSummary(page, idx) {
    if (!page) return `หน้า ${idx + 1} (ว่าง)`;
    const sCount = (page.strokes && page.strokes.length) || 0;
    const tCount = (page.textBoxes && page.textBoxes.length) || 0;
    const iCount = (page.images && page.images.length) || 0;
    const parts = [];
    if (sCount > 0) parts.push(`${sCount} เส้น`);
    if (tCount > 0) parts.push(`${tCount} ข้อความ`);
    if (iCount > 0) parts.push(`${iCount} รูป`);
    const details = parts.length > 0 ? parts.join(', ') : 'ว่าง';
    return `หน้า ${idx + 1} (${details})`;
  }

  populateRealignModalSelectors(preferredIndex) {
    const selFrom = document.getElementById('realign-from-page');
    const selSwapFrom = document.getElementById('realign-swap-from');
    const selSwapTo = document.getElementById('realign-swap-to');

    if (!selFrom || !selSwapFrom || !selSwapTo) return;

    selFrom.innerHTML = '';
    selSwapFrom.innerHTML = '';
    selSwapTo.innerHTML = '';

    const defaultIdx = (preferredIndex !== undefined && preferredIndex >= 0 && preferredIndex < this.pages.length)
      ? preferredIndex
      : (this.currentPageIndex || 0);

    this.pages.forEach((page, idx) => {
      const text = this._getPageNotesSummary(page, idx);
      
      const opt1 = new Option(text, idx);
      const opt2 = new Option(text, idx);
      const opt3 = new Option(text, idx);

      selFrom.appendChild(opt1);
      selSwapFrom.appendChild(opt2);
      selSwapTo.appendChild(opt3);
    });

    selFrom.value = defaultIdx;
    selSwapFrom.value = defaultIdx;
    const nextIdx = (defaultIdx + 1 < this.pages.length) ? (defaultIdx + 1) : Math.max(0, defaultIdx - 1);
    selSwapTo.value = nextIdx;

    this.updateRealignSwapBadges();
    this.updateRealignPreview();
  }

  updateRealignSwapBadges() {
    const selSwapFrom = document.getElementById('realign-swap-from');
    const selSwapTo = document.getElementById('realign-swap-to');
    const badgeFrom = document.getElementById('realign-swap-from-badge');
    const badgeTo = document.getElementById('realign-swap-to-badge');

    if (selSwapFrom && badgeFrom) {
      const idx = parseInt(selSwapFrom.value, 10);
      badgeFrom.textContent = this._getPageNotesSummary(this.pages[idx], idx);
    }
    if (selSwapTo && badgeTo) {
      const idx = parseInt(selSwapTo.value, 10);
      badgeTo.textContent = this._getPageNotesSummary(this.pages[idx], idx);
    }
  }

  updateRealignPreview() {
    const selFrom = document.getElementById('realign-from-page');
    const inputCustom = document.getElementById('realign-delta-custom');
    const previewEl = document.getElementById('realign-range-preview-text');
    if (!selFrom || !inputCustom || !previewEl) return;

    const fromIdx = parseInt(selFrom.value, 10) || 0;
    const delta = parseInt(inputCustom.value, 10) || 0;

    if (delta === 0) {
      previewEl.textContent = 'ไม่มีการเลื่อน (ระบุจำนวนหน้ามากกว่า 0 หรือติดลบ)';
      return;
    }

    const fromPageNum = fromIdx + 1;
    const toPageNum = fromPageNum + delta;

    if (delta > 0) {
      previewEl.textContent = `โน้ตหน้า ${fromPageNum} จะเลื่อนไปหน้า ${toPageNum}, หน้า ${fromPageNum + 1} ไปหน้า ${toPageNum + 1} ... (หน้า ${fromPageNum} จะเป็นหน้าว่าง)`;
    } else {
      if (toPageNum < 1) {
        previewEl.textContent = `ระวัง: โน้ตหน้า ${fromPageNum} จะเลื่อนถอยเกินหน้าแรก (หน้า 1)!`;
      } else {
        previewEl.textContent = `โน้ตหน้า ${fromPageNum} จะถอยกลับมาหน้า ${toPageNum}, หน้า ${fromPageNum + 1} มาหน้า ${toPageNum + 1} ...`;
      }
    }
  }

  async handleExecuteRealign() {
    const tabShift = document.getElementById('tab-btn-shift-range');
    const isShiftTab = tabShift && tabShift.classList.contains('active');

    if (isShiftTab) {
      const fromIdx = parseInt(document.getElementById('realign-from-page').value, 10);
      const delta = parseInt(document.getElementById('realign-delta-custom').value, 10);
      const autoAdd = document.getElementById('realign-auto-add-page')?.checked ?? true;

      if (isNaN(delta) || delta === 0) {
        if (window.CustomDialog && window.CustomDialog.toast) {
          window.CustomDialog.toast('กรุณาระบุจำนวนหน้าที่ต้องการเลื่อน');
        } else {
          alert('กรุณาระบุจำนวนหน้าที่ต้องการเลื่อน');
        }
        return;
      }

      await this.executeShiftNotesRange(fromIdx, delta, autoAdd);
    } else {
      const srcIdx = parseInt(document.getElementById('realign-swap-from').value, 10);
      const tgtIdx = parseInt(document.getElementById('realign-swap-to').value, 10);
      const actionType = document.querySelector('input[name="realign-swap-action"]:checked')?.value || 'swap';

      await this.executeSwapNotes(srcIdx, tgtIdx, actionType);
    }
  }

  async executeShiftNotesRange(fromIndex, delta, autoAdd = true) {
    if (delta === 0) return;
    if (fromIndex < 0 || fromIndex >= this.pages.length) return;

    // Snapshot for Undo
    this._notesUndoStack = this._notesUndoStack || [];
    this._notesUndoStack.push(this.pages.map(p => ({
      id: p.id,
      strokes: JSON.parse(JSON.stringify(p.strokes || [])),
      textBoxes: JSON.parse(JSON.stringify(p.textBoxes || [])),
      images: JSON.parse(JSON.stringify(p.images || []))
    })));

    // Deep clone original notes
    const originalNotes = this.pages.map(p => ({
      strokes: JSON.parse(JSON.stringify(p.strokes || [])),
      textBoxes: JSON.parse(JSON.stringify(p.textBoxes || [])),
      images: JSON.parse(JSON.stringify(p.images || []))
    }));

    // If delta > 0 and autoAdd, expand pages if notes would spill over the end
    if (delta > 0 && autoAdd) {
      let lastNonEmpty = -1;
      for (let i = this.pages.length - 1; i >= fromIndex; i--) {
        const p = this.pages[i];
        if ((p.strokes?.length || 0) > 0 || (p.textBoxes?.length || 0) > 0 || (p.images?.length || 0) > 0) {
          lastNonEmpty = i;
          break;
        }
      }

      if (lastNonEmpty >= 0 && lastNonEmpty + delta >= this.pages.length) {
        const targetLen = lastNonEmpty + delta + 1;
        while (this.pages.length < targetLen) {
          const lastPage = this.pages[this.pages.length - 1];
          const newPage = {
            id: `page-${this.currentNotebook.id}-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            notebookId: this.currentNotebook.id,
            index: this.pages.length,
            width: lastPage ? (lastPage.width || 794) : 794,
            height: lastPage ? (lastPage.height || 1123) : 1123,
            template: 'blank',
            pdfAssetId: null,
            pdfPageNum: null,
            strokes: [],
            textBoxes: [],
            images: []
          };
          this.pages.push(newPage);
          originalNotes.push({ strokes: [], textBoxes: [], images: [] });
          await window.Storage.savePage(newPage);
        }
        if (this.currentNotebook) {
          this.currentNotebook.pageCount = this.pages.length;
          await window.Storage.saveNotebook(this.currentNotebook);
        }
      }
    }

    // Shift notes across affected pages
    const minAffected = Math.max(0, Math.min(fromIndex, fromIndex + delta));
    const maxAffected = this.pages.length - 1;

    for (let i = minAffected; i <= maxAffected; i++) {
      const srcIdx = i - delta;
      if (srcIdx >= fromIndex && srcIdx < originalNotes.length) {
        this.pages[i].strokes = originalNotes[srcIdx].strokes;
        this.pages[i].textBoxes = originalNotes[srcIdx].textBoxes;
        this.pages[i].images = originalNotes[srcIdx].images;
      } else if (i >= fromIndex) {
        this.pages[i].strokes = [];
        this.pages[i].textBoxes = [];
        this.pages[i].images = [];
      }
    }

    // Persist all affected pages in 1 fast batch
    for (let i = 0; i < this.pages.length; i++) {
      this.pages[i].index = i;
    }
    if (window.Storage && window.Storage.savePagesBatch) {
      await window.Storage.savePagesBatch(this.pages);
    } else {
      for (let i = 0; i < this.pages.length; i++) {
        await window.Storage.savePage(this.pages[i]);
      }
    }

    // Reload canvas engine and thumbnails
    await this.canvasEngine.loadPages(this.pages, window.Storage, this.currentPageIndex);
    this.renderThumbnails();
    this.updatePageCounter();
    this.renderPageOverviewGrid();
    this.autoSave();

    this.closeRealignNotesModal();

    const dirText = delta > 0 ? `เดินหน้า +${delta}` : `ถอยหลัง ${delta}`;
    if (window.CustomDialog && window.CustomDialog.toast) {
      window.CustomDialog.toast(`จัดตำแหน่งลายมือสำเร็จ! (เลื่อน${dirText} หน้า) มีปุ่ม Undo ในเครื่องมือ`, 3500);
    }
  }

  async executeSwapNotes(sourceIndex, targetIndex, actionType = 'swap') {
    if (sourceIndex === targetIndex) {
      if (window.CustomDialog && window.CustomDialog.toast) {
        window.CustomDialog.toast('หน้าต้นทางและปลายทางต้องเป็นคนละหน้ากัน');
      } else {
        alert('หน้าต้นทางและปลายทางต้องเป็นคนละหน้ากัน');
      }
      return;
    }
    const srcPage = this.pages[sourceIndex];
    const tgtPage = this.pages[targetIndex];
    if (!srcPage || !tgtPage) return;

    // Snapshot for Undo
    this._notesUndoStack = this._notesUndoStack || [];
    this._notesUndoStack.push(this.pages.map(p => ({
      id: p.id,
      strokes: JSON.parse(JSON.stringify(p.strokes || [])),
      textBoxes: JSON.parse(JSON.stringify(p.textBoxes || [])),
      images: JSON.parse(JSON.stringify(p.images || []))
    })));

    const srcStrokes = JSON.parse(JSON.stringify(srcPage.strokes || []));
    const srcText = JSON.parse(JSON.stringify(srcPage.textBoxes || []));
    const srcImages = JSON.parse(JSON.stringify(srcPage.images || []));

    const tgtStrokes = JSON.parse(JSON.stringify(tgtPage.strokes || []));
    const tgtText = JSON.parse(JSON.stringify(tgtPage.textBoxes || []));
    const tgtImages = JSON.parse(JSON.stringify(tgtPage.images || []));

    if (actionType === 'swap') {
      tgtPage.strokes = srcStrokes;
      tgtPage.textBoxes = srcText;
      tgtPage.images = srcImages;

      srcPage.strokes = tgtStrokes;
      srcPage.textBoxes = tgtText;
      srcPage.images = tgtImages;
    } else if (actionType === 'move') {
      tgtPage.strokes = srcStrokes;
      tgtPage.textBoxes = srcText;
      tgtPage.images = srcImages;

      srcPage.strokes = [];
      srcPage.textBoxes = [];
      srcPage.images = [];
    } else if (actionType === 'merge') {
      tgtPage.strokes = tgtStrokes.concat(srcStrokes);
      tgtPage.textBoxes = tgtText.concat(srcText);
      tgtPage.images = tgtImages.concat(srcImages);

      srcPage.strokes = [];
      srcPage.textBoxes = [];
      srcPage.images = [];
    }

    await window.Storage.savePage(srcPage);
    await window.Storage.savePage(tgtPage);

    await this.canvasEngine.loadPages(this.pages, window.Storage, targetIndex);
    this.renderThumbnails();
    this.updatePageCounter();
    this.renderPageOverviewGrid();
    this.autoSave();

    this.closeRealignNotesModal();

    const actionText = actionType === 'swap' ? 'สลับลายมือ' : (actionType === 'merge' ? 'รวมลายมือ' : 'ย้ายลายมือ');
    if (window.CustomDialog && window.CustomDialog.toast) {
      window.CustomDialog.toast(`${actionText}ระหว่างหน้า ${sourceIndex + 1} กับหน้า ${targetIndex + 1} เรียบร้อย!`, 3200);
    }
  }

  async undoNotesShift() {
    if (!this._notesUndoStack || this._notesUndoStack.length === 0) {
      if (window.CustomDialog && window.CustomDialog.toast) {
        window.CustomDialog.toast('ไม่มีประวัติการย้ายลายมือให้ย้อนกลับ');
      } else {
        alert('ไม่มีประวัติการย้ายลายมือให้ย้อนกลับ');
      }
      return;
    }

    const backup = this._notesUndoStack.pop();
    const modifiedPages = [];
    for (const saved of backup) {
      const page = this.pages.find(p => p.id === saved.id);
      if (page) {
        page.strokes = saved.strokes;
        page.textBoxes = saved.textBoxes;
        page.images = saved.images;
        modifiedPages.push(page);
      }
    }
    if (window.Storage && window.Storage.savePagesBatch) {
      await window.Storage.savePagesBatch(modifiedPages);
    } else {
      for (const p of modifiedPages) {
        await window.Storage.savePage(p);
      }
    }

    await this.canvasEngine.loadPages(this.pages, window.Storage, this.currentPageIndex);
    this.renderThumbnails();
    this.updatePageCounter();
    this.renderPageOverviewGrid();
    this.autoSave();

    this.populateRealignModalSelectors();

    const btnUndo = document.getElementById('btn-realign-undo');
    if (btnUndo) {
      btnUndo.classList.toggle('hidden', this._notesUndoStack.length === 0);
    }

    if (window.CustomDialog && window.CustomDialog.toast) {
      window.CustomDialog.toast('ย้อนกลับการจัดตำแหน่งลายมือเรียบร้อยแล้ว!', 2500);
    }
  }

  renderThumbnails() {
    this.renderPageOverviewGrid();
  }

  highlightActiveThumbnail(pageIndex) {
    // Grid handles active state automatically
  }

  initInputModeToggle() {
    const btnMode = document.getElementById('btn-editor-input-mode');
    const iconMode = document.getElementById('icon-editor-input-mode');
    if (!btnMode || !iconMode) return;

    const updateUI = (isTouch) => {
      if (isTouch) {
        iconMode.className = 'fa-solid fa-hand';
        btnMode.classList.add('active-touch-mode');
        btnMode.title = 'โหมดการเขียน: ใช้นิ้วมือเขียนได้ (Touch Drawing) — คลิกเพื่อสลับเป็นโหมดเฉพาะปากกา';
      } else {
        iconMode.className = 'fa-solid fa-pen-fancy';
        btnMode.classList.remove('active-touch-mode');
        btnMode.title = 'โหมดการเขียน: ปากกา / สไตลัส (Stylus Only) — คลิกเพื่อสลับเป็นโหมดใช้นิ้วมือเขียน';
      }
    };

    // Initial state
    const initialTouch = window.AppSettings ? window.AppSettings.getTouchDrawing() : false;
    updateUI(initialTouch);

    // Click handler
    this.bindInstantTap(btnMode, () => {
      const current = window.AppSettings ? window.AppSettings.getTouchDrawing() : false;
      const next = !current;
      if (window.AppSettings) {
        window.AppSettings.setTouchDrawing(next);
      }
      updateUI(next);
      if (window.CustomDialog && window.CustomDialog.toast) {
        window.CustomDialog.toast(
          next ? '🖐️ เปิดโหมดเขียนด้วยนิ้วมือ (Touch Drawing)' : '✒️ เปิดโหมดเฉพาะปากกาสไตลัส (Stylus Only & Palm Rejection)',
          2200
        );
      }
    });

    // Sync when changed elsewhere (e.g. from Settings Modal)
    window.addEventListener('farmnotes-input-mode-changed', (e) => {
      updateUI(!!e.detail?.touchDrawing);
    });
  }

  initCalculator() {
    const btnCalc = document.getElementById('btn-calculator');
    const calcWidget = document.getElementById('calculator-widget');
    const calcClose = document.getElementById('btn-calc-close');
    const calcCopy = document.getElementById('btn-calc-copy');
    const calcInsert = document.getElementById('btn-calc-insert');
    const dragHandle = document.getElementById('calc-drag-handle');
    const btnDeg = document.getElementById('btn-calc-deg');
    const btnShift = document.getElementById('btn-calc-shift');
    const btnSci = document.getElementById('btn-calc-sci');
    const modeIndicator = document.getElementById('calc-mode-indicator');
    const sciModeBadge = document.getElementById('calc-sci-mode');

    const historyEl = document.getElementById('calc-history');
    const inputEl = document.getElementById('calc-input');

    const btnDock = document.getElementById('btn-calc-dock');
    const editorBody = document.querySelector('.editor-body');
    let isDocked = true; // Default to docked right split screen mode

    if (!btnCalc || !calcWidget) return;

    // Set initial docked state (RIGHT side)
    calcWidget.classList.add('docked-right');
    calcWidget.classList.remove('docked-left');
    if (btnDock) btnDock.classList.add('active');

    this.bindInstantTap(btnCalc, (e) => {
      if (e && e.stopPropagation) e.stopPropagation();
      calcWidget.classList.toggle('hidden');
      const isVisible = !calcWidget.classList.contains('hidden');
      btnCalc.classList.toggle('active', isVisible);
      if (editorBody) {
        editorBody.classList.toggle('calc-docked-right', isVisible && isDocked);
      }
    });

    if (calcClose) {
      calcClose.addEventListener('click', () => {
        calcWidget.classList.add('hidden');
        btnCalc.classList.remove('active');
        if (editorBody) editorBody.classList.remove('calc-docked-right');
      });
    }

    if (btnDock) {
      btnDock.addEventListener('click', () => {
        isDocked = !isDocked;
        btnDock.classList.toggle('active', isDocked);
        calcWidget.classList.toggle('docked-right', isDocked);
        if (editorBody) {
          editorBody.classList.toggle('calc-docked-right', isDocked && !calcWidget.classList.contains('hidden'));
        }
        if (!isDocked) {
          calcWidget.style.left = 'auto';
          calcWidget.style.top = '75px';
          calcWidget.style.right = '25px';
        }
        if (typeof playFeedback === 'function') playFeedback('toggle');
      });
    }

    // ── Audio & Haptic Feedback Engine for Calculator ─────────────
    const btnSound = document.getElementById('btn-calc-sound');
    let isFeedbackEnabled = localStorage.getItem('farmnotes_calc_feedback') !== 'false'; // default on

    let audioCtx = null;
    const getAudioCtx = () => {
      if (!audioCtx) {
        const AudioClass = window.AudioContext || window.webkitAudioContext;
        if (AudioClass) audioCtx = new AudioClass();
      }
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume();
      }
      return audioCtx;
    };

    const playFeedback = (type = 'num') => {
      if (!isFeedbackEnabled) return;

      // 1. Haptic Vibration (iOS / Android / mobile browsers)
      if (navigator.vibrate) {
        try {
          if (type === 'equals') {
            navigator.vibrate([15, 30, 25]);
          } else if (type === 'clear') {
            navigator.vibrate(25);
          } else if (type === 'operator') {
            navigator.vibrate(18);
          } else if (type === 'error') {
            navigator.vibrate([40, 30, 40]);
          } else {
            navigator.vibrate(12); // subtle, realistic micro-tick
          }
        } catch (_) {}
      }

      // 2. High-Fidelity Web Audio Synthesizer (Zero-latency realistic mechanical click)
      try {
        const ctx = getAudioCtx();
        if (!ctx) return;
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.connect(gain);
        gain.connect(ctx.destination);

        if (type === 'equals') {
          // Melodic double-tone chime when solution is calculated
          osc.type = 'sine';
          osc.frequency.setValueAtTime(523.25, now); // C5
          osc.frequency.exponentialRampToValueAtTime(783.99, now + 0.05); // G5
          gain.gain.setValueAtTime(0.18, now);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
          osc.start(now);
          osc.stop(now + 0.12);
        } else if (type === 'clear') {
          // Soft downward sweep click for clear/backspace
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(450, now);
          osc.frequency.exponentialRampToValueAtTime(140, now + 0.04);
          gain.gain.setValueAtTime(0.15, now);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
          osc.start(now);
          osc.stop(now + 0.05);
        } else if (type === 'operator') {
          // Crisp snappy metallic click for operators
          osc.type = 'sine';
          osc.frequency.setValueAtTime(1200, now);
          osc.frequency.exponentialRampToValueAtTime(280, now + 0.022);
          gain.gain.setValueAtTime(0.13, now);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.025);
          osc.start(now);
          osc.stop(now + 0.025);
        } else if (type === 'func') {
          // Techy medium blip
          osc.type = 'sine';
          osc.frequency.setValueAtTime(1050, now);
          osc.frequency.exponentialRampToValueAtTime(350, now + 0.02);
          gain.gain.setValueAtTime(0.12, now);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.022);
          osc.start(now);
          osc.stop(now + 0.022);
        } else if (type === 'toggle') {
          // Soft toggle click
          osc.type = 'sine';
          osc.frequency.setValueAtTime(800, now);
          osc.frequency.exponentialRampToValueAtTime(300, now + 0.015);
          gain.gain.setValueAtTime(0.11, now);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
          osc.start(now);
          osc.stop(now + 0.018);
        } else if (type === 'error') {
          // Low buzzing error tone
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(160, now);
          gain.gain.setValueAtTime(0.15, now);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.1);
          osc.start(now);
          osc.stop(now + 0.1);
        } else {
          // Standard number key: crisp, pleasant tactile tap
          osc.type = 'sine';
          osc.frequency.setValueAtTime(880, now);
          osc.frequency.exponentialRampToValueAtTime(180, now + 0.016);
          gain.gain.setValueAtTime(0.12, now);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
          osc.start(now);
          osc.stop(now + 0.018);
        }
      } catch (_) {}
    };

    // Toggle sound & haptic button UI and persistence
    // Toggle sound & haptic button UI and persistence
    if (btnSound) {
      const updateSoundUI = () => {
        btnSound.classList.toggle('active', isFeedbackEnabled);
        btnSound.innerHTML = isFeedbackEnabled
          ? '<i class="fa-solid fa-volume-high"></i> <span>เสียงและการสั่น: เปิด</span>'
          : '<i class="fa-solid fa-volume-xmark"></i> <span>เสียงและการสั่น: ปิด</span>';
        btnSound.title = isFeedbackEnabled ? 'ปิดเสียงและสั่น' : 'เปิดเสียงและสั่น';
      };
      updateSoundUI();

      btnSound.addEventListener('click', (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        isFeedbackEnabled = !isFeedbackEnabled;
        localStorage.setItem('farmnotes_calc_feedback', isFeedbackEnabled ? 'true' : 'false');
        updateSoundUI();
        if (isFeedbackEnabled) {
          playFeedback('equals');
          if (window.CustomDialog) window.CustomDialog.toast('เปิดเสียงและการสั่นเครื่องคิดเลขแล้ว');
        } else {
          if (window.CustomDialog) window.CustomDialog.toast('ปิดเสียงและการสั่นเครื่องคิดเลขแล้ว');
        }
      });
    }

    // ── Dropdown Menu (More Options: Copy, Insert, Sound) ─────────
    const btnMore = document.getElementById('btn-calc-more');
    const moreMenu = document.getElementById('calc-more-menu');
    if (btnMore && moreMenu) {
      btnMore.addEventListener('click', (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        moreMenu.classList.toggle('hidden');
        if (typeof playFeedback === 'function') playFeedback('toggle');
      });

      document.addEventListener('click', (e) => {
        if (!e.target.closest('.calc-menu-container')) {
          moreMenu.classList.add('hidden');
        }
      });

      moreMenu.querySelectorAll('.calc-dropdown-item').forEach(item => {
        item.addEventListener('click', () => {
          moreMenu.classList.add('hidden');
        });
      });
    }

    // Tap on display result to quick copy
    if (inputEl) {
      inputEl.style.cursor = 'pointer';
      inputEl.title = 'แตะเพื่อคัดลอกผลลัพธ์';
      inputEl.addEventListener('click', () => {
        if (calcCopy) calcCopy.click();
      });
    }


    // ── Tab Switching & Unit Converter Logic ─────────────────────
    const tabCalc = document.getElementById('tab-calc');
    const tabConverter = document.getElementById('tab-converter');
    const tabEquation = document.getElementById('tab-equation');
    const tabAiSolve = document.getElementById('tab-ai-solve');
    const calcBodyWrapper = document.getElementById('calc-body-wrapper');
    const sciKeypad = calcWidget.querySelector('.sci-keypad-8');
    const unitConverterPanel = document.getElementById('unit-converter-panel');
    const equationSolverPanel = document.getElementById('equation-solver-panel');
    const aiSolverPanel = document.getElementById('ai-solver-panel');

    const unitCategories = {
      length: {
        units: {
          m: { name: 'm (เมตร)', factor: 1 },
          km: { name: 'km (กิโลเมตร)', factor: 1000 },
          cm: { name: 'cm (เซนติเมตร)', factor: 0.01 },
          mm: { name: 'mm (มิลลิเมตร)', factor: 0.001 },
          mile: { name: 'mile (ไมล์)', factor: 1609.344 },
          yard: { name: 'yard (หลา)', factor: 0.9144 },
          ft: { name: 'ft (ฟุต)', factor: 0.3048 },
          in: { name: 'in (นิ้ว)', factor: 0.0254 }
        },
        defaultFrom: 'm', defaultTo: 'km'
      },
      mass: {
        units: {
          kg: { name: 'kg (กิโลกรัม)', factor: 1000 },
          g: { name: 'g (กรัม)', factor: 1 },
          mg: { name: 'mg (มิลลิกรัม)', factor: 0.001 },
          lb: { name: 'lb (ปอนด์)', factor: 453.59237 },
          oz: { name: 'oz (ออนซ์)', factor: 28.34952 },
          ton: { name: 'ton (เมตริกตัน)', factor: 1000000 }
        },
        defaultFrom: 'kg', defaultTo: 'g'
      },
      temp: {
        units: {
          c: { name: '°C (เซลเซียส)' },
          f: { name: '°F (ฟาเรนไฮต์)' },
          k: { name: 'K (เคลวิน)' }
        },
        defaultFrom: 'c', defaultTo: 'f'
      },
      area: {
        units: {
          sqm: { name: 'm² (ตร.ม.)', factor: 1 },
          sqkm: { name: 'km² (ตร.กม.)', factor: 1000000 },
          rai: { name: 'ไร่ (Rai)', factor: 1600 },
          ngan: { name: 'งาน (Ngan)', factor: 400 },
          sqwa: { name: 'ตร.วา (Sq. Wa)', factor: 4 },
          sqft: { name: 'ft² (ตร.ฟุต)', factor: 0.092903 },
          acre: { name: 'acre (เอเคอร์)', factor: 4046.856 }
        },
        defaultFrom: 'rai', defaultTo: 'sqm'
      },
      volume: {
        units: {
          l: { name: 'L (ลิตร)', factor: 1 },
          ml: { name: 'mL (มิลลิลิตร)', factor: 0.001 },
          m3: { name: 'm³ (ลบ.ม.)', factor: 1000 },
          gal: { name: 'gal (แกลลอน)', factor: 3.78541 },
          cup: { name: 'cup (ถ้วยตวง)', factor: 0.24 }
        },
        defaultFrom: 'l', defaultTo: 'ml'
      },
      data: {
        units: {
          b: { name: 'B (ไบต์)', factor: 1 },
          kb: { name: 'KB (กิโลไบต์)', factor: 1024 },
          mb: { name: 'MB (เมกะไบต์)', factor: 1048576 },
          gb: { name: 'GB (กิกะไบต์)', factor: 1073741824 },
          tb: { name: 'TB (เทระไบต์)', factor: 1099511627776 }
        },
        defaultFrom: 'mb', defaultTo: 'gb'
      },
      time: {
        units: {
          sec: { name: 'วินาที (Sec)', factor: 1 },
          min: { name: 'นาที (Min)', factor: 60 },
          hour: { name: 'ชั่วโมง (Hour)', factor: 3600 },
          day: { name: 'วัน (Day)', factor: 86400 }
        },
        defaultFrom: 'hour', defaultTo: 'min'
      }
    };

    const categorySelect = document.getElementById('unit-category-select');
    const fromSelect = document.getElementById('unit-from-select');
    const toSelect = document.getElementById('unit-to-select');
    const fromValInput = document.getElementById('unit-from-val');
    const toValInput = document.getElementById('unit-to-val');
    const btnUnitSwap = document.getElementById('btn-unit-swap');
    const btnUnitCopy = document.getElementById('btn-unit-copy');
    const btnUnitInsert = document.getElementById('btn-unit-insert');

    const populateUnitDropdowns = () => {
      if (!categorySelect || !fromSelect || !toSelect) return;
      const catKey = categorySelect.value || 'length';
      const cat = unitCategories[catKey];
      if (!cat) return;

      fromSelect.innerHTML = '';
      toSelect.innerHTML = '';

      Object.keys(cat.units).forEach(key => {
        const u = cat.units[key];
        fromSelect.add(new Option(u.name, key));
        toSelect.add(new Option(u.name, key));
      });

      fromSelect.value = cat.defaultFrom;
      toSelect.value = cat.defaultTo;
    };

    const runUnitConversion = () => {
      if (!categorySelect || !fromSelect || !toSelect || !fromValInput || !toValInput) return;
      const catKey = categorySelect.value;
      const cat = unitCategories[catKey];
      if (!cat) return;

      const fromKey = fromSelect.value;
      const toKey = toSelect.value;
      const val = parseFloat(fromValInput.value) || 0;

      let res = 0;
      if (catKey === 'temp') {
        if (fromKey === toKey) res = val;
        else if (fromKey === 'c' && toKey === 'f') res = val * 9 / 5 + 32;
        else if (fromKey === 'f' && toKey === 'c') res = (val - 32) * 5 / 9;
        else if (fromKey === 'c' && toKey === 'k') res = val + 273.15;
        else if (fromKey === 'k' && toKey === 'c') res = val - 273.15;
        else if (fromKey === 'f' && toKey === 'k') res = (val - 32) * 5 / 9 + 273.15;
        else if (fromKey === 'k' && toKey === 'f') res = (val - 273.15) * 9 / 5 + 32;
      } else {
        const fromUnit = cat.units[fromKey];
        const toUnit = cat.units[toKey];
        if (fromUnit && toUnit) {
          const baseVal = val * fromUnit.factor;
          res = baseVal / toUnit.factor;
        }
      }

      if (Math.abs(res) < 1e-6 && res !== 0) {
        toValInput.value = res.toExponential(4);
      } else {
        toValInput.value = String(Math.round(res * 1e8) / 1e8);
      }

      const formulaEl = document.getElementById('unit-result-formula');
      if (formulaEl && fromSelect.options[fromSelect.selectedIndex] && toSelect.options[toSelect.selectedIndex]) {
        const fromText = fromSelect.options[fromSelect.selectedIndex].text.split(' ')[0];
        const toText = toSelect.options[toSelect.selectedIndex].text.split(' ')[0];
        formulaEl.innerText = `${val} ${fromText} = ${toValInput.value} ${toText}`;
      }
    };

    // ── Tab Switching (4 Tabs: Calc, Converter, Equation, AI Scan) ───────
    const switchCalcTab = (activeTab) => {
      [tabCalc, tabConverter, tabEquation, tabAiSolve].forEach(t => t && t.classList.remove('active'));
      if (activeTab) activeTab.classList.add('active');
      if (typeof playFeedback === 'function') playFeedback('toggle');

      if (activeTab === tabCalc) {
        if (calcBodyWrapper) calcBodyWrapper.classList.remove('hidden');
        if (sciKeypad) sciKeypad.classList.remove('hidden');
        if (unitConverterPanel) unitConverterPanel.classList.add('hidden');
        if (equationSolverPanel) equationSolverPanel.classList.add('hidden');
        if (aiSolverPanel) aiSolverPanel.classList.add('hidden');
      } else if (activeTab === tabConverter) {
        if (calcBodyWrapper) calcBodyWrapper.classList.add('hidden');
        if (sciKeypad) sciKeypad.classList.add('hidden');
        if (unitConverterPanel) unitConverterPanel.classList.remove('hidden');
        if (equationSolverPanel) equationSolverPanel.classList.add('hidden');
        if (aiSolverPanel) aiSolverPanel.classList.add('hidden');
        runUnitConversion();
      } else if (activeTab === tabEquation) {
        if (calcBodyWrapper) calcBodyWrapper.classList.add('hidden');
        if (sciKeypad) sciKeypad.classList.add('hidden');
        if (unitConverterPanel) unitConverterPanel.classList.add('hidden');
        if (equationSolverPanel) equationSolverPanel.classList.remove('hidden');
        if (aiSolverPanel) aiSolverPanel.classList.add('hidden');
        if (btnEqSolve) btnEqSolve.click();
      } else if (activeTab === tabAiSolve) {
        if (calcBodyWrapper) calcBodyWrapper.classList.add('hidden');
        if (sciKeypad) sciKeypad.classList.add('hidden');
        if (unitConverterPanel) unitConverterPanel.classList.add('hidden');
        if (equationSolverPanel) equationSolverPanel.classList.add('hidden');
        if (aiSolverPanel) aiSolverPanel.classList.remove('hidden');
      }
    };

    if (tabCalc) tabCalc.addEventListener('click', () => switchCalcTab(tabCalc));
    if (tabConverter) tabConverter.addEventListener('click', () => switchCalcTab(tabConverter));
    if (tabEquation) tabEquation.addEventListener('click', () => switchCalcTab(tabEquation));
    if (tabAiSolve) tabAiSolve.addEventListener('click', () => switchCalcTab(tabAiSolve));

    // ── AI Photo-Solve (Crop Region -> Gemini API Fallback Chain) ────────────
    const aiApiKeyInput = document.getElementById('ai-api-key-input');
    const btnAiToggleKey = document.getElementById('btn-ai-toggle-key');
    const btnAiCropCanvas = document.getElementById('btn-ai-crop-canvas');
    const btnAiPickImage = document.getElementById('btn-ai-pick-image');
    const aiImageInput = document.getElementById('ai-image-input');
    const aiCropPreviewWrap = document.getElementById('ai-crop-preview-wrap');
    const aiCropPreview = document.getElementById('ai-crop-preview');
    const aiSolverStatus = document.getElementById('ai-solver-status');
    const aiUsedModel = document.getElementById('ai-used-model');
    const aiHighlightAnswer = document.getElementById('ai-highlight-answer');
    const aiStepsContainer = document.getElementById('ai-steps-container');
    const btnAiToCalc = document.getElementById('btn-ai-to-calc');
    const btnAiCopy = document.getElementById('btn-ai-copy');
    const btnAiInsert = document.getElementById('btn-ai-insert');

    const GEMINI_SOLVE_MODELS = [
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-3.8-flash',
      'gemini-3.6-flash',
      'gemini-4-hydrogen',
      'gemini-2.5-flash-lite',
      'gemini-2.5-flash'
    ];
    let lastAiNumericResult = '';
    let lastAiFullText = '';

    if (aiApiKeyInput) {
      try {
        const savedKey = localStorage.getItem('farmnotes_gemini_api_key') || '';
        if (savedKey) aiApiKeyInput.value = savedKey;
      } catch (e) {}
      aiApiKeyInput.addEventListener('input', () => {
        try { localStorage.setItem('farmnotes_gemini_api_key', aiApiKeyInput.value.trim()); } catch (e) {}
      });
    }

    if (btnAiToggleKey && aiApiKeyInput) {
      btnAiToggleKey.addEventListener('click', () => {
        aiApiKeyInput.type = aiApiKeyInput.type === 'password' ? 'text' : 'password';
        btnAiToggleKey.innerHTML = aiApiKeyInput.type === 'password'
          ? '<i class="fa-regular fa-eye"></i>'
          : '<i class="fa-regular fa-eye-slash"></i>';
      });
    }

    const solveImageWithGemini = async (dataUrl) => {
      const apiKey = (aiApiKeyInput ? aiApiKeyInput.value : '').trim();
      if (!apiKey) {
        if (aiSolverStatus) {
          aiSolverStatus.style.color = '#EF4444';
          aiSolverStatus.textContent = 'กรุณาวาง Gemini API Key ก่อน';
        }
        return;
      }

      if (aiCropPreview && aiCropPreviewWrap) {
        aiCropPreview.src = dataUrl;
        aiCropPreviewWrap.classList.remove('hidden');
      }

      const m = String(dataUrl).match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (!m) {
        if (aiSolverStatus) aiSolverStatus.textContent = 'ไฟล์ภาพไม่ถูกต้อง';
        return;
      }
      const mimeType = m[1];
      const base64Data = m[2];

      if (aiSolverStatus) {
        aiSolverStatus.style.color = '#0EA5E9';
        aiSolverStatus.textContent = 'กำลังส่งภาพให้ AI คำนวณ...';
      }
      if (aiUsedModel) aiUsedModel.textContent = 'กำลังคิด...';

      const prompt = [
        'อ่านโจทย์คณิตศาสตร์หรือวิทยาศาสตร์ในภาพนี้ แล้วคำนวณหาคำตอบที่ถูกต้อง',
        'ตอบกลับเป็น JSON เท่านั้น ในรูปแบบ:',
        '{"answer":"คำตอบสุดท้ายสั้นๆ เช่น 12.5 หรือ x = 4","numeric":"ตัวเลขคำตอบล้วนถ้าเป็นตัวเลขเดี่ยว เช่น 12.5 ถ้าไม่ใช่ให้เว้นว่าง","steps":"อธิบายวิธีคิดทีละขั้นแบบสั้นกระชับภาษาไทย"}'
      ].join('\n');

      let failure = 'ไม่สามารถอ่านคำตอบจากโมเดลได้';
      for (const model of GEMINI_SOLVE_MODELS) {
        try {
          if (aiSolverStatus) aiSolverStatus.textContent = `กำลังลองโมเดล ${model}...`;
          const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
          const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            body: JSON.stringify({
              contents: [{
                parts: [
                  { text: prompt },
                  { inline_data: { mime_type: mimeType, data: base64Data } }
                ]
              }],
              generationConfig: { temperature: 0.2, responseMimeType: 'application/json' }
            })
          });

          if (!res.ok) {
            failure = res.status === 401 || res.status === 403 ? 'API Key ไม่ถูกต้องหรือไม่มีสิทธิ์ใช้งาน'
              : res.status === 429 ? 'เกินโควตา Gemini API กรุณาลองอีกครั้งภายหลัง'
              : `Gemini API ตอบกลับ HTTP ${res.status} (${model})`;
            if (res.status === 401 || res.status === 403 || res.status === 429) break;
            continue;
          }
          const data = await res.json();
          const rawText = (data.candidates?.[0]?.content?.parts || []).map(part => part.text || '').join('').trim();
          if (!rawText) {
            failure = `โมเดล ${model} ไม่ส่งคำตอบ${data.candidates?.[0]?.finishReason ? ` (${data.candidates[0].finishReason})` : ''}`;
            continue;
          }

          let parsed = null;
          try {
            const cleaned = rawText.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
            parsed = JSON.parse(cleaned);
          } catch (e) {
            const jsonMatch = rawText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
              try { parsed = JSON.parse(jsonMatch[0]); } catch (e2) {}
            }
          }

          const answerText = (parsed && parsed.answer) ? String(parsed.answer) : rawText.trim();
          const stepsText = (parsed && parsed.steps) ? String(parsed.steps) : '';
          const numeric = (parsed && parsed.numeric) ? String(parsed.numeric).trim() : '';
          lastAiNumericResult = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(numeric) ? numeric : '';
          if (!lastAiNumericResult && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(answerText.trim())) lastAiNumericResult = answerText.trim();
          lastAiFullText = stepsText ? `คำตอบ: ${answerText}\n\n${stepsText}` : `คำตอบ: ${answerText}`;

          if (aiUsedModel) aiUsedModel.textContent = model;
          if (aiHighlightAnswer) aiHighlightAnswer.textContent = answerText;
          if (aiStepsContainer) aiStepsContainer.textContent = stepsText;
          if (aiSolverStatus) {
            aiSolverStatus.style.color = '#10B981';
            aiSolverStatus.textContent = 'คำนวณสำเร็จ!';
          }
          if (typeof playFeedback === 'function') playFeedback('equals');
          return;
        } catch (err) {
          failure = `เชื่อมต่อ Gemini API ไม่สำเร็จ: ${err.message || 'เครือข่ายขัดข้อง'}`;
        }
      }

      if (aiUsedModel) aiUsedModel.textContent = 'ไม่สำเร็จ';
      if (aiSolverStatus) {
        aiSolverStatus.style.color = '#EF4444';
        aiSolverStatus.textContent = failure;
      }
      if (typeof playFeedback === 'function') playFeedback('error');
    };

    const startCanvasRegionCrop = () => {
      if (!this.canvasEngine || !this.canvasEngine.pageViews || !this.canvasEngine.pageViews.length) {
        if (aiSolverStatus) {
          aiSolverStatus.style.color = '#EF4444';
          aiSolverStatus.textContent = 'ไม่พบหน้ากระดาษที่เปิดอยู่';
        }
        return;
      }

      const wasHidden = calcWidget.classList.contains('hidden');
      calcWidget.classList.add('hidden');

      const overlay = document.createElement('div');
      overlay.style.cssText = 'position:fixed;inset:0;z-index:100080;background:rgba(2,6,23,0.35);cursor:crosshair;touch-action:none;user-select:none;';

      const banner = document.createElement('div');
      banner.style.cssText = 'position:fixed;top:14px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,0.94);color:#F8FAFC;padding:8px 14px;border-radius:999px;font-size:13px;font-weight:600;display:flex;align-items:center;gap:10px;border:1px solid rgba(56,189,248,0.4);box-shadow:0 8px 24px rgba(0,0,0,0.4);';
      banner.innerHTML = '<span>ลากครอบโจทย์บนหน้ากระดาษ</span><button type="button" style="border:none;background:#EF4444;color:#fff;border-radius:999px;padding:3px 10px;font-size:12px;cursor:pointer;">ยกเลิก</button>';
      overlay.appendChild(banner);

      const selBox = document.createElement('div');
      selBox.style.cssText = 'position:fixed;border:2px solid #38BDF8;background:rgba(56,189,248,0.16);border-radius:6px;display:none;pointer-events:none;box-shadow:0 0 0 9999px rgba(2,6,23,0.28);';
      overlay.appendChild(selBox);

      document.body.appendChild(overlay);

      let dragging = false;
      let sx = 0, sy = 0, cx = 0, cy = 0;

      const cleanup = () => {
        overlay.remove();
        document.removeEventListener('keydown', onKey);
        if (!wasHidden) calcWidget.classList.remove('hidden');
      };

      const onKey = (e) => {
        if (e.key === 'Escape') cleanup();
      };
      document.addEventListener('keydown', onKey);

      banner.querySelector('button').addEventListener('click', (e) => {
        e.stopPropagation();
        cleanup();
      });

      overlay.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        e.preventDefault();
        dragging = true;
        sx = cx = e.clientX;
        sy = cy = e.clientY;
        selBox.style.display = 'block';
        selBox.style.left = sx + 'px';
        selBox.style.top = sy + 'px';
        selBox.style.width = '0px';
        selBox.style.height = '0px';
        try { overlay.setPointerCapture(e.pointerId); } catch (err) {}
      });

      overlay.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        e.preventDefault();
        cx = e.clientX;
        cy = e.clientY;
        const x = Math.min(sx, cx);
        const y = Math.min(sy, cy);
        const w = Math.abs(cx - sx);
        const h = Math.abs(cy - sy);
        selBox.style.left = x + 'px';
        selBox.style.top = y + 'px';
        selBox.style.width = w + 'px';
        selBox.style.height = h + 'px';
      });

      overlay.addEventListener('pointerup', () => {
        if (!dragging) return;
        dragging = false;
        const rx = Math.min(sx, cx);
        const ry = Math.min(sy, cy);
        const rw = Math.abs(cx - sx);
        const rh = Math.abs(cy - sy);
        cleanup();
        if (rw < 14 || rh < 14) return;

        const scale = Math.min(2.5, Math.max(1.5, window.devicePixelRatio || 2));
        const out = document.createElement('canvas');
        out.width = Math.round(rw * scale);
        out.height = Math.round(rh * scale);
        const ctx = out.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, out.width, out.height);

        for (const v of this.canvasEngine.pageViews) {
          if (!v || !v.container) continue;
          const rect = v.container.getBoundingClientRect();
          if (rect.right < rx || rect.left > rx + rw || rect.bottom < ry || rect.top > ry + rh) continue;

          const ix = Math.max(rx, rect.left);
          const iy = Math.max(ry, rect.top);
          const ir = Math.min(rx + rw, rect.right);
          const ib = Math.min(ry + rh, rect.bottom);
          const iw = ir - ix;
          const ih = ib - iy;
          if (iw <= 0 || ih <= 0) continue;

          const dx = (ix - rx) * scale;
          const dy = (iy - ry) * scale;
          const dw = iw * scale;
          const dh = ih * scale;

          const drawLayer = (can) => {
            if (!can) return;
            const sxRatio = can.width / rect.width;
            const syRatio = can.height / rect.height;
            try {
              ctx.drawImage(
                can,
                (ix - rect.left) * sxRatio,
                (iy - rect.top) * syRatio,
                iw * sxRatio,
                ih * syRatio,
                dx, dy, dw, dh
              );
            } catch (e) {}
          };

          drawLayer(v.bgCanvas);
          if (v.imageOverlays) {
            const imgs = v.imageOverlays.querySelectorAll('img');
            imgs.forEach(img => {
              try {
                const iRect = img.getBoundingClientRect();
                const ox = Math.max(ix, iRect.left);
                const oy = Math.max(iy, iRect.top);
                const or = Math.min(ir, iRect.right);
                const ob = Math.min(ib, iRect.bottom);
                if (or > ox && ob > oy) {
                  const nW = img.naturalWidth || iRect.width;
                  const nH = img.naturalHeight || iRect.height;
                  ctx.drawImage(
                    img,
                    ((ox - iRect.left) / iRect.width) * nW,
                    ((oy - iRect.top) / iRect.height) * nH,
                    ((or - ox) / iRect.width) * nW,
                    ((ob - oy) / iRect.height) * nH,
                    (ox - rx) * scale,
                    (oy - ry) * scale,
                    (or - ox) * scale,
                    (ob - oy) * scale
                  );
                }
              } catch (e) {}
            });
          }
          drawLayer(v.strokeCanvas);
          if (v.textOverlays) {
            v.textOverlays.querySelectorAll('.text-box-element').forEach(el => {
              const text = el.querySelector('textarea')?.value ?? el.textContent;
              if (!text || text === 'พิมพ์ข้อความที่นี่...') return;
              const box = el.getBoundingClientRect();
              if (box.right <= ix || box.left >= ir || box.bottom <= iy || box.top >= ib) return;
              const style = getComputedStyle(el);
              const fontSize = parseFloat(style.fontSize) || 18;
              ctx.save();
              ctx.beginPath();
              ctx.rect(dx, dy, dw, dh);
              ctx.clip();
              ctx.fillStyle = style.color;
              ctx.font = `${style.fontWeight} ${fontSize * scale}px ${style.fontFamily}`;
              ctx.textBaseline = 'top';
              text.split('\n').forEach((line, index) => {
                ctx.fillText(line, (box.left - rx + 8) * scale, (box.top - ry + 4 + index * fontSize * 1.4) * scale);
              });
              ctx.restore();
            });
          }
        }

        const dataUrl = out.toDataURL('image/png');
        solveImageWithGemini(dataUrl);
      });
    };

    if (btnAiCropCanvas) {
      btnAiCropCanvas.addEventListener('click', () => startCanvasRegionCrop());
    }
    if (btnAiPickImage && aiImageInput) {
      btnAiPickImage.addEventListener('click', () => aiImageInput.click());
      aiImageInput.addEventListener('change', (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = () => solveImageWithGemini(reader.result);
        reader.readAsDataURL(f);
        aiImageInput.value = '';
      });
    }
    document.addEventListener('paste', (e) => {
      if (calcWidget.classList.contains('hidden') || !aiSolverPanel || aiSolverPanel.classList.contains('hidden')) return;
      const files = e.clipboardData && e.clipboardData.files;
      if (files && files.length && files[0].type.startsWith('image/')) {
        const reader = new FileReader();
        reader.onload = () => solveImageWithGemini(reader.result);
        reader.readAsDataURL(files[0]);
      }
    });
    if (btnAiCopy) {
      btnAiCopy.addEventListener('click', async () => {
        const txt = lastAiFullText || (aiHighlightAnswer ? aiHighlightAnswer.textContent : '');
        if (!txt) return;
        try {
          await navigator.clipboard.writeText(txt);
          if (window.CustomDialog) window.CustomDialog.toast('คัดลอกคำตอบแล้ว');
        } catch (e) {}
      });
    }
    if (btnAiInsert) {
      btnAiInsert.addEventListener('click', () => {
        const view = this.canvasEngine && this.canvasEngine.pageViews[this.currentPageIndex];
        const txt = lastAiFullText || (aiHighlightAnswer ? aiHighlightAnswer.textContent : '');
        if (!view || !txt) return;
        if (!view.pageData.textBoxes) view.pageData.textBoxes = [];
        view.pageData.textBoxes.push({
          id: `t-${Date.now()}`,
          x: (view.width / 2) - 120,
          y: (view.height / 2) - 40,
          text: txt,
          fontSize: 20,
          color: window.ToolState.color || '#1C1C1E'
        });
        this.canvasEngine.renderPageTextOverlays(view);
        this.handlePageModified(this.currentPageIndex);
        if (window.CustomDialog) window.CustomDialog.toast('แทรกคำตอบลงในโน้ตแล้ว');
      });
    }

    // ── Equation Solver Engine & UI ─────────────────────────────
    const eqSectionSingle = document.getElementById('eq-section-single');
    const eqSectionSys = document.getElementById('eq-section-sys');
    const btnEqTypeSingle = document.getElementById('btn-eq-type-single');
    const btnEqTypeSys = document.getElementById('btn-eq-type-sys');
    const eqInputSingle = document.getElementById('eq-input-single');
    const eqInputSys1 = document.getElementById('eq-input-sys1');
    const eqInputSys2 = document.getElementById('eq-input-sys2');
    const btnEqClearSingle = document.getElementById('btn-eq-clear-single');
    const btnEqSolve = document.getElementById('btn-eq-solve');
    const eqDetectedType = document.getElementById('eq-detected-type');
    const eqHighlightAnswer = document.getElementById('eq-highlight-answer');
    const eqStepsContainer = document.getElementById('eq-steps-container');
    const btnEqCopy = document.getElementById('btn-eq-copy');
    const btnEqInsert = document.getElementById('btn-eq-insert');
    let currentEqSolutionText = '';

    const normalizeMathStr = (str) => {
      if (!str) return '0';
      let s = str.trim();
      s = s.replace(/[\u2010-\u2015\u2212]/g, '-');
      s = s.replace(/×/g, '*');
      s = s.replace(/÷/g, '/');
      s = s.replace(/²/g, '^2').replace(/³/g, '^3');

      // Insert multiplication between number and parenthesis: e.g. 3(x - 2) -> 3*(x - 2)
      s = s.replace(/(\d+)\s*\(/g, '$1*(');

      // Insert multiplication between number and variable/identifier: 2x -> 2*x
      s = s.replace(/(\d+)\s*([a-zA-Z])/g, '$1*$2');

      // Insert multiplication between variable and parenthesis: x(x+1) -> x*(x+1) (except math functions)
      const mathFns = ['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sqrt', 'cbrt', 'log', 'ln', 'abs', 'Math'];
      s = s.replace(/\b([a-zA-Z]+)\s*\(/g, (m, id) => mathFns.includes(id) ? m : `${id}*(`);

      // Parenthesis followed by number/identifier or parenthesis
      s = s.replace(/\)\s*(\d+|[a-zA-Z])/g, ')*$1');
      s = s.replace(/\)\s*\(/g, ')*(');

      // Variable followed by number
      s = s.replace(/([a-zA-Z])\s*(\d+)/g, '$1*$2');

      // Power operator
      s = s.replace(/\^/g, '**');

      // Functions to Math.*
      s = s.replace(/\bsin\(/g, 'Math.sin(');
      s = s.replace(/\bcos\(/g, 'Math.cos(');
      s = s.replace(/\btan\(/g, 'Math.tan(');
      s = s.replace(/\basin\(/g, 'Math.asin(');
      s = s.replace(/\bacos\(/g, 'Math.acos(');
      s = s.replace(/\batan\(/g, 'Math.atan(');
      s = s.replace(/\bsqrt\(/g, 'Math.sqrt(');
      s = s.replace(/\bcbrt\(/g, 'Math.cbrt(');
      s = s.replace(/\blog\(/g, 'Math.log10(');
      s = s.replace(/\bln\(/g, 'Math.log(');
      s = s.replace(/\babs\(/g, 'Math.abs(');
      s = s.replace(/\bpi\b/gi, 'Math.PI');
      s = s.replace(/π/g, 'Math.PI');
      s = s.replace(/\be\b/g, 'Math.E');

      return s;
    };

    const buildEvaluator = (rawEq, vars = ['x']) => {
      let parts = rawEq.split('=');
      let exprStr = '';
      if (parts.length >= 2) {
        let lhs = normalizeMathStr(parts[0]);
        let rhs = normalizeMathStr(parts.slice(1).join('='));
        exprStr = `(${lhs}) - (${rhs})`;
      } else {
        exprStr = normalizeMathStr(rawEq);
      }

      try {
        const fn = new Function(...vars, 'Math', `try { return (${exprStr}); } catch(e){ return NaN; }`);
        return (...args) => fn(...args, Math);
      } catch (err) {
        return null;
      }
    };

    const solveSingleEquation = (rawInput) => {
      if (!rawInput || !rawInput.trim()) {
        return { success: false, error: 'กรุณากรอกสมการ' };
      }

      const f = buildEvaluator(rawInput, ['x']);
      if (!f) return { success: false, error: 'รูปแบบสมการไม่ถูกต้อง' };

      const roundClean = (n) => (Math.abs(n) < 1e-9 ? 0 : Math.round(n * 1e7) / 1e7);

      const c = f(0);
      const f1 = f(1);
      const fm1 = f(-1);

      if (isNaN(c) || isNaN(f1) || isNaN(fm1) || !isFinite(c) || !isFinite(f1) || !isFinite(fm1)) {
        return { success: false, error: 'ไม่สามารถคำนวณสมการนี้ได้' };
      }

      let a = (f1 + fm1 - 2 * c) / 2;
      let b = (f1 - fm1) / 2;

      const f2 = f(2);
      const f3 = f(3);
      const quad2 = 4 * a + 2 * b + c;
      const quad3 = 9 * a + 3 * b + c;

      const isPoly = Math.abs(f2 - quad2) < 1e-4 && Math.abs(f3 - quad3) < 1e-4;

      if (isPoly) {
        a = roundClean(a);
        b = roundClean(b);
        let cClean = roundClean(c);

        if (a === 0) {
          // Linear: bx + c = 0
          if (b === 0) {
            if (cClean === 0) {
              return {
                success: true,
                type: 'สมการเอกลักษณ์ (Identity)',
                shortAnswer: 'มีคำตอบเป็นอนันต์',
                answer: 'สมการเป็นจริงสำหรับทุกจำนวนจริง (Infinite Solutions)',
                steps: [
                  { title: '1. วิเคราะห์สมการ', math: `${rawInput}` },
                  { title: '2. ผลลัพธ์', math: 'ทั้งสองข้างของสมการมีค่าเท่ากันเสมอสำหรับทุกค่า x' }
                ]
              };
            } else {
              return {
                success: true,
                type: 'สมการขัดแย้ง (No Solution)',
                shortAnswer: 'ไม่มีคำตอบ',
                answer: 'สมการไม่มีคำตอบ (No Solution)',
                steps: [
                  { title: '1. วิเคราะห์สมการ', math: `${rawInput}` },
                  { title: '2. ผลลัพธ์', math: `เกิดข้อขัดแย้ง: ${cClean} ≠ 0 ดังนั้นไม่มีค่า x ที่สอดคล้อง` }
                ]
              };
            }
          }

          const root = roundClean(-cClean / b);
          const cSign = cClean >= 0 ? `+ ${cClean}` : `− ${Math.abs(cClean)}`;
          return {
            success: true,
            type: 'สมการเชิงเส้น 1 ตัวแปร',
            shortAnswer: `x = ${root}`,
            answer: `x = ${root}`,
            steps: [
              { title: '1. จัดรูปสมการในรูป ax + b = 0', math: `${b}x ${cSign} = 0` },
              { title: '2. ย้ายข้างพจน์ค่าคงที่', math: `${b}x = ${roundClean(-cClean)}` },
              { title: '3. นำสัมประสิทธิ์ไปหารทั้งสองข้าง', math: `x = (${roundClean(-cClean)}) / (${b})` },
              { title: '4. สรุปคำตอบ', math: `x = ${root}` }
            ]
          };
        } else {
          // Quadratic: ax^2 + bx + c = 0
          const delta = roundClean(b * b - 4 * a * cClean);
          const bSign = b >= 0 ? `+ ${b}` : `− ${Math.abs(b)}`;
          const cSign = cClean >= 0 ? `+ ${cClean}` : `− ${Math.abs(cClean)}`;
          const stdForm = `${a}x² ${bSign}x ${cSign} = 0`;

          if (delta > 0) {
            const sqrtDelta = Math.sqrt(delta);
            const r1 = roundClean((-b + sqrtDelta) / (2 * a));
            const r2 = roundClean((-b - sqrtDelta) / (2 * a));
            return {
              success: true,
              type: 'สมการกำลังสอง (2 รากจริง)',
              shortAnswer: `x = ${r1}, ${r2}`,
              answer: `x₁ = ${r1},  x₂ = ${r2}`,
              steps: [
                { title: '1. จัดรูปสมการมาตรฐาน ax² + bx + c = 0', math: stdForm },
                { title: '2. ระบุสัมประสิทธิ์', math: `a = ${a},  b = ${b},  c = ${cClean}` },
                { title: '3. คำนวณดิสคริมิแนนต์ (Δ = b² − 4ac)', math: `Δ = (${b})² − 4(${a})(${cClean}) = ${delta} > 0` },
                { title: '4. ใช้สูตร x = (−b ± √Δ) / 2a', math: `x = (−(${b}) ± √${delta}) / (2 × ${a})` },
                { title: '5. คำนวณคำตอบทั้งสองค่า', math: `x₁ = ${r1},  x₂ = ${r2}` }
              ]
            };
          } else if (delta === 0) {
            const r = roundClean(-b / (2 * a));
            return {
              success: true,
              type: 'สมการกำลังสอง (รากจริงซ้ำ)',
              shortAnswer: `x = ${r}`,
              answer: `x = ${r} (รากซ้ำ)`,
              steps: [
                { title: '1. จัดรูปสมการมาตรฐาน ax² + bx + c = 0', math: stdForm },
                { title: '2. คำนวณดิสคริมิแนนต์ (Δ = b² − 4ac)', math: `Δ = (${b})² − 4(${a})(${cClean}) = 0` },
                { title: '3. ใช้สูตร x = −b / 2a', math: `x = −(${b}) / (2 × ${a}) = ${r}` }
              ]
            };
          } else {
            const realPart = roundClean(-b / (2 * a));
            const imagPart = roundClean(Math.sqrt(-delta) / (2 * Math.abs(a)));
            const shortAns = `${realPart} ± ${imagPart}i`;
            return {
              success: true,
              type: 'สมการกำลังสอง (รากจำนวนเชิงซ้อน)',
              shortAnswer: `x = ${shortAns}`,
              answer: `x = ${realPart} ± ${imagPart}i`,
              steps: [
                { title: '1. จัดรูปสมการมาตรฐาน ax² + bx + c = 0', math: stdForm },
                { title: '2. คำนวณดิสคริมิแนนต์ (Δ = b² − 4ac)', math: `Δ = (${b})² − 4(${a})(${cClean}) = ${delta} < 0` },
                { title: '3. วิเคราะห์ลักษณะคำตอบ', math: 'Δ < 0 สมการไม่มีคำตอบเป็นจำนวนจริง แต่มีคำตอบเป็นจำนวนเชิงซ้อน' },
                { title: '4. ใช้สูตร x = (−b ± i√|Δ|) / 2a', math: `x = (−(${b}) ± i√${-delta}) / (2 × ${a})` },
                { title: '5. สรุปคำตอบจำนวนเชิงซ้อน', math: `x = ${realPart} ± ${imagPart}i` }
              ]
            };
          }
        }
      }

      // Numerical Search in range [-100, 100]
      const roots = [];
      const stepSize = 0.5;
      let prevX = -100;
      let prevY = f(prevX);

      for (let curX = -99.5; curX <= 100; curX += stepSize) {
        const curY = f(curX);
        if (!isNaN(prevY) && !isNaN(curY)) {
          if (prevY * curY <= 0) {
            let left = prevX, right = curX;
            for (let iter = 0; iter < 40; iter++) {
              const mid = (left + right) / 2;
              const midY = f(mid);
              if (Math.abs(midY) < 1e-9) { left = mid; right = mid; break; }
              if (prevY * midY <= 0) right = mid;
              else left = mid;
            }
            const foundRoot = roundClean((left + right) / 2);
            if (!roots.some(r => Math.abs(r - foundRoot) < 1e-4)) {
              roots.push(foundRoot);
            }
          }
        }
        prevX = curX;
        prevY = curY;
      }

      if (roots.length > 0) {
        return {
          success: true,
          type: 'สมการพหุนาม/ฟังก์ชันทั่วไป (คำนวณเชิงตัวเลข)',
          shortAnswer: `x = ${roots.join(', ')}`,
          answer: `x ≈ ${roots.join(', ')}`,
          steps: [
            { title: '1. จัดรูปสมการในรูป f(x) = 0', math: `f(x) = 0` },
            { title: '2. คำนวณหาค่ารากของสมการด้วยระเบียบวิธีเชิงตัวเลข', math: 'ใช้วิธี Bisection / Newton Refinement ในช่วง [-100, 100]' },
            { title: '3. สรุปคำตอบที่พบ', math: `x ≈ ${roots.join(', ')}` }
          ]
        };
      }

      return {
        success: false,
        error: 'ไม่พบรากของสมการในช่วง [-100, 100] หรือรูปแบบสมการซับซ้อนเกินไป'
      };
    };

    const solveEquationSystem = (raw1, raw2) => {
      if (!raw1 || !raw2) {
        return { success: false, error: 'กรุณากรอกสมการทั้ง 2 สมการ' };
      }

      const getLinearCoeffs = (eqStr) => {
        let parts = eqStr.split('=');
        let exprStr = parts.length >= 2 ? `(${normalizeMathStr(parts[0])}) - (${normalizeMathStr(parts.slice(1).join('='))})` : normalizeMathStr(eqStr);
        try {
          const fn = new Function('x', 'y', 'Math', `try { return (${exprStr}); } catch(e){ return NaN; }`);
          const g = (xVal, yVal) => fn(xVal, yVal, Math);
          const g00 = g(0, 0);
          const a = g(1, 0) - g00;
          const b = g(0, 1) - g00;
          const c = -g00;
          return { a, b, c, valid: !isNaN(a) && !isNaN(b) && !isNaN(c) && isFinite(a) && isFinite(b) && isFinite(c) };
        } catch (e) {
          return { valid: false };
        }
      };

      const eq1 = getLinearCoeffs(raw1);
      const eq2 = getLinearCoeffs(raw2);

      if (!eq1.valid || !eq2.valid) {
        return { success: false, error: 'รูปแบบระบบสมการเชิงเส้นไม่ถูกต้อง (รองรับรูปแบบเชิงเส้น ax + by = c)' };
      }

      const roundClean = (n) => (Math.abs(n) < 1e-9 ? 0 : Math.round(n * 1e7) / 1e7);

      const a1 = roundClean(eq1.a), b1 = roundClean(eq1.b), c1 = roundClean(eq1.c);
      const a2 = roundClean(eq2.a), b2 = roundClean(eq2.b), c2 = roundClean(eq2.c);

      const D = roundClean(a1 * b2 - a2 * b1);
      const Dx = roundClean(c1 * b2 - c2 * b1);
      const Dy = roundClean(a1 * c2 - a2 * c1);

      const std1 = `${a1}x ${b1 >= 0 ? '+ ' + b1 : '− ' + Math.abs(b1)}y = ${c1}`;
      const std2 = `${a2}x ${b2 >= 0 ? '+ ' + b2 : '− ' + Math.abs(b2)}y = ${c2}`;

      if (Math.abs(D) > 1e-9) {
        const x = roundClean(Dx / D);
        const y = roundClean(Dy / D);

        return {
          success: true,
          type: 'ระบบสมการเชิงเส้น 2 ตัวแปร',
          shortAnswer: `x = ${x}, y = ${y}`,
          answer: `x = ${x},  y = ${y}`,
          steps: [
            { title: '1. จัดรูปสมการมาตรฐาน', math: `(1) ${std1}\n(2) ${std2}` },
            { title: '2. คำนวณดีเทอร์มิแนนต์หลัก (D = a₁b₂ − a₂b₁)', math: `D = (${a1})(${b2}) − (${a2})(${b1}) = ${D}` },
            { title: '3. คำนวณ Dx และ Dy', math: `Dx = (${c1})(${b2}) − (${c2})(${b1}) = ${Dx}\nDy = (${a1})(${c2}) − (${a2})(${c1}) = ${Dy}` },
            { title: '4. หาค่าคำตอบ x = Dx / D และ y = Dy / D', math: `x = ${Dx} / ${D} = ${x}\ny = ${Dy} / ${D} = ${y}` }
          ]
        };
      } else {
        if (Math.abs(Dx) < 1e-9 && Math.abs(Dy) < 1e-9) {
          return {
            success: true,
            type: 'ระบบสมการเชิงเส้น 2 ตัวแปร',
            shortAnswer: 'มีคำตอบเป็นอนันต์',
            answer: 'ระบบสมการมีคำตอบเป็นอนันต์ (เส้นตรงทับกัน)',
            steps: [
              { title: '1. สมการทั้งสอง', math: `(1) ${std1}\n(2) ${std2}` },
              { title: '2. ดีเทอร์มิแนนต์', math: `D = 0, Dx = 0, Dy = 0` },
              { title: '3. สรุปผล', math: 'สมการทั้งสองเป็นสมการเดียวกัน จึงมีจุดตัดร่วมกันเป็นอนันต์' }
            ]
          };
        } else {
          return {
            success: true,
            type: 'ระบบสมการเชิงเส้น 2 ตัวแปร',
            shortAnswer: 'ไม่มีคำตอบ',
            answer: 'ระบบสมการไม่มีคำตอบ (เส้นตรงขนานกัน)',
            steps: [
              { title: '1. สมการทั้งสอง', math: `(1) ${std1}\n(2) ${std2}` },
              { title: '2. ดีเทอร์มิแนนต์', math: `D = 0 แต่ Dx หรือ Dy ≠ 0` },
              { title: '3. สรุปผล', math: 'กราฟของสมการทั้งสองเป็นเส้นตรงที่ขนานกัน ไม่ตัดกัน จึงไม่มีคำตอบ' }
            ]
          };
        }
      }
    };

    const renderEquationSolution = (sol) => {
      if (!eqDetectedType || !eqHighlightAnswer || !eqStepsContainer) return;
      if (sol.success) {
        eqDetectedType.innerText = sol.type;
        eqHighlightAnswer.innerText = sol.answer;
        eqStepsContainer.innerHTML = sol.steps.map(s => `
          <div class="eq-step-row">
            <div class="eq-step-title">${s.title}</div>
            <div class="eq-step-math">${s.math.replace(/\n/g, '<br>')}</div>
          </div>
        `).join('');

        currentEqSolutionText = `📐 วิธีแก้สมการ: ${sol.type}\n` +
          `คำตอบ: ${sol.answer}\n\n` +
          sol.steps.map(s => `• ${s.title}:\n  ${s.math}`).join('\n\n');
      } else {
        eqDetectedType.innerText = 'ข้อผิดพลาด';
        eqHighlightAnswer.innerText = sol.error || 'ไม่สามารถแก้สมการได้';
        eqStepsContainer.innerHTML = '';
        currentEqSolutionText = `ข้อผิดพลาด: ${sol.error}`;
      }
    };

    if (btnEqTypeSingle && btnEqTypeSys) {
      btnEqTypeSingle.addEventListener('click', () => {
        btnEqTypeSingle.classList.add('active');
        btnEqTypeSys.classList.remove('active');
        if (eqSectionSingle) eqSectionSingle.classList.remove('hidden');
        if (eqSectionSys) eqSectionSys.classList.add('hidden');
        if (typeof playFeedback === 'function') playFeedback('toggle');
      });

      btnEqTypeSys.addEventListener('click', () => {
        btnEqTypeSys.classList.add('active');
        btnEqTypeSingle.classList.remove('active');
        if (eqSectionSys) eqSectionSys.classList.remove('hidden');
        if (eqSectionSingle) eqSectionSingle.classList.add('hidden');
        if (typeof playFeedback === 'function') playFeedback('toggle');
      });
    }

    if (btnEqClearSingle && eqInputSingle) {
      btnEqClearSingle.addEventListener('click', () => {
        if (typeof playFeedback === 'function') playFeedback('clear');
        eqInputSingle.value = '';
        eqInputSingle.focus();
      });
    }

    if (btnEqSolve) {
      btnEqSolve.addEventListener('click', () => {
        if (typeof playFeedback === 'function') playFeedback('equals');
        const isSys = btnEqTypeSys && btnEqTypeSys.classList.contains('active');
        if (isSys) {
          const eq1 = eqInputSys1 ? eqInputSys1.value : '';
          const eq2 = eqInputSys2 ? eqInputSys2.value : '';
          const sol = solveEquationSystem(eq1, eq2);
          renderEquationSolution(sol);
        } else {
          const eq = eqInputSingle ? eqInputSingle.value : '';
          const sol = solveSingleEquation(eq);
          renderEquationSolution(sol);
        }
      });
    }

    // Attach preset chips
    const eqPresetChips = document.querySelectorAll('.eq-chip');
    eqPresetChips.forEach(chip => {
      chip.addEventListener('click', () => {
        if (typeof playFeedback === 'function') playFeedback('func');
        const eqStr = chip.getAttribute('data-eq');
        if (eqInputSingle) {
          eqInputSingle.value = eqStr;
          if (btnEqTypeSingle) btnEqTypeSingle.click();
          if (btnEqSolve) btnEqSolve.click();
        }
      });
    });

    // Enter key handling in inputs
    [eqInputSingle, eqInputSys1, eqInputSys2].forEach(inp => {
      if (inp) {
        inp.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (btnEqSolve) btnEqSolve.click();
          }
        });
      }
    });

    // Copy Solution
    if (btnEqCopy) {
      btnEqCopy.addEventListener('click', () => {
        if (typeof playFeedback === 'function') playFeedback('func');
        const text = currentEqSolutionText || (eqHighlightAnswer ? eqHighlightAnswer.innerText : '');
        navigator.clipboard.writeText(text);
        window.showToast ? window.showToast('คัดลอกวิธีทำแล้ว') : null;
      });
    }

    // Insert Solution to Notes
    if (btnEqInsert) {
      btnEqInsert.addEventListener('click', () => {
        if (typeof playFeedback === 'function') playFeedback('equals');
        const text = currentEqSolutionText || (eqHighlightAnswer ? eqHighlightAnswer.innerText : '');
        const activeView = window.editorApp && window.editorApp.canvasEngine && window.editorApp.canvasEngine.pageViews[window.editorApp.canvasEngine.activePageIndex];
        if (activeView) {
          window.editorApp.canvasEngine.addTextBox(activeView, 100, 100, text);
          window.showToast ? window.showToast('แทรกลงในโน้ตแล้ว') : null;
        }
      });
    }

    if (categorySelect) {
      categorySelect.addEventListener('change', () => {
        if (typeof playFeedback === 'function') playFeedback('toggle');
        populateUnitDropdowns();
        runUnitConversion();
      });
    }

    const catChips = document.querySelectorAll('.unit-cat-chip');
    catChips.forEach(chip => {
      chip.addEventListener('click', () => {
        if (typeof playFeedback === 'function') playFeedback('toggle');
        catChips.forEach(c => c.classList.remove('active'));
        chip.classList.add('active');
        const catKey = chip.getAttribute('data-cat');
        if (categorySelect) {
          categorySelect.value = catKey;
          populateUnitDropdowns();
          runUnitConversion();
        }
      });
    });

    if (fromSelect) fromSelect.addEventListener('change', () => {
      if (typeof playFeedback === 'function') playFeedback('toggle');
      runUnitConversion();
    });
    if (toSelect) toSelect.addEventListener('change', () => {
      if (typeof playFeedback === 'function') playFeedback('toggle');
      runUnitConversion();
    });
    if (fromValInput) fromValInput.addEventListener('input', runUnitConversion);

    if (btnUnitSwap) {
      btnUnitSwap.addEventListener('click', () => {
        if (typeof playFeedback === 'function') playFeedback('operator');
        const tmp = fromSelect.value;
        fromSelect.value = toSelect.value;
        toSelect.value = tmp;
        runUnitConversion();
      });
    }

    if (btnUnitCopy) {
      btnUnitCopy.addEventListener('click', () => {
        if (typeof playFeedback === 'function') playFeedback('func');
        navigator.clipboard.writeText(toValInput.value);
        window.showToast ? window.showToast('คัดลอกผลลัพธ์แล้ว') : null;
      });
    }

    if (btnUnitInsert) {
      btnUnitInsert.addEventListener('click', () => {
        if (typeof playFeedback === 'function') playFeedback('equals');
        const fromText = fromSelect.options[fromSelect.selectedIndex].text.split(' ')[0];
        const toText = toSelect.options[toSelect.selectedIndex].text.split(' ')[0];
        const resultStr = `${fromValInput.value} ${fromText} = ${toValInput.value} ${toText}`;
        const activeView = window.editorApp && window.editorApp.canvasEngine && window.editorApp.canvasEngine.pageViews[window.editorApp.canvasEngine.activePageIndex];
        if (activeView) {
          window.editorApp.canvasEngine.addTextBox(activeView, 100, 100, resultStr);
          window.showToast ? window.showToast('แทรกลงในโน้ตแล้ว') : null;
        }
      });
    }

    populateUnitDropdowns();

    // Draggable floating widget logic
    if (dragHandle) {
      let isDragging = false;
      let startX = 0, startY = 0;
      let initialLeft = 0, initialTop = 0;

      dragHandle.addEventListener('pointerdown', (e) => {
        if (e.target.closest('.calc-icon-btn')) return;
        e.preventDefault();

        if (isDocked) {
          isDocked = false;
          calcWidget.classList.remove('docked-right', 'docked-left');
          if (editorBody) editorBody.classList.remove('calc-docked-right', 'calc-docked-left');
          if (btnDock) btnDock.classList.remove('active');
        }

        isDragging = true;
        startX = e.clientX;
        startY = e.clientY;

        const rect = calcWidget.getBoundingClientRect();
        initialLeft = rect.left;
        initialTop = rect.top;

        calcWidget.style.right = 'auto';
        calcWidget.style.left = `${initialLeft}px`;
        calcWidget.style.top = `${initialTop}px`;

        try { dragHandle.setPointerCapture(e.pointerId); } catch(err){}
      });

      dragHandle.addEventListener('pointermove', (e) => {
        if (!isDragging) return;
        e.preventDefault();
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;

        const newLeft = Math.max(10, Math.min(window.innerWidth - calcWidget.offsetWidth - 10, initialLeft + dx));
        const newTop = Math.max(50, Math.min(window.innerHeight - calcWidget.offsetHeight - 10, initialTop + dy));

        calcWidget.style.left = `${newLeft}px`;
        calcWidget.style.top = `${newTop}px`;
      });

      const endDrag = (e) => {
        if (!isDragging) return;
        isDragging = false;
        try { dragHandle.releasePointerCapture(e.pointerId); } catch(err){}
      };

      dragHandle.addEventListener('pointerup', endDrag);
      dragHandle.addEventListener('pointercancel', endDrag);
    }

    // Calculator State (Photomath-style AST + Cursor)
    const previewEl = document.getElementById('calc-live-preview');
    const btnCalcLeft = document.getElementById('btn-calc-left');
    const btnCalcRight = document.getElementById('btn-calc-right');
    const btnCalcFrac = document.getElementById('btn-calc-frac');

    let rootNodes = [];
    let cursorStack = [{ node: null, field: null, list: rootNodes, index: 0 }];
    let lastAns = 0;
    let isDegMode = true; // DEG (true) vs RAD (false)
    let isShiftActive = false;
    let isSciMode = false;
    let isFractionMode = false;
    let isEvaluated = false;

    const toFraction = (val, maxDen = 10000) => {
      if (typeof val !== 'number' || !isFinite(val) || isNaN(val)) return null;
      if (Math.abs(val - Math.round(val)) < 1e-11) return String(Math.round(val));
      const sign = val < 0 ? '-' : '';
      const x = Math.abs(val);
      let h1 = 1, h2 = 0, k1 = 0, k2 = 1;
      let b = x;
      for (let i = 0; i < 32; i++) {
        const a = Math.floor(b);
        const h = a * h1 + h2;
        const k = a * k1 + k2;
        if (k > maxDen) break;
        h2 = h1; h1 = h;
        k2 = k1; k1 = k;
        if (Math.abs(x - h1 / k1) < 1e-9) {
          return k1 === 1 ? `${sign}${h1}` : `${sign}${h1}/${k1}`;
        }
        const rem = b - a;
        if (rem < 1e-12) break;
        b = 1 / rem;
      }
      return null;
    };

    const formatNumberResult = (res) => {
      if (typeof res !== 'number') return String(res);
      if (isFractionMode) {
        const frac = toFraction(res);
        if (frac !== null) return frac;
      }
      if (isSciMode) return formatSci(res);
      return String(res);
    };

    const getCur = () => cursorStack[cursorStack.length - 1];

    const resetAst = (nodes = []) => {
      rootNodes = nodes;
      cursorStack = [{ node: null, field: null, list: rootNodes, index: rootNodes.length }];
    };

    const setAstFromString = (str) => {
      const s = String(str ?? '0');
      if (s === '0' || s === '') {
        resetAst([]);
        return;
      }
      const fracMatch = s.match(/^(-?)(\d+)\/(\d+)$/);
      if (fracMatch) {
        const nodes = [];
        if (fracMatch[1]) nodes.push({ type: 'char', value: '−' });
        nodes.push({
          type: 'frac',
          num: fracMatch[2].split('').map(c => ({ type: 'char', value: c })),
          den: fracMatch[3].split('').map(c => ({ type: 'char', value: c }))
        });
        resetAst(nodes);
        return;
      }
      const nodes = [];
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '-') nodes.push({ type: 'char', value: '−' });
        else if (ch === '*') nodes.push({ type: 'char', value: '×' });
        else nodes.push({ type: 'char', value: ch });
      }
      resetAst(nodes);
    };

    const serializeNodes = (nodes) => {
      if (!nodes || !nodes.length) return '';
      return nodes.map(n => {
        if (n.type === 'char') return n.value;
        if (n.type === 'sup') return `^(${serializeNodes(n.exp)})`;
        if (n.type === 'frac') return `((${serializeNodes(n.num)})/(${serializeNodes(n.den)}))`;
        if (n.type === 'sqrt') return `sqrt(${serializeNodes(n.body)})`;
        if (n.type === 'yroot') return `(${serializeNodes(n.deg)}) yroot (${serializeNodes(n.body)})`;
        if (n.type === 'fn') return `${n.name}(${serializeNodes(n.body)})`;
        if (n.type === 'paren') return `(${serializeNodes(n.body)})`;
        return '';
      }).join('');
    };

    const serializePretty = (nodes) => {
      if (!nodes || !nodes.length) return '';
      return nodes.map(n => {
        if (n.type === 'char') return n.value;
        if (n.type === 'sup') {
          const inner = serializePretty(n.exp);
          return `^(${inner})`;
        }
        if (n.type === 'frac') return `${serializePretty(n.num)}/${serializePretty(n.den)}`;
        if (n.type === 'sqrt') return `sqrt(${serializePretty(n.body)})`;
        if (n.type === 'yroot') return `${serializePretty(n.deg) || 'y'} yroot ${serializePretty(n.body)}`;
        if (n.type === 'fn') return `${n.name}(${serializePretty(n.body)})`;
        if (n.type === 'paren') return `(${serializePretty(n.body)})`;
        return '';
      }).join('');
    };

    const formatSci = (valStr) => {
      let num = typeof valStr === 'number' ? valStr : parseFloat(valStr);
      if (isNaN(num) || !isFinite(num)) return String(valStr);
      if (num === 0) return '0';

      const expStr = num.toExponential();
      const parts = expStr.split('e');
      let coeff = parseFloat(parts[0]);
      coeff = Math.round(coeff * 1e8) / 1e8;
      let exp = parseInt(parts[1], 10);
      if (exp === 0) return String(coeff);
      return `${coeff}×10^(${exp})`;
    };

    // Mode Toggles
    if (btnDeg) {
      btnDeg.addEventListener('click', () => {
        isDegMode = !isDegMode;
        btnDeg.innerText = isDegMode ? 'DEG' : 'RAD';
        if (modeIndicator) modeIndicator.innerText = isDegMode ? 'DEG' : 'RAD';
        if (typeof playFeedback === 'function') playFeedback('toggle');
        updateDisplay();
      });
    }

    if (btnShift) {
      btnShift.addEventListener('click', () => {
        isShiftActive = !isShiftActive;
        btnShift.classList.toggle('active', isShiftActive);
        if (typeof playFeedback === 'function') playFeedback('toggle');
        
        // Update Sci Button labels
        calcWidget.querySelectorAll('.btn-sci[data-shift-fn]').forEach(btn => {
          const fn = btn.dataset.fn;
          const shiftFn = btn.getAttribute('data-shift-fn') || btn.dataset.shiftFn;
          if (isShiftActive) {
            if (shiftFn === 'asin') btn.innerHTML = 'sin<sup>-1</sup>';
            else if (shiftFn === 'acos') btn.innerHTML = 'cos<sup>-1</sup>';
            else if (shiftFn === 'atan') btn.innerHTML = 'tan<sup>-1</sup>';
            else if (shiftFn === 'tenx') btn.innerHTML = '10<sup>x</sup>';
            else if (shiftFn === 'expx') btn.innerHTML = 'e<sup>x</sup>';
            else if (shiftFn === 'cbrt') btn.innerHTML = '∛';
            else if (shiftFn === 'yroot') btn.innerHTML = '<sup>y</sup>√x';
            else if (shiftFn === 'cube') btn.innerHTML = 'x<sup>3</sup>';
          } else {
            if (fn === 'sin') btn.innerHTML = 'sin';
            else if (fn === 'cos') btn.innerHTML = 'cos';
            else if (fn === 'tan') btn.innerHTML = 'tan';
            else if (fn === 'log') btn.innerHTML = 'log';
            else if (fn === 'ln') btn.innerHTML = 'ln';
            else if (fn === 'sqrt') btn.innerHTML = '√';
            else if (fn === 'sqr') btn.innerHTML = 'x<sup>2</sup>';
          }
        });
      });
    }

    let renderListRegistry = [];

    const renderNodeList = (list, stackPrefix, showCursor) => {
      const cur = getCur();
      const lid = renderListRegistry.length;
      renderListRegistry.push({ list, stackPrefix });

      const isActiveList = showCursor && cur.list === list;
      let html = '';

      if (list.length === 0) {
        if (stackPrefix.length === 1) {
          html += `<span class="calc-slot-val" data-lid="${lid}" data-idx="0">0</span>`;
          if (isActiveList) html += `<span class="calc-cursor"></span>`;
          return html;
        }
        return `<span class="calc-slot-box${isActiveList ? ' active' : ''}" data-lid="${lid}" data-idx="0">${isActiveList ? '<span class="calc-cursor"></span>' : ''}</span>`;
      }

      for (let i = 0; i <= list.length; i++) {
        if (isActiveList && cur.index === i) {
          html += `<span class="calc-cursor"></span>`;
        }
        if (i === list.length) break;
        const n = list[i];
        const nextIdx = i + 1;

        if (n.type === 'char') {
          const disp = n.value === '*' ? '×' : n.value;
          html += `<span class="calc-tok" data-lid="${lid}" data-idx="${nextIdx}">${disp}</span>`;
        } else if (n.type === 'sup') {
          const subStack = [...stackPrefix, { node: n, field: 'exp', list: n.exp, index: 0 }];
          html += `<sup data-lid="${lid}" data-idx="${nextIdx}">${renderNodeList(n.exp, subStack, showCursor)}</sup>`;
        } else if (n.type === 'sqrt') {
          const subStack = [...stackPrefix, { node: n, field: 'body', list: n.body, index: 0 }];
          const hasSup = n.body.some(c => c.type === 'sup');
          const bodyCls = hasSup ? 'calc-root-body has-exp' : 'calc-root-body';
          html += `<span class="calc-root-wrap" data-lid="${lid}" data-idx="${nextIdx}"><span class="calc-root-sym">√</span><span class="${bodyCls}">${renderNodeList(n.body, subStack, showCursor)}</span></span>`;
        } else if (n.type === 'yroot') {
          const degStack = [...stackPrefix, { node: n, field: 'deg', list: n.deg, index: 0 }];
          const bodyStack = [...stackPrefix, { node: n, field: 'body', list: n.body, index: 0 }];
          const hasSup = n.body.some(c => c.type === 'sup');
          const bodyCls = hasSup ? 'calc-root-body has-exp' : 'calc-root-body';
          html += `<span class="calc-root-wrap" data-lid="${lid}" data-idx="${nextIdx}"><sup>${renderNodeList(n.deg, degStack, showCursor)}</sup><span class="calc-root-sym">√</span><span class="${bodyCls}">${renderNodeList(n.body, bodyStack, showCursor)}</span></span>`;
        } else if (n.type === 'fn') {
          const subStack = [...stackPrefix, { node: n, field: 'body', list: n.body, index: 0 }];
          if (n.name === 'cbrt') {
            const hasSup = n.body.some(c => c.type === 'sup');
            const bodyCls = hasSup ? 'calc-root-body has-exp' : 'calc-root-body';
            html += `<span class="calc-root-wrap" data-lid="${lid}" data-idx="${nextIdx}"><span class="calc-root-sym">∛</span><span class="${bodyCls}">${renderNodeList(n.body, subStack, showCursor)}</span></span>`;
          } else {
            const labelMap = { asin: 'sin<sup>-1</sup>', acos: 'cos<sup>-1</sup>', atan: 'tan<sup>-1</sup>' };
            const label = labelMap[n.name] || n.name;
            html += `<span class="calc-fn-wrap" data-lid="${lid}" data-idx="${nextIdx}">${label}(${renderNodeList(n.body, subStack, showCursor)})</span>`;
          }
        } else if (n.type === 'paren') {
          const subStack = [...stackPrefix, { node: n, field: 'body', list: n.body, index: 0 }];
          html += `<span class="calc-paren-wrap" data-lid="${lid}" data-idx="${nextIdx}">(${renderNodeList(n.body, subStack, showCursor)})</span>`;
        } else if (n.type === 'frac') {
          const numStack = [...stackPrefix, { node: n, field: 'num', list: n.num, index: 0 }];
          const denStack = [...stackPrefix, { node: n, field: 'den', list: n.den, index: 0 }];
          html += `<span class="calc-frac" data-lid="${lid}" data-idx="${nextIdx}"><span class="calc-frac-num">${renderNodeList(n.num, numStack, showCursor)}</span><span class="calc-frac-den">${renderNodeList(n.den, denStack, showCursor)}</span></span>`;
        }
      }
      return html;
    };

    const formatExprForDisplay = (str) => {
      if (!str) return '0';
      let html = String(str);
      html = html.replace(/(\d+|\([^\)]+\)|ANS)\s*yroot\s*(\d+(\.\d+)?|\([^\)]+\))/g, (match, p1, p2) => {
        let clean1 = p1.startsWith('(') && p1.endsWith(')') ? p1.slice(1, -1) : p1;
        return `<span class="calc-root-wrap"><sup>${clean1}</sup><span class="calc-root-sym">√</span><span class="calc-root-body">${p2}</span></span>`;
      });
      html = html.replace(/\^(\([^\)]+\)|[−-]?\d+(\.\d+)?|[−-]?(?:π|e|ANS|[a-zA-Z]+))/g, (match, p1) => {
        let clean = p1.startsWith('(') && p1.endsWith(')') ? p1.slice(1, -1) : p1;
        return `<sup>${clean}</sup>`;
      });
      html = html.replace(/\basin\(/g, 'sin<sup>-1</sup>(');
      html = html.replace(/\bacos\(/g, 'cos<sup>-1</sup>(');
      html = html.replace(/\batan\(/g, 'tan<sup>-1</sup>(');
      html = html.replace(/\bsqrt\(([^)]*)\)?/g, (match, p1) => {
        if (!p1) return '√';
        const hasSup = p1.includes('<sup>');
        const bodyCls = hasSup ? 'calc-root-body has-exp' : 'calc-root-body';
        return `<span class="calc-root-wrap"><span class="calc-root-sym">√</span><span class="${bodyCls}">${p1}</span></span>`;
      });
      html = html.replace(/\bcbrt\(([^)]*)\)?/g, (match, p1) => {
        if (!p1) return '∛';
        const hasSup = p1.includes('<sup>');
        const bodyCls = hasSup ? 'calc-root-body has-exp' : 'calc-root-body';
        return `<span class="calc-root-wrap"><span class="calc-root-sym">∛</span><span class="${bodyCls}">${p1}</span></span>`;
      });
      return html;
    };

    let lastHistoryText = '';

    const updateLivePreview = () => {
      if (!previewEl) return;
      if (isEvaluated || rootNodes.length === 0) {
        previewEl.textContent = '';
        previewEl.classList.remove('is-error');
        return;
      }
      const raw = serializeNodes(rootNodes).trim();
      if (!raw) {
        previewEl.textContent = '';
        return;
      }
      if (raw.includes('x') || raw.includes('=')) {
        const sol = solveSingleEquation(raw);
        if (sol.success) {
          previewEl.textContent = `→ ${sol.shortAnswer}`;
          previewEl.classList.remove('is-error');
        } else {
          previewEl.textContent = '';
        }
        return;
      }
      // Show live answer if expression has at least one op/fn/const or non-trivial node
      const hasOpOrFn = rootNodes.some(n => n.type !== 'char' || !/[\d.]/.test(n.value));
      if (!hasOpOrFn) {
        previewEl.textContent = '';
        return;
      }
      const res = evaluateExpression(raw);
      if (res === 'Error') {
        previewEl.textContent = '';
        previewEl.classList.add('is-error');
      } else {
        const disp = formatNumberResult(res);
        const fm = String(disp).match(/^(-?)(\d+)\/(\d+)$/);
        if (fm) {
          previewEl.innerHTML = `<span>=</span>${fm[1] ? '<span>−</span>' : ''}<span class="calc-frac"><span class="calc-frac-num">${fm[2]}</span><span class="calc-frac-den">${fm[3]}</span></span>`;
        } else {
          previewEl.textContent = `= ${disp}`;
        }
        previewEl.classList.remove('is-error');
      }
    };

    const updateDisplay = (historyText) => {
      if (historyText !== undefined) lastHistoryText = historyText;
      renderListRegistry = [];
      const rootPrefix = [{ node: null, field: null, list: rootNodes, index: 0 }];
      inputEl.innerHTML = renderNodeList(rootNodes, rootPrefix, !isEvaluated);
      historyEl.innerHTML = formatExprForDisplay(lastHistoryText);
      updateLivePreview();
      // Keep cursor scrolled into view if long
      requestAnimationFrame(() => {
        const curEl = inputEl.querySelector('.calc-cursor');
        if (curEl && typeof curEl.scrollIntoView === 'function') {
          curEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      });
    };

    const evaluateExpression = (exprOverride) => {
      const rawExpr = exprOverride !== undefined ? exprOverride : serializeNodes(rootNodes);
      if (!rawExpr || rawExpr === 'Error') return '0';
      let s = rawExpr.trim();

      // 1. Remove trailing operators if present e.g. "5 + " -> "5"
      s = s.replace(/[\+\−\-\×\*\÷\/\^]+$/, '').trim();
      s = s.replace(/\byroot\s*$/, '').trim();
      if (!s) return '0';

      // 2. Auto-close any unclosed parentheses e.g. "sin(5" -> "sin(5)"
      const openCount = (s.match(/\(/g) || []).length;
      const closeCount = (s.match(/\)/g) || []).length;
      if (openCount > closeCount) {
        s += ')'.repeat(openCount - closeCount);
      }

      // Normalize display operators to standard tokens
      s = s.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');

      // Tokenizer
      const tokens = [];
      let idx = 0;
      while (idx < s.length) {
        const ch = s[idx];
        if (/\s/.test(ch)) {
          idx++;
          continue;
        }
        if (/\d/.test(ch) || (ch === '.' && idx + 1 < s.length && /\d/.test(s[idx + 1]))) {
          let numStr = '';
          while (idx < s.length && /[\d.]/.test(s[idx])) {
            numStr += s[idx++];
          }
          tokens.push({ type: 'NUM', value: parseFloat(numStr) });
          continue;
        }
        if (ch === 'π') {
          tokens.push({ type: 'CONST', value: Math.PI });
          idx++;
          continue;
        }
        if (/[a-zA-Z]/.test(ch)) {
          let id = '';
          while (idx < s.length && /[a-zA-Z]/.test(s[idx])) {
            id += s[idx++];
          }
          if (id === 'ANS') {
            tokens.push({ type: 'NUM', value: Number(lastAns) || 0 });
          } else if (id === 'e') {
            tokens.push({ type: 'CONST', value: Math.E });
          } else {
            tokens.push({ type: 'ID', value: id });
          }
          continue;
        }
        if ('+-*/^!%()'.includes(ch)) {
          tokens.push({ type: ch, value: ch });
          idx++;
          continue;
        }
        return 'Error';
      }

      if (tokens.length === 0) return '0';

      let pos = 0;
      const peek = () => tokens[pos] || null;
      const consume = () => tokens[pos++];

      const _fact = (n) => {
        if (!isFinite(n) || n < 0 || Math.abs(n - Math.round(n)) > 1e-9) return NaN;
        const num = Math.round(n);
        if (num > 170) return Infinity;
        if (num === 0 || num === 1) return 1;
        let r = 1;
        for (let i = 2; i <= num; i++) r *= i;
        return r;
      };

      const _toRad = (deg) => deg * Math.PI / 180;
      const _toDeg = (rad) => rad * 180 / Math.PI;
      const _sinDeg = (x) => {
        const mod = ((x % 180) + 180) % 180;
        if (Math.abs(mod) < 1e-12 || Math.abs(mod - 180) < 1e-12) return 0;
        return Math.sin(_toRad(x));
      };
      const _cosDeg = (x) => {
        const mod = (((x - 90) % 180) + 180) % 180;
        if (Math.abs(mod) < 1e-12 || Math.abs(mod - 180) < 180 && Math.abs(mod - 180) < 1e-12) return 0;
        return Math.cos(_toRad(x));
      };
      const _tanDeg = (x) => {
        const mod90 = (((x - 90) % 180) + 180) % 180;
        if (Math.abs(mod90) < 1e-12 || Math.abs(mod90 - 180) < 1e-12) return NaN;
        const mod180 = ((x % 180) + 180) % 180;
        if (Math.abs(mod180) < 1e-12 || Math.abs(mod180 - 180) < 1e-12) return 0;
        return Math.tan(_toRad(x));
      };

      const safePow = (base, exp) => {
        if (isNaN(base) || isNaN(exp)) return NaN;
        if (base === 0 && exp < 0) return NaN;
        if (base < 0 && Math.abs(exp - Math.round(exp)) > 1e-12) {
          const oddDenoms = [3, 5, 7, 9, 11, 13, 15];
          for (const q of oddDenoms) {
            const p = Math.round(exp * q);
            if (Math.abs(exp - p / q) < 1e-12) {
              const gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
              const g = gcd(Math.abs(p), q);
              const rq = q / g;
              const rp = p / g;
              if (rq % 2 === 1) {
                return (Math.abs(rp) % 2 === 1 ? -1 : 1) * Math.pow(-base, rp / rq);
              }
            }
          }
          return NaN;
        }
        return Math.pow(base, exp);
      };

      const safeRoot = (y, x) => {
        if (isNaN(y) || isNaN(x) || y === 0) return NaN;
        if (x < 0) {
          if (Math.abs(y - Math.round(y)) < 1e-12 && Math.abs(Math.round(y)) % 2 === 1) {
            return -Math.pow(-x, 1 / Math.round(y));
          }
          return NaN;
        }
        return Math.pow(x, 1 / y);
      };

      const canStartPrimary = (tok) => {
        if (!tok) return false;
        if (tok.type === 'NUM' || tok.type === 'CONST' || tok.type === '(') return true;
        if (tok.type === 'ID' && tok.value !== 'yroot') return true;
        return false;
      };

      const parseExpr = () => {
        let left = parseTerm();
        while (peek() && (peek().type === '+' || peek().type === '-')) {
          const op = consume().type;
          const right = parseTerm();
          left = op === '+' ? left + right : left - right;
        }
        return left;
      };

      const parseTerm = () => {
        let left = parseUnary();
        while (peek()) {
          const t = peek();
          if (t.type === '*' || t.type === '/') {
            consume();
            const right = parseUnary();
            if (t.type === '/') {
              if (right === 0) return NaN;
              left = left / right;
            } else {
              left = left * right;
            }
          } else if (canStartPrimary(t)) {
            const right = parseUnary();
            left = left * right;
          } else {
            break;
          }
        }
        return left;
      };

      const parseUnary = () => {
        const t = peek();
        if (t && (t.type === '+' || t.type === '-')) {
          consume();
          const val = parseUnary();
          return t.type === '-' ? -val : val;
        }
        return parsePower();
      };

      const parsePower = () => {
        const left = parsePostfix();
        const t = peek();
        if (t && t.type === '^') {
          consume();
          const right = parseUnary();
          return safePow(left, right);
        }
        if (t && t.type === 'ID' && t.value === 'yroot') {
          consume();
          const right = parseUnary();
          return safeRoot(left, right);
        }
        return left;
      };

      const parsePostfix = () => {
        let val = parsePrimary();
        while (peek() && (peek().type === '!' || peek().type === '%')) {
          const op = consume().type;
          if (op === '!') val = _fact(val);
          else val = val / 100;
        }
        return val;
      };

      const parsePrimary = () => {
        const t = peek();
        if (!t) throw new Error('Unexpected end');
        if (t.type === 'NUM' || t.type === 'CONST') {
          consume();
          return t.value;
        }
        if (t.type === '(') {
          consume();
          const val = parseExpr();
          if (peek() && peek().type === ')') consume();
          return val;
        }
        if (t.type === 'ID') {
          const name = consume().value;
          if (name === 'yroot') {
            return Math.sqrt(parseUnary());
          }
          let arg;
          if (peek() && peek().type === '(') {
            consume();
            arg = parseExpr();
            if (peek() && peek().type === ')') consume();
          } else {
            arg = parseUnary();
          }
          switch (name) {
            case 'sin': return isDegMode ? _sinDeg(arg) : Math.sin(arg);
            case 'cos': return isDegMode ? _cosDeg(arg) : Math.cos(arg);
            case 'tan': return isDegMode ? _tanDeg(arg) : Math.tan(arg);
            case 'asin': return isDegMode ? _toDeg(Math.asin(arg)) : Math.asin(arg);
            case 'acos': return isDegMode ? _toDeg(Math.acos(arg)) : Math.acos(arg);
            case 'atan': return isDegMode ? _toDeg(Math.atan(arg)) : Math.atan(arg);
            case 'log': return Math.log10(arg);
            case 'ln': return Math.log(arg);
            case 'sqrt': return Math.sqrt(arg);
            case 'cbrt': return Math.cbrt(arg);
            default: throw new Error('Unknown fn: ' + name);
          }
        }
        throw new Error('Unexpected token: ' + t.type);
      };

      try {
        const res = parseExpr();
        if (pos < tokens.length) return 'Error';
        if (typeof res === 'number') {
          if (isNaN(res) || !isFinite(res)) return 'Error';
          const clean = parseFloat(res.toPrecision(12));
          return Object.is(clean, -0) ? 0 : clean;
        }
        return 'Error';
      } catch (err) {
        return 'Error';
      }
    };

    const insertNodesAtCursor = (nodesToInsert, enterNode, enterField) => {
      const cur = getCur();
      cur.list.splice(cur.index, 0, ...nodesToInsert);
      if (enterNode && enterField) {
        const nodeIdx = cur.index + nodesToInsert.indexOf(enterNode);
        cur.index = nodeIdx;
        cursorStack.push({
          node: enterNode,
          field: enterField,
          list: enterNode[enterField],
          index: 0
        });
      } else {
        cur.index += nodesToInsert.length;
      }
    };

    const moveCursorLeft = () => {
      if (isEvaluated) {
        isEvaluated = false;
      }
      const cur = getCur();
      if (cur.index > 0) {
        const prev = cur.list[cur.index - 1];
        if (prev.type === 'char') {
          cur.index--;
        } else if (prev.type === 'yroot') {
          cur.index--;
          cursorStack.push({ node: prev, field: 'body', list: prev.body, index: prev.body.length });
        } else if (prev.type === 'frac') {
          cur.index--;
          cursorStack.push({ node: prev, field: 'den', list: prev.den, index: prev.den.length });
        } else {
          const field = prev.type === 'sup' ? 'exp' : 'body';
          cur.index--;
          cursorStack.push({ node: prev, field, list: prev[field], index: prev[field].length });
        }
      } else if (cursorStack.length > 1) {
        if (cur.node && cur.node.type === 'yroot' && cur.field === 'body') {
          cur.field = 'deg';
          cur.list = cur.node.deg;
          cur.index = cur.node.deg.length;
        } else if (cur.node && cur.node.type === 'frac' && cur.field === 'den') {
          cur.field = 'num';
          cur.list = cur.node.num;
          cur.index = cur.node.num.length;
        } else {
          cursorStack.pop();
        }
      }
      updateDisplay();
    };

    const moveCursorRight = () => {
      if (isEvaluated) {
        isEvaluated = false;
      }
      const cur = getCur();
      if (cur.index < cur.list.length) {
        const next = cur.list[cur.index];
        if (next.type === 'char') {
          cur.index++;
        } else if (next.type === 'yroot') {
          cursorStack.push({ node: next, field: 'deg', list: next.deg, index: 0 });
        } else if (next.type === 'frac') {
          cursorStack.push({ node: next, field: 'num', list: next.num, index: 0 });
        } else {
          const field = next.type === 'sup' ? 'exp' : 'body';
          cursorStack.push({ node: next, field, list: next[field], index: 0 });
        }
      } else if (cursorStack.length > 1) {
        if (cur.node && cur.node.type === 'yroot' && cur.field === 'deg') {
          cur.field = 'body';
          cur.list = cur.node.body;
          cur.index = 0;
        } else if (cur.node && cur.node.type === 'frac' && cur.field === 'num') {
          cur.field = 'den';
          cur.list = cur.node.den;
          cur.index = 0;
        } else {
          cursorStack.pop();
          const parent = getCur();
          parent.index = Math.min(parent.list.length, parent.index + 1);
        }
      }
      updateDisplay();
    };

    const backspaceAtCursor = () => {
      if (isEvaluated) {
        isEvaluated = false;
      }
      const cur = getCur();
      if (cur.index > 0) {
        const prev = cur.list[cur.index - 1];
        if (prev.type === 'char') {
          cur.list.splice(cur.index - 1, 1);
          cur.index--;
        } else if (prev.type === 'yroot') {
          if (prev.body.length === 0 && prev.deg.length === 0) {
            cur.list.splice(cur.index - 1, 1);
            cur.index--;
          } else {
            cur.index--;
            const field = prev.body.length > 0 ? 'body' : 'deg';
            cursorStack.push({ node: prev, field, list: prev[field], index: prev[field].length });
          }
        } else if (prev.type === 'frac') {
          if (prev.num.length === 0 && prev.den.length === 0) {
            cur.list.splice(cur.index - 1, 1);
            cur.index--;
          } else {
            cur.index--;
            const field = prev.den.length > 0 ? 'den' : 'num';
            cursorStack.push({ node: prev, field, list: prev[field], index: prev[field].length });
          }
        } else {
          const field = prev.type === 'sup' ? 'exp' : 'body';
          if (prev[field].length === 0) {
            cur.list.splice(cur.index - 1, 1);
            cur.index--;
          } else {
            cur.index--;
            cursorStack.push({ node: prev, field, list: prev[field], index: prev[field].length });
          }
        }
      } else if (cursorStack.length > 1) {
        const curFrame = cursorStack.pop();
        const parent = getCur();
        const nodeIdx = parent.index;
        if (curFrame.node.type === 'yroot') {
          if (curFrame.field === 'body' && curFrame.node.deg.length > 0 && curFrame.list.length === 0) {
            cursorStack.push({ node: curFrame.node, field: 'deg', list: curFrame.node.deg, index: curFrame.node.deg.length });
          } else {
            const merged = [...curFrame.node.deg, ...curFrame.node.body];
            parent.list.splice(nodeIdx, 1, ...merged);
            parent.index = nodeIdx + curFrame.node.deg.length;
          }
        } else if (curFrame.node.type === 'frac') {
          if (curFrame.field === 'den' && curFrame.node.num.length > 0 && curFrame.list.length === 0) {
            cursorStack.push({ node: curFrame.node, field: 'num', list: curFrame.node.num, index: curFrame.node.num.length });
          } else {
            const merged = [...curFrame.node.num, ...curFrame.node.den];
            parent.list.splice(nodeIdx, 1, ...merged);
            parent.index = nodeIdx + curFrame.node.num.length;
          }
        } else {
          const inner = curFrame.list;
          parent.list.splice(nodeIdx, 1, ...inner);
          parent.index = nodeIdx;
        }
      }
      updateDisplay();
    };

    const extractPrecedingOperand = (cur) => {
      if (cur.index === 0) return [];
      const prev = cur.list[cur.index - 1];
      if (prev.type === 'paren') {
        cur.list.splice(cur.index - 1, 1);
        cur.index--;
        return [prev];
      }
      let start = cur.index - 1;
      while (start >= 0 && cur.list[start].type === 'char' && /^(?:\d|\.|π|e|ANS)$/.test(cur.list[start].value)) {
        start--;
      }
      start++;
      if (start < cur.index) {
        const extracted = cur.list.splice(start, cur.index - start);
        cur.index = start;
        return extracted;
      }
      return [];
    };

    const handleCalcInput = (btn) => {
      const val = btn.dataset.val;
      const insert = btn.dataset.insert;
      const fn = btn.dataset.fn;
      const shiftFn = btn.dataset.shiftFn || btn.getAttribute('data-shift-fn');
      const action = btn.dataset.action;

      // Audio & Haptic Feedback on button tap
      let feedbackType = 'num';
      if (action === 'equals') feedbackType = 'equals';
      else if (action === 'clear' || action === 'backspace') feedbackType = 'clear';
      else if (['add', 'subtract', 'multiply', 'divide', 'percent', 'toggle-sign'].includes(action)) feedbackType = 'operator';
      else if (fn !== undefined) feedbackType = 'func';
      else if (insert !== undefined && ['(', ')', 'π', 'e'].includes(insert)) feedbackType = 'operator';
      else if (action === 'sci') feedbackType = 'toggle';
      if (typeof playFeedback === 'function') playFeedback(feedbackType);

      if (serializeNodes(rootNodes) === 'Error' && action !== 'clear') {
        resetAst([]);
        isEvaluated = false;
      }

      const postfixFns = ['sqr', 'cube', 'fact', 'inv', 'yroot'];
      if (isEvaluated) {
        if (val !== undefined) {
          resetAst([]);
          isEvaluated = false;
        } else if (insert !== undefined) {
          if (insert === '^') {
            if (rootNodes.length > 0 && rootNodes[0].type === 'char' && (rootNodes[0].value === '−' || rootNodes[0].value === '-')) {
              const wrapped = { type: 'paren', body: [...rootNodes] };
              resetAst([wrapped]);
            }
          } else {
            resetAst([]);
          }
          isEvaluated = false;
        } else if (fn !== undefined) {
          const activeFn = isShiftActive && shiftFn ? shiftFn : fn;
          if (postfixFns.includes(activeFn)) {
            if (activeFn !== 'yroot' && rootNodes.length > 0 && rootNodes[0].type === 'char' && (rootNodes[0].value === '−' || rootNodes[0].value === '-')) {
              const wrapped = { type: 'paren', body: [...rootNodes] };
              resetAst([wrapped]);
            }
          } else {
            resetAst([]);
          }
          isEvaluated = false;
        }
      }

      if (val !== undefined) {
        const cur = getCur();
        if (val === '.' && (cur.index === 0 || cur.list[cur.index - 1].type !== 'char' || !/\d/.test(cur.list[cur.index - 1].value))) {
          insertNodesAtCursor([{ type: 'char', value: '0' }, { type: 'char', value: '.' }]);
        } else {
          insertNodesAtCursor([{ type: 'char', value: val }]);
        }
        updateDisplay();
      } else if (insert !== undefined) {
        if (insert === '^') {
          const supNode = { type: 'sup', exp: [] };
          insertNodesAtCursor([supNode], supNode, 'exp');
        } else if (insert === '(') {
          const parenNode = { type: 'paren', body: [] };
          insertNodesAtCursor([parenNode], parenNode, 'body');
        } else if (insert === ')') {
          if (cursorStack.length > 1) {
            moveCursorRight();
            return;
          }
        } else {
          insertNodesAtCursor([{ type: 'char', value: insert }]);
        }
        updateDisplay();
      } else if (fn !== undefined) {
        const activeFn = isShiftActive && shiftFn ? shiftFn : fn;

        if (['sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'log', 'ln', 'cbrt'].includes(activeFn)) {
          const fnNode = { type: 'fn', name: activeFn, body: [] };
          insertNodesAtCursor([fnNode], fnNode, 'body');
        } else if (activeFn === 'sqrt') {
          const sqrtNode = { type: 'sqrt', body: [] };
          insertNodesAtCursor([sqrtNode], sqrtNode, 'body');
        } else if (activeFn === 'tenx') {
          const supNode = { type: 'sup', exp: [] };
          insertNodesAtCursor([{ type: 'char', value: '1' }, { type: 'char', value: '0' }, supNode], supNode, 'exp');
        } else if (activeFn === 'expx') {
          const supNode = { type: 'sup', exp: [] };
          insertNodesAtCursor([{ type: 'char', value: 'e' }, supNode], supNode, 'exp');
        } else if (activeFn === 'yroot') {
          const cur = getCur();
          const degNodes = extractPrecedingOperand(cur);
          const yNode = { type: 'yroot', deg: degNodes, body: [] };
          insertNodesAtCursor([yNode], yNode, degNodes.length > 0 ? 'body' : 'deg');
        } else if (activeFn === 'sqr') {
          insertNodesAtCursor([{ type: 'sup', exp: [{ type: 'char', value: '2' }] }]);
        } else if (activeFn === 'cube') {
          insertNodesAtCursor([{ type: 'sup', exp: [{ type: 'char', value: '3' }] }]);
        } else if (activeFn === 'inv') {
          insertNodesAtCursor([{ type: 'sup', exp: [{ type: 'char', value: '−' }, { type: 'char', value: '1' }] }]);
        } else if (activeFn === 'fact') {
          insertNodesAtCursor([{ type: 'char', value: '!' }]);
        }
        updateDisplay();
      } else if (action) {
        if (action === 'clear') {
          resetAst([]);
          isEvaluated = false;
          updateDisplay('');
        } else if (action === 'backspace') {
          backspaceAtCursor();
        } else if (action === 'percent') {
          isEvaluated = false;
          insertNodesAtCursor([{ type: 'char', value: '%' }]);
          updateDisplay();
        } else if (['add', 'subtract', 'multiply', 'divide'].includes(action)) {
          isEvaluated = false;
          const opCharMap = { add: '+', subtract: '−', multiply: '×', divide: '÷' };
          const opCh = opCharMap[action];
          const cur = getCur();
          const prev = cur.index > 0 ? cur.list[cur.index - 1] : null;
          const isBinaryOp = (n) => n && n.type === 'char' && ['+', '−', '×', '÷'].includes(n.value);

          if (action === 'subtract') {
            if (prev && prev.type === 'char' && prev.value === '−') {
              // avoid double minus spam at same spot
            } else if (prev && prev.type === 'char' && prev.value === '+') {
              prev.value = '−';
            } else {
              insertNodesAtCursor([{ type: 'char', value: '−' }]);
            }
          } else {
            if (!prev) {
              if (cursorStack.length === 1) {
                insertNodesAtCursor([{ type: 'char', value: '0' }, { type: 'char', value: opCh }]);
              }
            } else if (isBinaryOp(prev)) {
              // Replace binary op unless it's a leading unary minus
              if (cur.index >= 2) prev.value = opCh;
            } else {
              insertNodesAtCursor([{ type: 'char', value: opCh }]);
            }
          }
          updateDisplay();
        } else if (action === 'toggle-sign') {
          if (isEvaluated) {
            if (rootNodes.length > 0 && rootNodes[0].type === 'char' && (rootNodes[0].value === '−' || rootNodes[0].value === '-')) {
              rootNodes.shift();
              resetAst(rootNodes);
            } else if (rootNodes.length > 0) {
              rootNodes.unshift({ type: 'char', value: '−' });
              resetAst(rootNodes);
            }
            updateDisplay();
            return;
          }
          const cur = getCur();
          // Find start of current operand before cursor
          let start = cur.index - 1;
          while (start >= 0 && cur.list[start].type === 'char' && /^(?:\d|\.|π|e|ANS)$/.test(cur.list[start].value)) {
            start--;
          }
          start++;
          if (start < cur.index) {
            // Check if there is already a unary minus right before start
            const beforeStart = start > 0 ? cur.list[start - 1] : null;
            const beforeBefore = start > 1 ? cur.list[start - 2] : null;
            const isUnaryMinus = beforeStart && beforeStart.type === 'char' && (beforeStart.value === '−' || beforeStart.value === '-') &&
              (!beforeBefore || (beforeBefore.type === 'char' && ['+', '−', '×', '÷'].includes(beforeBefore.value)));
            if (isUnaryMinus) {
              cur.list.splice(start - 1, 1);
              cur.index--;
            } else {
              cur.list.splice(start, 0, { type: 'char', value: '−' });
              cur.index++;
            }
          } else {
            // Cursor is at start or after an operator: toggle/insert unary minus
            const prev = cur.index > 0 ? cur.list[cur.index - 1] : null;
            if (prev && prev.type === 'char' && (prev.value === '−' || prev.value === '-')) {
              cur.list.splice(cur.index - 1, 1);
              cur.index--;
            } else {
              insertNodesAtCursor([{ type: 'char', value: '−' }]);
            }
          }
          updateDisplay();
        } else if (action === 'sci') {
          isSciMode = !isSciMode;
          if (btnSci) btnSci.classList.toggle('active', isSciMode);
          if (sciModeBadge) sciModeBadge.style.display = isSciMode ? 'inline-block' : 'none';

          const rawStr = serializeNodes(rootNodes).replace(/−/g, '-');
          if (/^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(rawStr)) {
            let currentNum = parseFloat(rawStr);
            if (!isNaN(currentNum) && isFinite(currentNum)) {
              if (isSciMode) {
                setAstFromString(formatSci(currentNum));
              } else {
                setAstFromString(String(parseFloat(currentNum.toPrecision(12))));
              }
            }
          }
          updateDisplay();
        } else if (action === 'equals') {
          const rawExpr = serializeNodes(rootNodes).trim();
          let prettyExpr = serializePretty(rootNodes).trim().replace(/[\+\−\-\×\*\÷\/\^]+$/, '').trim();
          if (!rawExpr) {
            resetAst([]);
            isEvaluated = true;
            updateDisplay('0 =');
            return;
          }

          // Check if expression is an equation (contains variable 'x' or '=')
          if (rawExpr.includes('x') || rawExpr.includes('=')) {
            const sol = solveSingleEquation(rawExpr);
            if (sol.success) {
              const historyText = `${prettyExpr} :`;
              setAstFromString(sol.shortAnswer);
              isEvaluated = true;
              updateDisplay(historyText);
              if (eqInputSingle) eqInputSingle.value = rawExpr;
              return;
            }
          }

          const historyText = `${prettyExpr} =`;
          let result = evaluateExpression(rawExpr);
          if (result === 'Error') {
            if (typeof playFeedback === 'function') playFeedback('error');
            setAstFromString('Error');
          } else {
            lastAns = result;
            setAstFromString(formatNumberResult(result));
          }
          isEvaluated = true;
          updateDisplay(historyText);
        }
      }
    };

    // Photomath Cursor Navigation & S⇔D Fraction Toggle
    if (btnAiToCalc) {
      btnAiToCalc.addEventListener('click', () => {
        if (!lastAiNumericResult) return;
        const num = parseFloat(lastAiNumericResult);
        if (!isNaN(num)) lastAns = num;
        setAstFromString(lastAiNumericResult);
        isEvaluated = true;
        updateDisplay('AI =');
        switchCalcTab(tabCalc);
      });
    }
    if (btnCalcFrac) {
      btnCalcFrac.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof playFeedback === 'function') playFeedback('toggle');
        isFractionMode = !isFractionMode;
        btnCalcFrac.classList.toggle('active', isFractionMode);
        if (isEvaluated) {
          const curVal = evaluateExpression(serializeNodes(rootNodes));
          if (curVal !== 'Error' && typeof curVal === 'number') {
            setAstFromString(formatNumberResult(curVal));
          }
        }
        updateDisplay();
      });
    }
    if (btnCalcLeft) {
      btnCalcLeft.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof playFeedback === 'function') playFeedback('toggle');
        moveCursorLeft();
      });
    }
    if (btnCalcRight) {
      btnCalcRight.addEventListener('click', (e) => {
        e.preventDefault();
        if (typeof playFeedback === 'function') playFeedback('toggle');
        moveCursorRight();
      });
    }
    inputEl.addEventListener('click', (e) => {
      const target = e.target.closest('[data-lid]');
      if (!target) return;
      const lid = parseInt(target.getAttribute('data-lid'), 10);
      const idx = parseInt(target.getAttribute('data-idx'), 10);
      const entry = renderListRegistry[lid];
      if (!entry) return;
      isEvaluated = false;
      cursorStack = entry.stackPrefix.map(f => ({ ...f }));
      cursorStack[cursorStack.length - 1].index = Math.max(0, Math.min(entry.list.length, idx));
      updateDisplay();
    });

    // Attach listeners to all keypad buttons
    calcWidget.querySelectorAll('.calc-btn').forEach(btn => {
      btn.addEventListener('click', () => handleCalcInput(btn));
    });

    // Copy Result
    if (calcCopy) {
      calcCopy.addEventListener('click', async () => {
        if (typeof playFeedback === 'function') playFeedback('func');
        try {
          const textToCopy = serializePretty(rootNodes) || '0';
          await navigator.clipboard.writeText(textToCopy);
          if (window.CustomDialog) {
            window.CustomDialog.toast('คัดลอกผลลัพธ์แล้ว');
          }
        } catch (e) {}
      });
    }

    // Insert Result to Page
    if (calcInsert) {
      calcInsert.addEventListener('click', () => {
        if (typeof playFeedback === 'function') playFeedback('equals');
        const view = this.canvasEngine.pageViews[this.currentPageIndex];
        if (!view) return;

        const curText = serializePretty(rootNodes) || '0';
        const exprText = historyEl.innerText ? `${historyEl.innerText} ${curText}` : curText;
        const tb = {
          id: `t-${Date.now()}`,
          x: (view.width / 2) - 100,
          y: (view.height / 2) - 30,
          text: exprText,
          fontSize: 24,
          color: window.ToolState.color || '#1C1C1E'
        };

        if (!view.pageData.textBoxes) view.pageData.textBoxes = [];
        view.pageData.textBoxes.push(tb);
        this.canvasEngine.renderPageTextOverlays(view);
        this.handlePageModified(this.currentPageIndex);

        if (window.CustomDialog) {
          window.CustomDialog.toast('แทรกคำนวณลงในโน้ตเรียบร้อย');
        }
      });
    }

    document.addEventListener('keydown', (e) => {
      if (calcWidget.classList.contains('hidden')) return;
      const activeTag = document.activeElement ? document.activeElement.tagName : '';
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || (document.activeElement && document.activeElement.isContentEditable)) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        moveCursorLeft();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        moveCursorRight();
      }
    });

    updateDisplay('');
  }
};

// ─── DYNAMIC ANIMATED FAVICON ENGINE ──────────────────────────────────────────
class AnimatedFavicon {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 32;
    this.canvas.height = 32;
    this.ctx = this.canvas.getContext('2d');
    this.faviconEl = document.getElementById('dynamic-favicon');
    
    if (!this.faviconEl) {
      this.faviconEl = document.createElement('link');
      this.faviconEl.id = 'dynamic-favicon';
      this.faviconEl.rel = 'icon';
      this.faviconEl.type = 'image/png';
      document.head.appendChild(this.faviconEl);
    }
    
    this.frame = 0;
    this.startAnimation();
  }

  drawFrame() {
    const ctx = this.ctx;
    const t = this.frame * 0.12;
    
    ctx.clearRect(0, 0, 32, 32);

    // 1. Sleek Gradient Notebook Icon Base (#FF9500 -> #FF2D55)
    const gradient = ctx.createLinearGradient(0, 0, 32, 32);
    gradient.addColorStop(0, '#FF9500');
    gradient.addColorStop(1, '#FF2D55');
    
    ctx.fillStyle = gradient;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(1, 1, 30, 30, 7);
    else ctx.rect(1, 1, 30, 30);
    ctx.fill();

    // 2. White Inner Paper Card
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(5, 5, 22, 22, 4);
    else ctx.rect(5, 5, 22, 22);
    ctx.fill();

    // 3. Animated Writing Strokes (Simulates active note writing!)
    const line1W = 8 + (Math.sin(t) * 0.5 + 0.5) * 11;
    ctx.strokeStyle = '#007AFF';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(8, 11);
    ctx.lineTo(line1W, 11);
    ctx.stroke();

    const line2W = 8 + (Math.cos(t * 0.8) * 0.5 + 0.5) * 12;
    ctx.strokeStyle = '#FF3B30';
    ctx.beginPath();
    ctx.moveTo(8, 16);
    ctx.lineTo(line2W, 16);
    ctx.stroke();

    const line3W = 8 + (Math.sin(t * 1.3) * 0.5 + 0.5) * 9;
    ctx.strokeStyle = '#34C759';
    ctx.beginPath();
    ctx.moveTo(8, 21);
    ctx.lineTo(line3W, 21);
    ctx.stroke();

    // 4. Glowing Pen Tip Sparkle
    const penX = line1W;
    const penY = 11;
    ctx.fillStyle = '#FFCC00';
    ctx.beginPath();
    ctx.arc(penX, penY, 2, 0, Math.PI * 2);
    ctx.fill();

    // 5. Update Favicon Link Data URL
    try {
      this.faviconEl.href = this.canvas.toDataURL('image/png');
    } catch(e) {}
    this.frame++;
  }

  startAnimation() {
    setInterval(() => {
      this.drawFrame();
    }, 80); // Smooth animation at ~12 FPS
  }
}

// Auto-start Animated Favicon
try {
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    new AnimatedFavicon();
  } else {
    window.addEventListener('DOMContentLoaded', () => new AnimatedFavicon());
  }
} catch (err) {}

// ─── INTERACTIVE IMAGE CROPPER ENGINE ──────────────────────────────────────────
class ImageCropper {
  constructor() {
    this.modal = document.getElementById('crop-image-modal');
    this.canvas = document.getElementById('crop-canvas');
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.btnApply = document.getElementById('btn-apply-crop');
    this.btnCancel = document.getElementById('btn-cancel-crop');
    this.btnClose = document.getElementById('btn-close-crop');
    this.btnRotate = document.getElementById('btn-crop-rotate');
    this.btnReset = document.getElementById('btn-crop-reset');

    this.image = null;
    this.cropBox = { x: 0, y: 0, w: 0, h: 0 };
    this.activeRatio = 'free';
    this.activeHandle = null;
    this.isDragging = false;
    this.dragStart = { x: 0, y: 0 };
    this.initBoxState = null;
    this.onCropComplete = null;

    this.initEvents();
  }

  open(imageSource, callback) {
    if (!this.modal || !this.canvas) return;
    this.onCropComplete = callback;
    this.activeRatio = 'free';

    document.querySelectorAll('.crop-ratio-btn').forEach(b => b.classList.remove('active'));
    const freeBtn = document.querySelector('.crop-ratio-btn[data-ratio="free"]');
    if (freeBtn) freeBtn.classList.add('active');

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      this.image = img;
      this.modal.classList.remove('hidden');
      this.resetCropBox();
      this.render();
    };
    img.src = imageSource;
  }

  close() {
    if (this.modal) this.modal.classList.add('hidden');
    this.image = null;
  }

  resetCropBox() {
    if (!this.image) return;
    const w = this.image.width;
    const h = this.image.height;
    const margin = 0.05;
    this.cropBox = {
      x: Math.round(w * margin),
      y: Math.round(h * margin),
      w: Math.round(w * (1 - margin * 2)),
      h: Math.round(h * (1 - margin * 2))
    };
  }

  setRatio(ratioStr) {
    this.activeRatio = ratioStr;
    if (!this.image) return;

    if (ratioStr === 'free') {
      this.render();
      return;
    }

    const [rw, rh] = ratioStr.split(':').map(Number);
    const targetRatio = rw / rh;
    
    const imgW = this.image.width;
    const imgH = this.image.height;

    let newW = imgW * 0.9;
    let newH = newW / targetRatio;

    if (newH > imgH * 0.9) {
      newH = imgH * 0.9;
      newW = newH * targetRatio;
    }

    this.cropBox = {
      x: Math.round((imgW - newW) / 2),
      y: Math.round((imgH - newH) / 2),
      w: Math.round(newW),
      h: Math.round(newH)
    };
    this.render();
  }

  rotate90() {
    if (!this.image) return;
    const offCanvas = document.createElement('canvas');
    offCanvas.width = this.image.height;
    offCanvas.height = this.image.width;
    const offCtx = offCanvas.getContext('2d');
    offCtx.translate(offCanvas.width / 2, offCanvas.height / 2);
    offCtx.rotate(Math.PI / 2);
    offCtx.drawImage(this.image, -this.image.width / 2, -this.image.height / 2);

    const rotatedImg = new Image();
    rotatedImg.onload = () => {
      this.image = rotatedImg;
      this.resetCropBox();
      this.render();
    };
    rotatedImg.src = offCanvas.toDataURL('image/png');
  }

  render() {
    if (!this.image || !this.canvas || !this.ctx) return;

    const container = document.getElementById('crop-workspace');
    const maxW = container.clientWidth || 800;
    const maxH = container.clientHeight || 450;

    const imgW = this.image.width;
    const imgH = this.image.height;

    const scale = Math.min(maxW / imgW, maxH / imgH);
    this.displayScale = scale;

    const dispW = Math.round(imgW * scale);
    const dispH = Math.round(imgH * scale);

    this.canvas.width = dispW;
    this.canvas.height = dispH;

    const ctx = this.ctx;
    ctx.clearRect(0, 0, dispW, dispH);

    ctx.drawImage(this.image, 0, 0, dispW, dispH);

    ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
    ctx.fillRect(0, 0, dispW, dispH);

    const cb = this.cropBox;
    const cx = cb.x * scale;
    const cy = cb.y * scale;
    const cw = cb.w * scale;
    const ch = cb.h * scale;

    ctx.save();
    ctx.beginPath();
    ctx.rect(cx, cy, cw, ch);
    ctx.clip();
    ctx.drawImage(this.image, 0, 0, dispW, dispH);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = 1;
    for (let i = 1; i <= 2; i++) {
      ctx.beginPath();
      ctx.moveTo(cx + (cw * i / 3), cy);
      ctx.lineTo(cx + (cw * i / 3), cy + ch);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(cx, cy + (ch * i / 3));
      ctx.lineTo(cx + cw, cy + (ch * i / 3));
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = '#FF9500';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(cx, cy, cw, ch);

    const handles = this.getHandlePositions(cx, cy, cw, ch);
    ctx.fillStyle = '#FFFFFF';
    ctx.strokeStyle = '#FF9500';
    ctx.lineWidth = 2;

    for (const key in handles) {
      const h = handles[key];
      ctx.beginPath();
      ctx.arc(h.x, h.y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  getHandlePositions(cx, cy, cw, ch) {
    return {
      tl: { x: cx, y: cy },
      tr: { x: cx + cw, y: cy },
      bl: { x: cx, y: cy + ch },
      br: { x: cx + cw, y: cy + ch },
      mt: { x: cx + cw / 2, y: cy },
      mb: { x: cx + cw / 2, y: cy + ch },
      ml: { x: cx, y: cy + ch / 2 },
      mr: { x: cx + cw, y: cy + ch / 2 }
    };
  }

  getCanvasCoords(e) {
    const rect = this.canvas.getBoundingClientRect();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const clientY = e.touches ? e.touches[0].clientY : e.clientY;
    return {
      x: clientX - rect.left,
      y: clientY - rect.top
    };
  }

  initEvents() {
    if (!this.canvas) return;

    const onDown = (e) => {
      if (!this.image) return;
      const pt = this.getCanvasCoords(e);
      const scale = this.displayScale || 1;
      const cb = this.cropBox;
      const cx = cb.x * scale;
      const cy = cb.y * scale;
      const cw = cb.w * scale;
      const ch = cb.h * scale;

      const handles = this.getHandlePositions(cx, cy, cw, ch);
      this.activeHandle = null;

      for (const key in handles) {
        const h = handles[key];
        const dist = Math.hypot(pt.x - h.x, pt.y - h.y);
        if (dist <= 16) {
          this.activeHandle = key;
          break;
        }
      }

      if (!this.activeHandle && pt.x >= cx && pt.x <= cx + cw && pt.y >= cy && pt.y <= cy + ch) {
        this.activeHandle = 'move';
      }

      if (this.activeHandle) {
        this.isDragging = true;
        this.dragStart = pt;
        this.initBoxState = { ...this.cropBox };
      }
    };

    const onMove = (e) => {
      if (!this.isDragging || !this.image || !this.activeHandle) return;
      if (e.cancelable) e.preventDefault();
      const pt = this.getCanvasCoords(e);
      const scale = this.displayScale || 1;

      const dx = (pt.x - this.dragStart.x) / scale;
      const dy = (pt.y - this.dragStart.y) / scale;

      const imgW = this.image.width;
      const imgH = this.image.height;
      const init = this.initBoxState;

      let newX = init.x;
      let newY = init.y;
      let newW = init.w;
      let newH = init.h;

      if (this.activeHandle === 'move') {
        newX = Math.max(0, Math.min(imgW - init.w, init.x + dx));
        newY = Math.max(0, Math.min(imgH - init.h, init.y + dy));
      } else {
        if (this.activeHandle.includes('r')) newW = Math.max(30, Math.min(imgW - init.x, init.w + dx));
        if (this.activeHandle.includes('l')) {
          const tryW = Math.max(30, init.w - dx);
          newX = init.x + (init.w - tryW);
          newW = tryW;
        }
        if (this.activeHandle.includes('b')) newH = Math.max(30, Math.min(imgH - init.y, init.h + dy));
        if (this.activeHandle.includes('t')) {
          const tryH = Math.max(30, init.h - dy);
          newY = init.y + (init.h - tryH);
          newH = tryH;
        }

        if (this.activeRatio !== 'free') {
          const [rw, rh] = this.activeRatio.split(':').map(Number);
          const ratio = rw / rh;
          newH = newW / ratio;
        }
      }

      this.cropBox = {
        x: Math.round(newX),
        y: Math.round(newY),
        w: Math.round(newW),
        h: Math.round(newH)
      };
      this.render();
    };

    const onUp = () => {
      this.isDragging = false;
      this.activeHandle = null;
    };

    this.canvas.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);

    this.canvas.addEventListener('touchstart', onDown, { passive: false });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('touchend', onUp);

    document.querySelectorAll('.crop-ratio-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.crop-ratio-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        this.setRatio(btn.dataset.ratio);
      });
    });

    if (this.btnRotate) this.btnRotate.addEventListener('click', () => this.rotate90());
    if (this.btnReset) this.btnReset.addEventListener('click', () => { this.resetCropBox(); this.render(); });

    const handleClose = () => this.close();
    if (this.btnCancel) this.btnCancel.addEventListener('click', handleClose);
    if (this.btnClose) this.btnClose.addEventListener('click', handleClose);

    if (this.btnApply) {
      this.btnApply.addEventListener('click', () => {
        if (!this.image) return;

        const cb = this.cropBox;
        const outCanvas = document.createElement('canvas');
        outCanvas.width = Math.max(1, cb.w);
        outCanvas.height = Math.max(1, cb.h);

        const outCtx = outCanvas.getContext('2d');
        outCtx.drawImage(this.image, cb.x, cb.y, cb.w, cb.h, 0, 0, cb.w, cb.h);

        const croppedDataUrl = outCanvas.toDataURL('image/png');
        this.close();

        if (typeof this.onCropComplete === 'function') {
          this.onCropComplete(croppedDataUrl);
        }
      });
    }
  }
}

// Auto-instantiate ImageCropper
try {
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    window.imageCropper = new ImageCropper();
  } else {
    window.addEventListener('DOMContentLoaded', () => window.imageCropper = new ImageCropper());
  }
} catch (err) {}

