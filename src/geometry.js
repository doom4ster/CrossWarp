(function (root) {
  'use strict';

  /**
   * 將四個點依序排列為：[左上, 右上, 右下, 左下]
   * @param {Array<{x: number, y: number}>} pts
   * @returns {Array<{x: number, y: number}>}
   */
  function orderPoints(pts) {
    if (!Array.isArray(pts) || pts.length !== 4) {
      throw new Error('orderPoints requires exactly 4 points');
    }
    const sortedBySum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
    const tl = sortedBySum[0];
    const br = sortedBySum[3];

    const remaining = [sortedBySum[1], sortedBySum[2]];
    const sortedByDiff = remaining.sort((a, b) => (a.y - a.x) - (b.y - b.x));
    const tr = sortedByDiff[0];
    const bl = sortedByDiff[1];

    return [tl, tr, br, bl];
  }

  /**
   * 計算影像四個角落的 ROI 裁切區域
   * @param {number} width
   * @param {number} height
   * @param {number} roiRatio - 每個角落佔全圖寬高之比例 (預設 0.18，規格建議 0.10~0.20)
   * @returns {Array<{corner: string, x: number, y: number, width: number, height: number}>}
   */
  function computeCornerRois(width, height, roiRatio = 0.18) {
    const ratio = Math.min(0.45, Math.max(0.05, roiRatio));
    const roiW = Math.max(16, Math.round(width * ratio));
    const roiH = Math.max(16, Math.round(height * ratio));
    return [
      { corner: 'tl', x: 0, y: 0, width: roiW, height: roiH },
      { corner: 'tr', x: width - roiW, y: 0, width: roiW, height: roiH },
      { corner: 'br', x: width - roiW, y: height - roiH, width: roiW, height: roiH },
      { corner: 'bl', x: 0, y: height - roiH, width: roiW, height: roiH }
    ];
  }

  /**
   * 計算透視校正後的輸出內部與最終尺寸
   */
  function computeOutputDimensions(orderedPts, options = {}) {
    const [tl, tr, br, bl] = orderedPts;
    const widthTop = Math.hypot(tr.x - tl.x, tr.y - tl.y);
    const widthBottom = Math.hypot(br.x - bl.x, br.y - bl.y);
    const innerWidth = options.targetWidth || Math.round(Math.max(widthTop, widthBottom));

    const heightLeft = Math.hypot(bl.x - tl.x, bl.y - tl.y);
    const heightRight = Math.hypot(br.x - tr.x, br.y - tr.y);
    const innerHeight = options.targetHeight || Math.round(Math.max(heightLeft, heightRight));

    const margin = Math.max(0, Math.round(options.margin || 0));
    return {
      innerWidth: Math.max(1, innerWidth),
      innerHeight: Math.max(1, innerHeight),
      margin,
      finalWidth: Math.max(1, innerWidth + margin * 2),
      finalHeight: Math.max(1, innerHeight + margin * 2)
    };
  }

  /**
   * 計算兩條線段所在直線之交點與夾角（度），並檢查交點是否在兩線段延伸容差內
   */
  function intersectSegments(s1, s2, extendTolerance = 10) {
    const dx1 = s1.x2 - s1.x1;
    const dy1 = s1.y2 - s1.y1;
    const dx2 = s2.x2 - s2.x1;
    const dy2 = s2.y2 - s2.y1;

    const len1 = Math.hypot(dx1, dy1);
    const len2 = Math.hypot(dx2, dy2);
    if (len1 < 1e-6 || len2 < 1e-6) return null;

    const denom = dx1 * dy2 - dy1 * dx2;
    if (Math.abs(denom) < 1e-6) return null;

    const dot = (dx1 * dx2 + dy1 * dy2) / (len1 * len2);
    const clampedDot = Math.max(-1, Math.min(1, Math.abs(dot)));
    const angleDeg = (Math.acos(clampedDot) * 180) / Math.PI;

    const t = ((s2.x1 - s1.x1) * dy2 - (s2.y1 - s1.y1) * dx2) / denom;
    const u = ((s2.x1 - s1.x1) * dy1 - (s2.y1 - s1.y1) * dx1) / denom;

    const marginT = extendTolerance / len1;
    const marginU = extendTolerance / len2;
    if (t < -marginT || t > 1 + marginT || u < -marginU || u > 1 + marginU) {
      return null;
    }

    return {
      x: s1.x1 + t * dx1,
      y: s1.y1 + t * dy1,
      angleDeg,
      u1: { x: dx1 / len1, y: dy1 / len1 },
      u2: { x: dx2 / len2, y: dy2 / len2 }
    };
  }

  /**
   * 從霍夫線段中找出夾角接近 90° 之交點並分群平均
   */
  function findOrthogonalIntersections(segments, options = {}) {
    const angleTolerance = options.angleTolerance ?? 12;
    const extendTolerance = options.extendTolerance ?? 8;
    const clusterRadius = options.clusterRadius ?? 8;
    const roiWidth = options.roiWidth ?? Infinity;
    const roiHeight = options.roiHeight ?? Infinity;

    const rawHits = [];
    for (let i = 0; i < segments.length; i++) {
      for (let j = i + 1; j < segments.length; j++) {
        const hit = intersectSegments(segments[i], segments[j], extendTolerance);
        if (!hit) continue;
        if (Math.abs(hit.angleDeg - 90) > angleTolerance) continue;
        if (hit.x < 0 || hit.y < 0 || hit.x >= roiWidth || hit.y >= roiHeight) continue;
        rawHits.push(hit);
      }
    }

    return clusterIntersections(rawHits, clusterRadius);
  }

  function clusterIntersections(hits, radius = 8) {
    const clusters = [];
    for (const hit of hits) {
      let target = null;
      for (const c of clusters) {
        if (Math.hypot(hit.x - c.x, hit.y - c.y) <= radius) {
          target = c;
          break;
        }
      }
      if (!target) {
        clusters.push({
          sumX: hit.x,
          sumY: hit.y,
          x: hit.x,
          y: hit.y,
          count: 1,
          u1: hit.u1,
          u2: hit.u2
        });
      } else {
        target.sumX += hit.x;
        target.sumY += hit.y;
        target.count += 1;
        target.x = target.sumX / target.count;
        target.y = target.sumY / target.count;
      }
    }

    return clusters
      .sort((a, b) => b.count - a.count)
      .map(c => ({
        x: Math.round(c.x),
        y: Math.round(c.y),
        votes: c.count,
        u1: c.u1,
        u2: c.u2
      }));
  }

  /**
   * 計算左右兩側全高條帶 ROI（支援整張、半張、1/3 張或任意垂直位置之文件）
   * @param {number} width
   * @param {number} height
   * @param {number} stripRatio - 單側條帶佔全圖寬度比例 (預設 0.22)
   * @returns {Array<{side: string, x: number, y: number, width: number, height: number}>}
   */
  function computeSideStripRois(width, height, stripRatio = 0.22) {
    const ratio = Math.min(0.45, Math.max(0.08, stripRatio));
    const stripW = Math.max(24, Math.round(width * ratio));
    return [
      { side: 'left', x: 0, y: 0, width: stripW, height },
      { side: 'right', x: width - stripW, y: 0, width: stripW, height }
    ];
  }

  function dedupePoints(points, minDist = 16) {
    const sorted = [...points].sort((a, b) => (b.score || 0) - (a.score || 0));
    const kept = [];
    for (const pt of sorted) {
      if (kept.every(k => Math.hypot(pt.x - k.x, pt.y - k.y) >= minDist)) {
        kept.push(pt);
      }
    }
    return kept;
  }

  function quadInteriorAngleDeg(prev, curr, next) {
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 1e-6 || len2 < 1e-6) return 0;
    const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (len1 * len2)));
    return (Math.acos(cos) * 180) / Math.PI;
  }

  /**
   * 從左右全高條帶候選十字點中選出最合理之四點四邊形 [TL, TR, BR, BL]
   */
  function selectQuadFromSidePoints(leftPoints, rightPoints, options = {}) {
    const minDist = options.minPointDist ?? 18;
    const minSpanY = options.minSpanY ?? 40;
    const minSpanX = options.minSpanX ?? 40;

    const left = dedupePoints(leftPoints || [], minDist).sort((a, b) => a.y - b.y);
    const right = dedupePoints(rightPoints || [], minDist).sort((a, b) => a.y - b.y);

    if (left.length < 2 || right.length < 2) {
      return null;
    }

    // 限制每側最多取分數最高的 8 個候選點以控制組合量
    const topLeft = [...left].sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 8);
    const topRight = [...right].sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 8);
    topLeft.sort((a, b) => a.y - b.y);
    topRight.sort((a, b) => a.y - b.y);

    let best = null;
    let bestScore = -Infinity;

    for (let li = 0; li < topLeft.length; li++) {
      for (let lj = li + 1; lj < topLeft.length; lj++) {
        const lTop = topLeft[li];
        const lBot = topLeft[lj];
        const hLeft = Math.hypot(lBot.x - lTop.x, lBot.y - lTop.y);
        if (hLeft < minSpanY) continue;

        for (let ri = 0; ri < topRight.length; ri++) {
          for (let rj = ri + 1; rj < topRight.length; rj++) {
            const rTop = topRight[ri];
            const rBot = topRight[rj];
            const hRight = Math.hypot(rBot.x - rTop.x, rBot.y - rTop.y);
            if (hRight < minSpanY) continue;

            const wTop = Math.hypot(rTop.x - lTop.x, rTop.y - lTop.y);
            const wBot = Math.hypot(rBot.x - lBot.x, rBot.y - lBot.y);
            if (Math.min(wTop, wBot) < minSpanX) continue;
            if (rTop.x <= lTop.x || rBot.x <= lBot.x) continue;

            const heightRatio = Math.min(hLeft, hRight) / Math.max(hLeft, hRight);
            const widthRatio = Math.min(wTop, wBot) / Math.max(wTop, wBot);
            if (heightRatio < 0.55 || widthRatio < 0.55) continue;

            const angles = [
              quadInteriorAngleDeg(lBot, lTop, rTop),
              quadInteriorAngleDeg(lTop, rTop, rBot),
              quadInteriorAngleDeg(rTop, rBot, lBot),
              quadInteriorAngleDeg(rBot, lBot, lTop)
            ];
            if (angles.some(a => a < 55 || a > 125)) continue;

            const anglePenalty =
              angles.reduce((acc, a) => acc + Math.abs(a - 90), 0) / 4;
            const rectQuality = Math.max(0.1, 1 - anglePenalty / 45);

            // 使用 Shoelace 面積與十字品質評分，偏好最外圍且最方正的定位框
            const area =
              0.5 *
              Math.abs(
                lTop.x * rTop.y -
                  rTop.x * lTop.y +
                  rTop.x * rBot.y -
                  rBot.x * rTop.y +
                  rBot.x * lBot.y -
                  lBot.x * rBot.y +
                  lBot.x * lTop.y -
                  lTop.x * lBot.y
              );

            const armScore =
              (lTop.score || 1) + (rTop.score || 1) + (rBot.score || 1) + (lBot.score || 1);
            const totalScore =
              Math.sqrt(area) * rectQuality * heightRatio * widthRatio + armScore * 4;

            if (totalScore > bestScore) {
              bestScore = totalScore;
              best = [lTop, rTop, rBot, lBot];
            }
          }
        }
      }
    }

    return best;
  }

  /**
   * 依影像解析度自動建議形態學 kernelSize（以短邊 840px 對應規格預設 15px 為基準，回傳奇數）
   */
  function suggestKernelSize(width, height) {
    const shortSide = Math.max(1, Math.min(width, height));
    let k = Math.round((shortSide / 840) * 15);
    k = Math.min(75, Math.max(9, k));
    if (k % 2 === 0) k = k < 75 ? k + 1 : k - 1;
    return k;
  }

  /**
   * 依影像解析度自動建議 adaptiveThreshold blockSize（維持奇數，最低為規格預設 15）
   */
  function suggestAdaptiveBlockSize(width, height) {
    const k = suggestKernelSize(width, height);
    let block = Math.min(35, Math.max(15, Math.round(k * 0.85)));
    if (block % 2 === 0) block += 1;
    return block;
  }

  const api = {
    orderPoints,
    computeCornerRois,
    computeSideStripRois,
    selectQuadFromSidePoints,
    computeOutputDimensions,
    intersectSegments,
    findOrthogonalIntersections,
    clusterIntersections,
    suggestKernelSize,
    suggestAdaptiveBlockSize
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.DocRectifyGeometry = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
