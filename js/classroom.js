/**
 * FarmNotes — Google Classroom Explorer Engine (v2.13.0)
 * Direct Integration with Google Classroom API & Google Drive API
 * Allows students to browse courses, view materials & assignments, and 1-click import PDFs into notebooks
 */

(function () {
  'use strict';

  class ClassroomExplorer {
    constructor() {
      this.app = null;
      this.clientId = localStorage.getItem('farmnotes_google_client_id') || '';
      this.accessToken = localStorage.getItem('farmnotes_google_access_token') || null;
      this.tokenExpiresAt = parseInt(localStorage.getItem('farmnotes_google_token_expires_at') || '0', 10);
      try {
        const savedUser = localStorage.getItem('farmnotes_google_user_profile');
        this.currentUser = savedUser ? JSON.parse(savedUser) : null;
      } catch (e) {
        this.currentUser = null;
      }
      try {
        const savedCourses = localStorage.getItem('farmnotes_google_courses_cache');
        this.coursesCache = savedCourses ? JSON.parse(savedCourses) : [];
      } catch (e) {
        this.coursesCache = [];
      }
      try {
        const savedDrive = localStorage.getItem('farmnotes_google_drive_cache');
        this.driveFilesCache = savedDrive ? JSON.parse(savedDrive) : [];
      } catch (e) {
        this.driveFilesCache = [];
      }
      this.driveFolderStack = [{ id: 'root', name: 'ไดรฟ์ของฉัน' }];
      this.currentDriveSource = 'my-drive';
      this.currentCourse = null;
      this.tokenClient = null;
      this.driveSortBy = localStorage.getItem('farmnotes_drive_sort') || 'name_asc';
      this.currentDriveFolders = [];
      this.currentDrivePdfFiles = [];
      this.lastSearchQuery = '';

      // DOM Elements
      this.modal = null;
      this.setupView = null;
      this.coursesView = null;
      this.materialsView = null;
      this.driveView = null;
      this.driveBreadcrumbsEl = null;
      this.driveBtnUp = null;
      this.driveSourceChipsEl = null;
      this.driveSortSelect = null;
      this.linkImportView = null;
    }

    init(app) {
      this.app = app;
      this.bindDOMElements();
      this.bindEvents();

      // Check if Client ID exists
      if (this.clientId) {
        this.initGisTokenClient();
        // If user was previously logged in, auto-refresh token silently in background on startup
        if (this.currentUser && (!this.accessToken || Date.now() > this.tokenExpiresAt - 120000)) {
          setTimeout(() => this.trySilentRefresh(), 1200);
        }
      }
    }

    bindDOMElements() {
      this.modal = document.getElementById('classroom-modal');
      this.setupView = document.getElementById('cr-view-setup');
      this.coursesView = document.getElementById('cr-view-courses');
      this.materialsView = document.getElementById('cr-view-materials');
      this.driveView = document.getElementById('cr-view-drive');
      this.linkImportView = document.getElementById('cr-view-link');

      this.coursesListEl = document.getElementById('cr-courses-list');
      this.materialsListEl = document.getElementById('cr-materials-list');
      this.driveFilesListEl = document.getElementById('cr-drive-files-list');
      this.driveSearchInput = document.getElementById('cr-drive-search-input');
      this.driveBreadcrumbsEl = document.getElementById('cr-drive-breadcrumbs');
      this.driveBtnUp = document.getElementById('btn-cr-drive-up');
      this.driveSourceChipsEl = document.getElementById('cr-drive-source-chips');
      this.driveSortSelect = document.getElementById('cr-drive-sort-select');
      this.accountBanner = document.getElementById('cr-account-banner');
      this.courseHeaderTitle = document.getElementById('cr-course-header-title');
      this.courseHeaderSubtitle = document.getElementById('cr-course-header-subtitle');
    }

    bindEvents() {
      // Open / Close Modal
      const openBtn = document.getElementById('btn-open-classroom');
      if (openBtn) {
        openBtn.addEventListener('click', () => this.open());
      }

      const closeBtn = document.getElementById('btn-close-classroom-modal');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => this.close());
      }

      // Close on backdrop click
      if (this.modal) {
        this.modal.addEventListener('click', (e) => {
          if (e.target === this.modal) this.close();
        });
      }

      // Save Client ID
      const saveClientBtn = document.getElementById('btn-cr-save-client-id');
      if (saveClientBtn) {
        saveClientBtn.addEventListener('click', () => {
          const input = document.getElementById('cr-client-id-input');
          const val = input ? input.value.trim() : '';
          if (!val) {
            this.showToast('กรุณากรอก Google Client ID', 2500);
            return;
          }
          this.setClientId(val);
          this.showToast('บันทึก Client ID เรียบร้อยแล้ว! กำลังเชื่อมต่อ...', 2000);
          this.initGisTokenClient();
          this.render();
        });
      }

      // Login Button
      const loginBtn = document.getElementById('btn-cr-login');
      if (loginBtn) {
        loginBtn.addEventListener('click', () => this.requestLogin());
      }

      // Logout / Switch Account
      const logoutBtn = document.getElementById('btn-cr-logout');
      if (logoutBtn) {
        logoutBtn.addEventListener('click', () => this.logout());
      }

      // Settings Button (to re-edit Client ID)
      const settingsBtn = document.getElementById('btn-cr-settings');
      if (settingsBtn) {
        settingsBtn.addEventListener('click', () => {
          this.showView('setup');
        });
      }

      // Back to Courses button
      const backCoursesBtn = document.getElementById('btn-cr-back-courses');
      if (backCoursesBtn) {
        backCoursesBtn.addEventListener('click', () => {
          this.showView('courses');
        });
      }

      // Tab switcher inside modal (Courses vs Google Drive vs Direct Link)
      const tabCourses = document.getElementById('tab-cr-courses');
      const tabDrive = document.getElementById('tab-cr-drive');
      const tabLink = document.getElementById('tab-cr-link');

      const setTabActive = (activeTab) => {
        [tabCourses, tabDrive, tabLink].forEach(t => {
          if (t) t.classList.toggle('active', t === activeTab);
        });
      };

      if (tabCourses) {
        tabCourses.addEventListener('click', () => {
          setTabActive(tabCourses);
          if (this.currentCourse) {
            this.showView('materials');
          } else {
            this.showView('courses');
          }
        });
      }

      if (tabDrive) {
        tabDrive.addEventListener('click', () => {
          setTabActive(tabDrive);
          this.showView('drive');
          this.loadDriveFiles();
        });
      }

      if (tabLink) {
        tabLink.addEventListener('click', () => {
          setTabActive(tabLink);
          this.showView('link');
        });
      }

      // Drive Source Chips (My Drive vs Shared with me vs Starred)
      if (this.driveSourceChipsEl) {
        const chips = this.driveSourceChipsEl.querySelectorAll('.cr-source-chip');
        chips.forEach(chip => {
          chip.addEventListener('click', () => {
            chips.forEach(c => c.classList.remove('active'));
            chip.classList.add('active');
            const source = chip.dataset.source;
            this.switchDriveSource(source);
          });
        });
      }

      // Drive Back / Up button
      if (this.driveBtnUp) {
        this.driveBtnUp.addEventListener('click', () => {
          this.navigateUpDriveFolder();
        });
      }

      // Drive Sort selector (v2.14.19)
      if (this.driveSortSelect) {
        this.driveSortSelect.value = this.driveSortBy;
        this.driveSortSelect.addEventListener('change', (e) => {
          this.driveSortBy = e.target.value;
          localStorage.setItem('farmnotes_drive_sort', this.driveSortBy);
          this.applySortAndRender();
        });
      }

      // Drive search input (debounce 350ms)
      const driveSearchInput = document.getElementById('cr-drive-search-input');
      let driveSearchTimeout = null;
      if (driveSearchInput) {
        driveSearchInput.addEventListener('input', (e) => {
          const q = e.target.value.trim();
          clearTimeout(driveSearchTimeout);
          driveSearchTimeout = setTimeout(() => {
            this.loadDriveFiles(q);
          }, 350);
        });
      }

      // Drive refresh button
      const btnRefreshDrive = document.getElementById('btn-cr-refresh-drive');
      if (btnRefreshDrive) {
        btnRefreshDrive.addEventListener('click', () => {
          const q = driveSearchInput ? driveSearchInput.value.trim() : '';
          this.loadDriveFiles(q);
        });
      }

      // Direct Link / File ID Import
      const btnLinkImport = document.getElementById('btn-cr-import-by-link');
      if (btnLinkImport) {
        btnLinkImport.addEventListener('click', () => this.handleDirectLinkImport());
      }
    }

    setClientId(id) {
      this.clientId = id.trim();
      localStorage.setItem('farmnotes_google_client_id', this.clientId);
      this.tokenClient = null;
    }

    initGisTokenClient() {
      if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) {
        return false;
      }
      if (!this.clientId) return false;

      try {
        this.tokenClient = window.google.accounts.oauth2.initTokenClient({
          client_id: this.clientId,
          scope: [
            'https://www.googleapis.com/auth/classroom.courses.readonly',
            'https://www.googleapis.com/auth/classroom.courseworkmaterials.readonly',
            'https://www.googleapis.com/auth/classroom.coursework.me.readonly',
            'https://www.googleapis.com/auth/drive.readonly',
            'https://www.googleapis.com/auth/userinfo.profile',
            'https://www.googleapis.com/auth/userinfo.email',
            'https://www.googleapis.com/auth/calendar',
            'https://www.googleapis.com/auth/calendar.events'
          ].join(' '),
          callback: (tokenResponse) => {
            if (tokenResponse.error) {
              console.warn('GIS Token Error:', tokenResponse);
              if (tokenResponse.error !== 'silent_login_failed' && tokenResponse.error !== 'interaction_required') {
                this.showToast('การเข้าสู่ระบบไม่สำเร็จ: ' + tokenResponse.error, 3500);
              }
              return;
            }
            this.accessToken = tokenResponse.access_token;
            this.tokenExpiresAt = Date.now() + (parseInt(tokenResponse.expires_in, 10) || 3600) * 1000;
            localStorage.setItem('farmnotes_google_access_token', this.accessToken);
            localStorage.setItem('farmnotes_google_token_expires_at', this.tokenExpiresAt.toString());
            this.fetchUserProfile();
            this.loadCourses(true);
          }
        });
        return true;
      } catch (err) {
        console.error('Failed to init GIS token client:', err);
        return false;
      }
    }

    trySilentRefresh() {
      if (!this.clientId) return;
      if (!this.tokenClient) {
        this.initGisTokenClient();
      }
      if (this.tokenClient) {
        try {
          const req = { prompt: '' };
          if (this.currentUser && this.currentUser.email) {
            req.hint = this.currentUser.email;
          }
          this.tokenClient.requestAccessToken(req);
        } catch (e) {
          console.warn('Silent refresh error:', e);
        }
      }
    }

    open() {
      if (!this.modal) return;
      this.modal.classList.remove('hidden');
      this.render();
    }

    openForImagePick(onImagePicked) {
      this._imagePickCallback = typeof onImagePicked === 'function' ? onImagePicked : null;
      this.open();
      if (this.accessToken) {
        const driveTabBtn = document.getElementById('cr-tab-drive');
        if (driveTabBtn) driveTabBtn.click();
      }
    }

    async exportToDrive(notebookId, editor) {
      if (this.exporting) return this.showToast('กำลังส่งออกอยู่');
      if (!this.clientId) return this.open();
      const oauth = window.google?.accounts?.oauth2;
      if (!oauth) return window.CustomDialog.alert('เชื่อมต่อ Google ไม่ได้', 'ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง');
      const panel = document.createElement('dialog');
      panel.className = 'drive-export';
      panel.setAttribute('aria-label', 'ส่งออกไป Google Drive');
      panel.innerHTML = `<b><i class="fa-brands fa-google-drive"></i> Google Drive · ไดรฟ์ของฉัน</b>
        <h3 role="status"></h3><progress max="100"></progress><p></p>
        <form method="dialog" hidden><button class="btn-primary">ปิด</button></form>`;
      const bar = panel.querySelector('progress');
      const report = (title, detail = '') => {
        panel.querySelector('h3').textContent = title;
        panel.querySelector('p').textContent = detail;
        bar.removeAttribute('value');
      };
      panel.oncancel = e => { if (this.exporting) e.preventDefault(); };
      panel.onclose = () => panel.remove();
      document.body.appendChild(panel);
      panel.showModal();
      report('รอเลือกบัญชี Google', 'เลือกบัญชีปลายทางในหน้าต่าง Google');
      this.exporting = true;
      let current = 1, total = 1;
      let saved = 0;
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      try {
        const scope = 'https://www.googleapis.com/auth/drive.file';
        const token = await new Promise((resolve, reject) => {
          const fail = () => reject(new Error('กรุณาเลือกบัญชีและอนุญาตให้สร้างไฟล์ใน Drive'));
          oauth.initTokenClient({
            client_id: this.clientId, scope, include_granted_scopes: false,
            callback: result => result.access_token && oauth.hasGrantedAllScopes(result, scope)
              ? resolve(result.access_token) : fail(),
            error_callback: fail
          }).requestAccessToken({ prompt: 'select_account' });
        });
        report('กำลังเตรียมสมุด…', 'เปิดหน้านี้ไว้จนกว่าจะส่งออกเสร็จ');
        if (editor) await editor.flushPendingSaves();
        const api = 'https://www.googleapis.com/drive/v3/files';
        const headers = { Authorization: 'Bearer ' + token };
        const folder = async (parent, name) => {
          const mimeType = 'application/vnd.google-apps.folder';
          const escaped = name.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
          const q = `trashed=false and '${parent}' in parents and mimeType='${mimeType}' and name='${escaped}'`;
          const query = new URLSearchParams({ q, fields: 'files(id)', pageSize: '1' });
          const found = await fetch(api + '?' + query, { headers });
          if (!found.ok) throw new Error('ค้นหาโฟลเดอร์ไม่ได้ HTTP ' + found.status);
          const existing = (await found.json()).files?.[0];
          if (existing) return existing.id;
          const created = await fetch(api, {
            method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, mimeType, parents: [parent] })
          });
          if (!created.ok) throw new Error('สร้างโฟลเดอร์ไม่ได้ HTTP ' + created.status);
          const { id } = await created.json();
          if (!id) throw new Error('ไม่พบโฟลเดอร์ปลายทาง');
          return id;
        };
        const run = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '-');
        const path = ['FarmNotes', ...(notebookId ? ['Notebooks'] : ['Backups', run])];
        const groups = new Map(window.Storage.getGroups().map(g => [g.id, g.name]));
        const folders = new Map();
        const names = new Set();
        const safeName = value => value.replaceAll('/', '／').trim();
        let destination, group;
        const upload = async (blob, part) => {
          if (!destination) {
            report('กำลังเตรียมโฟลเดอร์', path.join(' / '));
            destination = 'root';
            for (const name of path) destination = await folder(destination, name);
            const link = document.createElement('a');
            link.href = 'https://drive.google.com/drive/folders/' + encodeURIComponent(destination);
            link.target = '_blank';
            link.rel = 'noopener';
            link.textContent = 'เปิดโฟลเดอร์ใน Drive ↗';
            panel.querySelector('form').prepend(link);
          }
          if (!folders.has(group)) folders.set(group, await folder(destination, group));
          const parent = folders.get(group);
          const base = notebookId ? part + '_' + stamp : part;
          let name = base + '.farmnotes';
          for (let n = 2; names.has(parent + '/' + name); n++) name = base + ' (' + n + ').farmnotes';
          names.add(parent + '/' + name);
          const label = `ไฟล์ที่ ${current}/${total}`;
          report('กำลังเชื่อมต่อ Drive · ' + label, name);
          const start = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size', {
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
              'X-Upload-Content-Type': blob.type, 'X-Upload-Content-Length': String(blob.size) },
            body: JSON.stringify({ name, parents: [parent] })
          });
          if (!start.ok) throw new Error('สร้างไฟล์ไม่ได้ HTTP ' + start.status);
          const session = start.headers.get('Location');
          if (!session) throw new Error('เปิดการอัปโหลดไม่ได้');
          const file = await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open('PUT', session);
            xhr.responseType = 'json';
            const mb = bytes => (bytes / 1048576).toFixed(2);
            const update = loaded => {
              const percent = Math.floor(100 * loaded / blob.size);
              report(`กำลังอัปโหลด · ${label} · ${percent}%`, `${mb(loaded)} / ${mb(blob.size)} MB · ${name}`);
              bar.value = percent;
            };
            update(0);
            xhr.upload.onprogress = e => update(e.loaded);
            xhr.upload.onload = () => report('กำลังตรวจสอบไฟล์กับ Drive · ' + label, name);
            xhr.onload = () => xhr.status >= 200 && xhr.status < 300 && xhr.response
              ? resolve(xhr.response) : reject(new Error('อัปโหลดไม่สำเร็จ HTTP ' + xhr.status));
            xhr.onerror = xhr.onabort = () => reject(new Error('การเชื่อมต่อ Drive ขาดหาย'));
            xhr.send(blob);
          });
          if (!file.id || Number(file.size) !== blob.size) throw new Error('ตรวจสอบขนาดไฟล์ไม่ได้');
          saved++;
        };
        report('กำลังสร้างไฟล์สำรอง…');
        const books = notebookId ? [await window.Storage.getNotebook(notebookId)] : await window.Storage.getAllNotebooks();
        if (!books.length || !books[0]) throw new Error('ไม่พบสมุด');
        total = books.length;
        for (const nb of books) {
          current = saved + 1;
          group = nb.trashed ? 'ถังขยะ' : safeName(groups.get(nb.groupId) || '') || 'ยังไม่จัดกลุ่ม';
          const title = safeName(nb.title || '') || 'ไม่มีชื่อ';
          report(`กำลังเตรียมเล่มที่ ${current}/${total}`, group + ' / ' + title);
          await window.Storage.exportBatch([nb], title, upload);
        }
        report('ส่งออกสำเร็จ', `บันทึก ${saved} เล่ม · ${saved} ไฟล์ใน ${path.join(' / ')} แยกตามกลุ่ม`);
        bar.value = 100;
      } catch (err) {
        bar.hidden = true;
        report('ส่งออกไม่ครบ', `ตรวจสอบสำเร็จแล้ว ${saved} ไฟล์ · ${err.message}`);
      } finally {
        this.exporting = false;
        panel.querySelector('form').hidden = false;
        panel.querySelector('button').focus();
      }
    }

    openForChapterImport(onImported, source = 'drive') {
      this._chapterImportCallback = onImported;
      this.open();
      if (source === 'drive') document.getElementById('tab-cr-drive')?.click();
      else document.getElementById('tab-cr-courses')?.click();
    }

    close() {
      this._imagePickCallback = null;
      this._chapterImportCallback = null;
      if (!this.modal) return;
      this.modal.classList.add('hidden');
    }

    showView(viewName) {
      if (!this.setupView || !this.coursesView || !this.materialsView || !this.linkImportView || !this.driveView) return;

      this.setupView.classList.add('hidden');
      this.coursesView.classList.add('hidden');
      this.materialsView.classList.add('hidden');
      this.driveView.classList.add('hidden');
      this.linkImportView.classList.add('hidden');

      if (viewName === 'setup') this.setupView.classList.remove('hidden');
      if (viewName === 'courses') this.coursesView.classList.remove('hidden');
      if (viewName === 'materials') this.materialsView.classList.remove('hidden');
      if (viewName === 'drive') this.driveView.classList.remove('hidden');
      if (viewName === 'link') this.linkImportView.classList.remove('hidden');
    }

    render() {
      if (!this.clientId) {
        const input = document.getElementById('cr-client-id-input');
        if (input) input.value = '';
        this.showView('setup');
        return;
      }

      const isTokenValid = this.accessToken && Date.now() < this.tokenExpiresAt;

      // If token expired or expiring soon, auto silent refresh
      if (!isTokenValid && this.currentUser) {
        this.trySilentRefresh();
      }

      if (!isTokenValid && !this.currentUser) {
        // Not logged in at all
        this.updateAccountBadge(null);
        this.showView('courses');
        this.renderLoggedOutState();
        return;
      }

      // Logged in (active or using cached session with background refresh)
      this.updateAccountBadge(this.currentUser);
      if (this.currentCourse) {
        this.showView('materials');
      } else {
        this.showView('courses');
        if (this.coursesCache && this.coursesCache.length > 0) {
          this.renderCourses(this.coursesCache);
          if (isTokenValid) {
            this.loadCourses(true); // background silent sync
          }
        } else if (isTokenValid) {
          this.loadCourses();
        } else {
          this.renderLoggedOutState();
        }
      }
    }

    updateAccountBadge(user) {
      if (!this.accountBanner) return;
      if (user) {
        this.accountBanner.innerHTML = `
          <div class="cr-user-badge">
            <img class="cr-user-avatar" src="${user.picture || 'icon-192.png'}" alt="Avatar">
            <div class="cr-user-info">
              <span class="cr-user-name">${this.escapeHtml(user.name || 'นักเรียน')}</span>
              <span class="cr-user-email">${this.escapeHtml(user.email || '')}</span>
            </div>
            <button class="btn-cr-pill-danger" id="btn-cr-logout" title="ออกจากระบบ">
              <i class="fa-solid fa-arrow-right-from-bracket"></i>
            </button>
            <button class="btn-cr-pill" id="btn-cr-settings" title="แก้ไขการตั้งค่า Client ID">
              <i class="fa-solid fa-gear"></i>
            </button>
          </div>
        `;
        const loBtn = this.accountBanner.querySelector('#btn-cr-logout');
        if (loBtn) loBtn.addEventListener('click', () => this.logout());
        const setBtn = this.accountBanner.querySelector('#btn-cr-settings');
        if (setBtn) setBtn.addEventListener('click', () => this.showView('setup'));
      } else {
        this.accountBanner.innerHTML = `
          <div class="cr-user-badge not-logged-in">
            <span><i class="fa-solid fa-circle-info"></i> ยังไม่ได้เชื่อมต่อกับบัญชี Google</span>
            <button class="btn-cr-pill" id="btn-cr-settings" title="แก้ไขการตั้งค่า Client ID">
              <i class="fa-solid fa-gear"></i> ตั้งค่า
            </button>
          </div>
        `;
        const setBtn = this.accountBanner.querySelector('#btn-cr-settings');
        if (setBtn) setBtn.addEventListener('click', () => this.showView('setup'));
      }
    }

    renderLoggedOutState() {
      if (!this.coursesListEl) return;
      this.coursesListEl.innerHTML = `
        <div class="cr-empty-state">
          <div class="cr-empty-icon" style="color: #0F9D58;">
            <i class="fa-solid fa-graduation-cap fa-2x"></i>
          </div>
          <h3>เข้าสู่ระบบ Google Classroom</h3>
          <p>เข้าสู่ระบบด้วยบัญชี Google ของโรงเรียนเพื่อดึงรายชื่อวิชาและชีทเรียนอัตโนมัติ</p>
          <button class="btn-primary cr-big-login-btn" id="btn-cr-login-action">
            <i class="fa-brands fa-google"></i> เข้าสู่ระบบด้วย Google
          </button>
        </div>
      `;
      const btn = this.coursesListEl.querySelector('#btn-cr-login-action');
      if (btn) {
        btn.addEventListener('click', () => this.requestLogin());
      }
    }

    requestLogin(forceSelect = false) {
      if (!this.clientId) {
        this.showView('setup');
        return;
      }
      if (!this.tokenClient) {
        const ok = this.initGisTokenClient();
        if (!ok) {
          this.showToast('กำลังโหลด Google Identity SDK... กรุณาลองใหม่อีกครั้ง', 2500);
          return;
        }
      }
      const req = { prompt: forceSelect ? 'select_account' : '' };
      if (this.currentUser && this.currentUser.email && !forceSelect) {
        req.hint = this.currentUser.email;
      }
      this.tokenClient.requestAccessToken(req);
    }

    logout() {
      if (this.accessToken && window.google && window.google.accounts && window.google.accounts.oauth2) {
        try {
          window.google.accounts.oauth2.revoke(this.accessToken, () => {});
        } catch (e) {}
      }
      this.accessToken = null;
      this.tokenExpiresAt = 0;
      this.currentUser = null;
      this.coursesCache = [];
      this.driveFilesCache = [];
      this.currentCourse = null;
      localStorage.removeItem('farmnotes_google_access_token');
      localStorage.removeItem('farmnotes_google_token_expires_at');
      localStorage.removeItem('farmnotes_google_user_profile');
      localStorage.removeItem('farmnotes_google_courses_cache');
      localStorage.removeItem('farmnotes_google_drive_cache');
      window.dispatchEvent(new CustomEvent('farmnotes_google_auth_changed', { 
        detail: { user: null, token: null } 
      }));
      this.showToast('ออกจากระบบเรียบร้อยแล้ว', 2000);
      this.render();
    }

    async fetchUserProfile() {
      if (!this.accessToken) return;
      try {
        const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${this.accessToken}` }
        });
        if (res.ok) {
          this.currentUser = await res.json();
          localStorage.setItem('farmnotes_google_user_profile', JSON.stringify(this.currentUser));
          this.updateAccountBadge(this.currentUser);
          window.dispatchEvent(new CustomEvent('farmnotes_google_auth_changed', { 
            detail: { user: this.currentUser, token: this.accessToken } 
          }));
        }
      } catch (e) {
        console.warn('Failed to fetch userinfo:', e);
      }
    }

    async loadCourses(silent = false) {
      if (!this.accessToken) {
        if (!silent) this.renderLoggedOutState();
        return;
      }

      if (!silent && this.coursesListEl) {
        this.coursesListEl.innerHTML = `
          <div class="cr-loading-state">
            <i class="fa-solid fa-spinner fa-spin fa-2x"></i>
            <p>กำลังดึงข้อมูลวิชาเรียนทั้งหมดจาก Google Classroom...</p>
          </div>
        `;
      }

      try {
        const res = await fetch('https://classroom.googleapis.com/v1/courses?courseStates=ACTIVE', {
          headers: { Authorization: `Bearer ${this.accessToken}` }
        });

        if (!res.ok) {
          if (res.status === 401) {
            this.accessToken = null;
            localStorage.removeItem('farmnotes_google_access_token');
            this.trySilentRefresh();
            return;
          }
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error?.message || `HTTP ${res.status}`);
        }

        const data = await res.json();
        this.coursesCache = data.courses || [];
        localStorage.setItem('farmnotes_google_courses_cache', JSON.stringify(this.coursesCache));
        this.renderCourses(this.coursesCache);
      } catch (err) {
        console.error('Error loading courses:', err);
        if (!silent && this.coursesListEl) {
          this.coursesListEl.innerHTML = `
            <div class="cr-error-state">
              <i class="fa-solid fa-triangle-exclamation fa-2x"></i>
              <h3>ไม่สามารถโหลดรายชื่อวิชาได้</h3>
              <p>${this.escapeHtml(err.message)}</p>
              <button class="btn-secondary" id="btn-cr-retry-courses">
                <i class="fa-solid fa-rotate-right"></i> ลองใหม่
              </button>
            </div>
          `;
          const rBtn = this.coursesListEl.querySelector('#btn-cr-retry-courses');
          if (rBtn) rBtn.addEventListener('click', () => this.loadCourses());
        }
      }
    }

    renderCourses(courses) {
      if (!this.coursesListEl) return;

      if (!courses || courses.length === 0) {
        this.coursesListEl.innerHTML = `
          <div class="cr-empty-state">
            <i class="fa-solid fa-folder-open fa-2x" style="color: #8E8E93;"></i>
            <h3>ไม่พบวิชาเรียนที่กำลังเปิดอยู่</h3>
            <p>ไม่มีรายวิชาที่สถานะ ACTIVE ในบัญชีนี้</p>
          </div>
        `;
        return;
      }

      const colors = ['#137333', '#1A73E8', '#E37400', '#A142F4', '#D93025', '#129EAF', '#5F6368'];

      let html = '<div class="cr-course-grid">';
      courses.forEach((c, idx) => {
        const color = colors[idx % colors.length];
        const section = c.section ? `<span class="cr-card-sec">${this.escapeHtml(c.section)}</span>` : '';
        const room = c.room ? ` • ห้อง ${this.escapeHtml(c.room)}` : '';

        html += `
          <div class="cr-course-card" data-course-id="${c.id}">
            <div class="cr-card-top" style="background: ${color};">
              <h4 class="cr-card-title">${this.escapeHtml(c.name)}</h4>
              <div class="cr-card-sub">${section}${room}</div>
            </div>
            <div class="cr-card-bottom">
              <div class="cr-card-action">
                <span>เปิดดูชีทและใบงาน</span>
                <i class="fa-solid fa-chevron-right"></i>
              </div>
            </div>
          </div>
        `;
      });
      html += '</div>';

      this.coursesListEl.innerHTML = html;

      // Attach click events
      this.coursesListEl.querySelectorAll('.cr-course-card').forEach(card => {
        card.addEventListener('click', () => {
          const cId = card.dataset.courseId;
          const course = this.coursesCache.find(x => x.id === cId);
          if (course) {
            this.openCourse(course);
          }
        });
      });
    }

    async openCourse(course) {
      this.currentCourse = course;
      if (this.courseHeaderTitle) this.courseHeaderTitle.innerText = course.name;
      if (this.courseHeaderSubtitle) {
        this.courseHeaderSubtitle.innerText = (course.section || '') + (course.room ? ` • ห้อง ${course.room}` : '');
      }

      this.showView('materials');

      if (this.materialsListEl) {
        this.materialsListEl.innerHTML = `
          <div class="cr-loading-state">
            <i class="fa-solid fa-spinner fa-spin fa-2x"></i>
            <p>กำลังค้นหาชีทเรียนและเอกสาร PDF ในวิชา ${this.escapeHtml(course.name)}...</p>
          </div>
        `;
      }

      try {
        // Fetch both coursework (assignments) and courseworkmaterials (announcements/materials)
        const [materialsRes, courseworkRes] = await Promise.all([
          fetch(`https://classroom.googleapis.com/v1/courses/${course.id}/courseWorkMaterials`, {
            headers: { Authorization: `Bearer ${this.accessToken}` }
          }).then(r => r.ok ? r.json() : { courseWorkMaterial: [] }).catch(() => ({ courseWorkMaterial: [] })),
          fetch(`https://classroom.googleapis.com/v1/courses/${course.id}/courseWork`, {
            headers: { Authorization: `Bearer ${this.accessToken}` }
          }).then(r => r.ok ? r.json() : { courseWork: [] }).catch(() => ({ courseWork: [] }))
        ]);

        const allItems = [];

        // Parse Materials
        if (materialsRes.courseWorkMaterial) {
          materialsRes.courseWorkMaterial.forEach(item => {
            allItems.push({
              type: 'material',
              title: item.title,
              description: item.description,
              updateTime: item.updateTime || item.creationTime,
              materials: item.materials || []
            });
          });
        }

        // Parse Coursework / Assignments
        if (courseworkRes.courseWork) {
          courseworkRes.courseWork.forEach(item => {
            allItems.push({
              type: 'assignment',
              title: item.title,
              description: item.description,
              updateTime: item.updateTime || item.creationTime,
              materials: item.materials || []
            });
          });
        }

        // Sort latest first
        allItems.sort((a, b) => new Date(b.updateTime) - new Date(a.updateTime));

        this.renderCourseMaterials(allItems);
      } catch (err) {
        console.error('Error fetching materials:', err);
        if (this.materialsListEl) {
          this.materialsListEl.innerHTML = `
            <div class="cr-error-state">
              <i class="fa-solid fa-triangle-exclamation fa-2x"></i>
              <h3>ไม่สามารถโหลดชีทเรียนได้</h3>
              <p>${this.escapeHtml(err.message)}</p>
              <button class="btn-secondary" id="btn-cr-retry-materials">
                <i class="fa-solid fa-rotate-right"></i> ลองใหม่
              </button>
            </div>
          `;
          const rBtn = this.materialsListEl.querySelector('#btn-cr-retry-materials');
          if (rBtn) rBtn.addEventListener('click', () => this.openCourse(course));
        }
      }
    }

    renderCourseMaterials(items) {
      if (!this.materialsListEl) return;

      // Extract all PDF files
      const pdfFiles = [];
      items.forEach(item => {
        if (item.materials && Array.isArray(item.materials)) {
          item.materials.forEach(m => {
            if (m.driveFile && m.driveFile.driveFile) {
              const df = m.driveFile.driveFile;
              const title = df.title || 'เอกสารไม่มีชื่อ';
              // Check if PDF or slide/doc
              const isPdf = title.toLowerCase().endsWith('.pdf') || (df.alternateLink && df.alternateLink.includes('pdf'));
              pdfFiles.push({
                fileId: df.id,
                title: title,
                isPdf: isPdf,
                postTitle: item.title,
                type: item.type,
                date: item.updateTime,
                thumb: df.thumbnailUrl || ''
              });
            }
          });
        }
      });

      if (pdfFiles.length === 0) {
        this.materialsListEl.innerHTML = `
          <div class="cr-empty-state">
            <i class="fa-solid fa-file-circle-question fa-2x" style="color: #8E8E93;"></i>
            <h3>ไม่พบไฟล์เอกสารในวิชานี้</h3>
            <p>ครูผู้สอนอาจจะยังไม่ได้แนบไฟล์ หรือโพสต์เอกสารไว้ในช่องทางอื่น</p>
          </div>
        `;
        return;
      }

      let html = '<div class="cr-materials-grid">';
      pdfFiles.forEach(file => {
        const dateStr = file.date ? new Date(file.date).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }) : '';
        const tag = file.type === 'assignment' ? '<span class="cr-tag assignment">การบ้าน</span>' : '<span class="cr-tag material">ชีทเรียน</span>';

        html += `
          <div class="cr-file-card">
            <div class="cr-file-icon">
              <i class="fa-solid fa-file-pdf"></i>
            </div>
            <div class="cr-file-info">
              <div class="cr-file-meta">${tag} <span class="cr-file-date">${dateStr}</span></div>
              <h5 class="cr-file-title" title="${this.escapeHtml(file.title)}">${this.escapeHtml(file.title)}</h5>
              <p class="cr-file-post">โพสต์: ${this.escapeHtml(file.postTitle)}</p>
            </div>
            <button class="btn-primary cr-import-file-btn" data-file-id="${file.fileId}" data-file-name="${this.escapeHtml(file.title)}">
              <i class="fa-solid fa-file-import"></i> นำเข้าทันที
            </button>
          </div>
        `;
      });
      html += '</div>';

      this.materialsListEl.innerHTML = html;

      // Attach Import Event
      this.materialsListEl.querySelectorAll('.cr-import-file-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const fId = btn.dataset.fileId;
          const fName = btn.dataset.fileName;
          this.importDrivePdf(fId, fName, btn);
        });
      });
    }

    async importDrivePdf(fileId, fileName, btnEl = null) {
      if (!this.accessToken) {
        this.showToast('กรุณาเข้าสู่ระบบ Google ก่อนนำเข้าไฟล์', 2500);
        this.requestLogin();
        return;
      }

      const origHtml = btnEl ? btnEl.innerHTML : '';
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังดาวน์โหลด...';
      }

      try {
        // Step 1: Download binary stream directly via Google Drive API with OAuth Bearer Token
        const downloadUrl = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`;
        const res = await fetch(downloadUrl, {
          headers: {
            Authorization: `Bearer ${this.accessToken}`
          }
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`ดาวน์โหลดไม่สำเร็จ (HTTP ${res.status}): ${errText.slice(0, 100)}`);
        }

        if (btnEl) {
          btnEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังแปลงเป็นสมุด...';
        }

        const blob = await res.blob();
        const headerSample = await blob.slice(0, 512).text().catch(() => '');
        const isImageFile = (blob.type && blob.type.startsWith('image/')) ||
          /\.(png|jpe?g|webp|gif|bmp)$/i.test(fileName || '');

        if (isImageFile) {
          const cleanImgName = fileName || `Drive_Image_${Date.now()}.png`;
          const imgFileObj = new File([blob], cleanImgName, { type: blob.type || 'image/png' });
          const pickCb = this._imagePickCallback;
          this.close();
          if (typeof pickCb === 'function') {
            await pickCb(imgFileObj);
          } else if (this.app && typeof this.app.importExternalFile === 'function') {
            await this.app.importExternalFile(imgFileObj);
          }
          return;
        }

        const isHtmlFile = (blob.type && blob.type.includes('html')) ||
          /\.(html|htm)$/i.test(fileName || '') ||
          /^\s*(<!doctype\s+html|<html[\s>])/i.test(headerSample);

        if (isHtmlFile) {
          const htmlText = await blob.slice(0, 65536).text();
          const titleMatch = htmlText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
          const rawTitle = titleMatch ? titleMatch[1].trim() : '';
          const cleanHtmlName = rawTitle || (fileName ? fileName.replace(/\.(html|htm)$/i, '') : '') || `Drive_HTML_${Date.now()}`;
          const id = 'nb-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
          const htmlAssetId = `asset-${id}-html`;

          await window.Storage.saveAsset(htmlAssetId, new Blob([blob], { type: 'text/html;charset=utf-8' }));
          const nb = {
            id,
            title: cleanHtmlName,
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

          this.close();
          if (this.app && typeof this.app.openNotebook === 'function') {
            this.app.openNotebook(nb.id);
          }
          if (window.CustomDialog && window.CustomDialog.toast) {
            window.CustomDialog.toast(`นำเข้า HTML "${cleanHtmlName}" สำเร็จเรียบร้อย!`, 3000);
          }
          return;
        }

        const cleanName = fileName || `Classroom_${Date.now()}.pdf`;

        // Create File object compatible with PDFEngine.importPDF
        const fileObj = new File([blob], cleanName, { type: 'application/pdf' });

        // Step 2: Feed directly into FarmNotes PDF Engine!
        const nb = await window.PDFEngine.importPDF(fileObj, window.Storage, null, (cur, total) => {
          if (btnEl) {
            btnEl.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> แปลงหน้า (${cur}/${total})...`;
          }
        });

        // Step 3: Link to a chapter when launched from the Dek71 checklist.
        const chapterCallback = this._chapterImportCallback;
        this.close();
        if (chapterCallback) {
          await chapterCallback(nb);
        } else if (this.app && typeof this.app.openNotebook === 'function') {
          this.app.openNotebook(nb.id);
        } else if (this.app && this.app.editor) {
          this.app.editor.openNotebook(nb.id);
        }

        if (window.CustomDialog && window.CustomDialog.toast) {
          window.CustomDialog.toast(`นำเข้าชีท "${cleanName}" สำเร็จเรียบร้อย!`, 3000);
        }
      } catch (err) {
        console.error('Failed to import PDF from Google Drive:', err);
        if (btnEl) {
          btnEl.disabled = false;
          btnEl.innerHTML = origHtml;
        }
        if (window.CustomDialog && window.CustomDialog.alert) {
          window.CustomDialog.alert('เกิดข้อผิดพลาดในการนำเข้า', err.message);
        } else {
          alert('เกิดข้อผิดพลาดในการนำเข้า: ' + err.message);
        }
      }
    }

    // ── Google Drive Explorer Methods (v2.13.7 - Shared with me & Starred) ──

    switchDriveSource(source) {
      this.currentDriveSource = source || 'my-drive';
      if (this.driveSearchInput) this.driveSearchInput.value = '';

      if (this.currentDriveSource === 'shared-with-me') {
        this.driveFolderStack = [{ id: 'shared-with-me', name: 'แชร์กับฉัน' }];
      } else if (this.currentDriveSource === 'starred') {
        this.driveFolderStack = [{ id: 'starred', name: 'ที่ติดดาว' }];
      } else {
        this.driveFolderStack = [{ id: 'root', name: 'ไดรฟ์ของฉัน' }];
      }

      this.loadDriveFiles();
    }

    navigateToFolder(folderId, folderName) {
      if (this.driveSearchInput) this.driveSearchInput.value = '';
      this.driveFolderStack.push({ id: folderId, name: folderName });
      this.loadDriveFiles();
    }

    navigateToCrumbIndex(index) {
      if (this.driveSearchInput) this.driveSearchInput.value = '';
      if (index >= 0 && index < this.driveFolderStack.length) {
        this.driveFolderStack = this.driveFolderStack.slice(0, index + 1);
        this.loadDriveFiles();
      }
    }

    navigateUpDriveFolder() {
      if (this.driveSearchInput && this.driveSearchInput.value.trim()) {
        this.driveSearchInput.value = '';
        this.loadDriveFiles();
        return;
      }
      if (this.driveFolderStack.length > 1) {
        this.driveFolderStack.pop();
        this.loadDriveFiles();
      }
    }

    renderDriveBreadcrumbs(searchQuery = '') {
      if (!this.driveBreadcrumbsEl) return;

      const getSourceIcon = (source) => {
        if (source === 'shared-with-me') return '<i class="fa-solid fa-user-group"></i> ';
        if (source === 'starred') return '<i class="fa-solid fa-star"></i> ';
        return '<i class="fa-solid fa-hard-drive"></i> ';
      };

      if (searchQuery) {
        const rootName = this.driveFolderStack[0] ? this.driveFolderStack[0].name : 'ไดรฟ์';
        this.driveBreadcrumbsEl.innerHTML = `
          <span class="cr-drive-crumb" data-crumb-index="root">${getSourceIcon(this.currentDriveSource)}${this.escapeHtml(rootName)}</span>
          <span class="cr-drive-crumb-sep"><i class="fa-solid fa-chevron-right"></i></span>
          <span class="cr-drive-crumb active"><i class="fa-solid fa-magnifying-glass"></i> ค้นหา "${this.escapeHtml(searchQuery)}"</span>
        `;
        const rootCrumb = this.driveBreadcrumbsEl.querySelector('[data-crumb-index="root"]');
        if (rootCrumb) {
          rootCrumb.addEventListener('click', () => {
            if (this.driveSearchInput) this.driveSearchInput.value = '';
            this.navigateToCrumbIndex(0);
          });
        }
        if (this.driveBtnUp) this.driveBtnUp.disabled = false;
        return;
      }

      let html = '';
      this.driveFolderStack.forEach((folder, idx) => {
        const isLast = idx === this.driveFolderStack.length - 1;
        const icon = idx === 0 ? getSourceIcon(this.currentDriveSource) : '<i class="fa-solid fa-folder"></i> ';

        if (idx > 0) {
          html += `<span class="cr-drive-crumb-sep"><i class="fa-solid fa-chevron-right"></i></span>`;
        }

        if (isLast) {
          html += `<span class="cr-drive-crumb active">${icon}${this.escapeHtml(folder.name)}</span>`;
        } else {
          html += `<span class="cr-drive-crumb" data-crumb-index="${idx}">${icon}${this.escapeHtml(folder.name)}</span>`;
        }
      });

      this.driveBreadcrumbsEl.innerHTML = html;

      // Attach breadcrumb click listeners
      this.driveBreadcrumbsEl.querySelectorAll('.cr-drive-crumb[data-crumb-index]').forEach(el => {
        el.addEventListener('click', () => {
          const idx = parseInt(el.dataset.crumbIndex, 10);
          this.navigateToCrumbIndex(idx);
        });
      });

      if (this.driveBtnUp) {
        this.driveBtnUp.disabled = this.driveFolderStack.length <= 1;
      }
    }

    async loadDriveFiles(searchQuery = '', silent = false) {
      if (!this.accessToken) {
        if (!silent && this.driveFilesListEl) {
          this.driveFilesListEl.innerHTML = `
            <div class="cr-empty-state">
              <div class="cr-empty-icon" style="color: #0F9D58;">
                <i class="fa-brands fa-google-drive fa-2x"></i>
              </div>
              <h3>เข้าสู่ระบบเพื่อดูไฟล์ใน Google Drive</h3>
              <p>เข้าสู่ระบบบัญชี Google ของคุณเพื่อเข้าถึงโฟลเดอร์และเอกสาร PDF ทั้งหมดในไดรฟ์</p>
              <button class="btn-primary cr-big-login-btn" id="btn-cr-login-drive">
                <i class="fa-brands fa-google"></i> เข้าสู่ระบบด้วย Google
              </button>
            </div>
          `;
          const btn = this.driveFilesListEl.querySelector('#btn-cr-login-drive');
          if (btn) btn.addEventListener('click', () => this.requestLogin());
        }
        return;
      }

      const refreshIcon = document.getElementById('icon-cr-refresh-drive');
      if (refreshIcon) refreshIcon.classList.add('fa-spin');

      if (!silent && this.driveFilesListEl) {
        this.driveFilesListEl.innerHTML = `
          <div class="cr-loading-state">
            <i class="fa-solid fa-spinner fa-spin fa-2x"></i>
            <p>กำลังเปิดอ่านไดรฟ์...</p>
          </div>
        `;
      }

      this.renderDriveBreadcrumbs(searchQuery);

      try {
        const currentFolder = this.driveFolderStack[this.driveFolderStack.length - 1] || { id: 'root', name: 'ไดรฟ์ของฉัน' };

        let q = '';
        const typeFilter = `(mimeType = 'application/vnd.google-apps.folder' or mimeType = 'application/pdf' or mimeType = 'text/html' or mimeType = 'application/xhtml+xml' or mimeType contains 'image/' or name contains '.html' or name contains '.htm')`;
        if (searchQuery) {
          const safeQ = searchQuery.replace(/'/g, "\\'");
          q = `trashed = false and (name contains '${safeQ}') and ${typeFilter}`;
        } else if (currentFolder.id === 'shared-with-me') {
          q = `sharedWithMe = true and trashed = false and ${typeFilter}`;
        } else if (currentFolder.id === 'starred') {
          q = `starred = true and trashed = false and ${typeFilter}`;
        } else {
          q = `'${currentFolder.id}' in parents and trashed = false and ${typeFilter}`;
        }

        const url = new URL('https://www.googleapis.com/drive/v3/files');
        url.searchParams.set('q', q);
        url.searchParams.set('fields', 'files(id, name, mimeType, modifiedTime, viewedByMeTime, size, iconLink, thumbnailLink, webViewLink)');
        if (currentFolder.id !== 'shared-with-me') {
          if (this.driveSortBy === 'recency') {
            url.searchParams.set('orderBy', 'folder,modifiedTime desc');
          } else if (this.driveSortBy === 'name_desc') {
            url.searchParams.set('orderBy', 'folder,name desc');
          } else {
            url.searchParams.set('orderBy', 'folder,name');
          }
        }
        url.searchParams.set('pageSize', '100');

        const res = await fetch(url.toString(), {
          headers: { Authorization: `Bearer ${this.accessToken}` }
        });

        if (!res.ok) {
          if (res.status === 401) {
            this.accessToken = null;
            localStorage.removeItem('farmnotes_google_access_token');
            this.trySilentRefresh();
            return;
          }
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error?.message || `HTTP ${res.status}`);
        }

        const data = await res.json();
        const items = data.files || [];

        // Partition folders and PDF/HTML/Image files
        const folders = [];
        const pdfFiles = [];
        items.forEach(item => {
          if (item.mimeType === 'application/vnd.google-apps.folder') {
            folders.push(item);
          } else if (
            item.mimeType === 'application/pdf' ||
            item.mimeType === 'text/html' ||
            item.mimeType === 'application/xhtml+xml' ||
            (item.mimeType && item.mimeType.startsWith('image/')) ||
            /\.(html|htm|png|jpe?g|webp|gif|bmp)$/i.test(item.name || '')
          ) {
            pdfFiles.push(item);
          }
        });

        this.currentDriveFolders = folders;
        this.currentDrivePdfFiles = pdfFiles;
        this.lastSearchQuery = searchQuery;

        this.applySortAndRender();
      } catch (err) {
        console.error('Failed to load Drive content:', err);
        if (!silent && this.driveFilesListEl) {
          this.driveFilesListEl.innerHTML = `
            <div class="cr-error-state">
              <i class="fa-solid fa-triangle-exclamation fa-2x"></i>
              <h3>ไม่สามารถโหลดเนื้อหาจาก Google Drive ได้</h3>
              <p>${this.escapeHtml(err.message)}</p>
              <button class="btn-secondary" id="btn-cr-retry-drive">
                <i class="fa-solid fa-rotate-right"></i> ลองใหม่
              </button>
            </div>
          `;
          const rBtn = this.driveFilesListEl.querySelector('#btn-cr-retry-drive');
          if (rBtn) rBtn.addEventListener('click', () => this.loadDriveFiles(searchQuery));
        }
      } finally {
        if (refreshIcon) refreshIcon.classList.remove('fa-spin');
      }
    }

    applySortAndRender() {
      if (!this.currentDriveFolders || !this.currentDrivePdfFiles) return;
      const folders = [...this.currentDriveFolders];
      const pdfFiles = [...this.currentDrivePdfFiles];

      if (this.driveSortBy === 'recency') {
        folders.sort((a, b) => new Date(b.modifiedTime || 0) - new Date(a.modifiedTime || 0));
        pdfFiles.sort((a, b) => new Date(b.modifiedTime || 0) - new Date(a.modifiedTime || 0));
      } else if (this.driveSortBy === 'name_desc') {
        folders.sort((a, b) => b.name.localeCompare(a.name, 'th'));
        pdfFiles.sort((a, b) => b.name.localeCompare(a.name, 'th'));
      } else {
        folders.sort((a, b) => a.name.localeCompare(b.name, 'th'));
        pdfFiles.sort((a, b) => a.name.localeCompare(b.name, 'th'));
      }

      this.renderDriveContent(folders, pdfFiles, this.lastSearchQuery || '');
    }

    renderDriveContent(folders, pdfFiles, query = '') {
      if (!this.driveFilesListEl) return;

      if (folders.length === 0 && pdfFiles.length === 0) {
        this.driveFilesListEl.innerHTML = `
          <div class="cr-empty-state">
            <div class="cr-empty-icon">
              <i class="fa-regular fa-folder-open fa-2x"></i>
            </div>
            <h3>${query ? 'ไม่พบโฟลเดอร์หรือไฟล์ PDF ที่ค้นหา' : 'โฟลเดอร์นี้ไม่มีไฟล์หรือโฟลเดอร์ย่อย'}</h3>
            <p>${query ? `ไม่มีไฟล์หรือโฟลเดอร์ชื่อ "${this.escapeHtml(query)}"` : 'ไม่พบโฟลเดอร์หรือเอกสาร PDF ในตำแหน่งนี้'}</p>
          </div>
        `;
        return;
      }

      let html = '';

      // 1. Folders Section
      if (folders.length > 0) {
        html += `
          <div class="cr-drive-section-title">
            <i class="fa-solid fa-folder"></i> โฟลเดอร์ (${folders.length})
          </div>
          <div class="cr-drive-folder-grid">
        `;
        folders.forEach(folder => {
          html += `
            <div class="cr-drive-folder-card" data-folder-id="${folder.id}" data-folder-name="${this.escapeHtml(folder.name)}">
              <div class="cr-drive-folder-icon">
                <i class="fa-solid fa-folder"></i>
              </div>
              <div class="cr-drive-folder-name" title="${this.escapeHtml(folder.name)}">
                ${this.escapeHtml(folder.name)}
              </div>
              <div class="cr-drive-folder-arrow">
                <i class="fa-solid fa-chevron-right"></i>
              </div>
            </div>
          `;
        });
        html += `</div>`;
      }

      // 2. PDF Files Section
      if (pdfFiles.length > 0) {
        const visibleFiles = this._imagePickCallback
          ? pdfFiles.filter(f => (f.mimeType && f.mimeType.startsWith('image/')) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name || ''))
          : pdfFiles;

        if (visibleFiles.length > 0) {
        html += `
          <div class="cr-drive-section-title">
            <i class="fa-solid fa-file-lines"></i> ${this._imagePickCallback ? `เลือกรูปภาพ (${visibleFiles.length})` : `เอกสาร PDF / HTML / รูปภาพ (${visibleFiles.length})`}
          </div>
          <div class="cr-drive-grid">
        `;
        visibleFiles.forEach(file => {
          const isImg = (file.mimeType && file.mimeType.startsWith('image/')) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name || '');
          const isHtml = file.mimeType === 'text/html' || file.mimeType === 'application/xhtml+xml' || /\.(html|htm)$/i.test(file.name || '');
          const sizeStr = file.size ? this.formatFileSize(file.size) : (isImg ? 'IMG' : (isHtml ? 'HTML' : 'PDF'));
          const dateStr = file.modifiedTime ? this.formatDate(file.modifiedTime) : '';
          const iconHtml = isImg
            ? '<i class="fa-regular fa-image" style="color:#10B981;"></i>'
            : (isHtml ? '<i class="fa-solid fa-code" style="color:#6366F1;"></i>' : '<i class="fa-solid fa-file-pdf"></i>');
          const typeTag = isImg ? 'IMAGE' : (isHtml ? 'HTML' : 'PDF');
          const btnLabel = this._imagePickCallback && isImg
            ? 'แทรกเป็นหน้า'
            : (isHtml ? 'นำเข้า HTML' : (isImg ? 'เปิดเป็นสมุด' : 'นำเข้าเป็นสมุด'));

          html += `
            <div class="cr-drive-file-card">
              <div class="cr-drive-file-top">
                <div class="cr-drive-file-icon" ${isImg ? 'style="background:rgba(16,185,129,0.14);"' : (isHtml ? 'style="background:rgba(99,102,241,0.14);"' : '')}>
                  ${iconHtml}
                </div>
                <div class="cr-drive-file-details">
                  <h4 class="cr-drive-file-name" title="${this.escapeHtml(file.name)}">${this.escapeHtml(file.name)}</h4>
                  <div class="cr-drive-file-meta">
                    <span>${typeTag} • ${sizeStr}</span>
                    ${dateStr ? `<span>•</span><span>${dateStr}</span>` : ''}
                  </div>
                </div>
              </div>
              <div class="cr-drive-file-actions">
                <button class="btn-drive-import cr-import-drive-file-btn" data-file-id="${file.id}" data-file-name="${this.escapeHtml(file.name)}">
                  <i class="fa-solid fa-file-import"></i> ${btnLabel}
                </button>
              </div>
            </div>
          `;
        });
        html += `</div>`;
        }
      }

      this.driveFilesListEl.innerHTML = html;

      // Attach Folder Click Listeners (drill-down inside folder)
      this.driveFilesListEl.querySelectorAll('.cr-drive-folder-card').forEach(fCard => {
        fCard.addEventListener('click', () => {
          const fId = fCard.dataset.folderId;
          const fName = fCard.dataset.folderName;
          this.navigateToFolder(fId, fName);
        });
      });

      // Attach PDF Import Click Listeners
      this.driveFilesListEl.querySelectorAll('.cr-import-drive-file-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const fId = btn.dataset.fileId;
          const fName = btn.dataset.fileName;
          this.importDrivePdf(fId, fName, btn);
        });
      });
    }

    formatFileSize(bytes) {
      const b = parseInt(bytes, 10);
      if (isNaN(b) || b === 0) return '0 B';
      if (b < 1024) return b + ' B';
      if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
      return (b / (1024 * 1024)).toFixed(1) + ' MB';
    }

    formatDate(isoString) {
      try {
        const d = new Date(isoString);
        return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });
      } catch (e) {
        return '';
      }
    }

    async handleDirectLinkImport() {
      const input = document.getElementById('cr-direct-link-input');
      const url = input ? input.value.trim() : '';
      if (!url) {
        this.showToast('กรุณาวางลิงก์ Google Drive หรือ Classroom', 2500);
        return;
      }

      let fileId = '';
      const match1 = url.match(/\/d\/([a-zA-Z0-9_-]+)/);
      const match2 = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);

      if (match1 && match1[1]) {
        fileId = match1[1];
      } else if (match2 && match2[1]) {
        fileId = match2[1];
      } else if (/^[a-zA-Z0-9_-]{20,}$/.test(url)) {
        fileId = url;
      }

      if (!fileId) {
        this.showToast('ไม่สามารถระบุรหัสไฟล์จากลิงก์ที่วางได้ กรุณาตรวจสอบลิงก์', 3500);
        return;
      }

      const btn = document.getElementById('btn-cr-import-by-link');
      let resolvedName = 'Classroom_Sheet.pdf';
      if (this.accessToken) {
        try {
          const metaRes = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?fields=name,mimeType`, {
            headers: { Authorization: `Bearer ${this.accessToken}` }
          });
          if (metaRes.ok) {
            const meta = await metaRes.json();
            if (meta && meta.name) resolvedName = meta.name;
          }
        } catch (e) {}
      }
      await this.importDrivePdf(fileId, resolvedName, btn);
    }

    showToast(msg, duration = 2500) {
      if (window.CustomDialog && window.CustomDialog.toast) {
        window.CustomDialog.toast(msg, duration);
      } else {
        console.log('[ClassroomExplorer]', msg);
      }
    }

    escapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }
  }

  // Export globally
  window.ClassroomExplorer = new ClassroomExplorer();

})();
