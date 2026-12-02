(function (root) {
  'use strict';

  const geometry =
    typeof module !== 'undefined' && module.exports
      ? require('./geometry.js')
      : root.DocRectifyGeometry;

  function toGrayscale(cv, src, dst) {
    const ch = src.channels();
    if (ch === 4) {
      cv.cvtColor(src, dst, cv.COLOR_RGBA2GRAY);
    } else if (ch === 3) {
      cv.cvtColor(src, dst, cv.COLOR_RGB2GRAY);
    } else {
      src.copyTo(dst);
    }
  }

  function hasWhiteNear(data, cols, rows, px, py, perpX, perpY, band) {
    for (let offset = -band; offset <= band; offset++) {
      const x = Math.round(px + perpX * offset);
      const y = Math.round(py + perpY * offset);
      if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
      if (data[y * cols + x] > 127) return true;
    }
    return false;
  }

  function measureArmReach(data, cols, rows, cx, cy, ux, uy, armLength, band) {
    const perpX = -uy;
    const perpY = ux;
    let reach = 0;
    let gap = 0;

    for (let d = 2; d <= armLength; d++) {
      const px = cx + ux * d;
      const py = cy + uy * d;
      if (hasWhiteNear(data, cols, rows, px, py, perpX, perpY, band)) {
        reach = d - 1;
        gap = 0;
      } else {
        gap += 1;
        if (gap > 2) break;
      }
    }
    return reach;
  }

  /**
   * 驗證候選點四個方向皆具備連續白色線段（排除 L 型 / T 型表格交點與實心色塊）
   */
  function verifyCrosshairArms(binary, cx, cy, u1, u2, options = {}) {
    const cols = binary.cols;
    const rows = binary.rows;
    const data = binary.data;
    const armLength = options.armLength ?? 10;
    const minArmReach = options.minArmReach ?? Math.max(4, Math.floor(armLength * 0.6));
    const band = options.band ?? 2;

    const dirs = [
      { x: u1.x, y: u1.y },
      { x: -u1.x, y: -u1.y },
      { x: u2.x, y: u2.y },
      { x: -u2.x, y: -u2.y }
    ];

    const reaches = dirs.map(d =>
      measureArmReach(data, cols, rows, cx, cy, d.x, d.y, armLength, band)
    );
    const armsPassed = reaches.every(r => r >= minArmReach);
    if (!armsPassed) {
      return { valid: false, reaches, score: 0, reason: 'missing-arm' };
    }

    // 確認四個對角象限以背景（黑）為主，避免實心方塊誤判為十字
    const diagDirs = [
      { x: u1.x + u2.x, y: u1.y + u2.y },
      { x: u1.x - u2.x, y: u1.y - u2.y },
      { x: -u1.x + u2.x, y: -u1.y + u2.y },
      { x: -u1.x - u2.x, y: -u1.y - u2.y }
    ];

    let diagSamples = 0;
    let diagWhite = 0;
    const diagStart = Math.max(4, Math.floor(armLength * 0.4));
    const diagEnd = Math.max(diagStart + 2, Math.floor(armLength * 0.85));

    for (const dd of diagDirs) {
      const norm = Math.hypot(dd.x, dd.y) || 1;
      const dx = dd.x / norm;
      const dy = dd.y / norm;
      for (let d = diagStart; d <= diagEnd; d += 2) {
        const x = Math.round(cx + dx * d);
        const y = Math.round(cy + dy * d);
        if (x < 0 || y < 0 || x >= cols || y >= rows) continue;
        diagSamples += 1;
        if (data[y * cols + x] > 127) diagWhite += 1;
      }
    }

    const diagRatio = diagSamples > 0 ? diagWhite / diagSamples : 0;
    if (diagRatio > 0.55) {
      return { valid: false, reaches, score: 0, reason: 'solid-blob' };
    }

    const totalReach = reaches.reduce((acc, v) => acc + v, 0);
    const balance = Math.min(...reaches) / Math.max(1, Math.max(...reaches));
    return {
      valid: true,
      reaches,
      score: totalReach * (0.5 + 0.5 * balance) * (1 - diagRatio * 0.5)
    };
  }

  function detectCrosshairByHough(cv, binary, kernelSize, options = {}) {
    const lines = new cv.Mat();
    const minLineLength = Math.max(10, Math.round(kernelSize * 0.9));
    const maxLineGap = Math.max(3, Math.round(kernelSize * 0.3));
    const houghThreshold = Math.max(10, Math.round(kernelSize * 0.75));

    try {
      cv.HoughLinesP(
        binary,
        lines,
        1,
        Math.PI / 180,
        houghThreshold,
        minLineLength,
        maxLineGap
      );

      const segments = [];
      const raw = lines.data32S;
      for (let i = 0; i < lines.rows; i++) {
        const base = i * 4;
        segments.push({
          x1: raw[base],
          y1: raw[base + 1],
          x2: raw[base + 2],
          y2: raw[base + 3]
        });
      }

      const candidates = geometry.findOrthogonalIntersections(segments, {
        angleTolerance: options.houghAngleTolerance ?? 12,
        extendTolerance: Math.max(6, Math.round(kernelSize * 0.4)),
        clusterRadius: Math.max(6, Math.round(kernelSize * 0.45)),
        roiWidth: binary.cols,
        roiHeight: binary.rows
      });

      const armLength = Math.max(6, Math.round(kernelSize * 0.65));
      const enableTableFilter = options.enableTableFilter !== false;
      const accepted = [];
      const rejected = [];

      for (const c of candidates) {
        if (!enableTableFilter) {
          accepted.push({ x: c.x, y: c.y, score: c.votes, method: 'hough' });
          continue;
        }
        const check = verifyCrosshairArms(binary, c.x, c.y, c.u1, c.u2, {
          armLength,
          minArmReach: Math.max(4, Math.floor(armLength * 0.55)),
          band: Math.max(2, Math.round(kernelSize * 0.08))
        });
        if (check.valid) {
          accepted.push({
            x: c.x,
            y: c.y,
            score: check.score + c.votes * 2,
            method: 'hough'
          });
        } else {
          rejected.push({ x: c.x, y: c.y, reason: check.reason, method: 'hough' });
        }
      }

      accepted.sort((a, b) => b.score - a.score);
      return { accepted, rejected, segmentCount: segments.length };
    } finally {
      lines.delete();
    }
  }

  /**
   * 含診斷資訊之 ROI 十字定位點偵測（支援形態學開運算、四向過濾與 HoughLinesP 降級）
   */
  function findCrosshairInRoiDetailed(cv, srcRoi, kernelSize = 15, options = {}) {
    const safeKernel = Math.max(5, Math.round(kernelSize));
    const blockSize = Math.max(3, (options.adaptiveBlockSize ?? 15) | 1);
    const adaptiveC = options.adaptiveC ?? 10;
    const enableTableFilter = options.enableTableFilter !== false;
    const enableHoughFallback = options.enableHoughFallback !== false;
    const detectionMode = options.detectionMode ?? 'auto';
    const minExpectedPoints = options.minExpectedPoints ?? 1;

    let gray = null;
    let binary = null;
    let horiz = null;
    let vert = null;
    let intersections = null;
    let horizKernel = null;
    let vertKernel = null;
    let contours = null;
    let hierarchy = null;

    try {
      gray = new cv.Mat();
      binary = new cv.Mat();

      toGrayscale(cv, srcRoi, gray);
      cv.adaptiveThreshold(
        gray,
        binary,
        255,
        cv.ADAPTIVE_THRESH_GAUSSIAN_C,
        cv.THRESH_BINARY_INV,
        blockSize,
        adaptiveC
      );

      const morphAccepted = [];
      const morphRejected = [];

      if (detectionMode !== 'hough') {
        horiz = new cv.Mat();
        vert = new cv.Mat();
        intersections = new cv.Mat();
        horizKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(safeKernel, 1));
        vertKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(1, safeKernel));

        cv.morphologyEx(binary, horiz, cv.MORPH_OPEN, horizKernel);
        cv.morphologyEx(binary, vert, cv.MORPH_OPEN, vertKernel);
        cv.bitwise_and(horiz, vert, intersections);

        contours = new cv.MatVector();
        hierarchy = new cv.Mat();
        cv.findContours(
          intersections,
          contours,
          hierarchy,
          cv.RETR_EXTERNAL,
          cv.CHAIN_APPROX_SIMPLE
        );

        const armLength = Math.max(6, Math.round(safeKernel * 0.65));
        const u1 = { x: 1, y: 0 };
        const u2 = { x: 0, y: 1 };

        for (let i = 0; i < contours.size(); i++) {
          const contour = contours.get(i);
          try {
            const moments = cv.moments(contour);
            let cx;
            let cy;
            if (moments.m00 > 0) {
              cx = Math.round(moments.m10 / moments.m00);
              cy = Math.round(moments.m01 / moments.m00);
            } else {
              const rect = cv.boundingRect(contour);
              if (rect.width < 1 || rect.height < 1) continue;
              cx = Math.round(rect.x + rect.width / 2);
              cy = Math.round(rect.y + rect.height / 2);
            }

            if (!enableTableFilter) {
              morphAccepted.push({ x: cx, y: cy, score: moments.m00 || 1, method: 'morphology' });
              continue;
            }

            const check = verifyCrosshairArms(binary, cx, cy, u1, u2, {
              armLength,
              minArmReach: Math.max(4, Math.floor(armLength * 0.55)),
              band: Math.max(2, Math.round(safeKernel * 0.08))
            });
            if (check.valid) {
              morphAccepted.push({ x: cx, y: cy, score: check.score, method: 'morphology' });
            } else {
              morphRejected.push({ x: cx, y: cy, reason: check.reason, method: 'morphology' });
            }
          } finally {
            contour.delete();
          }
        }

        morphAccepted.sort((a, b) => b.score - a.score);
        if (
          morphAccepted.length >= minExpectedPoints ||
          detectionMode === 'morphology' ||
          !enableHoughFallback
        ) {
          return {
            points: morphAccepted,
            rejected: morphRejected,
            method: morphAccepted.length > 0 ? 'morphology' : 'none'
          };
        }
      }

      const houghResult = detectCrosshairByHough(cv, binary, safeKernel, options);
      const merged = [...morphAccepted];
      const mergeRadius = Math.max(8, Math.round(safeKernel * 0.6));
      for (const hp of houghResult.accepted) {
        const dup = merged.some(mp => Math.hypot(mp.x - hp.x, mp.y - hp.y) <= mergeRadius);
        if (!dup) merged.push(hp);
      }
      merged.sort((a, b) => b.score - a.score);

      const usedMethod =
        merged.length === 0
          ? 'none'
          : merged.some(p => p.method === 'hough')
            ? 'hough'
            : 'morphology';

      return {
        points: merged,
        rejected: morphRejected.concat(houghResult.rejected),
        method: usedMethod,
        segmentCount: houghResult.segmentCount
      };
    } finally {
      [
        gray,
        binary,
        horiz,
        vert,
        intersections,
        horizKernel,
        vertKernel,
        contours,
        hierarchy
      ].forEach(mat => {
        if (mat) mat.delete();
      });
    }
  }

  /**
   * 規格 §3.1 介面：在指定的 ROI 區域內尋找十字定位點中心座標
   * @param {cv.Mat} srcRoi
   * @param {number} kernelSize
   * @param {Object} options
   * @returns {Array<{x: number, y: number}>}
   */
  function findCrosshairInRoi(srcRoi, kernelSize = 15, options = {}) {
    const cv = options.cv || root.cv;
    const detail = findCrosshairInRoiDetailed(cv, srcRoi, kernelSize, options);
    return detail.points.map(p => ({ x: p.x, y: p.y }));
  }

  /**
   * 規格 §4.1 介面：執行透視變換將文件拉正（呼叫端須負責釋放回傳之 dst）
   */
  function warpDocument(src, rawPoints, options = {}) {
    const cv = options.cv || root.cv;
    const ordered = geometry.orderPoints(rawPoints);
    const [tl, tr, br, bl] = ordered;
    const { innerWidth, innerHeight, margin, finalWidth, finalHeight } =
      geometry.computeOutputDimensions(ordered, options);

    let srcCoords = null;
    let dstCoords = null;
    let M = null;

    try {
      srcCoords = cv.matFromArray(4, 1, cv.CV_32FC2, [
        tl.x, tl.y,
        tr.x, tr.y,
        br.x, br.y,
        bl.x, bl.y
      ]);

      dstCoords = cv.matFromArray(4, 1, cv.CV_32FC2, [
        margin, margin,
        margin + innerWidth, margin,
        margin + innerWidth, margin + innerHeight,
        margin, margin + innerHeight
      ]);

      M = cv.getPerspectiveTransform(srcCoords, dstCoords);
      const dst = new cv.Mat();
      const dsize = new cv.Size(finalWidth, finalHeight);
      const interpolation =
        options.interpolation === 'linear' ? cv.INTER_LINEAR : cv.INTER_CUBIC;

      cv.warpPerspective(
        src,
        dst,
        M,
        dsize,
        interpolation,
        cv.BORDER_CONSTANT,
        new cv.Scalar(255, 255, 255, 255)
      );

      return dst;
    } finally {
      if (srcCoords) srcCoords.delete();
      if (dstCoords) dstCoords.delete();
      if (M) M.delete();
    }
  }

  function detectSideStripCoarse(cv, src, strip, kernelSize, options) {
    let stripMat = null;
    let coarseMat = null;

    try {
      const rect = new cv.Rect(strip.x, strip.y, strip.width, strip.height);
      stripMat = src.roi(rect);

      const maxCoarseHeight = 1200;
      const scale = strip.height > maxCoarseHeight ? maxCoarseHeight / strip.height : 1;
      let targetMat = stripMat;

      if (scale < 1) {
        coarseMat = new cv.Mat();
        const cw = Math.max(16, Math.round(strip.width * scale));
        const ch = Math.max(16, Math.round(strip.height * scale));
        cv.resize(stripMat, coarseMat, new cv.Size(cw, ch), 0, 0, cv.INTER_AREA);
        targetMat = coarseMat;
      }

      const coarseKernel = Math.max(9, Math.round(kernelSize * scale) | 1);
      const baseBlock = options.adaptiveBlockSize ?? 15;
      const coarseBlock = Math.max(13, Math.round(baseBlock * scale) | 1);

      const detail = findCrosshairInRoiDetailed(cv, targetMat, coarseKernel, {
        ...options,
        adaptiveBlockSize: coarseBlock,
        minExpectedPoints: 2
      });

      const points = detail.points.map(p => ({
        x: strip.x + Math.round(p.x / scale),
        y: strip.y + Math.round(p.y / scale),
        score: p.score,
        method: p.method
      }));

      const rejected = detail.rejected.map(p => ({
        x: strip.x + Math.round(p.x / scale),
        y: strip.y + Math.round(p.y / scale),
        reason: p.reason,
        method: p.method
      }));

      return { points, rejected, method: detail.method, scale };
    } finally {
      if (coarseMat) coarseMat.delete();
      if (stripMat) stripMat.delete();
    }
  }

  function refinePointNative(cv, src, coarsePt, kernelSize, options) {
    const radius = Math.max(44, Math.round(kernelSize * 2.5));
    const x0 = Math.max(0, coarsePt.x - radius);
    const y0 = Math.max(0, coarsePt.y - radius);
    const x1 = Math.min(src.cols, coarsePt.x + radius);
    const y1 = Math.min(src.rows, coarsePt.y + radius);
    const w = x1 - x0;
    const h = y1 - y0;
    const patchRect = { x: x0, y: y0, width: w, height: h };

    if (w < kernelSize * 2 || h < kernelSize * 2) {
      return { point: coarsePt, patch: patchRect, rejected: [] };
    }

    let patchMat = null;
    try {
      patchMat = src.roi(new cv.Rect(x0, y0, w, h));
      const detail = findCrosshairInRoiDetailed(cv, patchMat, kernelSize, {
        ...options,
        minExpectedPoints: 1
      });

      const globalPts = detail.points.map(p => ({
        x: x0 + p.x,
        y: y0 + p.y,
        score: p.score,
        method: p.method
      }));
      const globalRej = detail.rejected.map(p => ({
        x: x0 + p.x,
        y: y0 + p.y,
        reason: p.reason,
        method: p.method
      }));

      // 取距離粗定位中心最近之原圖精修點
      const maxShift = radius * 0.55;
      let nearest = null;
      let bestDist = Infinity;
      for (const p of globalPts) {
        const d = Math.hypot(p.x - coarsePt.x, p.y - coarsePt.y);
        if (d <= maxShift && d < bestDist) {
          bestDist = d;
          nearest = p;
        }
      }

      return {
        point: nearest || coarsePt,
        patch: patchRect,
        rejected: globalRej
      };
    } finally {
      if (patchMat) patchMat.delete();
    }
  }

  function runWarpStage(cv, src, orderedPoints, options, t0, detectMs, meta) {
    const tWarp = performance.now();
    let dst = null;
    let rgbaDst = null;

    try {
      dst = warpDocument(src, orderedPoints, {
        cv,
        targetWidth: options.targetWidth || 0,
        targetHeight: options.targetHeight || 0,
        margin: options.margin || 0,
        interpolation: options.interpolation || 'cubic'
      });

      if (dst.channels() === 4) {
        rgbaDst = dst;
      } else {
        rgbaDst = new cv.Mat();
        const code = dst.channels() === 1 ? cv.COLOR_GRAY2RGBA : cv.COLOR_RGB2RGBA;
        cv.cvtColor(dst, rgbaDst, code);
      }

      const warpedData = new Uint8ClampedArray(rgbaDst.data);
      const warpMs = performance.now() - tWarp;

      return {
        ok: true,
        ...meta,
        orderedPoints,
        warped: {
          width: rgbaDst.cols,
          height: rgbaDst.rows,
          data: warpedData
        },
        timing: {
          detectMs,
          warpMs,
          totalMs: performance.now() - t0
        }
      };
    } finally {
      if (rgbaDst && rgbaDst !== dst) rgbaDst.delete();
      if (dst) dst.delete();
    }
  }

  function processDocumentFullHeight(cv, src, options, t0) {
    const roiRatio = options.roiRatio ?? 0.22;
    const kernelSize = options.kernelSize ?? 15;
    const strips = geometry.computeSideStripRois(src.cols, src.rows, roiRatio);

    const leftRes = detectSideStripCoarse(cv, src, strips[0], kernelSize, options);
    const rightRes = detectSideStripCoarse(cv, src, strips[1], kernelSize, options);

    const quad = geometry.selectQuadFromSidePoints(leftRes.points, rightRes.points, {
      minPointDist: Math.max(16, kernelSize * 1.1),
      minSpanY: Math.max(60, kernelSize * 2),
      minSpanX: Math.round(src.cols * 0.25)
    });

    if (!quad) {
      const detectMs = performance.now() - t0;
      const stripCorners = [
        {
          corner: 'left-strip',
          roi: strips[0],
          method: leftRes.method,
          point: leftRes.points[0] || null,
          candidates: leftRes.points,
          rejected: leftRes.rejected
        },
        {
          corner: 'right-strip',
          roi: strips[1],
          method: rightRes.method,
          point: rightRes.points[0] || null,
          candidates: rightRes.points,
          rejected: rightRes.rejected
        }
      ];
      return {
        ok: false,
        roiMode: 'full-height',
        searchRegions: strips,
        refinePatches: [],
        error: `全高條帶偵測不足 4 點（左側 ${leftRes.points.length} 點、右側 ${rightRes.points.length} 點），請調整條帶寬度比例或 kernelSize。`,
        corners: stripCorners,
        orderedPoints: null,
        warped: null,
        timing: { detectMs, warpMs: 0, totalMs: performance.now() - t0 }
      };
    }

    const needRefine = leftRes.scale < 1 || rightRes.scale < 1;
    const cornerNames = ['tl', 'tr', 'br', 'bl'];
    const refinedPoints = [];
    const refinePatches = [];
    const corners = [];

    for (let i = 0; i < 4; i++) {
      const coarsePt = quad[i];
      const isLeft = i === 0 || i === 3;
      const stripRej = isLeft ? leftRes.rejected : rightRes.rejected;

      let finalPt = coarsePt;
      let patch = null;
      let localRej = [];

      if (needRefine) {
        const ref = refinePointNative(cv, src, coarsePt, kernelSize, options);
        finalPt = ref.point;
        patch = ref.patch;
        localRej = ref.rejected;
        refinePatches.push(patch);
      }

      refinedPoints.push({ x: finalPt.x, y: finalPt.y });
      corners.push({
        corner: cornerNames[i],
        roi: patch || (isLeft ? strips[0] : strips[1]),
        method: finalPt.method || coarsePt.method,
        point: finalPt,
        candidates: [finalPt],
        // 避免重複計算整條帶的 rejected，只在 TL / TR 掛載左右條帶的濾除點以便顯示
        rejected:
          i === 0 || i === 1
            ? stripRej.concat(localRej)
            : localRej
      });
    }

    const detectMs = performance.now() - t0;
    const orderedPoints = geometry.orderPoints(refinedPoints);

    return runWarpStage(cv, src, orderedPoints, options, t0, detectMs, {
      roiMode: 'full-height',
      searchRegions: strips,
      refinePatches,
      corners
    });
  }

  /**
   * 完整 7 步驟管線：ROI 裁切（四角或左右全高條帶）-> 偵測定位點 -> 角點排序 -> 透視拉正 -> 回收記憶體
   */
  function processDocument(cv, src, options = {}) {
    const t0 = performance.now();
    if (options.roiMode === 'full-height') {
      return processDocumentFullHeight(cv, src, options, t0);
    }

    const roiRatio = options.roiRatio ?? 0.18;
    const kernelSize = options.kernelSize ?? 15;
    const rois = geometry.computeCornerRois(src.cols, src.rows, roiRatio);

    const corners = [];
    const detectedGlobalPoints = [];

    for (const roi of rois) {
      let roiMat = null;
      try {
        const rect = new cv.Rect(roi.x, roi.y, roi.width, roi.height);
        roiMat = src.roi(rect);
        const detail = findCrosshairInRoiDetailed(cv, roiMat, kernelSize, options);

        const globalPoints = detail.points.map(p => ({
          x: roi.x + p.x,
          y: roi.y + p.y,
          score: p.score,
          method: p.method
        }));
        const globalRejected = detail.rejected.map(p => ({
          x: roi.x + p.x,
          y: roi.y + p.y,
          reason: p.reason,
          method: p.method
        }));

        const best = globalPoints[0] || null;
        if (best) detectedGlobalPoints.push({ x: best.x, y: best.y });

        corners.push({
          corner: roi.corner,
          roi,
          method: detail.method,
          point: best,
          candidates: globalPoints,
          rejected: globalRejected
        });
      } finally {
        if (roiMat) roiMat.delete();
      }
    }

    const detectMs = performance.now() - t0;

    if (detectedGlobalPoints.length !== 4) {
      return {
        ok: false,
        roiMode: 'corners',
        searchRegions: rois,
        refinePatches: [],
        error: `僅偵測到 ${detectedGlobalPoints.length} / 4 個十字定位點，請調整 ROI 比例或改用「左右全高條帶」模式。`,
        corners,
        orderedPoints: null,
        warped: null,
        timing: { detectMs, warpMs: 0, totalMs: performance.now() - t0 }
      };
    }

    const orderedPoints = geometry.orderPoints(detectedGlobalPoints);
    return runWarpStage(cv, src, orderedPoints, options, t0, detectMs, {
      roiMode: 'corners',
      searchRegions: rois,
      refinePatches: [],
      corners
    });
  }

  const api = {
    orderPoints: geometry.orderPoints,
    verifyCrosshairArms,
    findCrosshairInRoiDetailed,
    findCrosshairInRoi,
    warpDocument,
    processDocument
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.DocRectifyPipeline = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
