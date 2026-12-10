(() => {
  "use strict";

  const standardMinutes = 3.5;
  const minute = 60000;
  const staleAfter = 12 * minute;
  const get = id => document.getElementById(id);
  const showNumber = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 1 });
  const standardLabel = showNumber.format(standardMinutes) + " 分鐘";
  const showTime = new Intl.DateTimeFormat("zh-TW", {
    timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  });
  const roomSelect = get("estimate-room");
  const form = get("estimate-form");
  const historyUrl = form.dataset.historyUrl;
  let history = [];
  let fetching = false;
  let published = false;
  let ocr = null;
  let observations = [];
  const ocrFreshness = 15000;
  const showDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit"
  });
  const currentField = get("estimate-manual-current");
  const waitingField = get("estimate-manual-waiting");

  function sessionKey(at) {
    if (typeof getSchedule !== "function") return null;
    const schedule = getSchedule(new Date(at));
    return schedule.closed ? null : [showDate.format(at), schedule.doctor, schedule.session].join("|");
  }

  function acceptOCR(event) {
    const reading = event.detail;
    if (!reading) {
      ocr = null;
      observations = [];
      render();
      return;
    }
    const session = sessionKey(reading.at);
    if (!session) return;

    if (!ocr || ocr.session !== session || reading.current < ocr.current ||
        reading.at - ocr.at > ocrFreshness) observations = [];
    if (observations.at(-1)?.current !== reading.current) {
      observations.push({ at: reading.at, current: reading.current });
    }
    observations = observations.filter(sample => reading.at - sample.at <= 30 * minute);
    ocr = { ...reading, session, source: "ocr" };
    render();
  }

  function observedSpeed(latest) {
    if (!latest || latest.waiting === 0) return null;
    let elapsed = 0;
    let advances = 0;
    // Skip the first observed number and jumps where intervening calls were unseen.
    for (let i = 2; i < observations.length; i++) {
      const before = observations[i - 1];
      const after = observations[i];
      const minutes = (after.at - before.at) / minute;
      if (after.current - before.current === 1 && minutes >= 0.5 && minutes <= 12) {
        elapsed += minutes;
        advances++;
      }
    }
    return advances ? { average: elapsed / advances, intervals: advances } : null;
  }

  function fillFromOCR(input, value) {
    if (value !== null) {
      input.readOnly = true;
      input.value = value;
    } else if (input.readOnly) {
      input.readOnly = false;
      input.value = "";
    }
  }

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

  function sessionSpeed(current, at) {
    if (!(current > 0)) return null;
    const schedule = typeof getSchedule === "function" ? getSchedule(new Date(at)) : null;
    if (!schedule || schedule.closed) return null;
    const start = schedule.session.match(/(\d{2}):(\d{2})/);
    if (!start) return null;
    const parts = Object.fromEntries(showTime.formatToParts(at).map(p=>[p.type,p.value]));
    const elapsed = Number(parts.hour)*60+Number(parts.minute)-Number(start[1])*60-Number(start[2]);
    return elapsed > 0 ? {average:elapsed/current,elapsed,start:start[0],current} : null;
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
      if (sample.at <= now+minute && (typeof getSchedule !== "function" || getSchedule(new Date(sample.at)).session === getSchedule(new Date(now)).session)) rooms.set(sample.room,sample);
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

  const fasterMessages = [
    "叫號進度平穩",
    "叫號進度順暢",
    "叫號較快，請留意您的號碼",
    "叫號更新較快，請留意看板"
  ];
  const slowerMessages = [
    "叫號進度平穩",
    "請稍候，謝謝您的耐心",
    "候診時間稍長，謝謝您等候",
    "候診時間較長，感謝您的耐心"
  ];

  function paceComparison(average) {
    const deviation = Number(((average / standardMinutes - 1) * 100).toFixed(8));
    const magnitude = Math.abs(deviation);
    const grade = magnitude < 10 ? 0 : magnitude < 20 ? 1 : magnitude < 30 ? 2 : 3;
    const message = (deviation < 0 ? fasterMessages : slowerMessages)[grade];
    return { deviation, magnitude, grade, message };
  }

  function displaySessionOverview(speed, closed) {
    const summary = get("estimate-session-summary");
    const detail = get("estimate-session-detail");
    const text = speed ? paceComparison(speed.average).message +
      " · 初估每號約 " + showNumber.format(speed.average) + " 分鐘"
      : closed ? "本時段暫停估算" : "等待候診看板資料";

    if (summary.textContent !== text) summary.textContent = text;
    detail.hidden = !speed;
    detail.textContent = speed ? "依表定開診 " + speed.start +
      " 及目前門診序自 1 號起算，跳號或延後開診時可能有差異。" : "";
  }

  function displaySpeed(speed, closed=false, ocrReading=null) {
    const result = get("estimate-speed");
    const detail = get("estimate-speed-detail");
    const average = get("estimate-speed-average");
    average.hidden = !speed;
    const preliminary = speed?.intervals === 1;
    average.textContent = speed
      ? (preliminary ? "初估每號約 " : "平均每號約 ") + showNumber.format(speed.average) + " 分鐘"
      : "";
    if (!speed) {
      result.style.color = "";
      result.textContent = closed ? "本時段暫停估算" : "目前進度確認中";
      detail.textContent = closed ? "" : "啟用 OCR 後，網頁會依本診的叫號變化估算。";
      if (ocrReading) {
        if (ocrReading.waiting === 0) {
          result.textContent = "目前候診人數為 0";
          detail.textContent = "最後一號可能仍在看診，實際完診以現場為準。";
          return;
        }
        const changes = Math.max(0, observations.length - 1);
        result.textContent = "已辨識目前叫號 " + ocrReading.current + " 號";
        detail.textContent = changes === 0
          ? "請稍候。網頁會持續觀察叫號，取得完整間隔後會顯示初估。"
          : "已讀到 " + changes + " 次叫號更新，正在累積看診進度，謝謝您稍候。";
      }
      return;
    }
    const { deviation, magnitude, grade, message } = paceComparison(speed.average);
    result.textContent = message;
    result.style.color = grade === 0 ? "#243aaf" : deviation < 0 ? "#18734b" : "#94651c";
    const difference = Math.abs(speed.average - standardMinutes);
    const comparison = difference < 0.05 ? "接近每號 " + standardLabel + " 的基準"
      : "每號用時比基準" + (deviation < 0 ? "少 " : "多 ") + showNumber.format(difference) +
        " 分鐘（" + showNumber.format(magnitude) + "%）";
    detail.textContent = "依本診 " + speed.intervals + " 段叫號間隔估算，" + comparison + "。";
  }

  function render() {
    const now = Date.now();
    const roster = typeof getSchedule === "function" ? getSchedule() : null;
    const closed = Boolean(roster?.closed);
    const freshOCR = ocr && now - ocr.at <= ocrFreshness && ocr.session === sessionKey(now) ? ocr : null;
    const rooms = closed || freshOCR ? new Map() : currentRooms(now);
    refreshRoomOptions(rooms);
    const latest = freshOCR ?? rooms.get(roomSelect.value);
    fillFromOCR(currentField, freshOCR?.current ?? null);
    fillFromOCR(waitingField, freshOCR?.waiting ?? null);
    const manualCurrent = latest ? null : numericInput("estimate-manual-current");
    const current = manualCurrent ?? latest?.current ?? null;
    const waiting = manualCurrent === null ? latest?.waiting ?? null : numericInput("estimate-manual-waiting");
    const own = numericInput("estimate-own");
    const status = get("estimate-source");
    const answer = get("estimate-answer");
    const detail = get("estimate-answer-detail");

    const overall = sessionSpeed(latest?.current, latest?.at);
    displaySessionOverview(overall, closed);

    if (closed) {
      status.textContent = "目前非表定門診或休診。";
      displaySpeed(null, true);
      answer.textContent = "本時段暫停估算";
      detail.textContent = "";
      return;
    }

    const recent = observedSpeed(freshOCR);
    const speed = freshOCR ? recent : overall;
    displaySpeed(recent, false, freshOCR);
    if (manualCurrent !== null) {
      status.textContent = "手動輸入 · 目前叫 "+manualCurrent+" 號"+
        (waiting === null ? "" : " · 等待 "+waiting+" 人");
    } else if (freshOCR) {
      status.textContent = (roster?.overtime ? "延長看診中・" : "") + "依上方候診看板自動辨識，請輸入已報到的掛號號碼。";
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
      answer.textContent = "已叫到您的號碼";
      detail.textContent = "請依現場指引準備看診。";
    } else if (own < current) {
      answer.textContent = "看板已更新到後續號碼";
      detail.textContent = "請向櫃檯確認，現場人員可協助您了解看診順序。";
    } else if (waiting === 0) {
      answer.textContent = "目前看板顯示無人候診";
      detail.textContent = "請向櫃檯確認報到與叫號。";
    } else {
      const wait = remainingWait(own,current,waiting,speed?.average ?? standardMinutes);
      answer.textContent = "約 "+wait.min+"～"+wait.max+" 分鐘";
      detail.textContent = "依順序叫號估算 · 前方約 "+wait.ahead+" 位"+
        (speed?.intervals === 1 ? " · 採本診初估速度" : speed ? " · 採本診進度估算" : " · 每號以 " + standardLabel + "計");
    }
  }

  async function load() {
    if (!historyUrl || fetching) return;
    fetching = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(),8000);
    try {
      try {
        const live = await fetch("https://wroom.vision.com.tw/WServ/VWWL_Clinics.svc/GetWaitInfo", {
          method:"POST", headers:{"Content-Type":"application/x-www-form-urlencoded; charset=UTF-8"},
          body:JSON.stringify({PortalID:"JjYAqpRdgjE=",Vcode:"88173",ReqFmt:"LIST"}),
          credentials:"omit", signal:AbortSignal.timeout(5000)
        });
        if (!live.ok) throw Error("source unavailable");
        const data = await live.json();
        if (data.Code !== "0000" || !Array.isArray(data.Infos)) throw Error("invalid source");
        history = parseSamples({samples:data.Infos.flatMap(row=>{
          const current = String(row.RTime).trim();
          const stamp = String(row.MTime).match(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/);
          if (!/^\d{1,6}$/.test(current) || !stamp) return [];
          return [{room:String(row.RName),period:String(row.WSect),current:Number(current),
            waiting:/^\d+$/.test(String(row.WRecs)) ? Number(row.WRecs):null,
            at:stamp[0].replace(" ","T")+"+08:00"}];
        })});
        published = true;
        return;
      } catch { /* use scheduled public feed if cross-origin request is blocked */ }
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
  window.addEventListener("clinic-queue-ocr", acceptOCR);
  render();
  if (historyUrl) {
    document.addEventListener("visibilitychange",() => { if (!document.hidden) load(); });
    load();
    setInterval(() => { if (!document.hidden) load(); },minute);
  }
})();
