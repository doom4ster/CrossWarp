import { PRESETS, generateSyntheticDocument } from './sample-generator.js';

const $ = id => document.getElementById(id);

const els = {
  workerBadge: $('worker-badge'),
  workerMessage: $('worker-message'),
  fileInput: $('file-input'),
  presetMild: $('preset-mild'),
  presetTopHalf: $('preset-top-half'),
  presetMiddleThird: $('preset-middle-third'),
  presetSteep: $('preset-steep'),
  presetPerspective: $('preset-perspective'),
  rotationRange: $('rotation-range'),
  rotationValue: $('rotation-value'),
  perspectiveRange: $('perspective-range'),
  perspectiveValue: $('perspective-value'),
  shadowRange: $('shadow-range'),
  shadowValue: $('shadow-value'),
  distractorToggle: $('distractor-toggle'),
  roiModeSelect: $('roi-mode-select'),
  roiRange: $('roi-range'),
  roiValue: $('roi-value'),
  kernelRange: $('kernel-range'),
  kernelValue: $('kernel-value'),
  autoKernelToggle: $('auto-kernel-toggle'),
  marginInput: $('margin-input'),
  targetWidthInput: $('target-width-input'),
  targetHeightInput: $('target-height-input'),
  interpolationSelect: $('interpolation-select'),
  detectionModeSelect: $('detection-mode-select'),
  tableFilterToggle: $('table-filter-toggle'),
  overlayToggle: $('overlay-toggle'),
  runBtn: $('run-btn'),
  downloadBtn: $('download-btn'),
  sourceCanvas: $('source-canvas'),
  outputCanvas: $('output-canvas'),
  sourceMeta: $('source-meta'),
  outputMeta: $('output-meta'),
  errorBanner: $('error-banner'),
  metricsBar: $('metrics-bar'),
  cornerTableBody: $('corner-table-body')
};

const state = {
  worker: null,
  workerReady: false,
  busy: false,
  requestId: 0,
  sourceCanvas: null,
  sourceLabel: '',
  groundTruth: null,
  lastResult: null,
  pageTopRatio: 0,
  pageHeightRatio: 1
};

function setWorkerStatus(kind, badgeText, detailText) {
  els.workerBadge.className = `badge badge-${kind}`;
  els.workerBadge.textContent = badgeText;
  els.workerMessage.textContent = detailText;
}

function showError(msg) {
  if (!msg) {
    els.errorBanner.hidden = true;
    els.errorBanner.textContent = '';
    return;
  }
  els.errorBanner.hidden = false;
  els.errorBanner.textContent = msg;
}

function updateKernelLabel() {
  const modeText = els.autoKernelToggle.checked ? '自動' : '手動';
  els.kernelValue.textContent = `${els.kernelRange.value} px (${modeText})`;
}

function applyAutoKernelIfEnabled(width, height) {
  if (!els.autoKernelToggle.checked) return;
  const suggested = window.DocRectifyGeometry.suggestKernelSize(width, height);
  els.kernelRange.value = String(suggested);
  updateKernelLabel();
}

function readOptions() {
  const src = state.sourceCanvas;
  const adaptiveBlockSize = src
    ? window.DocRectifyGeometry.suggestAdaptiveBlockSize(src.width, src.height)
    : 15;

  return {
    roiMode: els.roiModeSelect.value,
    roiRatio: Number(els.roiRange.value) / 100,
    kernelSize: Number(els.kernelRange.value),
    adaptiveBlockSize,
    margin: Math.max(0, Number(els.marginInput.value) || 0),
    targetWidth: Math.max(0, Number(els.targetWidthInput.value) || 0),
    targetHeight: Math.max(0, Number(els.targetHeightInput.value) || 0),
    interpolation: els.interpolationSelect.value,
    detectionMode: els.detectionModeSelect.value,
    enableTableFilter: els.tableFilterToggle.checked,
    enableHoughFallback: true
  };
}

function drawSourceView() {
  const src = state.sourceCanvas;
  if (!src) return;

  const canvas = els.sourceCanvas;
  canvas.width = src.width;
  canvas.height = src.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(src, 0, 0);

  if (!els.overlayToggle.checked) return;

  const scale = Math.max(1, Math.min(canvas.width, canvas.height) / 840);
  const options = readOptions();
  const regions =
    options.roiMode === 'full-height'
      ? window.DocRectifyGeometry.computeSideStripRois(src.width, src.height, options.roiRatio)
      : window.DocRectifyGeometry.computeCornerRois(src.width, src.height, options.roiRatio);

  // 繪製搜尋 ROI（左右全高條帶或四角區域）
  ctx.save();
  ctx.strokeStyle = 'rgba(37, 99, 235, 0.85)';
  ctx.fillStyle = 'rgba(37, 99, 235, 0.06)';
  ctx.lineWidth = Math.round(2 * scale);
  ctx.setLineDash([Math.round(8 * scale), Math.round(5 * scale)]);
  for (const roi of regions) {
    ctx.fillRect(roi.x, roi.y, roi.width, roi.height);
    ctx.strokeRect(roi.x, roi.y, roi.width, roi.height);
  }
  ctx.restore();

  const res = state.lastResult;
  if (!res) return;

  // 若為全高二階段精修，繪製原圖局部精修視窗
  if (Array.isArray(res.refinePatches) && res.refinePatches.length > 0) {
    ctx.save();
    ctx.strokeStyle = 'rgba(14, 165, 233, 0.85)';
    ctx.lineWidth = Math.round(1.8 * scale);
    ctx.setLineDash([Math.round(4 * scale), Math.round(4 * scale)]);
    for (const p of res.refinePatches) {
      ctx.strokeRect(p.x, p.y, p.width, p.height);
    }
    ctx.restore();
  }

  // 繪製被 §3.4 過濾掉的 L / T 表格角候選點
  if (Array.isArray(res.corners)) {
    const crossHalf = Math.round(6 * scale);
    ctx.save();
    for (const c of res.corners) {
      for (const rej of c.rejected || []) {
        ctx.strokeStyle = '#ea580c';
        ctx.lineWidth = Math.round(2.5 * scale);
        ctx.beginPath();
        ctx.moveTo(rej.x - crossHalf, rej.y - crossHalf);
        ctx.lineTo(rej.x + crossHalf, rej.y + crossHalf);
        ctx.moveTo(rej.x + crossHalf, rej.y - crossHalf);
        ctx.lineTo(rej.x - crossHalf, rej.y + crossHalf);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // 繪製排序後的四邊形連線
  if (res.orderedPoints && res.orderedPoints.length === 4) {
    const pts = res.orderedPoints;
    ctx.save();
    ctx.strokeStyle = 'rgba(16, 185, 129, 0.9)';
    ctx.lineWidth = Math.round(3 * scale);
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    ctx.lineTo(pts[1].x, pts[1].y);
    ctx.lineTo(pts[2].x, pts[2].y);
    ctx.lineTo(pts[3].x, pts[3].y);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  // 繪製偵測到的十字定位點與角點標籤
  const labels = ['TL', 'TR', 'BR', 'BL'];
  const cornerByName = new Map((res.corners || []).map(c => [c.corner, c]));
  const ordered = res.orderedPoints || [];
  const ringR = Math.round(12 * scale);
  const dotR = Math.round(3.5 * scale);
  const fontSize = Math.round(14 * scale);

  ordered.forEach((pt, idx) => {
    const cornerInfo = cornerByName.get(labels[idx].toLowerCase());
    const methodTag = cornerInfo?.method === 'hough' ? 'H' : 'M';

    ctx.save();
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = Math.round(3 * scale);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, ringR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#10b981';
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, dotR, 0, Math.PI * 2);
    ctx.fill();

    const tag = `${labels[idx]} (${methodTag})`;
    ctx.font = `bold ${fontSize}px monospace`;
    const textW = ctx.measureText(tag).width;
    const padX = Math.round(5 * scale);
    const padY = Math.round(16 * scale);
    const boxH = Math.round(21 * scale);
    const boxX = Math.min(
      canvas.width - textW - padX * 3,
      Math.max(padX * 2, pt.x + Math.round(14 * scale))
    );
    const boxY = Math.max(boxH + padX, pt.y - Math.round(10 * scale));
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(boxX - padX, boxY - padY, textW + padX * 2, boxH);
    ctx.fillStyle = '#ecfdf5';
    ctx.fillText(tag, boxX, boxY);
    ctx.restore();
  });
}

function renderOutput(result) {
  const outCanvas = els.outputCanvas;
  const ctx = outCanvas.getContext('2d');

  if (!result.ok || !result.warped) {
    outCanvas.width = 480;
    outCanvas.height = 320;
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
    ctx.fillStyle = '#64748b';
    ctx.font = '15px "Segoe UI", "Microsoft JhengHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('尚未產生校正影像', outCanvas.width / 2, outCanvas.height / 2);
    els.outputMeta.textContent = '無輸出';
    els.downloadBtn.disabled = true;
    return;
  }

  const { width, height, data } = result.warped;
  outCanvas.width = width;
  outCanvas.height = height;
  const imgData = new ImageData(new Uint8ClampedArray(data), width, height);
  ctx.putImageData(imgData, 0, 0);
  els.outputMeta.textContent = `${width} × ${height} px`;
  els.downloadBtn.disabled = false;
}

function renderDiagnostics(result) {
  const t = result.timing;
  if (t) {
    els.metricsBar.innerHTML = `
      <span>偵測耗時：<strong>${t.detectMs.toFixed(1)} ms</strong></span>
      <span>透視校正：<strong>${t.warpMs.toFixed(1)} ms</strong></span>
      <span>總計：<strong>${t.totalMs.toFixed(1)} ms</strong></span>
    `;
  } else {
    els.metricsBar.textContent = '';
  }

  const labels = { tl: 'TL (左上)', tr: 'TR (右上)', br: 'BR (右下)', bl: 'BL (左下)' };
  const gtMap = state.groundTruth
    ? {
        tl: state.groundTruth[0],
        tr: state.groundTruth[1],
        br: state.groundTruth[2],
        bl: state.groundTruth[3]
      }
    : null;

  els.cornerTableBody.innerHTML = (result.corners || [])
    .map(c => {
      const coord = c.point ? `(${c.point.x}, ${c.point.y})` : '未偵測';
      const methodLabel =
        c.method === 'morphology'
          ? '<span class="pill pill-morph">形態學</span>'
          : c.method === 'hough'
            ? '<span class="pill pill-hough">Hough 降級</span>'
            : '<span class="pill pill-fail">失敗</span>';
      const rejectedCount = (c.rejected || []).length;

      let errText = '—';
      if (gtMap && c.point) {
        const gt = gtMap[c.corner];
        const dist = Math.hypot(c.point.x - gt.x, c.point.y - gt.y);
        errText = `${dist.toFixed(1)} px`;
      }

      return `
        <tr>
          <td>${labels[c.corner] || c.corner}</td>
          <td><code>${coord}</code></td>
          <td>${methodLabel}</td>
          <td>${rejectedCount}</td>
          <td>${errText}</td>
        </tr>
      `;
    })
    .join('');
}

function runPipeline() {
  if (!state.sourceCanvas || !state.workerReady || state.busy) return;

  state.busy = true;
  els.runBtn.disabled = true;
  showError('');
  setWorkerStatus('busy', 'Worker 運算中', '正在 Web Worker 執行 OpenCV.js 偵測與校正...');

  const src = state.sourceCanvas;
  const ctx = src.getContext('2d');
  const imageData = ctx.getImageData(0, 0, src.width, src.height);
  const buffer = imageData.data.buffer;
  const id = ++state.requestId;

  state.worker.postMessage(
    {
      type: 'process',
      id,
      width: src.width,
      height: src.height,
      buffer,
      options: readOptions()
    },
    [buffer]
  );
}

function loadSyntheticFromControls(label = '合成文件') {
  const sample = generateSyntheticDocument({
    rotationDeg: Number(els.rotationRange.value),
    perspective: Number(els.perspectiveRange.value) / 100,
    shadow: Number(els.shadowRange.value) / 100,
    pageTopRatio: state.pageTopRatio,
    pageHeightRatio: state.pageHeightRatio,
    includeTableDistractors: els.distractorToggle.checked
  });

  state.sourceCanvas = sample.canvas;
  state.sourceLabel = label;
  state.groundTruth = sample.groundTruth;
  state.lastResult = null;
  applyAutoKernelIfEnabled(sample.width, sample.height);
  els.sourceMeta.textContent = `${sample.width} × ${sample.height} px (${label})`;
  drawSourceView();

  if (state.workerReady) {
    runPipeline();
  }
}

function applyPreset(key) {
  const p = PRESETS[key];
  state.pageTopRatio = p.pageTopRatio ?? 0;
  state.pageHeightRatio = p.pageHeightRatio ?? 1;
  els.rotationRange.value = String(p.rotationDeg);
  els.rotationValue.textContent = `${p.rotationDeg}°`;
  els.perspectiveRange.value = String(Math.round(p.perspective * 100));
  els.perspectiveValue.textContent = `${Math.round(p.perspective * 100)}%`;
  els.shadowRange.value = String(Math.round(p.shadow * 100));
  els.shadowValue.textContent = `${Math.round(p.shadow * 100)}%`;
  if (p.roiRatio) {
    els.roiRange.value = String(p.roiRatio);
    els.roiValue.textContent = `${p.roiRatio}%`;
  }
  els.distractorToggle.checked = p.includeTableDistractors;

  loadSyntheticFromControls(p.label);
}

function setUploadedSource(drawable, srcW, srcH, name) {
  const maxDim = 4200;
  let w = srcW;
  let h = srcH;
  if (Math.max(w, h) > maxDim) {
    const ratio = maxDim / Math.max(w, h);
    w = Math.round(w * ratio);
    h = Math.round(h * ratio);
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(drawable, 0, 0, w, h);

  state.sourceCanvas = canvas;
  state.sourceLabel = name;
  state.groundTruth = null;
  state.lastResult = null;
  applyAutoKernelIfEnabled(w, h);
  els.sourceMeta.textContent = `${w} × ${h} px (${name})`;
  drawSourceView();
  if (state.workerReady) runPipeline();
}

// 大多數瀏覽器無法原生解碼 TIFF，改用 UTIF 解出第一頁
async function loadTiff(file) {
  try {
    const { default: UTIF } = await import('https://esm.sh/utif@3.1.0?bundle');
    const buf = await file.arrayBuffer();
    const ifds = UTIF.decode(buf);
    if (!ifds.length) throw new Error('TIFF 內沒有影像');
    UTIF.decodeImage(buf, ifds[0]);
    const { width, height } = ifds[0];
    const rgba = UTIF.toRGBA8(ifds[0]);
    const raw = document.createElement('canvas');
    raw.width = width;
    raw.height = height;
    raw.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, width * height * 4), width, height), 0, 0);
    setUploadedSource(raw, width, height, file.name);
  } catch (err) {
    console.error(err);
    els.sourceMeta.textContent = `TIFF 讀取失敗：${err.message}`;
  }
}

function loadUploadedImage(file) {
  if (/\.tiff?$/i.test(file.name) || file.type === 'image/tiff') {
    loadTiff(file);
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => setUploadedSource(img, img.naturalWidth, img.naturalHeight, file.name);
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}

function initWorker() {
  const worker = new Worker('./src/worker.js');
  state.worker = worker;

  worker.onmessage = event => {
    const msg = event.data || {};
    if (msg.type === 'status') {
      setWorkerStatus('loading', '載入中', msg.message);
      return;
    }

    if (msg.type === 'ready') {
      state.workerReady = true;
      els.runBtn.disabled = false;
      setWorkerStatus(
        'ready',
        'Worker 就緒',
        `OpenCV.js 已於背景載入 (${msg.loadMs} ms)`
      );
      if (state.sourceCanvas) runPipeline();
      return;
    }

    if (msg.type === 'error') {
      state.busy = false;
      setWorkerStatus('error', '載入失敗', msg.error);
      showError(msg.error);
      return;
    }

    if (msg.type === 'result') {
      if (msg.id !== state.requestId) return;
      state.busy = false;
      els.runBtn.disabled = false;
      state.lastResult = msg.result;

      setWorkerStatus('ready', 'Worker 就緒', '運算完成（主執行緒未阻塞）');
      showError(msg.result.ok ? '' : msg.result.error);
      drawSourceView();
      renderOutput(msg.result);
      renderDiagnostics(msg.result);
    }
  };

  worker.onerror = err => {
    state.busy = false;
    setWorkerStatus('error', 'Worker 錯誤', err.message || 'Worker 執行異常');
    showError(err.message || 'Worker 執行異常');
  };

  setWorkerStatus('loading', '初始化中', '正在背景載入 OpenCV.js WASM...');
  worker.postMessage({ type: 'init' });
}

function bindEvents() {
  els.presetMild.addEventListener('click', () => applyPreset('mild'));
  els.presetTopHalf.addEventListener('click', () => applyPreset('topHalf'));
  els.presetMiddleThird.addEventListener('click', () => applyPreset('middleThird'));
  els.presetSteep.addEventListener('click', () => applyPreset('steep'));
  els.presetPerspective.addEventListener('click', () => applyPreset('perspective'));

  const syncSlider = (rangeEl, valueEl, suffix, onCommit) => {
    rangeEl.addEventListener('input', () => {
      valueEl.textContent = `${rangeEl.value}${suffix}`;
    });
    rangeEl.addEventListener('change', onCommit);
  };

  syncSlider(els.rotationRange, els.rotationValue, '°', () =>
    loadSyntheticFromControls('自訂合成 (A4 300DPI)')
  );
  syncSlider(els.perspectiveRange, els.perspectiveValue, '%', () =>
    loadSyntheticFromControls('自訂合成 (A4 300DPI)')
  );
  syncSlider(els.shadowRange, els.shadowValue, '%', () =>
    loadSyntheticFromControls('自訂合成 (A4 300DPI)')
  );
  els.distractorToggle.addEventListener('change', () =>
    loadSyntheticFromControls('自訂合成 (A4 300DPI)')
  );

  els.roiRange.addEventListener('input', () => {
    els.roiValue.textContent = `${els.roiRange.value}%`;
    drawSourceView();
  });
  els.kernelRange.addEventListener('input', () => {
    els.autoKernelToggle.checked = false;
    updateKernelLabel();
  });
  els.autoKernelToggle.addEventListener('change', () => {
    if (els.autoKernelToggle.checked && state.sourceCanvas) {
      applyAutoKernelIfEnabled(state.sourceCanvas.width, state.sourceCanvas.height);
    } else {
      updateKernelLabel();
    }
    if (state.workerReady) runPipeline();
  });

  els.overlayToggle.addEventListener('change', drawSourceView);
  els.runBtn.addEventListener('click', runPipeline);

  [
    els.roiModeSelect,
    els.roiRange,
    els.kernelRange,
    els.marginInput,
    els.targetWidthInput,
    els.targetHeightInput,
    els.interpolationSelect,
    els.detectionModeSelect,
    els.tableFilterToggle
  ].forEach(el => {
    el.addEventListener('change', () => {
      drawSourceView();
      if (state.workerReady) runPipeline();
    });
  });

  els.fileInput.addEventListener('change', e => {
    const file = e.target.files?.[0];
    if (file) loadUploadedImage(file);
  });

  els.downloadBtn.addEventListener('click', () => {
    const link = document.createElement('a');
    link.download = 'rectified-document.png';
    link.href = els.outputCanvas.toDataURL('image/png');
    link.click();
  });
}

bindEvents();
applyPreset('mild');
initWorker();
