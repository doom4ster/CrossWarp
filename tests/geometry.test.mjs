import test from 'node:test';
import assert from 'node:assert/strict';
import geometry from '../src/geometry.js';
import pipeline from '../src/cv-pipeline.js';
import { PRESETS, computeSampleLayout } from '../src/sample-generator.js';

const {
  orderPoints,
  computeCornerRois,
  computeSideStripRois,
  selectQuadFromSidePoints,
  computeOutputDimensions,
  findOrthogonalIntersections,
  suggestKernelSize,
  suggestAdaptiveBlockSize
} = geometry;

const { verifyCrosshairArms } = pipeline;

function createBinaryMat(cols, rows) {
  return { cols, rows, data: new Uint8Array(cols * rows) };
}

function drawLine(mat, x0, y0, x1, y1, thickness = 2) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2);
  const half = Math.floor(thickness / 2);
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    const cx = Math.round(x0 + (x1 - x0) * t);
    const cy = Math.round(y0 + (y1 - y0) * t);
    for (let dy = -half; dy <= half; dy++) {
      for (let dx = -half; dx <= half; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && y >= 0 && x < mat.cols && y < mat.rows) {
          mat.data[y * mat.cols + x] = 255;
        }
      }
    }
  }
}

test('orderPoints arranges scrambled 4 corners as [TL, TR, BR, BL]', () => {
  const tl = { x: 110, y: 95 };
  const tr = { x: 780, y: 120 };
  const br = { x: 810, y: 1020 };
  const bl = { x: 85, y: 990 };

  const ordered = orderPoints([br, tl, bl, tr]);
  assert.deepEqual(ordered, [tl, tr, br, bl]);
});

test('orderPoints handles rotated quadrilateral (>15 deg)', () => {
  const tl = { x: 250, y: 80 };
  const tr = { x: 880, y: 260 };
  const br = { x: 700, y: 950 };
  const bl = { x: 70, y: 760 };

  const ordered = orderPoints([bl, tr, tl, br]);
  assert.deepEqual(ordered, [tl, tr, br, bl]);
});

test('orderPoints rejects invalid point counts', () => {
  assert.throws(() => orderPoints([{ x: 0, y: 0 }]), /exactly 4 points/);
});

test('computeCornerRois returns 4 corner rectangles within image bounds', () => {
  const rois = computeCornerRois(1000, 800, 0.15);
  assert.equal(rois.length, 4);
  assert.deepEqual(rois[0], { corner: 'tl', x: 0, y: 0, width: 150, height: 120 });
  assert.deepEqual(rois[1], { corner: 'tr', x: 850, y: 0, width: 150, height: 120 });
  assert.deepEqual(rois[2], { corner: 'br', x: 850, y: 680, width: 150, height: 120 });
  assert.deepEqual(rois[3], { corner: 'bl', x: 0, y: 680, width: 150, height: 120 });
});

test('computeOutputDimensions honors targetWidth/targetHeight and margin', () => {
  const ordered = [
    { x: 100, y: 100 },
    { x: 500, y: 100 },
    { x: 520, y: 700 },
    { x: 90, y: 700 }
  ];

  const autoDims = computeOutputDimensions(ordered, { margin: 20 });
  assert.equal(autoDims.innerWidth, 430);
  assert.equal(autoDims.innerHeight, 600);
  assert.equal(autoDims.finalWidth, 470);
  assert.equal(autoDims.finalHeight, 640);

  const fixedDims = computeOutputDimensions(ordered, {
    targetWidth: 800,
    targetHeight: 1100,
    margin: 30
  });
  assert.equal(fixedDims.finalWidth, 860);
  assert.equal(fixedDims.finalHeight, 1160);
});

test('findOrthogonalIntersections detects rotated crosshair intersection and ignores parallel lines', () => {
  const rad = (20 * Math.PI) / 180;
  const cx = 60;
  const cy = 50;
  const half = 20;

  const s1 = {
    x1: cx - half * Math.cos(rad),
    y1: cy - half * Math.sin(rad),
    x2: cx + half * Math.cos(rad),
    y2: cy + half * Math.sin(rad)
  };
  const s2 = {
    x1: cx + half * Math.sin(rad),
    y1: cy - half * Math.cos(rad),
    x2: cx - half * Math.sin(rad),
    y2: cy + half * Math.cos(rad)
  };
  const parallelNoise = {
    x1: s1.x1,
    y1: s1.y1 + 45,
    x2: s1.x2,
    y2: s1.y2 + 45
  };

  const hits = findOrthogonalIntersections([s1, s2, parallelNoise], {
    angleTolerance: 10,
    extendTolerance: 6,
    clusterRadius: 6,
    roiWidth: 150,
    roiHeight: 150
  });

  assert.equal(hits.length, 1);
  assert.equal(hits[0].x, cx);
  assert.equal(hits[0].y, cy);
});

test('verifyCrosshairArms accepts axis-aligned and rotated crosshairs and rejects L/T corners and solid blobs', () => {
  const u1 = { x: 1, y: 0 };
  const u2 = { x: 0, y: 1 };

  // 1. 標準十字
  const plusMat = createBinaryMat(60, 60);
  drawLine(plusMat, 12, 30, 48, 30, 3);
  drawLine(plusMat, 30, 12, 30, 48, 3);
  assert.equal(verifyCrosshairArms(plusMat, 30, 30, u1, u2, { armLength: 12 }).valid, true);

  // 2. L 型表格角
  const lMat = createBinaryMat(60, 60);
  drawLine(lMat, 30, 30, 50, 30, 3);
  drawLine(lMat, 30, 30, 30, 50, 3);
  const lRes = verifyCrosshairArms(lMat, 30, 30, u1, u2, { armLength: 12 });
  assert.equal(lRes.valid, false);
  assert.equal(lRes.reason, 'missing-arm');

  // 3. T 型表格交點
  const tMat = createBinaryMat(60, 60);
  drawLine(tMat, 12, 30, 48, 30, 3);
  drawLine(tMat, 30, 30, 30, 50, 3);
  const tRes = verifyCrosshairArms(tMat, 30, 30, u1, u2, { armLength: 12 });
  assert.equal(tRes.valid, false);
  assert.equal(tRes.reason, 'missing-arm');

  // 4. 實心方塊雜訊
  const blobMat = createBinaryMat(60, 60);
  for (let y = 14; y <= 46; y++) {
    for (let x = 14; x <= 46; x++) {
      blobMat.data[y * 60 + x] = 255;
    }
  }
  const blobRes = verifyCrosshairArms(blobMat, 30, 30, u1, u2, { armLength: 12 });
  assert.equal(blobRes.valid, false);
  assert.equal(blobRes.reason, 'solid-blob');

  // 5. 18° 旋轉十字（沿旋轉正交軸驗證）
  const rotMat = createBinaryMat(80, 80);
  const rad = (18 * Math.PI) / 180;
  const r1 = { x: Math.cos(rad), y: Math.sin(rad) };
  const r2 = { x: -Math.sin(rad), y: Math.cos(rad) };
  drawLine(rotMat, 40 - r1.x * 22, 40 - r1.y * 22, 40 + r1.x * 22, 40 + r1.y * 22, 3);
  drawLine(rotMat, 40 - r2.x * 22, 40 - r2.y * 22, 40 + r2.x * 22, 40 + r2.y * 22, 3);
  assert.equal(verifyCrosshairArms(rotMat, 40, 40, r1, r2, { armLength: 12 }).valid, true);
});

test('suggestKernelSize and suggestAdaptiveBlockSize scale odd values by resolution', () => {
  assert.equal(suggestKernelSize(840, 920), 15);
  assert.equal(suggestKernelSize(2400, 3600), 43);
  assert.equal(suggestKernelSize(300, 400), 9);
  assert.equal(suggestKernelSize(6000, 8000), 75);

  for (const [w, h] of [[400, 600], [840, 920], [1654, 2339], [2400, 3600], [5000, 7000]]) {
    assert.equal(suggestKernelSize(w, h) % 2, 1);
    assert.equal(suggestAdaptiveBlockSize(w, h) % 2, 1);
  }
  assert.equal(suggestAdaptiveBlockSize(840, 920), 15);
  assert.equal(suggestAdaptiveBlockSize(2400, 3600), 35);
});

test('computeSideStripRois and selectQuadFromSidePoints pick best outer quad for partial-page layouts', () => {
  const strips = computeSideStripRois(2400, 3600, 0.22);
  assert.equal(strips.length, 2);
  assert.deepEqual(strips[0], { side: 'left', x: 0, y: 0, width: 528, height: 3600 });
  assert.deepEqual(strips[1], { side: 'right', x: 1872, y: 0, width: 528, height: 3600 });

  // 模擬 A4 中段單據（含額外干擾點）
  const leftPts = [
    { x: 240, y: 1120, score: 40 },
    { x: 320, y: 1680, score: 10 }, // 內側雜訊十字
    { x: 225, y: 2350, score: 42 }
  ];
  const rightPts = [
    { x: 2150, y: 1140, score: 38 },
    { x: 2135, y: 2370, score: 41 }
  ];

  const quad = selectQuadFromSidePoints(leftPts, rightPts, { minSpanY: 100, minSpanX: 600 });
  assert.ok(quad);
  assert.equal(quad[0].y, 1120);
  assert.equal(quad[1].y, 1140);
  assert.equal(quad[2].y, 2370);
  assert.equal(quad[3].y, 2350);
});

test('all synthetic presets generate 2400x3600 A4 300DPI and place all 4 crosshairs inside full-height side strips', () => {
  for (const [key, preset] of Object.entries(PRESETS)) {
    const layout = computeSampleLayout(preset);
    assert.equal(layout.outW, 2400);
    assert.equal(layout.outH, 3600);

    const strips = computeSideStripRois(layout.outW, layout.outH, preset.roiRatio / 100);
    const ordered = orderPoints(layout.groundTruth);
    const pad = 50;

    // TL / BL 在左側全高條帶內；TR / BR 在右側全高條帶內
    for (const [idx, strip] of [
      [0, strips[0]],
      [3, strips[0]],
      [1, strips[1]],
      [2, strips[1]]
    ]) {
      const pt = ordered[idx];
      assert.ok(
        pt.x >= strip.x + pad &&
          pt.x <= strip.x + strip.width - pad &&
          pt.y >= strip.y + pad &&
          pt.y <= strip.y + strip.height - pad,
        `Preset "${key}" point #${idx} (${pt.x}, ${pt.y}) is outside ${strip.side} strip [${strip.x}..${strip.x + strip.width}, ${strip.y}..${strip.y + strip.height}]`
      );
    }

    // 整張 A4 預設仍相容四角 ROI 模式
    if ((preset.pageHeightRatio ?? 1) === 1) {
      const rois = computeCornerRois(layout.outW, layout.outH, preset.roiRatio / 100);
      for (let i = 0; i < 4; i++) {
        const pt = ordered[i];
        const roi = rois[i];
        assert.ok(
          pt.x >= roi.x + pad &&
            pt.x <= roi.x + roi.width - pad &&
            pt.y >= roi.y + pad &&
            pt.y <= roi.y + roi.height - pad,
          `Preset "${key}" corner ${roi.corner} (${pt.x}, ${pt.y}) is outside corner ROI`
        );
      }
    }
  }
});
