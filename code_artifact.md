# 文件影像十字定位點偵測與透視校正技術規格書

## 1. 概述 (Overview)

### 1.1 文件目的
本規格書定義於前端（瀏覽器）或 Node.js 環境下，使用 JavaScript 與 OpenCV.js 偵測文件影像四角「十字定位點（Registration Marks）」，並透過透視變換（Perspective Transform）將歪斜文件拉正之標準演算法與實作規範。

### 1.2 適用情境
*   光學劃記辨識（OMR / 答案卡辨識）前處理
*   固定格式表單、發票或問卷之光學字元辨識（OCR）前處理
*   手機翻拍文件之自動去畸變與對齊

### 1.3 技術堆疊
*   **執行環境**：Browser (建議搭配 Web Worker) / Node.js
*   **核心函式庫**：OpenCV.js (WASM)
*   **影像輸入來源**：HTML5 Canvas / Image / Video Frame

---

## 2. 系統處理流程 (Processing Pipeline)

1.  **ROI 裁切**：提取原始影像四個角落各 10%～20% 區域，降低運算量並避免內文干擾。
2.  **影像前處理**：轉為灰階並執行自適應二值化（Adaptive Thresholding）。
3.  **特徵提取（十字定位點偵測）**：透過形態學開運算分離水平與垂直線段，取交集後計算質心座標。
4.  **角點排序**：將偵測到的四組全域座標依序排列為 `[左上, 右上, 右下, 左下]`。
5.  **透視變換矩陣計算**：利用 `getPerspectiveTransform` 建立 $3 \times 3$ 轉換矩陣。
6.  **影像重採樣與輸出**：透過 `warpPerspective` 輸出拉正後的標準尺寸影像。
7.  **記憶體回收**：手動釋放所有中繼 `cv.Mat` 與 `cv.MatVector` 物件。

---

## 3. 模組一：十字定位點偵測 (Crosshair Detection)

### 3.1 介面定義
*   **輸入**：`srcRoi` (`cv.Mat`) — 已裁切之單一角落影像區域（RGBA 或灰階）。
*   **輸出**：`Array<{x: number, y: number}>` — 該 ROI 內偵測到的十字中心點相對座標陣列（需加上 ROI 偏移量還原為全圖座標）。

### 3.2 演算法設計
1.  **二值化**：採用 `cv.ADAPTIVE_THRESH_GAUSSIAN_C` 搭配 `cv.THRESH_BINARY_INV`，將線條轉為白色（255）、背景轉為黑色（0），以適應不均勻光照。
2.  **形態學開運算（Opening）**：
    *   建立水平結構元素 `Size(k, 1)` 與垂直結構元素 `Size(1, k)`（預設 $k = 15$，依解析度調整）。
    *   分別執行 `cv.MORPH_OPEN` 濾除雜訊，僅保留足夠長度的水平線與垂直線。
3.  **交集與質心計算**：
    *   使用 `cv.bitwise_and` 取得水平與垂直線重疊之交點區域。
    *   透過 `cv.findContours` 與 `cv.moments` 計算每個交點區域之質心：
        $$x = \text{round}\left(\frac{m_{10}}{m_{00}}\right), \quad y = \text{round}\left(\frac{m_{01}}{m_{00}}\right)$$

### 3.3 核心實作範例

```javascript
/**
 * 在指定的 ROI 區域內尋找十字定位點中心座標
 * @param {cv.Mat} srcRoi - 已裁切好的角落區域影像 (RGBA 或灰階)
 * @param {number} kernelSize - 結構元素長度，預設 15（可依解析度調整）
 * @returns {Array<{x: number, y: number}>} 偵測到的中心點座標
 */
function findCrosshairInRoi(srcRoi, kernelSize = 15) {
  let gray = new cv.Mat();
  let binary = new cv.Mat();
  let horiz = new cv.Mat();
  let vert = new cv.Mat();
  let intersections = new cv.Mat();

  // 1. 轉灰階並反相自適應二值化
  cv.cvtColor(srcRoi, gray, cv.COLOR_RGBA2GRAY);
  cv.adaptiveThreshold(
    gray, binary, 255,
    cv.ADAPTIVE_THRESH_GAUSSIAN_C,
    cv.THRESH_BINARY_INV,
    15, 10
  );

  // 2. 建立水平與垂直結構元素
  let horizKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(kernelSize, 1));
  let vertKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(1, kernelSize));

  // 3. 形態學開運算：分別提取水平線與垂直線
  cv.morphologyEx(binary, horiz, cv.MORPH_OPEN, horizKernel);
  cv.morphologyEx(binary, vert, cv.MORPH_OPEN, vertKernel);

  // 4. 取交集取得十字中心
  cv.bitwise_and(horiz, vert, intersections);

  // 5. 尋找連通區域並計算質心
  let contours = new cv.MatVector();
  let hierarchy = new cv.Mat();
  cv.findContours(intersections, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

  let points = [];
  for (let i = 0; i < contours.size(); i++) {
    let moments = cv.moments(contours.get(i));
    if (moments.m00 > 0) {
      points.push({
        x: Math.round(moments.m10 / moments.m00),
        y: Math.round(moments.m01 / moments.m00)
      });
    }
  }

  // 6. 釋放 WASM 記憶體
  [gray, binary, horiz, vert, intersections, horizKernel, vertKernel, contours, hierarchy]
    .forEach(mat => mat.delete());

  return points;
}
```

### 3.4 例外與防呆處理規範
*   **表格邊角誤判過濾**：取得交點後，應檢查該點上下左右四個方向一定距離內是否皆存在連續白色像素，以排除「L 型」或「T 型」表格交點。
*   **大角度傾斜容錯**：若文件傾斜角度超過 $10^\circ$，純水平/垂直形態學核會失效，此時應降級改用霍夫直線變換（`cv.HoughLinesP`）偵測線段，篩選夾角接近 $90^\circ$ 之線對並求解交點。

---

## 4. 模組二：透視變換與影像校正 (Perspective Rectification)

### 4.1 介面定義
*   **輸入**：
    *   `src` (`cv.Mat`) — 原始完整文件影像。
    *   `rawPoints` (`Array<{x: number, y: number}>`) — 偵測到的四個十字定位點全域座標（無需預先排序）。
    *   `options` (`Object`, 選填)：
        *   `targetWidth` (`number`)：指定輸出內部寬度（固定模板對齊用）。
        *   `targetHeight` (`number`)：指定輸出內部高度（固定模板對齊用）。
        *   `margin` (`number`)：定位點外側保留之邊距像素，預設為 `0`。
*   **輸出**：`dst` (`cv.Mat`) — 校正拉正後的影像（呼叫端使用完畢後須負責 `.delete()`）。

### 4.2 演算法設計
1.  **角點排序 (`orderPoints`)**：
    *   依 $x + y$ 升冪排序：最小值為左上（TL），最大值為右下（BR）。
    *   剩餘兩點依 $y - x$ 升冪排序：最小值為右上（TR），最大值為左下（BL）。
2.  **矩陣型別規範**：
    *   輸入 `cv.getPerspectiveTransform` 之來源與目標座標矩陣，**強制使用 `cv.CV_32FC2`**（32 位元浮點數雙通道），長度為 4 列 1 行。
3.  **插值與邊界填補**：
    *   靜態文件 OCR 前處理建議使用 `cv.INTER_CUBIC`（雙三次插值）以維持文字邊緣銳利度；即時相機預覽則改用 `cv.INTER_LINEAR`。
    *   超出原始影像範圍之邊界使用 `cv.BORDER_CONSTANT` 填補純白像素 `(255, 255, 255, 255)`。

### 4.3 核心實作範例

```javascript
/**
 * 將四個點依序排列為：[左上, 右上, 右下, 左下]
 */
function orderPoints(pts) {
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
 * 執行透視變換將文件拉正
 */
function warpDocument(src, rawPoints, options = {}) {
  const [tl, tr, br, bl] = orderPoints(rawPoints);

  // 1. 計算內部寬高（優先採用指定模板尺寸，否則取對邊最大值）
  const widthTop = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const widthBottom = Math.hypot(br.x - bl.x, br.y - bl.y);
  const innerWidth = options.targetWidth || Math.round(Math.max(widthTop, widthBottom));

  const heightLeft = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const heightRight = Math.hypot(br.x - tr.x, br.y - tr.y);
  const innerHeight = options.targetHeight || Math.round(Math.max(heightLeft, heightRight));

  // 2. 計算包含外圍邊距之最終輸出尺寸
  const margin = options.margin || 0;
  const finalWidth = innerWidth + margin * 2;
  const finalHeight = innerHeight + margin * 2;

  // 3. 建立 CV_32FC2 座標矩陣
  const srcCoords = cv.matFromArray(4, 1, cv.CV_32FC2, [
    tl.x, tl.y,
    tr.x, tr.y,
    br.x, br.y,
    bl.x, bl.y
  ]);

  const dstCoords = cv.matFromArray(4, 1, cv.CV_32FC2, [
    margin, margin,
    margin + innerWidth, margin,
    margin + innerWidth, margin + innerHeight,
    margin, margin + innerHeight
  ]);

  // 4. 計算轉換矩陣並執行透視變換
  const M = cv.getPerspectiveTransform(srcCoords, dstCoords);
  const dst = new cv.Mat();
  const dsize = new cv.Size(finalWidth, finalHeight);

  cv.warpPerspective(
    src,
    dst,
    M,
    dsize,
    cv.INTER_CUBIC,
    cv.BORDER_CONSTANT,
    new cv.Scalar(255, 255, 255, 255)
  );

  // 5. 釋放中繼矩陣
  srcCoords.delete();
  dstCoords.delete();
  M.delete();

  return dst;
}
```

---

## 5. 非功能性需求與效能規範 (NFR)

*   **WASM 記憶體管理**：JavaScript 垃圾回收機制（GC）無法自動釋放 OpenCV.js 分配的 C++ 堆疊記憶體。所有透過 `new cv.Mat()`、`cv.matFromArray()`、`cv.getStructuringElement()` 或回傳產生的矩陣物件，皆須於使用完畢後明確呼叫 `.delete()`，建議搭配 `try...finally` 區塊確保不發生記憶體洩漏（Memory Leak）。
*   **主執行緒非阻塞**：因 OpenCV.js 檔案體積較大（約 8MB）且影像處理屬 CPU 密集型任務，前端專案應將初始化與運算邏輯封裝於 **Web Worker** 中執行，避免凍結 UI 渲染。
*   **輕量化替代方案**：若專案環境限制無法引入 OpenCV.js，且輸入影像背景乾淨、無明顯透視變形，可改採純 HTML5 Canvas `getImageData` 實作 X/Y 軸像素投影峰值法進行十字偵測。