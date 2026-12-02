/**
 * 合成 A4 300DPI (2400 × 3600) 帶有四角十字定位點、L/T 表格干擾與真實透視畸變之測試文件影像
 */

export const PRESETS = {
  mild: {
    label: '整張 A4 · 輕微歪斜 + L/T 干擾',
    rotationDeg: 4,
    perspective: 0.25,
    shadow: 0.25,
    roiRatio: 20,
    pageTopRatio: 0,
    pageHeightRatio: 1,
    includeTableDistractors: true
  },
  topHalf: {
    label: 'A4 上半張單據（約 1/2 頁）',
    rotationDeg: 3,
    perspective: 0.25,
    shadow: 0.3,
    roiRatio: 22,
    pageTopRatio: 0,
    pageHeightRatio: 0.48,
    includeTableDistractors: true
  },
  middleThird: {
    label: 'A4 中段單據（約 1/3 頁）',
    rotationDeg: -4,
    perspective: 0.3,
    shadow: 0.35,
    roiRatio: 22,
    pageTopRatio: 0.3,
    pageHeightRatio: 0.38,
    includeTableDistractors: true
  },
  steep: {
    label: '大角度傾斜 13° (Hough 降級)',
    rotationDeg: 13,
    perspective: 0.1,
    shadow: 0.4,
    roiRatio: 33,
    pageTopRatio: 0,
    pageHeightRatio: 1,
    includeTableDistractors: true
  },
  perspective: {
    label: '強透視畸變 (手機斜拍)',
    rotationDeg: -5,
    perspective: 0.7,
    shadow: 0.35,
    roiRatio: 22,
    pageTopRatio: 0,
    pageHeightRatio: 1,
    includeTableDistractors: true
  }
};

function solveLinearSystem8(A, b) {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) {
        pivot = row;
      }
    }
    const tmp = M[col];
    M[col] = M[pivot];
    M[pivot] = tmp;

    const div = M[col][col];
    if (Math.abs(div) < 1e-12) throw new Error('Singular homography matrix');
    for (let j = col; j <= n; j++) M[col][j] /= div;

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  return M.map(row => row[n]);
}

function computeHomography(srcPts, dstPts) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = srcPts[i];
    const { x: u, y: v } = dstPts[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solveLinearSystem8(A, b);
  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
}

function projectPoint(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return {
    x: (H[0] * x + H[1] * y + H[2]) / w,
    y: (H[3] * x + H[4] * y + H[5]) / w
  };
}

/**
 * 計算 A4 300DPI (2400 × 3600) 合成文件之透視單應性與四個十字定位點之精確 Ground Truth 座標
 */
export function computeSampleLayout(options = {}) {
  const rotationDeg = options.rotationDeg ?? 4;
  const perspective = options.perspective ?? 0.25;
  const pageTopRatio = Math.max(0, Math.min(0.7, options.pageTopRatio ?? 0));
  const pageHeightRatio = Math.max(
    0.25,
    Math.min(1 - pageTopRatio, options.pageHeightRatio ?? 1)
  );

  const outW = 2400;
  const outH = 3600;
  const docW = 2200;
  const docH = 3300;
  const insetX = 120;
  const insetY = 120;

  const formTop = Math.round(docH * pageTopRatio);
  const formBottom = Math.round(docH * (pageTopRatio + pageHeightRatio));

  const crosshairs = [
    { x: insetX, y: formTop + insetY },
    { x: docW - insetX, y: formTop + insetY },
    { x: docW - insetX, y: formBottom - insetY },
    { x: insetX, y: formBottom - insetY }
  ];

  const cx = outW / 2;
  const cy = outH / 2;
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);

  const absCos = Math.abs(cos);
  const absSin = Math.abs(sin);
  const maxScaleX = (outW * 0.5 - 36) / ((docW * 0.5) * absCos + (docH * 0.5) * absSin);
  const maxScaleY = (outH * 0.5 - 36) / ((docW * 0.5) * absSin + (docH * 0.5) * absCos);
  const scale = Math.min(1.0, maxScaleX, maxScaleY);
  const hw = (docW / 2) * scale;
  const hh = (docH / 2) * scale;

  const topPinch = perspective * 140;
  const bottomExpand = perspective * 45;
  const skewShift = perspective * 45;

  const baseCorners = [
    { x: -hw + topPinch, y: -hh + skewShift },
    { x: hw - topPinch * 0.65, y: -hh - skewShift * 0.4 },
    { x: hw + bottomExpand, y: hh - skewShift * 0.35 },
    { x: -hw - bottomExpand * 0.65, y: hh + skewShift * 0.55 }
  ];

  const dstPaperCorners = baseCorners.map(p => ({
    x: cx + p.x * cos - p.y * sin,
    y: cy + p.x * sin + p.y * cos
  }));

  const srcPaperCorners = [
    { x: 0, y: 0 },
    { x: docW, y: 0 },
    { x: docW, y: docH },
    { x: 0, y: docH }
  ];

  const H_forward = computeHomography(srcPaperCorners, dstPaperCorners);
  const H_inverse = computeHomography(dstPaperCorners, srcPaperCorners);

  const groundTruth = crosshairs.map(pt => {
    const p = projectPoint(H_forward, pt.x, pt.y);
    return { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 };
  });

  return {
    docW,
    docH,
    outW,
    outH,
    formTop,
    formBottom,
    crosshairs,
    H_forward,
    H_inverse,
    groundTruth
  };
}

function drawCrosshair(ctx, x, y, arm = 68, thickness = 8.5) {
  ctx.save();
  ctx.strokeStyle = '#111111';
  ctx.lineWidth = thickness;
  ctx.lineCap = 'butt';
  ctx.beginPath();
  ctx.moveTo(x - arm, y);
  ctx.lineTo(x + arm, y);
  ctx.moveTo(x, y - arm);
  ctx.lineTo(x, y + arm);
  ctx.stroke();
  ctx.restore();
}

function renderFlatDocument(width, height, formTop, formBottom, crosshairs, includeTableDistractors) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#fbfaf6';
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = '#d4d0c5';
  ctx.lineWidth = 5;
  ctx.strokeRect(3, 3, width - 6, height - 6);

  for (const pt of crosshairs) {
    drawCrosshair(ctx, pt.x, pt.y, 68, 8.5);
  }

  // 主表格外框與內部分隔（落在 [formTop, formBottom] 有效表單範圍內）
  const formH = formBottom - formTop;
  const padX = includeTableDistractors ? 255 : 330;
  const padY = Math.min(240, Math.round(formH * 0.16));
  const boxX = padX;
  const boxY = formTop + padY;
  const boxW = width - boxX * 2;
  const boxH = Math.max(420, formH - padY * 2);

  ctx.strokeStyle = '#1d1d1f';
  ctx.lineWidth = 8;
  ctx.strokeRect(boxX, boxY, boxW, boxH);

  const headerH = Math.min(290, Math.round(boxH * 0.28));
  ctx.beginPath();
  ctx.moveTo(boxX, boxY + headerH);
  ctx.lineTo(boxX + boxW, boxY + headerH);
  ctx.moveTo(boxX + boxW * 0.68, boxY);
  ctx.lineTo(boxX + boxW * 0.68, boxY + headerH);
  ctx.stroke();

  if (includeTableDistractors) {
    ctx.save();
    ctx.strokeStyle = '#222222';
    ctx.lineWidth = 8;
    // 左上附近額外 L 角
    ctx.beginPath();
    ctx.moveTo(64, formTop + 300);
    ctx.lineTo(156, formTop + 300);
    ctx.moveTo(64, formTop + 300);
    ctx.lineTo(64, formTop + 392);
    ctx.stroke();

    // 右上附近額外 T 角
    ctx.beginPath();
    ctx.moveTo(width - 196, formTop + 310);
    ctx.lineTo(width - 56, formTop + 310);
    ctx.moveTo(width - 126, formTop + 310);
    ctx.lineTo(width - 126, formTop + 402);
    ctx.stroke();
    ctx.restore();
  }

  ctx.fillStyle = '#111827';
  ctx.font = 'bold 68px "Segoe UI", "Microsoft JhengHei", sans-serif';
  ctx.fillText('OMR 光學劃記測試答案卡', boxX + 52, boxY + Math.round(headerH * 0.44));
  ctx.font = '38px "Segoe UI", "Microsoft JhengHei", sans-serif';
  ctx.fillStyle = '#374151';
  ctx.fillText('FORM ID: REG-2026-A4  |  300 DPI (2400 × 3600)', boxX + 52, boxY + Math.round(headerH * 0.78));

  ctx.font = 'bold 36px "Segoe UI", sans-serif';
  ctx.fillStyle = '#111827';
  ctx.fillText('准考證號 / SEAT NO.', boxX + boxW * 0.68 + 34, boxY + Math.round(headerH * 0.36));
  ctx.font = 'bold 58px monospace';
  ctx.fillText('A-048291', boxX + boxW * 0.68 + 34, boxY + Math.round(headerH * 0.75));

  const footerH = Math.min(250, Math.round(boxH * 0.22));
  const footerY = boxY + boxH - footerH;
  const bodyTop = boxY + headerH + 84;
  const bodyAvailH = Math.max(0, footerY - bodyTop - 36);
  const rowH = 136;
  const rowsPerCol = Math.min(15, Math.max(2, Math.floor(bodyAvailH / rowH)));
  const cols = 2;
  const colW = (boxW - 140) / cols;
  const choices = ['A', 'B', 'C', 'D'];
  const markedAnswers = [
    1, 3, 0, 2, 2, 1, 0, 3, 1, 2, 0, 1, 3, 2, 0,
    1, 2, 3, 0, 1, 3, 2, 0, 1, 2, 3, 1, 0, 2, 3
  ];

  for (let c = 0; c < cols; c++) {
    const baseX = boxX + 70 + c * colW;
    for (let r = 0; r < rowsPerCol; r++) {
      const qIndex = c * rowsPerCol + r;
      const y = bodyTop + r * rowH;

      ctx.fillStyle = '#111827';
      ctx.font = 'bold 42px monospace';
      ctx.fillText(String(qIndex + 1).padStart(2, '0') + '.', baseX, y + 14);

      choices.forEach((label, idx) => {
        const cx = baseX + 168 + idx * 136;
        const filled = markedAnswers[qIndex % markedAnswers.length] === idx;
        ctx.beginPath();
        ctx.arc(cx, y, 34, 0, Math.PI * 2);
        if (filled) {
          ctx.fillStyle = '#1f2937';
          ctx.fill();
        } else {
          ctx.strokeStyle = '#374151';
          ctx.lineWidth = 5;
          ctx.stroke();
        }
        ctx.fillStyle = filled ? '#ffffff' : '#374151';
        ctx.font = 'bold 32px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, cx, y + 2);
        ctx.textAlign = 'start';
        ctx.textBaseline = 'alphabetic';
      });
    }
  }

  ctx.strokeStyle = '#1d1d1f';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(boxX, footerY);
  ctx.lineTo(boxX + boxW, footerY);
  ctx.moveTo(boxX + boxW * 0.5, footerY);
  ctx.lineTo(boxX + boxW * 0.5, boxY + boxH);
  ctx.stroke();

  ctx.fillStyle = '#374151';
  ctx.font = '40px "Segoe UI", "Microsoft JhengHei", sans-serif';
  ctx.fillText('考生簽名：________________', boxX + 52, footerY + Math.round(footerH * 0.62));
  ctx.fillText('校驗條碼：||||| ||| |||| |||', boxX + boxW * 0.5 + 52, footerY + Math.round(footerH * 0.62));

  return canvas;
}

/**
 * 產生模擬翻拍之 A4 300DPI (2400 × 3600) 歪斜文件影像與精確 Ground Truth 十字座標
 */
export function generateSyntheticDocument(options = {}) {
  const shadow = options.shadow ?? 0.25;
  const includeTableDistractors = options.includeTableDistractors !== false;
  const { docW, docH, outW, outH, formTop, formBottom, crosshairs, H_inverse, groundTruth } =
    computeSampleLayout(options);

  const flatCanvas = renderFlatDocument(
    docW,
    docH,
    formTop,
    formBottom,
    crosshairs,
    includeTableDistractors
  );
  const flatData = flatCanvas.getContext('2d').getImageData(0, 0, docW, docH).data;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const outCtx = outCanvas.getContext('2d');
  const outImage = outCtx.createImageData(outW, outH);
  const dst = outImage.data;

  const h0 = H_inverse[0], h1 = H_inverse[1], h2 = H_inverse[2];
  const h3 = H_inverse[3], h4 = H_inverse[4], h5 = H_inverse[5];
  const h6 = H_inverse[6], h7 = H_inverse[7], h8 = H_inverse[8];
  const maxU = docW - 1;
  const maxV = docH - 1;
  const rowStride = docW * 4;
  const invOutW = 1 / outW;
  const invOutH = 1 / outH;

  let idx = 0;
  for (let y = 0; y < outH; y++) {
    const ny = y * invOutH;
    const uyBase = h1 * y + h2;
    const vyBase = h4 * y + h5;
    const wyBase = h7 * y + h8;
    const shadowY = shadow * 0.45 * ny;
    const bgBase = 52 + 18 * (1 - ny);

    for (let x = 0; x < outW; x++) {
      const invW = 1 / (h6 * x + wyBase);
      const u = (h0 * x + uyBase) * invW;
      const v = (h3 * x + vyBase) * invW;

      if (u >= 0 && u < maxU && v >= 0 && v < maxV) {
        const u0 = u | 0;
        const v0 = v | 0;
        const du = u - u0;
        const dv = v - v0;

        const i00 = v0 * rowStride + (u0 << 2);
        const i10 = i00 + 4;
        const i01 = i00 + rowStride;
        const i11 = i01 + 4;

        const omu = 1 - du;
        const omv = 1 - dv;
        const w00 = omu * omv;
        const w10 = du * omv;
        const w01 = omu * dv;
        const w11 = du * dv;

        const light = 1 - (shadow * 0.55 * (x * invOutW) + shadowY);

        dst[idx] =
          (flatData[i00] * w00 +
            flatData[i10] * w10 +
            flatData[i01] * w01 +
            flatData[i11] * w11) *
          light;
        dst[idx + 1] =
          (flatData[i00 + 1] * w00 +
            flatData[i10 + 1] * w10 +
            flatData[i01 + 1] * w01 +
            flatData[i11 + 1] * w11) *
          light;
        dst[idx + 2] =
          (flatData[i00 + 2] * w00 +
            flatData[i10 + 2] * w10 +
            flatData[i01 + 2] * w01 +
            flatData[i11 + 2] * w11) *
          light;
        dst[idx + 3] = 255;
      } else {
        const bg = (bgBase - 10 * (x * invOutW)) | 0;
        dst[idx] = bg;
        dst[idx + 1] = bg + 4;
        dst[idx + 2] = bg + 10;
        dst[idx + 3] = 255;
      }
      idx += 4;
    }
  }

  outCtx.putImageData(outImage, 0, 0);
  return {
    canvas: outCanvas,
    groundTruth,
    width: outW,
    height: outH
  };
}
