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
    } catch (err) {
      console.error('App initialization error:', err);
    }
  }

  showLibrary() {
    if (this.editorScreen) this.editorScreen.classList.remove('active');
    if (this.calendarScreen) this.calendarScreen.classList.remove('active');
    if (this.htmlViewerScreen) this.htmlViewerScreen.classList.remove('active');
    if (this.libraryScreen) this.libraryScreen.classList.add('active');
    const iframe = document.getElementById('html-viewer-iframe');
    if (iframe) iframe.srcdoc = '';
    if (this._currentHtmlBlobUrl) {
      URL.revokeObjectURL(this._currentHtmlBlobUrl);
      this._currentHtmlBlobUrl = null;
    }
    if (this.libraryController) {
      this.libraryController.loadLibrary();
    }
  }

  showCalendar() {
    if (this.libraryScreen) this.libraryScreen.classList.remove('active');
    if (this.editorScreen) this.editorScreen.classList.remove('active');
    if (this.htmlViewerScreen) this.htmlViewerScreen.classList.remove('active');
    if (this.calendarScreen) this.calendarScreen.classList.add('active');
    if (window.LifeCalendar && typeof window.LifeCalendar.show === 'function') {
      window.LifeCalendar.show();
    }
  }

  async openNotebook(notebookId) {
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
    if (!this.htmlViewerScreen) return;
    if (this.libraryScreen) this.libraryScreen.classList.remove('active');
    if (this.calendarScreen) this.calendarScreen.classList.remove('active');
    if (this.editorScreen) this.editorScreen.classList.remove('active');
    this.htmlViewerScreen.classList.add('active');

    const titleEl = document.getElementById('html-viewer-title');
    if (titleEl) titleEl.textContent = nb.title || 'HTML Document';

    const iframe = document.getElementById('html-viewer-iframe');
    const assetId = nb.htmlAssetId || `asset-${nb.id}-html`;
    const blob = await window.Storage.getAsset(assetId);
    let htmlText = '';
    if (blob instanceof Blob) {
      htmlText = await blob.text();
    } else if (typeof blob === 'string') {
      htmlText = blob;
    }

    if (iframe) {
      iframe.srcdoc = htmlText || '<body style="background:#0f172a;color:#fff;font-family:sans-serif;padding:24px;">ไม่พบข้อมูล HTML</body>';
    }

    const btnBack = document.getElementById('btn-html-back');
    if (btnBack && !btnBack._bound) {
      btnBack._bound = true;
      btnBack.addEventListener('click', () => this.showLibrary());
    }

    const btnOpenTab = document.getElementById('btn-html-open-tab');
    if (btnOpenTab) {
      btnOpenTab.onclick = () => {
        if (this._currentHtmlBlobUrl) URL.revokeObjectURL(this._currentHtmlBlobUrl);
        const outBlob = new Blob([htmlText], { type: 'text/html;charset=utf-8' });
        this._currentHtmlBlobUrl = URL.createObjectURL(outBlob);
        window.open(this._currentHtmlBlobUrl, '_blank');
      };
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  window.app = new App();
});
