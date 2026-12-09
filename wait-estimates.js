(() => {
  "use strict";

  const standardMinutes = 4;
  const minute = 60000;
  const staleAfter = 12 * minute;
  const get = id => document.getElementById(id);
  const showNumber = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 1 });
  const showTime = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });
  const roomSelect = get("estimate-room");
  const form = get("estimate-form");
  const historyUrl = form.dataset.historyUrl;
  let history = [];
  let fetching = false;
  let published = false;

  function parseSamples(data) {
    if (!Array.isArray(data?.samples)) return [];
    return data.samples.flatMap(item => {
      const at = Date.parse(item?.at);
      if (!item || !Number.isFinite(at) || typeof item.room !== "string" ||
          !item.room || typeof item.period !== "string" || !item.period ||
          !Number.isInteger(item.current) || item.current < 1 || item.current > 999999) return [];
      const waiting = Number.isInteger(item.waiting) && item.waiting >= 0 ? item.waiting : null;
      const session = typeof item.session === "string" && /^[a-f0-9]{24}$/.test(item.session)
        ? item.session : null;
      return [{ room: item.room, period: item.period, session, at, current: item.current, waiting }];
    }).sort((a,b) => a.at-b.at);
  }

  function recentSpeed(samples, latest) {
    if (!latest?.session || !(latest.waiting > 0)) return null;
    let next = latest;
    let earliest = latest;
    for (let i=samples.length-2; i>=0; i--) {
      const sample = samples[i];
      if (sample.period !== latest.period || sample.session !== latest.session || !(sample.waiting > 0) ||
          latest.at-sample.at > 30*minute || next.at-sample.at > 12*minute ||
          next.at <= sample.at || next.current < sample.current) break;
      earliest = next = sample;
    }
    const advances = latest.current-earliest.current;
    const elapsed = (latest.at-earliest.at)/minute;
    return advances >= 3 && elapsed >= 8 ? { advances, elapsed, average: elapsed/advances } : null;
  }

  function remainingWait(own, current, waiting, average) {
    if (own <= current) return null;
    const consecutive = own-current-1;
    const ahead = waiting > 0 ? Math.min(consecutive,waiting-1) : consecutive;
    return { ahead, min: Math.floor(ahead*average), max: Math.max(1,Math.ceil((ahead+1)*average)) };
  }

  function currentRooms(now) {
    const rooms = new Map();
    for (const sample of history) {
      if (sample.at <= now+minute) rooms.set(sample.room,sample);
    }
    return new Map([...rooms].filter(([,sample]) => now-sample.at <= staleAfter));
  }

  function refreshRoomOptions(rooms) {
    const options = [...rooms.keys()];
    const currentOptions = [...roomSelect.options].map(option => option.value);
    if (options.length !== currentOptions.length || options.some((room,i) => room !== currentOptions[i])) {
      const preferred = roomSelect.value;
      roomSelect.replaceChildren(...options.map(room => new Option(room,room)));
      if (options.includes(preferred)) roomSelect.value=preferred;
    }
    get("estimate-room-label").hidden = options.length <= 1;
  }

  function numericInput(id) {
    const input = get(id);
    return input.value && input.validity.valid && Number.isFinite(input.valueAsNumber)
      ? input.valueAsNumber : null;
  }

  function displaySpeed(speed, hasQueue, closed=false) {
    const result = get("estimate-speed");
    const detail = get("estimate-speed-detail");
    if (!speed) {
      result.style.color = "";
      result.textContent = closed ? "本時段暫停估算"
        : hasQueue ? "累積叫號紀錄中" : "暫無即時叫號資料";
      detail.textContent = closed ? "" : hasQueue
        ? "同一診間、同一位醫師有足夠的近期叫號紀錄後，會自動顯示。"
        : "取得即時叫號紀錄後，會自動估算速度。";
      return;
    }
    const deviation = (speed.average / standardMinutes - 1) * 100;
    const magnitude = Math.abs(deviation);
    const direction = deviation < 0 ? "快" : "慢";
    const level = magnitude < 10 ? "正常" : magnitude < 20 ? "稍"+direction : magnitude < 30 ? "偏"+direction : "明顯偏"+direction;
    result.textContent = level + (magnitude < 10 ? "（接近基準）" : " · 較基準"+direction+" "+showNumber.format(magnitude)+"%");
    result.style.color = magnitude < 10 ? "#243aaf" : deviation < 0 ? "#18734b" : magnitude >= 30 ? "#b42318" : "#a05a10";
    detail.textContent = "依近期叫號紀錄估算 · 平均約 "+showNumber.format(speed.average)+
      " 分鐘／號（約 "+showNumber.format(60/speed.average)+" 號／小時）";
  }

  function render() {
    const closed = typeof getSchedule === "function" && getSchedule().specialClosed;
    const rooms = closed ? new Map() : currentRooms(Date.now());
    refreshRoomOptions(rooms);
    const latest = rooms.get(roomSelect.value);
    const manualCurrent = numericInput("estimate-manual-current");
    const current = manualCurrent ?? latest?.current ?? null;
    const waiting = manualCurrent === null ? latest?.waiting ?? null : numericInput("estimate-manual-waiting");
    const own = numericInput("estimate-own");
    const status = get("estimate-source");
    const answer = get("estimate-answer");
    const detail = get("estimate-answer-detail");

    if (closed) {
      status.textContent = "本時段公告休診。";
      displaySpeed(null,false,true);
      answer.textContent = "本時段暫停估算";
      detail.textContent = "";
      return;
    }

    const samples = latest ? history.filter(sample => sample.room === latest.room && sample.at <= latest.at) : [];
    const speed = recentSpeed(samples,latest);
    displaySpeed(speed,Boolean(latest));
    if (manualCurrent !== null) {
      status.textContent = "手動輸入 · 目前叫 "+manualCurrent+" 號"+
        (waiting === null ? "" : " · 等待 "+waiting+" 人");
    } else if (latest) {
      status.textContent = "原站 "+showTime.format(latest.at)+" 更新 · "+latest.room+" · 目前叫 "+current+" 號"+
        (waiting === null ? "" : " · 等待 "+waiting+" 人");
    } else {
      status.textContent = published ? "目前沒有近期叫號資料，可依看板手動輸入。"
        : "依上方候診看板輸入目前叫號和等待人數。";
    }

    if (own === null) {
      answer.textContent = "請輸入掛號號碼";
      detail.textContent = "";
    } else if (current === null) {
      answer.textContent = "請從上方候診看板填入目前叫號";
      detail.textContent = "";
    } else if (own === current) {
      answer.textContent = "目前叫到你的號碼";
      detail.textContent = "請留意現場叫號。";
    } else if (own < current) {
      answer.textContent = "看板號碼已超過你的號碼";
      detail.textContent = "請向櫃檯確認安排。";
    } else if (waiting === 0) {
      answer.textContent = "目前看板顯示無人候診";
      detail.textContent = "請向櫃檯確認報到與叫號。";
    } else {
      const wait = remainingWait(own,current,waiting,speed?.average ?? standardMinutes);
      answer.textContent = "約 "+wait.min+"～"+wait.max+" 分鐘";
      detail.textContent = "依順序叫號估算 · 前方約 "+wait.ahead+" 位"+
        (speed ? " · 採近期叫號速度" : " · 每位以 4 分鐘計");
    }
  }

  async function load() {
    if (!historyUrl || fetching) return;
    fetching = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(),8000);
    try {
      const response = await fetch(historyUrl+"?minute="+Math.floor(Date.now()/minute), {
        cache: "no-store", credentials: "omit", signal: controller.signal
      });
      if (!response.ok) throw Error("queue unavailable");
      history = parseSamples(await response.json());
      published = true;
    } catch {
      published = false;
    } finally {
      fetching = false;
      clearTimeout(timer);
      render();
    }
  }

  form.addEventListener("submit",event => { event.preventDefault(); render(); });
  form.addEventListener("input",render);
  roomSelect.addEventListener("change",render);
  get("refresh").addEventListener("click",load);
  window.addEventListener("clinic-schedule-updated",render);
  render();
  if (historyUrl) {
    document.addEventListener("visibilitychange",() => { if (!document.hidden) load(); });
    load();
    setInterval(() => { if (!document.hidden) load(); },minute);
  }
})();
