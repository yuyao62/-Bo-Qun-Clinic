(() => {
  "use strict";

  const scanInterval = 3000;
  const readingTimeout = 12000;
  const retryDelay = 18000;
  const minimumReloadGap = 90000;
  const gridWidth = 12;
  const gridHeight = 18;
  const target = document.getElementById("live-crop");
  const zoom = document.getElementById("live-zoom");
  const boardNote = document.getElementById("live-ocr-note");
  const dockNote = document.getElementById("live-stage-ocr-note");
  const button = document.getElementById("queue-ocr-button");
  const status = document.getElementById("queue-ocr-status");
  const devices = navigator.mediaDevices;

  if (!self.CropTarget?.fromElement || !devices?.getDisplayMedia ||
      !devices.setCaptureHandleConfig || !self.crypto?.randomUUID) {
    status.textContent = "畫面辨識需使用支援分頁擷取的桌面版 Chrome 或 Edge。";
    return;
  }

  const handle = crypto.randomUUID();
  devices.setCaptureHandleConfig({ handle, permittedOrigins: [location.origin] });
  button.hidden = false;

  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  let templates;
  let track;
  let timer;
  let previous;
  let lastConfirmed = null;
  let missingSince = null;
  let lastReload = -Infinity;
  let retried = false;

  function bounds(points) {
    return points.reduce((box, [x, y]) => ({
      left: Math.min(box.left, x), right: Math.max(box.right, x),
      top: Math.min(box.top, y), bottom: Math.max(box.bottom, y)
    }), { left: Infinity, right: -1, top: Infinity, bottom: -1 });
  }

  function pointsMatching(image, region, predicate) {
    const points = [];
    for (let y = region.top; y <= region.bottom; y++) {
      for (let x = region.left; x <= region.right; x++) {
        const index = (y * image.width + x) * 4;
        if (predicate(image.data[index], image.data[index + 1], image.data[index + 2],
                      image.data[index + 3])) points.push([x, y]);
      }
    }
    return points;
  }

  function shape(points) {
    const box = bounds(points);
    const width = box.right - box.left + 1;
    const height = box.bottom - box.top + 1;
    const ink = new Uint16Array(width * height);
    for (const [x, y] of points) ink[(y - box.top) * width + x - box.left] = 1;
    const grid = [];
    for (let row = 0; row < gridHeight; row++) {
      for (let column = 0; column < gridWidth; column++) {
        let sum = 0;
        for (let sy = 0; sy < 3; sy++) {
          const y = Math.floor((row + (sy + 0.5) / 3) * height / gridHeight);
          for (let sx = 0; sx < 3; sx++) {
            const x = Math.floor((column + (sx + 0.5) / 3) * width / gridWidth);
            sum += ink[y * width + x];
          }
        }
        grid.push(sum / 9);
      }
    }
    return { grid, aspect: width / height };
  }

  function digitTemplates() {
    const reference = document.createElement("canvas");
    reference.width = reference.height = 90;
    const pen = reference.getContext("2d", { willReadFrequently: true });
    const region = { left: 0, right: 89, top: 0, bottom: 89 };
    const variants = [
      "bold Arial", "bold Tahoma", "bold Verdana", "bold system-ui",
      "Arial", "Tahoma", "Verdana"
    ];
    const digits = Array.from({ length: 10 }, (_, digit) => variants.flatMap(font =>
      [20, 36, 64].map(size => {
        pen.clearRect(0, 0, 90, 90);
        pen.font = font.replace(/\S+$/, family => size + "px " + family);
        pen.fillText(String(digit), 5, 72);
        const image = pen.getImageData(0, 0, 90, 90);
        return shape(pointsMatching(image, region, (r, g, b, a) => a >= 128));
      })
    ));
    // Some waiting boards render a narrow "1" without a horizontal foot.
    const narrowOne = [
      "........##", ".......###", ".....#####", "..########", "####...###",
      ".......###", ".......###", ".......###", ".......###", ".......###",
      ".......###", ".......###", ".......###", ".......###", ".......###"
    ];
    digits[1].push(shape(narrowOne.flatMap((line, y) =>
      [...line].flatMap((ink, x) => ink === "#" ? [[x, 2 * y], [x, 2 * y + 1]] : [])
    )));
    return digits;
  }

  function readDigits(points, minimum, maximum) {
    if (points.length < 15) return null;
    const box = bounds(points);
    const columns = Array.from({ length: box.right - box.left + 1 }, () => []);
    for (const point of points) columns[point[0] - box.left].push(point);

    const groups = [];
    let group = [];
    for (const column of columns) {
      if (column.length) group.push(...column);
      else if (group.length) {
        groups.push(group);
        group = [];
      }
    }
    if (group.length) groups.push(group);
    if (groups.length === 3 && minimum === 4) {
      const widths = groups.map(group => {
        const extent = bounds(group);
        return extent.right - extent.left + 1;
      });
      const widest = widths.indexOf(Math.max(...widths));
      const extent = bounds(groups[widest]);
      const width = widths[widest];
      if (width >= 1.5 * Math.max(...widths.filter((_, i) => i !== widest))) {
        const center = (extent.left + extent.right + 1) / 2;
        const start = Math.ceil(extent.left + width * 0.4);
        const end = Math.floor(extent.left + width * 0.6);
        const cuts = Array.from({ length: end - start + 1 }, (_, i) => i + start);
        const cost = x => columns[x - box.left].length +
          columns[x - box.left - 1].length + Math.abs(x - center);
        const separator = cuts.reduce((best, x) => cost(x) < cost(best) ? x : best, cuts[0]);
        const merged = groups[widest];
        groups.splice(widest, 1, merged.filter(([x]) => x < separator), merged.filter(([x]) => x >= separator));
      }
    }
    if (groups.length < minimum || groups.length > maximum) return null;

    let result = "";
    for (const group of groups) {
      const glyphBox = bounds(group);
      const height = glyphBox.bottom - glyphBox.top + 1;
      if (height < 9 || height < 0.72 * (box.bottom - box.top + 1)) return null;
      const glyph = shape(group);
      const scores = templates.map((variants, digit) => ({
        digit,
        distance: Math.min(...variants.map(template =>
          glyph.grid.reduce((sum, ink, i) => sum + Math.abs(ink - template.grid[i]), 0) /
            glyph.grid.length + 0.25 * Math.abs(glyph.aspect - template.aspect)
        ))
      })).sort((a, b) => a.distance - b.distance);
      if (scores[0].distance > 0.21 || scores[1].distance - scores[0].distance < 0.023) return null;
      result += scores[0].digit;
    }
    return result;
  }

  function readBoard(image) {
    const currentInk = pointsMatching(image, {
      left: 0, top: 0, right: image.width - 1, bottom: image.height - 1
    }, (r, g, b) => r >= 155 && r - g > 80 && b - g > 45);
    const call = readDigits(currentInk, 4, 4);
    if (!call) return null;

    const box = bounds(currentInk);
    const height = box.bottom - box.top + 1;
    const waitingInk = pointsMatching(image, {
      left: Math.max(box.right + Math.ceil(height / 2), Math.floor(image.width * 0.68)),
      top: Math.max(0, box.top - Math.floor(height * 0.12)),
      right: image.width - 1,
      bottom: Math.min(image.height - 1, box.bottom + Math.floor(height * 0.12))
    }, (r, g, b) => Math.max(r, g, b) < 110);
    const waiting = readDigits(waitingInk, 1, 3);
    return { call, waiting: waiting === null ? null : Number(waiting) };
  }

  function publish(reading) {
    window.dispatchEvent(new CustomEvent("clinic-queue-ocr", { detail: reading }));
  }

  function clearReading() {
    if (lastConfirmed !== null) publish(null);
    lastConfirmed = null;
  }

  function setStatus(message) {
    if (status.textContent !== message) status.textContent = message;
  }

  function showBoardNote(message) {
    setStatus(message);
    boardNote.textContent = message;
    boardNote.hidden = false;
  }

  function waitForReading(message, boardMissing = false) {
    previous = null;
    const now = Date.now();
    missingSince = boardMissing ? missingSince ?? now : null;
    if (lastConfirmed !== null && now - lastConfirmed < readingTimeout) return;
    clearReading();

    if (boardMissing) {
      if (now - missingSince < retryDelay) {
        showBoardNote("正在等待原站候診看板資料。");
        return;
      }
      const open = typeof getSchedule !== "function" || !getSchedule().closed;
      if (open && !retried && now - lastReload >= minimumReloadGap) {
        retried = true;
        lastReload = now;
        reloadQueueBoard();
      }
      if (retried && now - lastReload < readingTimeout) {
        showBoardNote("正在重新載入原站看板…");
        return;
      }
    }
    showBoardNote(message);
  }

  function stop(message) {
    clearInterval(timer);
    track?.stop();
    track = null;
    video.srcObject = null;
    if (canvas.width !== 0) canvas.width = canvas.height = 0;
    zoom.classList.remove("ocr-docked");
    dockNote.hidden = true;
    boardNote.hidden = true;
    previous = null;
    missingSince = null;
    retried = false;
    clearReading();
    button.textContent = "啟用 OCR";
    button.disabled = false;
    setStatus(message);
  }

  function scan() {
    try {
      if (track.muted || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
        waitForReading("等待分頁畫面，請回到本頁查看候診看板。");
        return;
      }
      const scale = Math.min(1, 640 / video.videoWidth);
      const width = Math.round(video.videoWidth * scale);
      const height = Math.round(video.videoHeight * scale);
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.drawImage(video, 0, 0, width, height);
      const reading = readBoard(context.getImageData(0, 0, width, height));
      if (!reading) {
        waitForReading("原站看板尚未提供可辨識的門診序。可點「重新載入原站」。", true);
        return;
      }
      const prior = previous;
      previous = reading;
      if (prior?.call !== reading.call) return;
      missingSince = null;
      retried = false;
      if (Number(reading.call) === 0) {
        window.dispatchEvent(new Event("clinic-queue-reset"));
        clearReading();
        showBoardNote("目前尚未叫號。");
        return;
      }
      boardNote.hidden = true;
      const waiting = prior.waiting === reading.waiting ? reading.waiting : null;
      lastConfirmed = Date.now();
      setStatus("OCR 已辨識門診序 " + reading.call + (waiting === null ? "" : "・等待 " + waiting + " 人"));
      publish({ current: Number(reading.call), waiting, at: lastConfirmed });
    } catch {
      stop("畫面辨識已停止。請重新啟用 OCR。");
    }
  }

  button.addEventListener("click", async () => {
    if (track) {
      stop("OCR 已停止。");
      return;
    }
    button.disabled = true;
    setStatus("請在分享視窗選擇目前的博群診所分頁。");
    try {
      const stream = await devices.getDisplayMedia({
        video: { displaySurface: "browser" }, audio: false, preferCurrentTab: true,
        selfBrowserSurface: "include", surfaceSwitching: "exclude"
      });
      track = stream.getVideoTracks()[0];
      if (!track?.cropTo || track.getSettings().displaySurface !== "browser" ||
          track.getCaptureHandle?.()?.handle !== handle) {
        stop("請重新啟用 OCR，並選擇目前的博群診所分頁。");
        return;
      }

      const captureTrack = track;
      track.addEventListener("ended", () => stop("分頁分享已結束。"), { once: true });
      if (!templates) templates = digitTemplates();
      // Keep the same captured element in the viewport throughout the OCR session.
      zoom.classList.add("ocr-docked");
      dockNote.hidden = false;
      showBoardNote("正在讀取候診看板…");
      // Attach the stream only after the browser has cropped it to the board.
      await captureTrack.cropTo(await CropTarget.fromElement(target));
      if (track !== captureTrack || captureTrack.readyState !== "live") return;
      video.srcObject = stream;
      video.play().catch(() => {
        if (track === captureTrack) stop("候診看板畫面無法讀取。請重新啟用 OCR。");
      });
      button.textContent = "停止 OCR";
      button.disabled = false;
      setStatus("正在辨識候診看板…");
      timer = setInterval(scan, scanInterval);
    } catch (error) {
      const denied = error.name === "NotAllowedError";
      stop(denied ? "請允許分享目前分頁，即可開始辨識。" : "無法擷取候診看板。請用桌面版 Chrome 或 Edge 重試。");
    }
  });

  window.addEventListener("pagehide", () => stop("OCR 已停止。"));
})();
