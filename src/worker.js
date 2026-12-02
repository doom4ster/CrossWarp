'use strict';

importScripts('./geometry.js');
importScripts('./cv-pipeline.js');

const DEFAULT_OPENCV_URLS = [
  'https://docs.opencv.org/4.10.0/opencv.js',
  'https://docs.opencv.org/4.x/opencv.js',
  'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js'
];

let cvReadyPromise = null;
let loadedSourceUrl = null;

function waitForCvRuntime() {
  return new Promise((resolve, reject) => {
    let cvObj = self.cv;
    if (!cvObj) {
      reject(new Error('OpenCV.js script loaded but global cv object was not found.'));
      return;
    }

    if (typeof cvObj === 'function') {
      cvObj = cvObj();
    }

    const finish = instance => {
      const target = instance || self.cv;
      // 避免 Emscripten Module 自帶的 .then 觸發 async/Promise 無限同化而卡死
      if (target && typeof target.then === 'function') {
        try {
          delete target.then;
        } catch {}
      }
      self.cv = target;
      resolve({ cv: target });
    };

    if (typeof cvObj.Mat === 'function') {
      finish(cvObj);
      return;
    }

    if (typeof cvObj.then === 'function') {
      cvObj.then(
        resolved => finish(resolved),
        reject
      );
      return;
    }

    const prevHandler = cvObj.onRuntimeInitialized;
    cvObj.onRuntimeInitialized = () => {
      if (typeof prevHandler === 'function') prevHandler();
      finish(self.cv);
    };
  });
}

async function loadOpenCV(customUrl) {
  if (cvReadyPromise) return cvReadyPromise;

  const urls = customUrl ? [customUrl, ...DEFAULT_OPENCV_URLS] : DEFAULT_OPENCV_URLS;

  cvReadyPromise = (async () => {
    let lastError = null;
    for (const url of urls) {
      try {
        self.postMessage({ type: 'status', phase: 'loading', message: `正在載入 OpenCV.js (${url})...` });
        importScripts(url);
        const wrapped = await waitForCvRuntime();
        loadedSourceUrl = url;
        return wrapped;
      } catch (err) {
        lastError = err;
      }
    }
    cvReadyPromise = null;
    throw new Error(
      `無法載入 OpenCV.js：${lastError ? lastError.message : '未知錯誤'}`
    );
  })();

  return cvReadyPromise;
}

self.onmessage = async event => {
  const msg = event.data || {};

  if (msg.type === 'init') {
    try {
      const t0 = performance.now();
      await loadOpenCV(msg.opencvUrl);
      self.postMessage({
        type: 'ready',
        sourceUrl: loadedSourceUrl,
        loadMs: Math.round(performance.now() - t0)
      });
    } catch (err) {
      self.postMessage({
        type: 'error',
        error: err.message || String(err)
      });
    }
    return;
  }

  if (msg.type === 'process') {
    const { id, width, height, buffer, options } = msg;
    let src = null;
    try {
      const { cv } = await loadOpenCV(msg.opencvUrl);
      src = new cv.Mat(height, width, cv.CV_8UC4);
      src.data.set(new Uint8ClampedArray(buffer));

      const result = self.DocRectifyPipeline.processDocument(cv, src, options || {});
      const transfer = [];
      if (result.warped && result.warped.data) {
        transfer.push(result.warped.data.buffer);
      }

      self.postMessage(
        {
          type: 'result',
          id,
          result
        },
        transfer
      );
    } catch (err) {
      self.postMessage({
        type: 'result',
        id,
        result: {
          ok: false,
          error: err.message || String(err),
          corners: [],
          orderedPoints: null,
          warped: null
        }
      });
    } finally {
      if (src) src.delete();
    }
  }
};
