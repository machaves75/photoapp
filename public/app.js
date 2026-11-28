/* =========================================================
   app.js — galeria + câmera + captura grande + navegação
   ========================================================= */
(function () {
  'use strict';

  const MAX_WIDTH = 1600;          // captura mais alta para telas de celular
  const JPEG_QUALITY = 0.82;

  const $ = (id) => document.getElementById(id);
  const video      = $('video');
  const btnStart   = $('btnStartCam');
  const btnStop    = $('btnStopCam');
  const btnShutter = $('btnShutter');
  const btnSwitch  = $('btnSwitchCam');
  const camStatus  = $('camStatus');
  const gallery    = $('gallery');
  const emptyMsg   = $('emptyMsg');
  const stats      = $('stats');
  const filterFrom = $('filterFrom');
  const filterTo   = $('filterTo');
  const btnClearF  = $('btnClearFilter');
  const btnExport  = $('btnExport');
  const importFile = $('importFile');
  const btnClearAll= $('btnClearAll');
  const btnServer  = $('btnServerBackup');
  const persistHint= $('persistHint');

  let stream = null;
  let sortable = null;
  let currentPhotos = [];
  let facingMode = 'environment';
  const thumbUrls = new Map();  // id -> objectURL do thumbnail

  // ---------- utils ----------
  const pad = (n) => String(n).padStart(2, '0');
  const fmt = (iso) => {
    const d = new Date(iso);
    return `${pad(d.getDate())}/${pad(d.getMonth()+1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  function thumbUrlFor(p) {
    if (thumbUrls.has(p.id)) return thumbUrls.get(p.id);
    const blob = p.thumb || p.blob;
    if (!blob) return '';
    const u = URL.createObjectURL(blob);
    thumbUrls.set(p.id, u);
    return u;
  }
  function releaseThumb(id) {
    const u = thumbUrls.get(id);
    if (u) { URL.revokeObjectURL(u); thumbUrls.delete(id); }
  }
  function releaseAllThumbs() {
    thumbUrls.forEach(u => URL.revokeObjectURL(u));
    thumbUrls.clear();
  }

  // ---------- câmera ----------
  async function startCamera() {
    try {
      camStatus.textContent = 'Solicitando permissão…';
      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: facingMode },
          width:  { ideal: 1920 },
          height: { ideal: 1440 },
        },
        audio: false,
      });
      video.srcObject = stream;
      await video.play();
      btnStart.disabled = true;
      btnStop.disabled = false;
      btnShutter.disabled = false;
      camStatus.textContent = '✅ Câmera ativa. Toque no botão para capturar.';
    } catch (err) {
      console.error(err);
      camStatus.textContent = '❌ ' + err.message + ' (exige HTTPS ou localhost)';
    }
  }

  function stopCamera() {
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
    video.srcObject = null;
    btnStart.disabled = false;
    btnStop.disabled = true;
    btnShutter.disabled = true;
    camStatus.textContent = 'Câmera parada.';
  }

  async function switchCamera() {
    facingMode = facingMode === 'environment' ? 'user' : 'environment';
    if (stream) { stopCamera(); await startCamera(); }
  }

  async function capturePhoto() {
    if (!stream) return;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) return;

    const scale = Math.min(1, MAX_WIDTH / vw);
    const w = Math.round(vw * scale), h = Math.round(vh * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, w, h);

    // marca d'água
    const now = new Date();
    const stamp = fmt(now.toISOString());
    const fontSize = Math.max(16, Math.round(w * 0.03));
    ctx.font = `bold ${fontSize}px sans-serif`;
    ctx.textBaseline = 'bottom';
    const padding = Math.round(fontSize * 0.55);
    const tw = ctx.measureText(stamp).width;
    const boxW = tw + padding * 2;
    const boxH = fontSize + padding * 2;
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fillRect(0, h - boxH, boxW, boxH);
    ctx.fillStyle = '#fff';
    ctx.fillText(stamp, padding, h - padding);

    const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', JPEG_QUALITY));
    if (!blob) return;

    // flash visual
    video.style.filter = 'brightness(2.2)';
    setTimeout(() => { video.style.filter = ''; }, 140);

    try {
      await PhotoDB.addPhoto({ blob, timestamp: now.toISOString() });
      await renderGallery();
    } catch (err) {
      alert('Erro ao salvar: ' + err.message);
    }
  }

  // ---------- render ----------
  async function renderGallery() {
    const from = filterFrom.value ? new Date(filterFrom.value + 'T00:00:00') : null;
    const to   = filterTo.value   ? new Date(filterTo.value   + 'T23:59:59') : null;
    const filtered = await PhotoDB.getByDateRange(from, to);
    currentPhotos = filtered;

    const keep = new Set(filtered.map(p => p.id));
    for (const id of Array.from(thumbUrls.keys())) if (!keep.has(id)) releaseThumb(id);

    gallery.innerHTML = '';
    emptyMsg.style.display = filtered.length ? 'none' : 'block';

    filtered.forEach((p) => {
      const card = document.createElement('div');
      card.className = 'photo-card';
      card.dataset.id = p.id;

      const img = document.createElement('img');
      img.src = thumbUrlFor(p);
      img.alt = 'Foto';
      img.loading = 'lazy';
      img.addEventListener('click', () => openViewer(p.id));

      const meta = document.createElement('div');
      meta.className = 'photo-meta';
      meta.textContent = fmt(p.timestamp);

      const del = document.createElement('button');
      del.className = 'photo-del';
      del.textContent = '×';
      del.title = 'Apagar';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!confirm('Apagar esta foto?')) return;
        await PhotoDB.deletePhoto(p.id);
        releaseThumb(p.id);
        await renderGallery();
      });

      card.append(img, meta, del);
      gallery.appendChild(card);
    });

    if (sortable) sortable.destroy();
    sortable = Sortable.create(gallery, {
      animation: 180,
      ghostClass: 'sortable-ghost',
      onEnd: async () => {
        const visibleIds = Array.from(gallery.children).map(c => c.dataset.id);
        const all = await PhotoDB.getAll();
        const visSet = new Set(visibleIds);
        const positions = [];
        all.forEach((p, i) => { if (visSet.has(p.id)) positions.push(i); });
        const reordered = [...all];
        visibleIds.forEach((id, i) => {
          reordered[positions[i]] = all.find(p => p.id === id);
        });
        await PhotoDB.reorderByIds(reordered.map(p => p.id));
      },
    });

    await updateStats(filtered.length);
  }

  async function updateStats(shown) {
    const total = await PhotoDB.count();
    const usage = await PhotoDB.estimateUsage();
    let t = `📊 ${shown} de ${total} foto(s)`;
    if (usage?.quota) {
      const mb = (usage.usage / 1048576).toFixed(1);
      const q  = (usage.quota / 1048576).toFixed(0);
      t += ` • 💾 ${mb} MB / ~${q} MB`;
    }
    stats.textContent = t + '.';
  }

  // ---------- navegação para o viewer ----------
  function openViewer(startId) {
    const ids = currentPhotos.map(p => p.id).join(',');
    const url = `viewer.html?ids=${encodeURIComponent(ids)}&start=${encodeURIComponent(startId)}`;
    window.location.href = url;
  }

  // ---------- backup ----------
  async function exportBackup() {
    const payload = await PhotoDB.exportToJSON();
    if (!payload.photos.length) { alert('Nada para exportar.'); return; }
    const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    a.href = url; a.download = `photoapp-backup-${stamp}.json`; a.click();
    URL.revokeObjectURL(url);
  }

  function importBackup(file) {
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const data = JSON.parse(reader.result);
        const photos = await PhotoDB.importFromPayload(data);
        if (!photos.length) throw new Error('Nenhuma foto válida.');
        const merge = confirm(
          `Importar ${photos.length} foto(s).\nOK = mesclar • Cancelar = substituir tudo.`
        );
        if (merge) {
          const n = await PhotoDB.mergePhotos(photos);
          alert(`✅ ${n} adicionada(s).`);
        } else {
          await PhotoDB.replaceAll(photos);
          alert(`✅ Substituído. Total: ${photos.length}.`);
        }
        releaseAllThumbs();
        await renderGallery();
      } catch (err) { alert('❌ ' + err.message); }
    };
    reader.readAsText(file);
  }

  async function sendServerBackup() {
    const payload = await PhotoDB.exportToJSON();
    if (!payload.photos.length) return alert('Nada para enviar.');
    try {
      const res = await fetch('/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ photos: payload.photos }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || 'Erro');
      alert(`☁️ ${j.file} (${j.count} fotos)`);
    } catch (err) { alert('❌ ' + err.message); }
  }

  // ---------- eventos ----------
  btnStart.addEventListener('click', startCamera);
  btnStop.addEventListener('click', stopCamera);
  btnShutter.addEventListener('click', capturePhoto);
  btnSwitch.addEventListener('click', switchCamera);
  btnExport.addEventListener('click', exportBackup);
  btnServer.addEventListener('click', sendServerBackup);
  btnClearF.addEventListener('click', () => {
    filterFrom.value = ''; filterTo.value = '';
    renderGallery();
  });
  filterFrom.addEventListener('change', renderGallery);
  filterTo.addEventListener('change', renderGallery);
  importFile.addEventListener('change', (e) => {
    const f = e.target.files[0];
    if (f) importBackup(f);
    e.target.value = '';
  });
  btnClearAll.addEventListener('click', async () => {
    if (!confirm('Apagar TUDO? Irreversível.')) return;
    await PhotoDB.clearAll();
    releaseAllThumbs();
    await renderGallery();
  });

  // ---------- init + PWA ----------
  (async function init() {
    try {
      const mig = await PhotoDB.migrateFromLocalStorage();
      if (mig.migrated > 0) console.log(`📦 migradas ${mig.migrated} do LS.`);
      await PhotoDB.requestPersist();
      if (navigator.storage?.persisted) {
        const p = await navigator.storage.persisted();
        persistHint.textContent = p
          ? '🔒 Armazenamento persistente ativo.'
          : '⚠️ Toque em "Ligar câmera" para solicitar persistência.';
      }
      await renderGallery();
    } catch (e) {
      stats.textContent = '❌ ' + e.message;
    }

    // Registra service worker
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('SW:', e));
    }
  })();
})();