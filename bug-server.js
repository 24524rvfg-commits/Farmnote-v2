const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PORT = parseInt(process.env.BUG_PORT || '8787', 10);
const UPLOAD_DIR = path.resolve(__dirname, '..', 'bug-uploads');
const APP_DIR = __dirname;

if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

function getLanIPs() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Access-Control-Request-Private-Network');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
}

function readJsonBody(req, maxBytes = 60 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error('Payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function listBugFiles() {
  const entries = fs.readdirSync(UPLOAD_DIR, { withFileTypes: true });
  const files = [];
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (!['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) continue;
    const full = path.join(UPLOAD_DIR, ent.name);
    const stat = fs.statSync(full);
    const metaPath = full + '.json';
    let meta = {};
    if (fs.existsSync(metaPath)) {
      try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch (e) {}
    }
    files.push({
      name: ent.name,
      url: '/files/' + encodeURIComponent(ent.name),
      fullPath: full,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      note: meta.note || '',
      createdAt: meta.createdAt || new Date(stat.mtimeMs).toISOString()
    });
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return files;
}

const PORTAL_HTML = `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>FarmNotes Local Bug Drop</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0; font-family: system-ui, -apple-system, sans-serif;
      background: #0b1120; color: #e2e8f0; padding: 18px;
    }
    .wrap { max-width: 980px; margin: 0 auto; }
    .hdr {
      display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
      gap: 12px; margin-bottom: 18px; padding: 14px 18px;
      background: #111827; border: 1px solid #1f2937; border-radius: 14px;
    }
    .title { font-size: 18px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
    .ips { font-size: 13px; color: #38bdf8; font-family: ui-monospace, monospace; }
    .card {
      background: #111827; border: 1px solid #1f2937; border-radius: 14px;
      padding: 16px; margin-bottom: 18px;
    }
    .dropzone {
      border: 2px dashed #334155; border-radius: 12px; padding: 24px;
      text-align: center; cursor: pointer; transition: 0.15s; background: #0f172a;
    }
    .dropzone.drag { border-color: #38bdf8; background: rgba(56,189,248,0.08); }
    .thumbs { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 12px; }
    .thumb {
      position: relative; width: 110px; height: 110px; border-radius: 10px;
      overflow: hidden; border: 1px solid #334155;
    }
    .thumb img { width: 100%; height: 100%; object-fit: cover; }
    .thumb button {
      position: absolute; top: 4px; right: 4px; width: 22px; height: 22px;
      border: none; border-radius: 50%; background: rgba(0,0,0,0.75); color: #fff; cursor: pointer;
    }
    textarea {
      width: 100%; margin-top: 12px; padding: 10px 12px; border-radius: 10px;
      border: 1px solid #334155; background: #0f172a; color: #f8fafc; resize: vertical; min-height: 54px;
      font-family: inherit;
    }
    .row { display: flex; gap: 10px; align-items: center; margin-top: 12px; flex-wrap: wrap; }
    .btn {
      border: none; border-radius: 10px; padding: 10px 16px; font-weight: 600;
      cursor: pointer; font-size: 14px; display: inline-flex; align-items: center; gap: 6px;
    }
    .btn-primary { background: #0ea5e9; color: #04121f; }
    .btn-primary:disabled { opacity: 0.5; cursor: not-allowed; }
    .btn-ghost { background: #1e293b; color: #cbd5e1; }
    .btn-danger { background: #7f1d1d; color: #fecaca; }
    .gallery {
      display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 14px;
    }
    .item {
      background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; overflow: hidden;
      display: flex; flex-direction: column;
    }
    .item img {
      width: 100%; height: 180px; object-fit: contain; background: #020617; cursor: zoom-in;
    }
    .item-body { padding: 10px 12px; font-size: 12px; display: flex; flex-direction: column; gap: 6px; }
    .item-note { color: #fde68a; white-space: pre-wrap; word-break: break-word; }
    .item-meta { color: #94a3b8; font-family: ui-monospace, monospace; font-size: 11px; }
    .item-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 4px; }
    .item-actions .btn { padding: 6px 10px; font-size: 12px; }
    .toast {
      position: fixed; bottom: 20px; right: 20px; background: #0ea5e9; color: #04121f;
      padding: 10px 16px; border-radius: 10px; font-weight: 700; display: none; z-index: 999;
    }
    .modal {
      position: fixed; inset: 0; background: rgba(0,0,0,0.88); display: none;
      align-items: center; justify-content: center; padding: 20px; z-index: 1000;
    }
    .modal img { max-width: 95vw; max-height: 92vh; border-radius: 8px; }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="hdr">
      <div class="title">🐞 FarmNotes Local Bug Drop</div>
      <div class="ips" id="lan-ips">กำลังโหลด IP...</div>
    </div>

    <div class="card">
      <div class="dropzone" id="dropzone">
        <div style="font-size:15px;font-weight:600;">แตะเพื่อเลือกรูป / ลากวาง / Ctrl+V วางภาพหน้าจอ</div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">ส่งจาก Chromebook เข้าโฟลเดอร์ bug-uploads บน PC ทันที</div>
        <input type="file" id="file-input" accept="image/*" multiple style="display:none" />
      </div>
      <div class="thumbs" id="thumbs"></div>
      <textarea id="note-input" placeholder="โน้ตบั๊ก (ไม่บังคับ) เช่น กดตรงไหนแล้วเพี้ยน..."></textarea>
      <div class="row">
        <button class="btn btn-primary" id="btn-upload" disabled>ส่งรูปเข้าคอม</button>
        <span id="upload-status" style="font-size:13px;color:#94a3b8;"></span>
      </div>
    </div>

    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <div style="font-weight:700;">ภาพที่รับมาแล้ว (<span id="count">0</span>)</div>
        <button class="btn btn-ghost" id="btn-refresh" style="padding:6px 12px;font-size:12px;">รีเฟรช</button>
      </div>
      <div class="gallery" id="gallery"></div>
    </div>
  </div>

  <div class="modal" id="preview-modal" onclick="this.style.display='none'">
    <img id="preview-img" src="" />
  </div>
  <div class="toast" id="toast"></div>

  <script>
    const dropzone = document.getElementById('dropzone');
    const fileInput = document.getElementById('file-input');
    const thumbsEl = document.getElementById('thumbs');
    const noteEl = document.getElementById('note-input');
    const btnUpload = document.getElementById('btn-upload');
    const statusEl = document.getElementById('upload-status');
    const galleryEl = document.getElementById('gallery');
    const countEl = document.getElementById('count');
    const lanIpsEl = document.getElementById('lan-ips');
    const toastEl = document.getElementById('toast');
    let pending = [];

    function toast(msg) {
      toastEl.textContent = msg;
      toastEl.style.display = 'block';
      clearTimeout(toast._t);
      toast._t = setTimeout(() => { toastEl.style.display = 'none'; }, 2200);
    }

    function addFiles(files) {
      for (const f of files) {
        if (!f.type.startsWith('image/')) continue;
        const reader = new FileReader();
        reader.onload = () => {
          pending.push({ name: f.name || ('shot-' + Date.now() + '.png'), dataUrl: reader.result });
          renderPending();
        };
        reader.readAsDataURL(f);
      }
    }

    function renderPending() {
      thumbsEl.innerHTML = '';
      pending.forEach((p, idx) => {
        const d = document.createElement('div');
        d.className = 'thumb';
        d.innerHTML = '<img src="' + p.dataUrl + '" /><button title="ลบ">×</button>';
        d.querySelector('button').onclick = () => { pending.splice(idx, 1); renderPending(); };
        thumbsEl.appendChild(d);
      });
      btnUpload.disabled = pending.length === 0;
    }

    dropzone.onclick = () => fileInput.click();
    fileInput.onchange = (e) => { addFiles(e.target.files); fileInput.value = ''; };
    dropzone.ondragover = (e) => { e.preventDefault(); dropzone.classList.add('drag'); };
    dropzone.ondragleave = () => dropzone.classList.remove('drag');
    dropzone.ondrop = (e) => { e.preventDefault(); dropzone.classList.remove('drag'); addFiles(e.dataTransfer.files); };
    document.addEventListener('paste', (e) => {
      if (e.clipboardData && e.clipboardData.files.length) addFiles(e.clipboardData.files);
    });

    btnUpload.onclick = async () => {
      if (!pending.length) return;
      btnUpload.disabled = true;
      statusEl.textContent = 'กำลังส่ง...';
      try {
        const res = await fetch('/api/upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ images: pending, note: noteEl.value.trim() })
        });
        const data = await res.json();
        if (data.ok) {
          pending = [];
          noteEl.value = '';
          renderPending();
          statusEl.textContent = 'ส่งแล้ว ' + data.saved.length + ' รูป!';
          toast('ส่งเข้าคอมเรียบร้อย');
          loadGallery();
        } else {
          statusEl.textContent = 'ผิดพลาด: ' + (data.error || 'unknown');
        }
      } catch (err) {
        statusEl.textContent = 'ส่งไม่สำเร็จ: ' + err.message;
      }
      btnUpload.disabled = pending.length === 0;
    };

    async function copyImage(url) {
      try {
        const res = await fetch(url);
        const blob = await res.blob();
        await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
        toast('คัดลอกรูปแล้ว! Ctrl+V ส่งได้เลย');
      } catch (e) {
        toast('คัดลอกไม่สำเร็จ (เปิดผ่าน localhost หรือคลิกขวาคัดลอก)');
      }
    }

    async function deleteFile(name) {
      await fetch('/api/files/' + encodeURIComponent(name), { method: 'DELETE' });
      loadGallery();
    }

    let lastHash = '';
    async function loadGallery() {
      try {
        const res = await fetch('/api/list');
        const data = await res.json();
        if (data.ips) {
          lanIpsEl.textContent = data.ips.map(ip => 'http://' + ip + ':' + data.port).join('  |  ') || ('http://localhost:' + data.port);
        }
        const hash = JSON.stringify(data.files.map(f => f.name + f.mtimeMs));
        if (hash === lastHash) return;
        lastHash = hash;
        countEl.textContent = data.files.length;
        galleryEl.innerHTML = '';
        for (const f of data.files) {
          const card = document.createElement('div');
          card.className = 'item';
          const dt = new Date(f.mtimeMs).toLocaleString('th-TH');
          card.innerHTML =
            '<img src="' + f.url + '" alt="' + f.name + '" />' +
            '<div class="item-body">' +
              (f.note ? '<div class="item-note">' + f.note.replace(/</g, '&lt;') + '</div>' : '') +
              '<div class="item-meta">' + f.name + ' · ' + dt + '</div>' +
              '<div class="item-actions">' +
                '<button class="btn btn-primary btn-copy-img">Copy รูป</button>' +
                '<button class="btn btn-ghost btn-copy-path">Copy Path</button>' +
                '<button class="btn btn-danger btn-del">ลบ</button>' +
              '</div>' +
            '</div>';
          card.querySelector('img').onclick = () => {
            document.getElementById('preview-img').src = f.url;
            document.getElementById('preview-modal').style.display = 'flex';
          };
          card.querySelector('.btn-copy-img').onclick = () => copyImage(f.url);
          card.querySelector('.btn-copy-path').onclick = () => {
            navigator.clipboard.writeText(f.fullPath);
            toast('คัดลอก Path แล้ว');
          };
          card.querySelector('.btn-del').onclick = () => deleteFile(f.name);
          galleryEl.appendChild(card);
        }
      } catch (e) {}
    }

    document.getElementById('btn-refresh').onclick = () => { lastHash = ''; loadGallery(); };
    loadGallery();
    setInterval(loadGallery, 2500);
  </script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  setCorsHeaders(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(reqUrl.pathname);

  if (pathname === '/api/ping' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, port: PORT, ips: getLanIPs(), uploadDir: UPLOAD_DIR }));
    return;
  }

  if (pathname === '/api/list' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, port: PORT, ips: getLanIPs(), uploadDir: UPLOAD_DIR, files: listBugFiles() }));
    return;
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const images = Array.isArray(body.images) ? body.images : [];
      const note = typeof body.note === 'string' ? body.note.trim() : '';
      if (images.length === 0) {
        res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'No images provided' }));
        return;
      }

      const saved = [];
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      images.forEach((img, idx) => {
        const m = String(img.dataUrl || '').match(/^data:image\/([a-zA-Z0-9+]+);base64,(.+)$/);
        if (!m) return;
        let ext = m[1].toLowerCase();
        if (ext === 'jpeg') ext = 'jpg';
        if (ext.includes('svg')) ext = 'svg';
        const fileName = `bug_${stamp}_${idx + 1}.${ext}`;
        const outPath = path.join(UPLOAD_DIR, fileName);
        fs.writeFileSync(outPath, Buffer.from(m[2], 'base64'));
        if (note || body.sourceUrl) {
          fs.writeFileSync(outPath + '.json', JSON.stringify({
            note,
            sourceUrl: body.sourceUrl || '',
            createdAt: new Date().toISOString()
          }, null, 2));
        }
        saved.push({ name: fileName, path: outPath });
      });

      console.log(`[BugDrop] Saved ${saved.length} image(s) -> ${UPLOAD_DIR}`);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, saved }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: err.message }));
    }
    return;
  }

  if (pathname.startsWith('/api/files/') && req.method === 'DELETE') {
    const fileName = path.basename(pathname.slice('/api/files/'.length));
    const target = path.join(UPLOAD_DIR, fileName);
    if (fs.existsSync(target)) fs.unlinkSync(target);
    if (fs.existsSync(target + '.json')) fs.unlinkSync(target + '.json');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (pathname.startsWith('/files/') && req.method === 'GET') {
    const fileName = path.basename(pathname.slice('/files/'.length));
    const target = path.join(UPLOAD_DIR, fileName);
    if (!fs.existsSync(target)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(target).pipe(res);
    return;
  }

  if (pathname.startsWith('/app')) {
    let rel = pathname.slice('/app'.length) || '/index.html';
    if (rel === '/') rel = '/index.html';
    const target = path.normalize(path.join(APP_DIR, rel));
    if (target.startsWith(APP_DIR) && fs.existsSync(target) && fs.statSync(target).isFile()) {
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(target).pipe(res);
      return;
    }
  }

  if (pathname === '/' || pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PORTAL_HTML);
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  const ips = getLanIPs();
  console.log('==================================================');
  console.log(' FarmNotes Local Bug Drop Server Running!');
  console.log(` PC Viewer : http://localhost:${PORT}`);
  ips.forEach(ip => console.log(` Chromebook: http://${ip}:${PORT}  (App: http://${ip}:${PORT}/app/)`));
  console.log(` Save Dir  : ${UPLOAD_DIR}`);
  console.log('==================================================');
});
