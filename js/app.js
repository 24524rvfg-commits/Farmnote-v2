/**
 * GoodNotes 6 Web — Main Application Entry & Router (File Protocol Compatible)
 */

class App {
  constructor() {
    this.libraryScreen = document.getElementById('library-screen');
    this.editorScreen = document.getElementById('editor-screen');
    this.calendarScreen = document.getElementById('calendar-screen');
    this.htmlViewerScreen = document.getElementById('html-viewer-screen');
    this._currentHtmlBlobUrl = null;

    try {
      this.libraryController = new window.LibraryController(this);
    } catch (err) {
      console.error('LibraryController init error:', err);
    }

    try {
      this.editorController = new window.EditorController(this);
    } catch (err) {
      console.error('EditorController init error:', err);
    }

    this.init();
  }

  async init() {
    try {
      await window.Storage.seedInitialSampleDataIfEmpty();
      this.showLibrary();

      if (window.WakeLockManager && typeof window.WakeLockManager.init === 'function') {
        window.WakeLockManager.init();
      }

      if (window.ClassroomExplorer && typeof window.ClassroomExplorer.init === 'function') {
        window.ClassroomExplorer.init(this);
      }

      if (window.LifeCalendar && typeof window.LifeCalendar.init === 'function') {
        window.LifeCalendar.init(this);
      }

      // Handle PWA File Handlers ("Open with FarmNotes" on Chromebook/Desktop)
      if ('launchQueue' in window && typeof window.launchQueue.setConsumer === 'function') {
        window.launchQueue.setConsumer(async (launchParams) => {
          if (!launchParams || !launchParams.files || !launchParams.files.length) return;
          for (const handle of launchParams.files) {
            try {
              const file = await handle.getFile();
              await this.importExternalFile(file);
            } catch (err) {
              console.error('launchQueue file import error:', err);
            }
          }
        });
      }

      // Handle Web Share Target ("Share -> FarmNotes" from LINE / Android / ChromeOS)
      await this.consumeSharedFiles();
    } catch (err) {
      console.error('App initialization error:', err);
    }
  }

  async consumeSharedFiles() {
    if (!('caches' in window)) return;
    try {
      const cache = await caches.open('farmnotes-share-cache');
      const keys = await cache.keys();
      if (!keys.length) return;

      for (const req of keys) {
        const res = await cache.match(req);
        await cache.delete(req);
        if (!res) continue;
        const blob = await res.blob();
        const encodedName = res.headers.get('X-File-Name') || '';
        const name = encodedName ? decodeURIComponent(encodedName) : `shared-${Date.now()}`;
        const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
        await this.importExternalFile(file);
      }
      if (window.location.search.includes('shared=1')) {
        window.history.replaceState({}, '', window.location.pathname);
      }
    } catch (err) {
      console.warn('consumeSharedFiles error:', err);
    }
  }

  async importExternalFile(file) {
    if (!file) return;
    const name = file.name || 'Imported_File';
    const isHtml = (file.type && file.type.includes('html')) || /\.(html|htm)$/i.test(name);
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(name);

    if (isHtml) {
      const htmlText = await file.slice(0, 65536).text();
      const titleMatch = htmlText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const rawTitle = titleMatch ? titleMatch[1].trim() : '';
      const title = rawTitle || name.replace(/\.(html|htm)$/i, '') || 'HTML Document';
      const id = 'nb-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
      const htmlAssetId = `asset-${id}-html`;

      await window.Storage.saveAsset(htmlAssetId, new Blob([file], { type: 'text/html;charset=utf-8' }));
      const nb = {
        id,
        title,
        template: 'html',
        htmlAssetId,
        coverColor: '#4F46E5',
        coverIcon: 'fa-code',
        groupId: null,
        pageCount: 1,
        pages: [{ id: 'p-1', template: 'html', strokes: [] }],
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      await window.Storage.saveNotebook(nb);
      if (this.libraryController) this.libraryController.loadLibrary();
      await this.openNotebook(nb.id);
      if (window.CustomDialog && window.CustomDialog.toast) {
        window.CustomDialog.toast(`เปิดไฟล์ HTML "${title}" แล้ว!`);
      }
      return;
    }

    if (isPdf && window.PDFEngine && typeof window.PDFEngine.importPDF === 'function') {
      if (window.CustomDialog && window.CustomDialog.toast) {
        window.CustomDialog.toast(`กำลังเปิด PDF "${name}"...`);
      }
      const nb = await window.PDFEngine.importPDF(file, window.Storage);
      if (this.libraryController) this.libraryController.loadLibrary();
      await this.openNotebook(nb.id);
      return;
    }

    if (file.type && file.type.startsWith('image/')) {
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(file);
      });
      const id = 'nb-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
      const nb = {
        id,
        title: name.replace(/\.[^.]+$/, '') || 'Shared Image',
        template: 'blank',
        coverColor: '#0EA5E9',
        coverIcon: 'fa-image',
        groupId: null,
        pageCount: 1,
        pages: [{
          id: 'p-1',
          template: 'blank',
          strokes: [],
          images: [{ id: 'img-' + Date.now(), src: dataUrl, x: 40, y: 40, w: 500, h: 500 }]
        }],
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      await window.Storage.saveNotebook(nb);
      if (this.libraryController) this.libraryController.loadLibrary();
      await this.openNotebook(nb.id);
    }
  }

  async _prepareHtmlImages(html, request) {
    // Keep the original bytes for large inline images and scripts.
    const parts = [];
    let start = 0;
    let raw = '';
    let pending = '';
    let offset = 0;
    const reader = html.stream().getReader();
    try {
      while (request === this.htmlRequest) {
        const { value, done } = await reader.read();
        if (done) break;
        const chunk = pending + new TextDecoder('latin1').decode(value);
        const base = offset - pending.length;
        offset += value.length;
        pending = '';
        let resume = 0;
        if (raw === 'comment') {
          resume = chunk.indexOf('-->') + 3;
          if (resume === 2) {
            pending = chunk.slice(-2);
            continue;
          }
          raw = '';
        }
        const tags = /<!--|<\/?[a-z][\w:-]*(?=[\s/>])/gi;
        tags.lastIndex = resume;
        let match;
        while ((match = tags.exec(chunk))) {
          const tag = match[0].toLowerCase();
          if (raw) {
            if (tag === '</' + raw) raw = '';
            continue;
          }
          if (tag === '<!--') {
            const end = chunk.indexOf('-->', tags.lastIndex);
            if (end < 0) {
              raw = 'comment';
              pending = chunk.slice(-2);
              break;
            }
            tags.lastIndex = end + 3;
            continue;
          }
          if (['<script', '<style', '<textarea', '<title'].includes(tag)) raw = tag.slice(1);
          if (tag !== '<img') continue;
          const end = chunk.indexOf('>', tags.lastIndex);
          if (end < 0 && chunk.length - match.index < 4096) {
            pending = chunk.slice(match.index);
            break;
          }
          const attrs = chunk.slice(tags.lastIndex, end < 0 ? undefined : end);
          if (/\sloading\s*=/i.test(attrs)) continue;
          const at = base + tags.lastIndex;
          parts.push(html.slice(start, at), ' loading="lazy"');
          start = at;
        }
        if (!pending) pending = chunk.match(/<\/?[\w!-]{0,12}$/)?.[0] || '';
      }
    } finally {
      await reader.cancel();
    }
    if (!start) return html;
    parts.push(html.slice(start));
    return new Blob(parts, { type: html.type });
  }

  _applyHtmlLazyImages(doc) {
    if (!doc || !doc.body) return;
    const tagImage = (img) => {
      if (!img.hasAttribute('loading')) img.loading = 'lazy';
      if (!img.hasAttribute('decoding')) img.decoding = 'async';
    };
    doc.querySelectorAll('img').forEach(tagImage);
    this._htmlImgObserver?.disconnect();
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        for (const node of m.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'IMG') tagImage(node);
          else if (node.querySelectorAll) node.querySelectorAll('img').forEach(tagImage);
        }
      }
    });
    observer.observe(doc.body, { childList: true, subtree: true });
    this._htmlImgObserver = observer;
  }

  closeHtmlViewer() {
    const frame = document.getElementById('html-viewer-iframe');
    this.htmlRequest = null;
    this._htmlImgObserver?.disconnect();
    this._htmlImgObserver = null;
    if (!frame || !this._currentHtmlBlobUrl) return;
    try {
      if (this.htmlPositionKey && (frame.contentWindow.location.href === this._currentHtmlBlobUrl || frame.hasAttribute('srcdoc'))) {
        localStorage.setItem(this.htmlPositionKey, String(frame.contentWindow.scrollY));
      }
    } catch {}
    frame.onload = null;
    frame.removeAttribute('srcdoc');
    frame.src = 'about:blank';
    document.getElementById('btn-html-open-tab').onclick = null;
    URL.revokeObjectURL(this._currentHtmlBlobUrl);
    this._currentHtmlBlobUrl = null;
  }

  showLibrary() {
    this.closeHtmlViewer();
    if (this.editorScreen) this.editorScreen.classList.remove('active');
    if (this.calendarScreen) this.calendarScreen.classList.remove('active');
    if (this.htmlViewerScreen) this.htmlViewerScreen.classList.remove('active');
    if (this.libraryScreen) this.libraryScreen.classList.add('active');
    if (this.libraryController) {
      this.libraryController.loadLibrary();
    }
  }

  showCalendar(tab = 'calendar') {
    this.closeHtmlViewer();
    if (this.libraryScreen) this.libraryScreen.classList.remove('active');
    if (this.editorScreen) this.editorScreen.classList.remove('active');
    if (this.htmlViewerScreen) this.htmlViewerScreen.classList.remove('active');
    if (this.calendarScreen) this.calendarScreen.classList.add('active');
    if (window.LifeCalendar && typeof window.LifeCalendar.show === 'function') {
      window.LifeCalendar.activeTab = tab;
      window.LifeCalendar.show();
    }
  }

  async openNotebook(notebookId) {
    this.closeHtmlViewer();
    const nb = await window.Storage.getNotebook(notebookId);
    if (nb && nb.template === 'html') {
      await this.openHtmlNotebook(nb);
      return;
    }
    if (this.libraryScreen) this.libraryScreen.classList.remove('active');
    if (this.calendarScreen) this.calendarScreen.classList.remove('active');
    if (this.htmlViewerScreen) this.htmlViewerScreen.classList.remove('active');
    if (this.editorScreen) this.editorScreen.classList.add('active');
    if (this.editorController && typeof this.editorController.openNotebook === 'function') {
      await this.editorController.openNotebook(notebookId);
    } else {
      console.error('EditorController not ready to open notebook:', notebookId);
    }
  }

  async openHtmlNotebook(nb) {
    this.closeHtmlViewer();
    if (!this.htmlViewerScreen) return;
    if (this.libraryScreen) this.libraryScreen.classList.remove('active');
    if (this.calendarScreen) this.calendarScreen.classList.remove('active');
    if (this.editorScreen) this.editorScreen.classList.remove('active');
    this.htmlViewerScreen.classList.add('active');

    const titleEl = document.getElementById('html-viewer-title');
    if (titleEl) titleEl.textContent = nb.title || 'HTML Document';

    const iframe = document.getElementById('html-viewer-iframe');
    const assetId = nb.htmlAssetId || `asset-${nb.id}-html`;
    const request = this.htmlRequest = {};
    const asset = await window.Storage.getAsset(assetId);
    if (request !== this.htmlRequest) return;
    const html = new Blob([asset || '<p>ไม่พบข้อมูล HTML</p>'], { type: 'text/html;charset=utf-8' });
    const prepared = await this._prepareHtmlImages(html, request);
    if (request !== this.htmlRequest) return;
    const inline = location.protocol === 'file:' ? await prepared.text() : null;
    if (request !== this.htmlRequest) return;
    const url = this._currentHtmlBlobUrl = URL.createObjectURL(prepared);
    this.htmlPositionKey = 'farmnotes_html_scroll_' + nb.id;
    iframe.onload = () => {
      try {
        if (inline === null && iframe.contentWindow.location.href !== url) return;
        this._applyHtmlLazyImages(iframe.contentDocument);
        const y = Number(localStorage.getItem(this.htmlPositionKey));
        if (y > 0) iframe.contentWindow.scrollTo(0, y);
      } catch {}
    };
    if (inline === null) iframe.src = url;
    else iframe.srcdoc = inline;

    const btnBack = document.getElementById('btn-html-back');
    if (btnBack && !btnBack._bound) {
      btnBack._bound = true;
      btnBack.addEventListener('click', () => this.showLibrary());
    }

    const btnOpenTab = document.getElementById('btn-html-open-tab');
    if (btnOpenTab) {
      btnOpenTab.onclick = () => window.open(url, '_blank', 'noopener');
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.app = new App();
});
