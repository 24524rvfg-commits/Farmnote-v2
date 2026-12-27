/**
 * Tool Definitions & Algorithmic Geometry Helpers (File Protocol Compatible)
 */

window.hexToRgba = function(hex, alpha = 0.4) {
  if (!hex) return `rgba(255, 214, 10, ${alpha})`;
  let c = hex.replace('#', '');
  if (c.length === 3) c = c.split('').map(x => x + x).join('');
  const r = parseInt(c.substring(0, 2), 16) || 0;
  const g = parseInt(c.substring(2, 4), 16) || 0;
  const b = parseInt(c.substring(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

// Immediate response on pointerdown for stylus/touch (eliminates jitter-induced click drops)
window.bindInstantTap = function(el, callback) {
  if (!el || typeof callback !== 'function') return;
  let lastTrigger = 0;
  const execute = (e) => {
    const now = Date.now();
    if (now - lastTrigger < 280) return; // Debounce synthetic duplicate events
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

const _savedTool = localStorage.getItem('farmnotes_last_tool');
const _savedColor = localStorage.getItem('farmnotes_last_color');
const _savedSize = localStorage.getItem('farmnotes_last_size');
const _savedPenStyle = localStorage.getItem('farmnotes_last_pen_style');
const _savedHlHex = localStorage.getItem('farmnotes_last_hl_hex');
const _savedHlSize = localStorage.getItem('farmnotes_last_hl_size');
const _savedEraserMode = localStorage.getItem('farmnotes_last_eraser_mode');
const _savedShapeType = localStorage.getItem('farmnotes_last_shape_type');

window.ToolState = {
  currentTool: (_savedTool && _savedTool !== 'image') ? _savedTool : 'pen', // 'pen', 'highlighter', 'pencil', 'eraser', 'shape', 'fill', 'lasso', 'text', 'laser'
  penStyle: _savedPenStyle || 'fountain', // 'fountain', 'ballpoint', 'brush'
  color: _savedColor || '#1C1C1E',
  fillColor: _savedColor || '#1C1C1E',
  size: _savedSize ? parseFloat(_savedSize) : 4, // stroke width
  opacity: 1.0,
  eraserMode: _savedEraserMode || 'pixel', // 'pixel', 'object'
  eraserSize: 20,
  highlighterHex: _savedHlHex || '#FFD60A',
  highlighterColor: window.hexToRgba ? window.hexToRgba(_savedHlHex || '#FFD60A', 0.4) : 'rgba(255, 214, 10, 0.4)',
  highlighterSize: _savedHlSize ? parseFloat(_savedHlSize) : 24,
  pencilColor: '#3A3A3C',
  pencilSize: 3,
  shapeType: _savedShapeType || 'auto',
  textFontSize: 18,
  textColor: '#1C1C1E'
};

// Global Application Settings (Input Mode, Touch Drawing & Left-Handed Stylus Calibration)
window.AppSettings = {
  getTouchDrawing: function() {
    return localStorage.getItem('farmnotes_touch_drawing') === 'true';
  },
  setTouchDrawing: function(enabled) {
    const val = !!enabled;
    localStorage.setItem('farmnotes_touch_drawing', val ? 'true' : 'false');
    window.dispatchEvent(new CustomEvent('farmnotes-input-mode-changed', {
      detail: { touchDrawing: val }
    }));
    return val;
  },
  getHandedness: function() {
    return localStorage.getItem('farmnotes_handedness') || 'right';
  },
  setHandedness: function(val) {
    const hand = val === 'left' ? 'left' : 'right';
    localStorage.setItem('farmnotes_handedness', hand);
    window.dispatchEvent(new CustomEvent('farmnotes-handedness-changed', {
      detail: { handedness: hand }
    }));
    return hand;
  },
  getStylusOffsetX: function() {
    const saved = localStorage.getItem('farmnotes_stylus_offset_x');
    return saved !== null ? parseFloat(saved) : 5.0;
  },
  setStylusOffsetX: function(val) {
    const num = Math.max(0, Math.min(20, parseFloat(val) || 0));
    localStorage.setItem('farmnotes_stylus_offset_x', num);
    window.dispatchEvent(new CustomEvent('farmnotes-stylus-offset-changed', {
      detail: { offsetX: num }
    }));
    return num;
  },
  getAutoTiltCompensation: function() {
    return localStorage.getItem('farmnotes_auto_tilt') !== 'false';
  },
  setAutoTiltCompensation: function(enabled) {
    const val = !!enabled;
    localStorage.setItem('farmnotes_auto_tilt', val ? 'true' : 'false');
    window.dispatchEvent(new CustomEvent('farmnotes-auto-tilt-changed', {
      detail: { autoTilt: val }
    }));
    return val;
  }
};

// Spline smoothing interpolation for smooth natural handwriting with jitter elimination
window.catmullRomSpline = function(points, maxSamplesPerSegment = 4) {
  if (!points || points.length < 3) return points || [];

  // Pre-filter: remove points that are too close (< 0.6px) to prevent Catmull-Rom polynomial ripple
  // Low threshold ensures small Thai vowels, accents, and punctuation marks are fully captured
  const filtered = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = filtered[filtered.length - 1];
    const curr = points[i];
    const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    if (dist >= 0.6 || i === points.length - 1) {
      filtered.push(curr);
    }
  }

  if (filtered.length < 3) return filtered;

  const result = [];
  result.push(filtered[0]);

  for (let i = 0; i < filtered.length - 1; i++) {
    const p0 = i > 0 ? filtered[i - 1] : filtered[i];
    const p1 = filtered[i];
    const p2 = filtered[i + 1];
    const p3 = i < filtered.length - 2 ? filtered[i + 2] : p2;

    const segDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    // Adaptive sample count: short segments don't need redundant sub-points!
    const steps = Math.max(1, Math.min(maxSamplesPerSegment, Math.round(segDist / 2.0)));

    for (let t = 1; t <= steps; t++) {
      const u = t / steps;
      const u2 = u * u;
      const u3 = u2 * u;

      const x = 0.5 * (
        (2 * p1.x) +
        (-p0.x + p2.x) * u +
        (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * u2 +
        (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * u3
      );

      const y = 0.5 * (
        (2 * p1.y) +
        (-p0.y + p2.y) * u +
        (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * u2 +
        (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * u3
      );

      const pr1 = p1.pressure !== undefined ? p1.pressure : 0.5;
      const pr2 = p2.pressure !== undefined ? p2.pressure : 0.5;
      const pressure = pr1 + (pr2 - pr1) * u;

      result.push({ x, y, pressure });
    }
  }

  return result;
};

// Corner detection helper for polygon shape classification
window.findCornerPoints = function(points) {
  if (!points || points.length < 6) return [];
  const corners = [];
  const minAngle = 0.42; // Radians threshold for sharp directional turns

  for (let i = 2; i < points.length - 2; i += 2) {
    const pPrev = points[i - 2];
    const pCurr = points[i];
    const pNext = points[i + 2];

    const v1 = { x: pCurr.x - pPrev.x, y: pCurr.y - pPrev.y };
    const v2 = { x: pNext.x - pCurr.x, y: pNext.y - pCurr.y };

    const dot = v1.x * v2.x + v1.y * v2.y;
    const mag1 = Math.hypot(v1.x, v1.y);
    const mag2 = Math.hypot(v2.x, v2.y);

    if (mag1 > 0 && mag2 > 0) {
      const cosAngle = Math.max(-1, Math.min(1, dot / (mag1 * mag2)));
      const angle = Math.acos(cosAngle);
      if (angle > minAngle) {
        if (corners.length === 0 || Math.hypot(pCurr.x - corners[corners.length - 1].x, pCurr.y - corners[corners.length - 1].y) > 14) {
          corners.push(pCurr);
        }
      }
    }
  }
  return corners;
};

// Function to classify triangle subtype: Right-Angled Triangle vs Equilateral Triangle vs General Triangle
window.classifyTriangle = function(p1, p2, p3) {
  const d12 = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const d23 = Math.hypot(p3.x - p2.x, p3.y - p2.y);
  const d31 = Math.hypot(p1.x - p3.x, p1.y - p3.y);

  const angleAt = (A, V, B) => {
    const v1 = { x: A.x - V.x, y: A.y - V.y };
    const v2 = { x: B.x - V.x, y: B.y - V.y };
    const dot = v1.x * v2.x + v1.y * v2.y;
    const mag1 = Math.hypot(v1.x, v1.y);
    const mag2 = Math.hypot(v2.x, v2.y);
    if (mag1 === 0 || mag2 === 0) return 0;
    return Math.acos(Math.max(-1, Math.min(1, dot / (mag1 * mag2)))) * (180 / Math.PI);
  };

  const a1 = angleAt(p2, p1, p3);
  const a2 = angleAt(p1, p2, p3);
  const a3 = angleAt(p1, p3, p2);

  // 1. Right-Angled Triangle (One angle near 90 degrees)
  if (Math.abs(a1 - 90) < 15) {
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy);
    const side3Len = Math.hypot(p3.x - p1.x, p3.y - p1.y);
    const perpX = -dy / (len || 1), perpY = dx / (len || 1);
    const dot = (p3.x - p1.x) * perpX + (p3.y - p1.y) * perpY;
    const sign = dot >= 0 ? 1 : -1;
    return {
      type: 'triangle',
      p1: { x: p1.x, y: p1.y },
      p2: { x: p2.x, y: p2.y },
      p3: { x: p1.x + perpX * sign * side3Len, y: p1.y + perpY * sign * side3Len }
    };
  }

  if (Math.abs(a2 - 90) < 15) {
    const dx = p3.x - p2.x, dy = p3.y - p2.y;
    const len = Math.hypot(dx, dy);
    const side1Len = Math.hypot(p1.x - p2.x, p1.y - p2.y);
    const perpX = -dy / (len || 1), perpY = dx / (len || 1);
    const dot = (p1.x - p2.x) * perpX + (p1.y - p2.y) * perpY;
    const sign = dot >= 0 ? 1 : -1;
    return {
      type: 'triangle',
      p1: { x: p2.x + perpX * sign * side1Len, y: p2.y + perpY * sign * side1Len },
      p2: { x: p2.x, y: p2.y },
      p3: { x: p3.x, y: p3.y }
    };
  }

  if (Math.abs(a3 - 90) < 15) {
    const dx = p1.x - p3.x, dy = p1.y - p3.y;
    const len = Math.hypot(dx, dy);
    const side2Len = Math.hypot(p2.x - p3.x, p2.y - p3.y);
    const perpX = -dy / (len || 1), perpY = dx / (len || 1);
    const dot = (p2.x - p3.x) * perpX + (p2.y - p3.y) * perpY;
    const sign = dot >= 0 ? 1 : -1;
    return {
      type: 'triangle',
      p1: { x: p1.x, y: p1.y },
      p2: { x: p3.x + perpX * sign * side2Len, y: p3.y + perpY * sign * side2Len },
      p3: { x: p3.x, y: p3.y }
    };
  }

  // 2. Equilateral Triangle (All sides equal within 20%)
  const avgLen = (d12 + d23 + d31) / 3;
  if (Math.abs(d12 - avgLen) / avgLen < 0.22 &&
      Math.abs(d23 - avgLen) / avgLen < 0.22 &&
      Math.abs(d31 - avgLen) / avgLen < 0.22) {
    const cx = (p1.x + p2.x + p3.x) / 3;
    const cy = (p1.y + p2.y + p3.y) / 3;
    const radius = avgLen / Math.sqrt(3);
    const initialAngle = Math.atan2(p1.y - cy, p1.x - cx);

    return {
      type: 'triangle',
      p1: { x: cx + radius * Math.cos(initialAngle), y: cy + radius * Math.sin(initialAngle) },
      p2: { x: cx + radius * Math.cos(initialAngle + (Math.PI * 2 / 3)), y: cy + radius * Math.sin(initialAngle + (Math.PI * 2 / 3)) },
      p3: { x: cx + radius * Math.cos(initialAngle + (Math.PI * 4 / 3)), y: cy + radius * Math.sin(initialAngle + (Math.PI * 4 / 3)) }
    };
  }

  return { type: 'triangle', p1, p2, p3 };
};

// Ramer-Douglas-Peucker (RDP) Curve Simplification for Vertex Identification
window.ramerDouglasPeucker = function(pts, epsilon) {
  if (!pts || pts.length < 3) return pts || [];
  let dmax = 0;
  let index = 0;
  const end = pts.length - 1;

  for (let i = 1; i < end; i++) {
    const dx = pts[end].x - pts[0].x;
    const dy = pts[end].y - pts[0].y;
    const mag = Math.hypot(dx, dy);
    let d = 0;
    if (mag === 0) {
      d = Math.hypot(pts[i].x - pts[0].x, pts[i].y - pts[0].y);
    } else {
      d = Math.abs(dy * pts[i].x - dx * pts[i].y + pts[end].x * pts[0].y - pts[end].y * pts[0].x) / mag;
    }
    if (d > dmax) {
      index = i;
      dmax = d;
    }
  }

  if (dmax > epsilon) {
    const res1 = window.ramerDouglasPeucker(pts.slice(0, index + 1), epsilon);
    const res2 = window.ramerDouglasPeucker(pts.slice(index), epsilon);
    return res1.slice(0, res1.length - 1).concat(res2);
  } else {
    return [pts[0], pts[end]];
  }
};

// High-Precision Shape Recognition (RDP Vertices + Triangle Protection)
window.detectShape = function(points) {
  if (!points || points.length < 3) return null;

  const start = points[0];
  const end = points[points.length - 1];
  const distStartEnd = Math.hypot(end.x - start.x, end.y - start.y);

  let totalLength = 0;
  let minX = points[0].x, maxX = points[0].x, minY = points[0].y, maxY = points[0].y;

  for (let i = 1; i < points.length; i++) {
    totalLength += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    minX = Math.min(minX, points[i].x);
    maxX = Math.max(maxX, points[i].x);
    minY = Math.min(minY, points[i].y);
    maxY = Math.max(maxY, points[i].y);
  }

  const width = Math.max(1, maxX - minX);
  const height = Math.max(1, maxY - minY);
  const diagonal = Math.hypot(width, height);

  // Check forced shape selection in ToolState
  const forcedMode = window.ToolState ? window.ToolState.shapeType : 'auto';

  if (forcedMode === 'line') {
    return { type: 'line', x1: start.x, y1: start.y, x2: end.x, y2: end.y };
  }
  if (forcedMode === 'circle') {
    return { type: 'circle', cx: minX + width / 2, cy: minY + height / 2, r: (width + height) / 4 };
  }
  if (forcedMode === 'rectangle') {
    return { type: 'rectangle', x: minX, y: minY, w: width, h: height };
  }
  if (forcedMode === 'triangle') {
    const corners = window.findCornerPoints(points);
    if (corners.length >= 3) {
      return window.classifyTriangle(corners[0], corners[1], corners[2]);
    }
    // Fallback 3-point triangle from bounding box
    return window.classifyTriangle(
      { x: minX + width / 2, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY }
    );
  }

  // ===== AUTO-DETECTION ENGINE =====

  // 1. OPEN PATH (Start & End far apart -> Straight Line!)
  if (distStartEnd > 70 || distStartEnd > totalLength * 0.32) {
    return { type: 'line', x1: start.x, y1: start.y, x2: end.x, y2: end.y };
  }

  // 2. Ramer-Douglas-Peucker (RDP) Vertex Counting
  const epsilon = Math.max(9, diagonal * 0.085);
  const simplified = window.ramerDouglasPeucker(points, epsilon);

  // Unique vertices (remove close start/end duplicates)
  const vertices = [];
  for (let p of simplified) {
    if (vertices.length === 0 || Math.hypot(p.x - vertices[vertices.length - 1].x, p.y - vertices[vertices.length - 1].y) > 12) {
      vertices.push(p);
    }
  }
  if (vertices.length > 1 && Math.hypot(vertices[vertices.length - 1].x - vertices[0].x, vertices[vertices.length - 1].y - vertices[0].y) < 16) {
    vertices.pop();
  }

  const vertexCount = vertices.length;

  // 3. TRIANGLE DETECTION (3 Vertices via RDP or 3 sharp corner turns)
  const corners = window.findCornerPoints(points);

  if (vertexCount === 3 || corners.length === 3) {
    const pts = corners.length >= 3 ? corners : vertices;
    return window.classifyTriangle(pts[0], pts[1], pts[2]);
  }

  // 4. RECTANGLE / SQUARE DETECTION (4 Vertices via RDP or 4 sharp corners)
  if (vertexCount === 4 || corners.length >= 4) {
    return { type: 'rectangle', x: minX, y: minY, w: width, h: height };
  }

  // 5. CIRCLE / ELLIPSE TEST vs RECTANGLE (For high-vertex smooth curves)
  const cx = minX + width / 2;
  const cy = minY + height / 2;
  const avgRadius = (width + height) / 4;

  let totalRadiusDev = 0;
  for (let i = 0; i < points.length; i += 3) {
    const dist = Math.hypot(points[i].x - cx, points[i].y - cy);
    totalRadiusDev += Math.abs(dist - avgRadius);
  }
  const avgDevRatio = (totalRadiusDev / (points.length / 3)) / (avgRadius || 1);

  // If stroke has low variance from center -> Genuine CIRCLE!
  if (avgDevRatio < 0.22 && vertexCount > 4) {
    return { type: 'circle', cx, cy, r: avgRadius };
  }

  // 6. DEFAULT FALLBACK BASED ON VERTICES / ASPECT
  if (vertexCount <= 3) {
    const pts = vertices.length >= 3 ? vertices : [
      { x: minX + width / 2, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY }
    ];
    return window.classifyTriangle(pts[0], pts[1], pts[2]);
  }

  return { type: 'rectangle', x: minX, y: minY, w: width, h: height };
};


// Point-in-polygon test for Lasso
window.isPointInPolygon = function(point, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x, yi = polygon[i].y;
    const xj = polygon[j].x, yj = polygon[j].y;

    const intersect = ((yi > point.y) !== (yj > point.y))
        && (point.x < (xj - xi) * (point.y - yi) / (yj - yi) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
};

// Check if stroke intersects lasso
window.isStrokeInLasso = function(stroke, lassoPoints) {
  if (!stroke.points || stroke.points.length === 0) return false;
  const step = Math.max(1, Math.min(3, Math.floor(stroke.points.length / 80)));
  for (let i = 0; i < stroke.points.length; i += step) {
    if (window.isPointInPolygon(stroke.points[i], lassoPoints)) return true;
  }
  return false;
};

// ── Global Custom Modal Dialog & Toast System (File Protocol Compatible) ─────
window.CustomDialog = {
  _getElements() {
    const modal = document.getElementById('modal-custom-dialog');
    const title = document.getElementById('custom-dialog-title');
    const message = document.getElementById('custom-dialog-message');
    const inputCont = document.getElementById('custom-dialog-input-container');
    const input = document.getElementById('custom-dialog-input');
    const selectCont = document.getElementById('custom-dialog-select-container');
    const select = document.getElementById('custom-dialog-select');
    const btnCancel = document.getElementById('btn-custom-dialog-cancel');
    const btnConfirm = document.getElementById('btn-custom-dialog-confirm');
    const btnClose = modal ? modal.querySelector('.close-custom-dialog') : null;
    return { modal, title, message, inputCont, input, selectCont, select, btnCancel, btnConfirm, btnClose };
  },

  confirm(titleText, messageText) {
    return new Promise((resolve) => {
      const els = this._getElements();
      if (!els.modal) {
        resolve(window.confirm(messageText || titleText));
        return;
      }

      els.title.innerText = titleText || 'ยืนยันทำรายการ';
      els.message.innerText = messageText || '';
      if (els.inputCont) els.inputCont.classList.add('hidden');
      if (els.selectCont) els.selectCont.classList.add('hidden');
      if (els.btnCancel) els.btnCancel.classList.remove('hidden');

      // Purge prior event listeners by cloning button nodes
      const btnConfirm = els.btnConfirm.cloneNode(true);
      btnConfirm.innerText = 'ตกลง';
      els.btnConfirm.replaceWith(btnConfirm);

      const btnCancel = els.btnCancel.cloneNode(true);
      btnCancel.innerText = 'ยกเลิก';
      els.btnCancel.replaceWith(btnCancel);

      const btnClose = els.btnClose ? els.btnClose.cloneNode(true) : null;
      if (els.btnClose && btnClose) els.btnClose.replaceWith(btnClose);

      els.modal.classList.remove('hidden');

      let done = false;
      const finish = (result) => {
        if (done) return;
        done = true;
        els.modal.classList.add('hidden');
        els.modal.removeEventListener('click', onBackdrop);
        resolve(result);
      };

      const onBackdrop = (e) => {
        if (e.target === els.modal) finish(false);
      };

      btnConfirm.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      });

      btnCancel.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      });

      if (btnClose) {
        btnClose.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          finish(false);
        });
      }

      els.modal.addEventListener('click', onBackdrop);
    });
  },

  alert(titleText, messageText) {
    return new Promise((resolve) => {
      const els = this._getElements();
      if (!els.modal) {
        window.alert(messageText || titleText);
        resolve();
        return;
      }

      els.title.innerText = titleText || 'แจ้งเตือน';
      els.message.innerText = messageText || '';
      if (els.inputCont) els.inputCont.classList.add('hidden');
      if (els.selectCont) els.selectCont.classList.add('hidden');
      if (els.btnCancel) els.btnCancel.classList.add('hidden');

      const btnConfirm = els.btnConfirm.cloneNode(true);
      btnConfirm.innerText = 'ตกลง';
      els.btnConfirm.replaceWith(btnConfirm);

      const btnClose = els.btnClose ? els.btnClose.cloneNode(true) : null;
      if (els.btnClose && btnClose) els.btnClose.replaceWith(btnClose);

      els.modal.classList.remove('hidden');

      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        els.modal.classList.add('hidden');
        els.btnCancel.classList.remove('hidden');
        els.modal.removeEventListener('click', onBackdrop);
        resolve();
      };

      const onBackdrop = (e) => {
        if (e.target === els.modal) finish();
      };

      btnConfirm.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        finish();
      });

      if (btnClose) {
        btnClose.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          finish();
        });
      }

      els.modal.addEventListener('click', onBackdrop);
    });
  },

  toast(message, duration = 2200) {
    let toast = document.getElementById('app-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'app-toast';
      toast.style.cssText = `
        position: fixed;
        bottom: 32px;
        left: 50%;
        transform: translateX(-50%) translateY(20px);
        background: rgba(28, 28, 30, 0.94);
        color: #FFFFFF;
        padding: 10px 22px;
        border-radius: 24px;
        font-size: 13.5px;
        font-weight: 500;
        box-shadow: 0 8px 26px rgba(0,0,0,0.28);
        z-index: 300050;
        opacity: 0;
        transition: all 0.25s ease-out;
        pointer-events: none;
        display: flex;
        align-items: center;
        gap: 8px;
      `;
      document.body.appendChild(toast);
    }

    toast.innerText = message;
    toast.style.opacity = '1';
    toast.style.transform = 'translateX(-50%) translateY(0)';

    if (toast._timer) clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateX(-50%) translateY(20px)';
    }, duration);
  }
};

// Screen Wake Lock Manager — Permanently keeps screen awake on Chromebook / tablets / PC
window.WakeLockManager = {
  wakeLock: null,
  _listenersBound: false,

  init() {
    if (!this._listenersBound) {
      this._listenersBound = true;

      // Re-acquire lock when page visibility changes (switching back to tab)
      document.addEventListener('visibilitychange', async () => {
        if (document.visibilityState === 'visible') {
          await this.request();
        }
      });

      // Keep-alive heartbeat: re-check every 25 seconds
      setInterval(() => {
        if (document.visibilityState === 'visible' && !this.isActive()) {
          this.request();
        }
      }, 25000);

      // Re-acquire on user interaction if lost
      ['pointerdown', 'keydown', 'touchstart'].forEach(evt => {
        window.addEventListener(evt, () => {
          if (!this.isActive() && document.visibilityState === 'visible') {
            this.request();
          }
        }, { passive: true });
      });
    }

    this.request();
  },

  async request() {
    if (!('wakeLock' in navigator)) return false;
    try {
      if (this.wakeLock && !this.wakeLock.released) {
        return true;
      }
      this.wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLock.addEventListener('release', () => {
        this.wakeLock = null;
      });
      return true;
    } catch (err) {
      this.wakeLock = null;
      return false;
    }
  },

  isActive() {
    return !!(this.wakeLock && !this.wakeLock.released);
  }
};


// Load optional libraries once, retrying failed requests on the next use.
const farmNotesLibraries = {'pdfjsLib': 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'PDFLib': 'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js', 'Tesseract': 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js'};
const pendingLibraries = new Map();
window.loadFarmNotesLibrary = function (name) {
  if (window[name]) return Promise.resolve(window[name]);
  if (!pendingLibraries.has(name)) {
    const ready = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.crossOrigin = 'anonymous';
      script.src = farmNotesLibraries[name];
      script.onload = () => window[name] ? resolve(window[name]) : script.onerror();
      script.onerror = () => {
        script.remove();
        reject(new Error('โหลด ' + name + ' ไม่สำเร็จ กรุณาตรวจสอบอินเทอร์เน็ต'));
      };
      document.head.appendChild(script);
    });
    pendingLibraries.set(name, ready.finally(() => pendingLibraries.delete(name)));
  }
  return pendingLibraries.get(name);
};
