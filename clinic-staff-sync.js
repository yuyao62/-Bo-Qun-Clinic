(() => {
  const key = 'clinicStaffTokenV1', liveKey = 'clinicStaffOCRLastV2', lockName = 'bo-qun-staff-ocr-v2';
  const url = 'https://script.google.com/macros/s/AKfycbzk_22El4D_ffkzHbyrqEE2cY72rLVkqZJglo1P1c0d4MZObTdANQCswmRNQGpumzM0Aw/exec';
  const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k,v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k,v); } catch {} };
  const date = (d = new Date()) => new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);
  const last = () => { try { return JSON.parse(get(liveKey)); } catch { return null; } };
  const api = async (action, extra={}, token=get(key)||'') => {
    const r = await fetch(url,{method:'POST',headers:{'Content-Type':'text/plain;charset=UTF-8'},body:JSON.stringify({action,token,...extra})});
    if(!r.ok) throw new Error('雲端連線失敗 ('+r.status+')');
    const j=await r.json(); if(!j.ok) throw new Error(j.error||'雲端連線失敗'); return j;
  };
  window.clinicStaff = {key,liveKey,get,set,date,last,api};
  const status = document.getElementById('staff-auto-status');
  if (!status) return;
  let reading=null,busy=false,failedAt=0,uncertain=null,previous=null,blockedShift=null;
  const signature = s => [s.date,s.session,s.doctor,s.number,s.waiting].join('|');
  function show(msg) {
    status.hidden=!get(key);
    if(status.textContent!==msg) status.textContent=msg;
  }
  function refresh() {
    if(!get(key)){show('');return;}
    if(!reading){show('員工雲端同步：等待首頁 OCR 辨識');return;}
    if(typeof getSchedule!=='function')return;
    const d=new Date(reading.at), roster=getSchedule(d);
    const session=['早診','午診','晚診'].find(s=>roster.session.includes(s));
    if(roster.closed||!session){show('員工雲端同步：等待有效門診叫號');return;}
    const s={date:date(d),session,doctor:roster.doctor,number:reading.current,waiting:reading.waiting,at:reading.at};
    if(!Number.isInteger(s.waiting)||s.waiting<0){show('員工雲端同步：等待候診人數確認');return;}
    if(!Number.isInteger(s.number)||s.number<=0||Date.now()-s.at>30000)return;
    const shift=[s.date,s.session].join('|');
    const prior=previous||last();
    if(prior && [prior.date,prior.session].join('|')!==shift && prior.number===s.number && prior.waiting===s.waiting) blockedShift=shift;
    if(blockedShift===shift && prior && prior.number===s.number && prior.waiting===s.waiting){show('員工雲端同步：等待本診新叫號以免跨診誤記');return;}
    blockedShift=null;
    if(busy||Date.now()-failedAt<30000)return;
    const sig=signature(s);
    const saved=last();
    if(saved&&signature(saved)===sig){show('員工雲端同步：'+(roster.overtime?'延長看診・':'')+'已記錄 '+s.number+' 號／等待 '+s.waiting+' 人');return;}
    busy=true;
    previous=s;
    const token=get(key);
    const save=async()=>{
      if(token!==get(key)||!reading||Date.now()-s.at>30000)return;
      const saved=last(); if(saved&&signature(saved)===sig)return;
      // A lost response may still have written a row. Check before retry, never blindly duplicate.
      if(uncertain&&signature(uncertain)===sig){
        const h=await api('history',{},token);
        const r=Array.isArray(h.records)?h.records[h.records.length-1]:null;
        if(r&&r[1]===s.date&&r[2]===s.session&&r[3]===s.doctor&&Number(r[4])===s.number&&Number(r[5])===s.waiting&&r[6]==='看診中'){
          set(liveKey,JSON.stringify({...s,savedAt:Date.now()}));uncertain=null;return;
        }
      }
      show('員工雲端同步：記錄中…');
      uncertain=s;
      await api('save',{session:s.session,doctor:s.doctor,number:s.number,waiting:s.waiting,status:'看診中'},token);
      uncertain=null;
      if(token===get(key))set(liveKey,JSON.stringify({...s,savedAt:Date.now()}));
    };
    (navigator.locks ? navigator.locks.request(lockName,save) : save()).then(()=>{
      failedAt=0;
      if(get(key)&&reading&&last()&&signature(last())===sig)show('員工雲端同步：'+(roster.overtime?'延長看診・':'')+'已記錄 '+s.number+' 號／等待 '+s.waiting+' 人');
    }).catch(e=>{
      failedAt=Date.now();
      show('員工雲端同步未成功：'+e.message+'，請確認員工登入及網路');
    }).finally(()=>{busy=false;});
  }
  window.addEventListener('clinic-queue-ocr', e=>{reading=e.detail;refresh();});
  window.addEventListener('storage',e=>{if(e.key===key||e.key===liveKey)refresh();});
  window.addEventListener('clinic-schedule-updated',refresh);
  refresh();
})();