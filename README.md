# 文件影像十字定位點偵測與透視校正 Demo 說明文件

本專案依據 [code_artifact.md](../code_artifact.md) 技術規格書實作，於瀏覽器端結合 **OpenCV.js (WASM)** 與 **Web Worker**，完成歪斜文件（含 A4 300DPI `2400 × 3600` 全頁與半張／局部單據）之十字定位點偵測與透視校正。

---

## 1. 快速開始

### 環境需求
* Node.js（僅用於啟動零依賴本地靜態伺服器與執行單元測試，無須 `npm install`）
* 現代瀏覽器（Chrome / Edge / Firefox / Safari，首次開啟須連網載入 OpenCV.js WASM CDN）

### 啟動 Demo
```powershell
node demo/server.mjs
```
啟動後以瀏覽器開啟 `http://127.0.0.1:4173`。

> **注意**：請勿直接以 `file://` 開啟 `index.html`，瀏覽器會因同源政策阻擋 Web Worker 載入。

### 執行單元測試
```powershell
node --test demo/tests/geometry.test.mjs
```

---

## 2. 專案結構

```text
demo/
├── index.html                # 互動操作介面與雙畫布對照檢視
├── styles.css                # 介面樣式
├── server.mjs                # 零依賴本地靜態伺服器 (預設 127.0.0.1:4173)
├── src/
│   ├── geometry.js           # 純 JS 幾何演算法（角點排序、ROI 計算、正交交點、四邊形配對、解析度參數建議）
│   ├── cv-pipeline.js        # OpenCV.js 核心管線（形態學開運算、四向臂過濾、HoughLinesP 降級、透視校正）
│   ├── worker.js             # Classic Web Worker，於背景載入 OpenCV.js 並以 Transferable Buffer 運算
│   ├── sample-generator.js   # A4 300DPI (2400 × 3600) 歪斜文件與局部單據合成器（含精確 Ground Truth）
│   └── main.js               # UI 控制、圖片上傳、原圖標註疊層繪製與 Worker 通訊
└── tests/
    └── geometry.test.mjs     # node:test 單元測試
```

---

## 3. 系統處理流程與 ROI 搜尋模式

系統提供兩種 ROI 搜尋模式，可於介面「**ROI 搜尋模式**」切換：

### 3.1 左右全高條帶模式（預設，`roiMode: "full-height"`）
適用於文件高度或垂直位置不固定的情境（整張 A4、上半張 1/2、下半張、中段 1/3 單據等），採用**二階段由粗到細（Coarse-to-Fine）**管線：
1. **條帶裁切**：提取影像左側與右側全高垂直條帶（預設各佔全圖寬度 `20%～33%`），避開中段內文。
2. **階段一・降採樣粗定位**：若影像高度 `> 1200 px`，先以 `cv.INTER_AREA` 將左右條帶等比縮放至高 `1200 px`，於縮圖上偵測全高範圍內所有候選十字點（並將 `kernelSize` 與 `adaptiveBlockSize` 同步縮放）。
3. **幾何四邊形配對（`selectQuadFromSidePoints`）**：從左右候選點中去除重複點，篩選四內角接近 `90°`（`55°～125°`）、對邊長比例合理且面積與十字品質分數最高的四點組合 `[TL, TR, BR, BL]`。
4. **階段二・原圖局部精修**：將 4 個粗座標映射回 `2400 × 3600` 原圖，在各點周圍僅裁切約 `216 × 216 px` 小視窗重跑精確質心計算，維持 300DPI 亞像素精度（`< 1 px` 誤差）。
5. **角點排序與透視校正**：經 `orderPoints` 與 `warpDocument` 輸出拉正影像。

### 3.2 傳統四角 ROI 模式（`roiMode: "corners"`）
對應規格書原始流程，僅裁切全圖四個角落各 `10%～35%` 區域直接偵測。適合確定為整張滿版、且四個十字定位點固定位於四個角落之掃描檔。

---

## 4. 核心演算法說明：形態學 vs. Hough

本專案在十字偵測階段採用「**形態學開運算為主、霍夫直線為大角度備援、四向臂檢查為共同防呆**」的三層架構（實作於 [src/cv-pipeline.js](src/cv-pipeline.js) 與 [src/geometry.js](src/geometry.js)）。

### 4.1 形態學開運算（Morphological Opening，標記 `M`）— 主力方法
1. **影像前處理**：轉為灰階後執行自適應反相二值化（`cv.ADAPTIVE_THRESH_GAUSSIAN_C` + `cv.THRESH_BINARY_INV`），將深色線條轉為白色（`255`）、紙張背景轉為黑色（`0`），以抵抗不均勻光照與陰影。
2. **水平／垂直分離**：
   * 建立水平結構元素 `Size(k, 1)` 與垂直結構元素 `Size(1, k)`。
   * 分別執行 `cv.MORPH_OPEN`（先侵蝕再膨脹），僅保留連續長度 $\ge k$ 的水平線與垂直線，同時濾除雜點與一般文字筆劃。
3. **交集與質心**：
   * 使用 `cv.bitwise_and(horiz, vert, intersections)` 取得同時屬於長橫線與長直線之重疊區塊。
   * 透過 `cv.findContours` 與 `cv.moments` 計算連通區塊質心：
     $$x = \text{round}\left(\frac{m_{10}}{m_{00}}\right), \quad y = \text{round}\left(\frac{m_{01}}{m_{00}}\right)$$

* **優點**：運算最快、對內文與掃描雜訊抵抗力高。
* **限制**：結構元素固定為 `0°` 與 `90°`。當文件傾斜角度超過約 **`10°`** 時，斜線在水平方向連不滿 $k$ 個像素就會被整個侵蝕掉（例如 `k = 43`、傾斜 `13°` 時垂直落差達 `9.9 px`，若線寬為 `8.5 px` 就會失效）。

### 4.2 機率霍夫直線變換（`cv.HoughLinesP`，標記 `H`）— 大角度降級備援
1. **任意角度線段偵測**：直接對二值圖執行 `cv.HoughLinesP`，取得所有長度足夠的線段 `(x1, y1, x2, y2)`，不受旋轉角度限制。
2. **正交線對交點求解（`findOrthogonalIntersections`）**：
   * 兩兩配對線段，計算兩直線夾角 $\Delta\theta$，僅保留夾角接近 `90°`（容差 `±12°`）且交點位於線段延伸容差內之組合。
   * 求解交點後，透過 `clusterIntersections` 將半徑範圍內之重複交點分群取平均，同時記錄該十字的兩條正交方向單位向量 $(\mathbf{u}_1, \mathbf{u}_2)$。

* **優點**：可處理 `> 10°`（甚至 `20°～45°`）大角度傾斜。
* **限制**：計算量高於形態學；表格線密集時候選線段對較多（已透過二階段降採樣與四向臂過濾大幅抑制耗時與誤判）。

### 4.3 共同防呆過濾：四向臂與對角驗證（`verifyCrosshairArms`）
無論由形態學或 Hough 產生的候選交點，皆須通過以下兩項幾何檢查，否則標記為濾除（畫布上以橘色 `×` 顯示）：
1. **四方向連續白像素檢查**：從候選中心沿 4 個方向（形態學沿上下左右；Hough 沿該線對的正交軸 $\pm\mathbf{u}_1, \pm\mathbf{u}_2$）往外追蹤連續白色像素（附帶垂直方向容差 `band`）：
   * **L 型表格角**（僅 2 條臂連續）→ 濾除
   * **T 型表格交點**（僅 3 條臂連續）→ 濾除
   * **十字定位點（`+`）**（4 條臂皆達標）→ 通過
2. **四對角背景檢查**：抽樣 4 個對角象限，確認背景黑色像素為主（白像素比例 $\le 55\%$），避免將實心黑方塊或粗黑劃記區誤判為十字。

### 4.4 自動切換策略（`detectionMode: "auto"`）
* 優先執行**形態學開運算**。
* 若找到的合法點數低於門檻（四角 ROI 模式 `< 1` 點；全高條帶模式單側 `< 2` 點），系統自動降級補跑 **`HoughLinesP`**，並將兩者結果去重合併。
* 介面亦支援手動切換為「僅形態學」或「強制 HoughLinesP」以利對照實驗。

---

## 5. 依解析度自動建議參數與透視校正

### 5.1 解析度自動建議（`suggestKernelSize` / `suggestAdaptiveBlockSize`）
十字線在影像中的像素長度會隨掃描 DPI 改變。系統以短邊 `840 px → kernelSize = 15`（規格預設值）為基準等比換算奇數值並限制於 `[9, 75]`：

| 影像解析度（範例） | 短邊 | 自動建議 `kernelSize` | 自動建議 `adaptiveBlockSize` |
| :--- | :---: | :---: | :---: |
| `840 × 920`（約 100DPI） | 840 px | `15 px` | `15` |
| `1654 × 2339`（A4 200DPI） | 1654 px | `31 px` | `27` |
| `2400 × 3600`（A4 300DPI） | 2400 px | `43 px` | `35` |

使用者於介面手動拖拉 `kernelSize` 滑桿時會自動切換為手動模式；重新勾選「依影像解析度自動建議」則恢復自動換算。上傳自訂圖片上限為長邊 `4200 px`（完整保留 A4 300DPI 原圖不降畫質）。

### 5.2 透視校正（`orderPoints` + `warpDocument`）
1. **角點排序（`orderPoints`）**：
   * 依 $x + y$ 升冪排序，最小為左上（`TL`）、最大為右下（`BR`）。
   * 其餘兩點依 $y - x$ 升冪排序，最小為右上（`TR`）、最大為左下（`BL`）。
2. **矩陣與重採樣**：
   * 來源與目標四點座標一律建立為 `4 × 1` 之 **`cv.CV_32FC2`** 矩陣。
   * 透過 `cv.getPerspectiveTransform` 求解 $3 \times 3$ 單應性矩陣，再以 `cv.warpPerspective` 重採樣。
   * 支援 `cv.INTER_CUBIC`（靜態 OCR 銳利優先，預設）與 `cv.INTER_LINEAR`（快速模式），超出範圍以純白 `(255, 255, 255, 255)` 填補，並支援 `targetWidth`、`targetHeight` 與外圍保留邊距 `margin`。

---

## 6. Web Worker 與 WASM 記憶體管理

* **非阻塞背景執行**：OpenCV.js（約 8 MB）與影像運算完全封裝於 [src/worker.js](src/worker.js)，並以 Transferable `ArrayBuffer` 零拷貝交換 RGBA 影像緩衝區，避免凍結主執行緒 UI。
* **Emscripten 載入相容處理**：官方 OpenCV.js 4.10.0 的 `cv` Module 帶有非標準 `.then` 屬性（無 `.catch` 且容易觸發 `async/await` 無限同化）。Worker 於初始化完成時主動移除該 `.then` 並外包 `{ cv }` 回傳，同時內建官方主站與 jsDelivr 備援 CDN。
* **零記憶體洩漏**：所有 `cv.Mat`、`cv.MatVector`、結構元素、`src.roi()` 子矩陣以及迴圈中的 `contours.get(i)` 皆於 `try...finally` 區塊內顯式呼叫 `.delete()` 回收 WASM C++ 堆疊記憶體。

---

## 7. A4 300DPI（`2400 × 3600`）實測效能參考

以下為本專案於 Windows 桌機 Microsoft Edge（OpenCV.js 4.10.0 WASM、Web Worker、預設**左右全高條帶模式**、`INTER_CUBIC`、`kernelSize = 43`）之端到端實測數據：

| 測試預設情境 | 採用演算法 | Ground Truth 誤差 | 輸出尺寸 | 偵測耗時 | 透視校正 | 總耗時 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| **整張 A4 · 輕微歪斜 + L/T 干擾** | 形態學 × 4 | `0.2 ~ 0.5 px` | `2055 × 3098` | 90.4 ms | 323.9 ms | **414.5 ms** |
| **A4 上半張單據（約 1/2 頁）** | 形態學 × 4 | `0.3 ~ 0.6 px` | `2064 × 1455` | 44.2 ms | 135.6 ms | **179.9 ms** |
| **A4 中段單據（約 1/3 頁）** | 形態學 × 4 | `0.1 ~ 0.5 px` | `2033 × 1132` | 46.9 ms | 94.2 ms | **141.1 ms** |
| **大角度傾斜 13°** | Hough 降級 × 4 | `0.7 ~ 1.3 px` | `1747 × 2628` | 138.4 ms | 202.1 ms | **340.6 ms** |
| **強透視畸變（手機斜拍）** | 形態學 × 4 | `0.1 ~ 0.8 px` | `2039 × 3034` | 44.6 ms | 269.6 ms | **314.3 ms** |

> 若將插值模式改為 `INTER_LINEAR`，整張 A4 300DPI 的透視校正耗時可再縮減約 35%（約省 100 ms）。

## 授權

MIT，詳見 [LICENSE](LICENSE)。
