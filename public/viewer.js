/* =========================================================
   viewer.js — navegação por botões/swipe + zoom (pinch, dbl-tap)
   ========================================================= */
(function () {
  'use strict';

  const params = new URLSearchParams(location.search);
  const ids = (params.get('ids') || '').split(',').filter(Boolean);
  const startId = params.get('start') || ids[0];
  let index = Math.max(0, ids.indexOf(startId));

  const img      = document.getElementById('viewerImg');
  const counter  = document.getElementById('counter');
  const meta     = document.getElementById('meta');
  const btnPrev  = document.getElementById('btnPrev');
  const btnNext  = document.getElementById('btnNext');
  const btnReset = document.getElementById('btnZoomReset');
  const stage    = document.getElementById('stage');
  const hint     = document.getElementById('zoomHint');

  let currentUrl = null;
  let currentPhoto = null;

  // ---------- estado de zoom ----------
  const Z = { scale: 1, min: 1, max: 5, tx: 0, ty: 0 };
  const pointers = new Map();
  let lastPinchDist = 0;
  let lastTap = 0;

  function applyTransform() {
    img.style.transform =
      `translate(${Z.tx}px, ${Z.ty}px) scale(${Z.scale})`;
  }
  function resetZoom() {
    Z.scale = 1; Z.tx = 0; Z.ty = 0;
    applyTransform();
  }

  function setZoomAt(clientX, clientY, newScale) {
    newScale = Math.min(Z.max, Math.max(Z.min, newScale));
    const rect = stage.getBoundingClientRect();
    const cx = rect.width / 2 + Z.tx;
    const cy = rect.height / 2 + Z.ty;
    const dx = clientX - rect.left - cx;
    const dy = clientY - rect.top  - cy;
    const ratio = newScale / Z.scale;
    Z.tx -= dx * (ratio - 1);
    Z.ty -= dy * (ratio - 1);
    Z.scale = newScale;
    applyTransform();
  }

  // ---------- navegação ----------
  async function loadIndex(i) {
    if (!ids.length) return;
    index = (i + ids.length) % ids.length;
    const p = await PhotoDB.getById(ids[index]);
    if (!p) {
      counter.textContent = '—';
      return;
    }
    if (currentUrl) URL.revokeObjectURL(currentUrl);
    currentUrl = URL.createObjectURL(p.blob);
    currentPhoto = p;

    img.src = currentUrl;
    resetZoom();
    counter.textContent = `${index + 1}/${ids.length}`;
    meta.textContent = new Date(p.timestamp).toLocaleString();
  }

  btnPrev.addEventListener('click', () => loadIndex(index - 1));
  btnNext.addEventListener('click', () => loadIndex(index + 1));
  btnReset.addEventListener('click', resetZoom);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft')  loadIndex(index - 1);
    if (e.key === 'ArrowRight') loadIndex(index + 1);
    if (e.key === 'Escape')     location.href = 'index.html';
    if (e.key === '0')          resetZoom();
  });

  // ---------- swipe horizontal (quando sem zoom) ----------
  let swipeStartX = null, swipeStartY = null, swiping = false;
  stage.addEventListener('touchstart', (e) => {
    if (Z.scale > 1) return;
    const t = e.touches[0];
    swipeStartX = t.clientX; swipeStartY = t.clientY; swiping = true;
  }, { passive: true });
  stage.addEventListener('touchend', (e) => {
    if (!swiping) return;
    swiping = false;
    const t = e.changedTouches[0];
    const dx = t.clientX - swipeStartX;
    const dy = t.clientY - swipeStartY;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
      dx < 0 ? loadIndex(index + 1) : loadIndex(index - 1);
    }
  }, { passive: true });

  // ---------- pinch (pointer events) ----------
  stage.addEventListener('pointerdown', (e) => {
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      // detecta double tap
      const now = Date.now();
      if (now - lastTap < 280) {
        const targetScale = Z.scale > 1 ? 1 : 2.5;
        setZoomAt(e.clientX, e.clientY, targetScale);
        lastTap = 0;
        return;
      }
      lastTap = now;
    }
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      lastPinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
  });

  stage.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    const dx = e.clientX - prev.x;
    const dy = e.clientY - prev.y;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const midX = (a.x + b.x) / 2;
      const midY = (a.y + b.y) / 2;
      const ratio = dist / lastPinchDist;
      lastPinchDist = dist;
      setZoomAt(midX, midY, Z.scale * ratio);
    } else if (Z.scale > 1) {
      // pan
      Z.tx += dx;
      Z.ty += dy;
      applyTransform();
    }
  });

  stage.addEventListener('pointerup', (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) lastPinchDist = 0;
  });
  stage.addEventListener('pointercancel', (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) lastPinchDist = 0;
  });

  // ---------- wheel zoom (desktop) ----------
  stage.addEventListener('wheel', (e) => {
    if (!e.ctrlKey && Math.abs(e.deltaY) < 10) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    setZoomAt(e.clientX, e.clientY, Z.scale * factor);
  }, { passive: false });

  // ---------- init ----------
  window.addEventListener('beforeunload', () => {
    if (currentUrl) URL.revokeObjectURL(currentUrl);
  });
  if (!ids.length) {
    counter.textContent = '—';
    img.alt = 'Sem fotos';
  } else {
    loadIndex(index).then(() => {
      setTimeout(() => hint.classList.add('fade-out'), 2500);
    });
  }
})();