(() => {
  "use strict";

  const storagePrefix = "bo-qun-queue-session-v1:";
  const minute = 60000;
  const dayFormat = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit"
  });
  const timeFormat = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });
  const get = id => document.getElementById(id);
  const panel = get("queue-session-chart");
  const picker = get("queue-session-picker");
  const results = get("queue-session-results");
  const empty = get("queue-session-empty");
  const note = get("queue-session-note");
  const summary = get("queue-session-chart-summary");
  const callChart = get("queue-session-calls");
  const waitChart = get("queue-session-waiting");
  const sessions = new Map();

  function readSession(key) {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (saved && Array.isArray(saved.points) && saved.points.length &&
          typeof saved.label === "string" && Number.isFinite(saved.start) &&
          Number.isFinite(saved.end) && saved.end > saved.start) {
        return saved;
      }
    } catch {
      // The current page can still show observations when local storage is unavailable.
    }
    return null;
  }

  function loadSessions() {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key?.startsWith(storagePrefix)) continue;
        const session = readSession(key);
        if (session) sessions.set(key, session);
      }
    } catch {
      note.textContent = "瀏覽器目前無法保存紀錄，曲線只能在本頁開啟期間查看。";
    }
  }

  function sessionFor(at) {
    const date = new Date(at);
    const schedule = getSchedule(date);
    if (schedule.closed) return null;
    const times = schedule.session.match(/(\d{2}:\d{2})[–~](\d{2}:\d{2})/);
    if (!times) return null;
    const day = dayFormat.format(date);
    const start = Date.parse(day + "T" + times[1] + ":00+08:00");
    const end = Date.parse(day + "T" + times[2] + ":00+08:00");
    if (!(start <= at && at < end)) return null;
    return {
      key: storagePrefix + day + ":" + times[1] + ":" + schedule.doctor,
      label: day + " · " + schedule.session + " · " + schedule.doctor,
      start, end, points: []
    };
  }

  function record(event) {
    const reading = event.detail;
    if (!reading || !Number.isFinite(reading.at) || !Number.isInteger(reading.current) ||
        reading.current <= 0) return;
    const sessionInfo = sessionFor(reading.at);
    if (!sessionInfo) return;
    const session = sessions.get(sessionInfo.key) || readSession(sessionInfo.key) || sessionInfo;
    const waiting = Number.isInteger(reading.waiting) && reading.waiting >= 0
      ? reading.waiting : null;
    const previous = session.points.at(-1);
    if (previous && (reading.at <= previous[0] ||
        (reading.at - previous[0] < minute &&
          reading.current === previous[1] && (waiting === null || waiting === previous[2])))) return;

    session.points.push([reading.at, reading.current, waiting]);
    sessions.set(sessionInfo.key, session);
    try {
      localStorage.setItem(sessionInfo.key, JSON.stringify(session));
    } catch {
      note.textContent = "瀏覽器目前無法保存新紀錄，請在關閉本頁前查看曲線。";
    }
    render();
  }

  function chooseSessions() {
    const keys = [...sessions.keys()].sort((a, b) => sessions.get(b).start - sessions.get(a).start);
    const options = [...picker.options];
    if (keys.length !== options.length || keys.some((key, index) => key !== options[index].value)) {
      const selected = picker.value;
      picker.replaceChildren(...keys.map(key => new Option(sessions.get(key).label, key)));
      if (keys.includes(selected)) picker.value = selected;
    }
    get("queue-session-controls").hidden = !keys.length;
    empty.hidden = Boolean(keys.length);
  }

  function drawChart(canvas, session, field, color) {
    const width = Math.round(canvas.getBoundingClientRect().width);
    if (width < 120) return;
    const height = 180;
    const ratio = Math.min(devicePixelRatio || 1, 3);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.font = "12px system-ui";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#6a738d";

    const max = session.points.reduce((largest, point) => Math.max(largest, point[field] ?? 0), 0);
    const step = Math.max(1, Math.ceil(max / 4));
    const left = Math.max(32, ctx.measureText(String(step * 4)).width + 10);
    const right = width - 20;
    const top = 12;
    const bottom = height - 28;
    const x = at => left + (at - session.start) / (session.end - session.start) * (right - left);
    const y = count => bottom - count / (step * 4) * (bottom - top);

    ctx.strokeStyle = "#dfe4f1";
    ctx.textAlign = "right";
    for (let tick = 0; tick <= 4; tick++) {
      const value = tick * step;
      const lineY = y(value);
      ctx.fillText(String(value), left - 7, lineY);
      ctx.beginPath();
      ctx.moveTo(left, lineY);
      ctx.lineTo(right, lineY);
      ctx.stroke();
    }
    const divisions = width < 300 ? 2 : 4;
    ctx.textAlign = "center";
    for (let tick = 0; tick <= divisions; tick++) {
      const at = session.start + (session.end - session.start) * tick / divisions;
      ctx.fillText(timeFormat.format(at), x(at), bottom + 16);
    }

    let prior = null;
    ctx.strokeStyle = ctx.fillStyle = color;
    ctx.lineWidth = 2;
    for (const point of session.points) {
      if (point[field] === null) {
        prior = null;
        continue;
      }
      const px = x(point[0]);
      const py = y(point[field]);
      if (prior && point[0] - prior[0] <= 2 * minute) {
        const prevY = y(prior[field]);
        ctx.beginPath();
        ctx.moveTo(x(prior[0]), prevY);
        ctx.lineTo(px, prevY);
        ctx.lineTo(px, py);
        ctx.stroke();
      }
      if (!prior || point[field] !== prior[field] || point[0] - prior[0] > 2 * minute) {
        ctx.beginPath();
        ctx.arc(px, py, 2.5, 0, 2 * Math.PI);
        ctx.fill();
      }
      prior = point;
    }
  }

  function render() {
    chooseSessions();
    const session = sessions.get(picker.value);
    results.hidden = !session;
    if (!session || !panel.open) return;

    const first = session.points[0];
    const last = session.points.at(-1);
    const peak = session.points.reduce((value, point) =>
      point[2] === null ? value : Math.max(value ?? 0, point[2]), null);
    const range = first[0] === last[0] ? timeFormat.format(first[0])
      : timeFormat.format(first[0]) + "–" + timeFormat.format(last[0]);
    const calls = "門診序 " + first[1] + " → " + last[1] + " 號";
    const waiting = peak === null ? "候診人數無紀錄" : "紀錄中最多 " + peak + " 人候診";
    summary.textContent = "紀錄 " + range + " · " + calls + " · " + waiting;
    callChart.setAttribute("aria-label", range + "，" + calls);
    waitChart.setAttribute("aria-label", range + "，" + waiting);
    drawChart(callChart, session, 1, "#243aaf");
    drawChart(waitChart, session, 2, "#94651c");
  }

  loadSessions();
  panel.addEventListener("toggle", render);
  picker.addEventListener("change", render);
  window.addEventListener("clinic-queue-ocr", record);
  window.addEventListener("storage", event => {
    if (event.key === null) {
      sessions.clear();
      loadSessions();
    } else {
      if (!event.key.startsWith(storagePrefix)) return;
      const session = readSession(event.key);
      if (session) sessions.set(event.key, session);
      else sessions.delete(event.key);
    }
    render();
  });
  new ResizeObserver(() => { if (panel.open) render(); }).observe(panel);
  render();
})();
