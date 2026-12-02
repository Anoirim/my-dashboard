/* ===== 계좌 손실 차단 표시 — 계산 =====
   화면(index.html, <script src="loss-guard.js">)과 단위 테스트(tests/loss-guard.test.js)가 같이 쓴다.
   - 손실 기준은 실현손익(확정된 매매 손익)만. 평가손익은 넣지 않는다
   - 기간 손실 = 그 기간 순손익 합이 음수일 때의 크기(이익 난 날과 상쇄)
   - 연속 손실 = 순손익이 음수인 매매일이 최근부터 연속 며칠인가(매매 없는 날은 건너뜀, 0원인 날은 끊김)
   - 장기 보유로 체크한 종목은 모든 계산에서 뺀다
   - 실현손익에 비용이 들어 있지 않다고 설정하면(costIncl=false) 수수료·세금을 빼서 쓴다
   - 표시만 한다. 주문은 막지 않는다
   브라우저에서는 최상위 선언이 그대로 전역이 되므로 이름을 바꾸면 index.html도 함께 고칠 것 */
const LG_NEAR=0.7; // 한도의 70% 이상이면 근접(주황)
const LG_DEFAULT={day:"",week:"",month:"",unit:"won",streak:"",costIncl:true,long:{}};
// Date → "YYYYMMDD"(기기 시각 기준)
function lgYmd(d){return d.getFullYear()+String(d.getMonth()+1).padStart(2,"0")+String(d.getDate()).padStart(2,"0");}
function lgDate(ymd){return new Date(+ymd.slice(0,4),+ymd.slice(4,6)-1,+ymd.slice(6,8));}
// 그 주 월요일
function lgMonday(ymd){const d=lgDate(ymd);d.setDate(d.getDate()-((d.getDay()+6)%7));return lgYmd(d);}
// 종목별 매매 내역을 받기 시작할 날 = 그 달 1일과 그 주 월요일 중 이른 날
function lgFetchFrom(ymd){const m=ymd.slice(0,6)+"01", w=lgMonday(ymd);return m<w?m:w;}
const lgLimit=v=>{const n=parseFloat(v);return n>0?n:0;};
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
  cfg={...LG_DEFAULT,...cfg};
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
  let n=0;
  for(let i=dates.length-1;i>=0&&net[dates[i]]<0;i--)n++;
  add("streak","연속 손실",n,cfg.streak,"days");
  const st=items.find(i=>i.key==="streak");
  st.open=n>0&&n===dates.length; // 받은 기간 처음부터 전부 손실이면 그 앞도 손실일 수 있다
  const rank={off:0,nobase:0,ok:1,near:2,hit:3};
  const top=items.reduce((a,i)=>rank[i.state]>rank[a]?i.state:a,"off");
  // 켠 한도가 전부 분모 없는 %뿐이면 여유라고 보이지 않게 따로 둔다
  const nobase=top==="off"&&items.some(i=>i.state==="nobase");
  return {state:nobase?"nobase":top,items,net};
}
if(typeof module!=="undefined"&&module.exports)module.exports={LG_NEAR,LG_DEFAULT,lgYmd,lgMonday,lgFetchFrom,lgDayNet,lgCalc};
