/* ===== 계좌 손실 차단 표시 — 계산 =====
   화면(index.html, <script src="loss-guard.js">)과 단위 테스트(tests/loss-guard.test.js)가 같이 쓴다.
   - 손실 기준은 실현손익(확정된 매매 손익)만. 평가손익은 넣지 않는다
   - 기간 손실 = 그 기간 순손익 합이 음수일 때의 크기(이익 난 날과 상쇄)
   - 연속 손실 = 순손익이 음수인 매도일이 최근부터 몇 번 이어졌나(매도 없는 날은 건너뜀 — 매수 수수료만 있는 날 포함, 0원·이익인 매도일에서 끊김)
   - 기간 손실(월 합)에는 매수 수수료만 있는 날도 넣는다
   - 장기 보유로 체크한 종목은 모든 계산에서 뺀다
   - 실현손익에 비용이 들어 있지 않다고 설정하면(costIncl=false) 수수료·세금을 빼서 쓴다
   - 표시만 한다. 주문은 막지 않는다
   브라우저에서는 최상위 선언이 그대로 전역이 되므로 이름을 바꾸면 index.html도 함께 고칠 것 */
const LG_NEAR=0.7; // 한도의 70% 이상이면 근접(주황)
// 기본 한도: 이번 달 실현손실 1,000,000원, 연속 손실 3번 (2026-12-05 주인 결정). 설정 칸에서 바꾸거나 비워 끈다
// month·streak가 null이면 "기본값을 따름"(lgEffective), ""이면 주인이 비워 끈 것. 금액 기본값은 단위가 원일 때만 쓴다
// v: 설정 형식 버전. v가 없는 저장값은 이 기능 이전 것이라 lgLoad가 한 번만 옮긴다
const LG_VER=2, LG_MONTH_WON="1000000", LG_STREAK="3";
const LG_DEFAULT={day:"",week:"",month:null,unit:"won",streak:null,costIncl:true,long:{},v:LG_VER};
const LG_CODE_GAP_MS=10*60*1000; // 연속 손실용 3달치 종목별 손익은 최소 이 간격으로만 다시 받는다
const LG_STREAK_MONTHS=3; // 연속 손실을 세려고 이만큼 앞부터 받는다(달을 넘겨 이어지는 손절)
// 계산에 쓰는 설정: 기본값을 따르는 칸(null·없음)을 채운다. % 단위면 금액 기본값을 쓰지 않아 이번 달 칸은 꺼짐
function lgEffective(cfg){
  const c={...LG_DEFAULT,...cfg};
  if(c.month==null)c.month=c.unit==="pct"?"":LG_MONTH_WON;
  if(c.streak==null)c.streak=LG_STREAK;
  return c;
}
// localStorage 원문 → 설정. 버전 표시 없는 옛 값의 빈 칸(이번 달은 원 단위일 때만)은 한 번만 기본값을 따르게 옮긴다
// 돌려줌 {cfg, migrated} — migrated면 부르는 쪽이 저장해 다음부터 다시 옮기지 않게 한다
function lgLoad(raw){
  let o=null;
  try{o=raw?JSON.parse(raw):null;}catch(e){o=null;}
  if(!o||typeof o!=="object")return {cfg:{...LG_DEFAULT,long:{}},migrated:false};
  const cfg={...LG_DEFAULT,...o,long:{...(o.long||{})}};
  if(o.v)return {cfg,migrated:false};
  if(!(parseFloat(o.month)>0)&&o.unit!=="pct")cfg.month=null;
  if(!(parseFloat(o.streak)>0))cfg.streak=null;
  cfg.v=LG_VER;
  return {cfg,migrated:true};
}
// 종목별 손익을 지금 다시 받을지. 한 번도 안 받았으면(화면을 연 뒤 처음) 받는다
const lgNeedCodes=(lastAt,now)=>!lastAt||now-lastAt>=LG_CODE_GAP_MS;
// Date → "YYYYMMDD"(기기 시각 기준)
function lgYmd(d){return d.getFullYear()+String(d.getMonth()+1).padStart(2,"0")+String(d.getDate()).padStart(2,"0");}
function lgDate(ymd){return new Date(+ymd.slice(0,4),+ymd.slice(4,6)-1,+ymd.slice(6,8));}
// 그 주 월요일
function lgMonday(ymd){const d=lgDate(ymd);d.setDate(d.getDate()-((d.getDay()+6)%7));return lgYmd(d);}
// 종목별 매매 내역을 받기 시작할 날 = 그 달 1일·그 주 월요일·연속 손실용 LG_STREAK_MONTHS달 전 다음 날 중 가장 이른 날
function lgFetchFrom(ymd){
  const d=lgDate(ymd), day=d.getDate();
  d.setDate(1);d.setMonth(d.getMonth()-LG_STREAK_MONTHS);
  d.setDate(Math.min(day,new Date(d.getFullYear(),d.getMonth()+1,0).getDate()));
  d.setDate(d.getDate()+1); // 서버가 3달 단위로 나눠 부르므로 한 번에 끝나게 하루 뒤부터
  const back=lgYmd(d), m=ymd.slice(0,6)+"01", w=lgMonday(ymd);
  return [back,m,w].sort()[0];
}
const lgLimit=v=>{const n=parseFloat(v);return n>0?n:0;};
// 날짜별 매도금액 합(장기 제외). 0이면 매수만 한 날
function lgDaySell(rows,cfg){
  const long=cfg.long||{}, out={};
  (rows||[]).forEach(r=>{if(!long[r.code])out[r.date]=(out[r.date]||0)+(r.sell||0);});
  return out;
}
// 날짜별 순손익(장기 제외·비용 설정 반영). 장기 종목만 매매한 날은 결과에 없다
function lgDayNet(rows,cfg){
  const long=cfg.long||{}, out={};
  (rows||[]).forEach(r=>{
    if(long[r.code])return;
    const v=(r.realized||0)-(cfg.costIncl===false?(r.fee||0)+(r.tax||0):0);
    out[r.date]=(out[r.date]||0)+v;
  });
  return out;
}
// base = % 한도의 분모(순투입). 없으면 % 한도는 계산하지 못해 끔으로 본다
function lgCalc(rows,cfg,today,base){
  cfg=lgEffective(cfg);
  const net=lgDayNet(rows,cfg), dates=Object.keys(net).filter(d=>d<=today).sort();
  const sumFrom=from=>dates.filter(d=>d>=from).reduce((s,d)=>s+net[d],0);
  const pct=cfg.unit==="pct";
  const items=[];
  const add=(key,label,loss,raw,unit)=>{
    const lim=lgLimit(raw);
    const it={key,label,loss,limit:0,ratio:0,state:"off",unit};
    if(lim){
      if(unit==="pct"&&!(base>0))it.state="nobase";
      else{
        it.limit=unit==="pct"?base*lim/100:lim;
        it.ratio=loss/it.limit;
        it.state=it.ratio>=1?"hit":it.ratio>=LG_NEAR?"near":"ok";
      }
      it.raw=lim;
    }
    items.push(it);
  };
  const lossOf=v=>v<0?-v:0;
  add("day","오늘",lossOf(net[today]||0),cfg.day,pct?"pct":"won");
  add("week","이번 주",lossOf(sumFrom(lgMonday(today))),cfg.week,pct?"pct":"won");
  add("month","이번 달",lossOf(sumFrom(today.slice(0,6)+"01")),cfg.month,pct?"pct":"won");
  const sell=lgDaySell(rows,cfg), sellDates=dates.filter(d=>sell[d]>0);
  let n=0;
  for(let i=sellDates.length-1;i>=0&&net[sellDates[i]]<0;i--)n++;
  add("streak","연속 손실",n,cfg.streak,"times");
  const st=items.find(i=>i.key==="streak");
  st.open=n>0&&n===sellDates.length; // 받은 기간 처음부터 전부 손실이면 그 앞도 손실일 수 있다
  const rank={off:0,nobase:0,ok:1,near:2,hit:3};
  const top=items.reduce((a,i)=>rank[i.state]>rank[a]?i.state:a,"off");
  // 켠 한도가 전부 분모 없는 %뿐이면 여유라고 보이지 않게 따로 둔다
  const nobase=top==="off"&&items.some(i=>i.state==="nobase");
  return {state:nobase?"nobase":top,items,net};
}
// 맨 위 띠 문구. 한도에 닿은 항목만, 없으면 "". 표시만 하고 권유 문구는 넣지 않는다
function lgTopText(res){
  const won=n=>String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g,",");
  const parts=res.items.filter(i=>i.state==="hit").map(i=>{
    if(i.key==="streak")return `손실 ${i.loss}번${i.open?" 이상":""} 연속 (한도 ${i.raw}번)`;
    return `${i.label} 실현손실 −${won(i.loss)}원 (한도 −${won(i.limit)}원${i.unit==="pct"?", "+i.raw+"%":""})`;
  });
  return parts.length?"⏸ 새 매매 보류 표시: "+parts.join(" · "):"";
}
if(typeof module!=="undefined"&&module.exports)module.exports={LG_NEAR,LG_DEFAULT,LG_VER,LG_CODE_GAP_MS,LG_STREAK_MONTHS,lgEffective,lgLoad,lgNeedCodes,lgYmd,lgMonday,lgFetchFrom,lgDaySell,lgDayNet,lgCalc,lgTopText};
