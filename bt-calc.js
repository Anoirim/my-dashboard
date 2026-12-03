/* ===== 시초가 판정 과거 검증(백테스트) — 공용 계산 =====
   화면(index.html, <script src="bt-calc.js">)과 서버(lib/bt-run.js → api/kis.js action=backtest)가 같은 계산을 쓴다.
   판정은 op-judge.js(opJudge·longDownTrend). 화면 표시(결론 문장·표)와 실행 순서·진행 표시는 index.html에 남는다.
   - 하루 계산(btDay): 09:30 가격에 사서 그날 종가(ret)·다음 거래일 종가(retN)에 판 수익률(비용 차감)
   - 시초가 손절(btStopScan → retS), 손절·목표 먼저 닿은 쪽(btRace·btRaceDay), 집계(btStats·btRaceStats·btSummarize)
   - 분봉·캐시·쉬는 시간은 dp(아래)로 받는다. 화면은 kisFetch·IndexedDB, 서버는 getMinutes·Upstash KV를 넘긴다
     dp: { minute(code,date,hour,count)→{error}|{candles}, openMinutes(code,date)→같은 모양,
           get(key)→저장값|null, set(key,val), sleep(ms), keepEmpty(빈 분봉도 저장한 것으로 볼지, 서버만 true) }
   - 캐시 키 이름(bt_·bts1_·btm_)은 화면 IndexedDB에 이미 쌓여 있어 바꾸면 다시 받는다. 손절 기준을 바꾸면 bts1_ 접두사를 바꿀 것
   브라우저에서는 최상위 선언이 그대로 전역이 되므로 이름을 바꾸면 index.html도 함께 고칠 것 */
const btOp=typeof module!=="undefined"&&module.exports?require("./op-judge.js"):{opJudge,longDownTrend};

const BT_MIN_N=30;  // 이보다 적은 칸은 "표본 적음"
const BT_ADJ=0.3;   // 09:30 가격과 일봉 종가가 이보다 크게 다르면 수정주가 어긋남으로 보고 뺀다
const BT_GAP=200;   // KIS 초당 호출 제한 — 분봉 한 번 부르기 전에 쉬는 시간(ms)
// 비용: 수수료는 매수·매도 각각, 거래세는 매도에만(ETF 면제). 화면 tradeCost(계좌 없음)와 같은 값이어야 한다(tests/bt-calc.test.js가 비교)
const BT_FEE=0.015/100, BT_TAX=0.002;
const ETF_KW=["KODEX","TIGER","RISE","ACE","SOL","PLUS","KBSTAR","ARIRANG","HANARO","KOSEF","TIMEFOLIO","ETF","ETN"];
function isEtfName(n){return n&&ETF_KW.some(k=>n.toUpperCase().includes(k));}
const btCost=(amt,sell,etf)=>amt*BT_FEE+(sell&&!etf?amt*BT_TAX:0);

// 하루치: 분봉 + 그날 종가 + 그 전날까지 종가 → 판정·수익률. 판정 불가면 null
function btDay(cs,close,nextClose,prevCloses,flatPct,etf){
  const r=btOp.opJudge(cs,flatPct);
  if(!r||!r.ready||!(r.last>0)||!(close>0))return null;
  if(Math.abs(close/r.last-1)>BT_ADJ)return null; // 수정주가 어긋남(액면분할 등)
  const buy=r.last+btCost(r.last,false,etf);
  const ret=c=>c>0?(c-btCost(c,true,etf)-buy)/buy*100:null;
  const t=btOp.longDownTrend(prevCloses,r.last);
  return {rule:r.rule, ret:ret(close), retN:nextClose>0&&Math.abs(nextClose/close-1)<=BT_ADJ?ret(nextClose):null, retS:null, move:Math.abs(close-r.last)/r.last*100, down7:t?t.down:null,
    o:r.o, last:r.last, t1:r.t1, sellRet:ret}; // o·last·t1·sellRet은 손절 계산(btStopScan) 뒤 retS를 채울 때 쓴다
}
// 09:30 뒤 1분봉 종가가 처음 시초가(o) 아래로 간 봉의 종가. 없으면 0, 받지 못하면 null.
// 2시간씩(120봉) 받다가 걸리면 멈춘다. 늦게 연 날은 t1이 10:30이라 구간도 1시간 늦춘다
async function btStopScan(dp,code,date,o,t1){
  const key=`bts1_${code}_${date}`;
  try{const v=await dp.get(key); if(v&&typeof v.p==="number")return v.p;}catch(e){}
  const late=+t1.slice(0,2)-9;
  for(const hh of [11,13,15]){
    const end=String(hh+late).padStart(2,"0")+"3000";
    await dp.sleep(BT_GAP);
    const j=await dp.minute(code,date,end,120);
    if(j.error)return null;
    const hit=(j.candles||[]).find(c=>c.time>t1&&c.time<=end&&c.close<o);
    if(hit){try{await dp.set(key,{p:hit.close});}catch(e){} return hit.close;}
  }
  try{await dp.set(key,{p:0});}catch(e){}
  return 0;
}

/* ===== 손절·목표 중 먼저 닿은 쪽 =====
   (2026-12-03 개발팀 지시·주인 승인, 근거: 옵시디안 "클로드 단타 스킬 — 한국 증시 적용 검토" 3절 1번)
   - 09:30 가격에 사서 손절가(−stop%)·목표가(+stop%×rr)를 정해 두고, 09:30 뒤 1분봉을 순서대로 보며 먼저 닿은 쪽을 센다. 그날 안에서만 본다
   - 한 봉의 시가가 이미 손절가 아래(위)면 그 봉에서 손절(목표)이 먼저다. 시가가 둘 사이인데 한 봉 안에서 둘 다 닿으면 순서를 알 수 없어 "both"로 따로 센다
   - 손절가를 건너뛴 경우(봉 시가 < 손절가)는 그 시가에 팔린 것으로 보고, 원인을 추정한다(btSkipCause). VI·상하한가 여부는 분봉에 없어 모두 추정이다
   - 09:00 동시호가 시가 갭은 09:30에 사서 그날 안에서만 보므로 해당되지 않는다
   - 분봉은 2시간(120봉) 묶음으로 btm_<코드>_<날짜>_<끝시각>에 저장해 손절·목표 값을 바꿔도 다시 받지 않는다. 일봉 고가·저가가 둘 다 안 닿으면 받지 않는다
   - 결과에는 매도 가격 비율만 저장해 비용을 바꾸면 다시 받지 않고 다시 계산한다 */
const BR_DEFAULT={on:false,stop:2,rr:1,fee:0.015,tax:0.2};
const BR_VI_GAP_MIN=2;    // 직전 체결과 이 분 이상 빈 뒤 손절가를 건너뛰면 VI(단일가 2분) 추정
const BR_LIMIT_NEAR=0.005; // 전날 종가 × 0.7(하한가)에서 이 비율 안이면 하한가 추정(호가 단위 반올림 차이)
const BR_SKIP={limit:"하한가 추정",vi:"VI 추정",close:"장 마감 동시호가",gap:"그 밖의 갭"};
const brMin=t=>+t.slice(0,2)*60+ +t.slice(2,4);
// 손절가를 건너뛴 봉의 원인 추정. prevTime: 직전 봉 시각, lowLimit: 하한가(전날 종가 × 0.7, 없으면 0)
function btSkipCause(b,prevTime,lowLimit){
  if(lowLimit>0&&b.open<=lowLimit*(1+BR_LIMIT_NEAR))return "limit";
  if(b.time>="152000")return "close";
  if(prevTime&&brMin(b.time)-brMin(prevTime)>=BR_VI_GAP_MIN)return "vi";
  return "gap";
}
// 1분봉(과거→최신, 진입 봉 뒤부터)에서 먼저 닿은 쪽. x = 매도 가격 ÷ 진입가(none이면 null — 그날 종가로 판다)
// prevTime: 진입 봉 시각(첫 봉의 빈 시간 계산용)
function btRace(bars,entry,stop,target,prevTime,lowLimit){
  for(const b of bars){
    if(b.open<=stop)return {hit:"stop",time:b.time,x:b.open/entry,skip:b.open<stop?btSkipCause(b,prevTime,lowLimit):null};
    if(b.open>=target)return {hit:"target",time:b.time,x:target/entry}; // 위로 건너뛰면 더 받지만 목표가로 보수적으로 센다
    const hs=b.low<=stop, ht=b.high>=target;
    if(hs&&ht)return {hit:"both",time:b.time,x:null};
    if(hs)return {hit:"stop",time:b.time,x:stop/entry,skip:null};
    if(ht)return {hit:"target",time:b.time,x:target/entry};
    prevTime=b.time;
  }
  return {hit:"none",x:null};
}
// 진입가 대비 매도 가격 비율(x)의 수익률(%). 수수료는 매수·매도 각각, 거래세는 매도에만(ETF 면제). fee·tax는 % 값
function btRaceRet(x,fee,tax,etf){
  const f=fee/100, t=etf?0:tax/100;
  return (x*(1-f-t)-(1+f))/(1+f)*100;
}
// 손익분기 승률(%) = 손절 손실 ÷ (목표 이익 + 손절 손실). 목표에 닿아도 비용을 못 넘으면 null(어떤 승률로도 본전 불가)
function btBreakeven(win,loss){
  if(!(win>0))return null;
  const l=Math.max(0,-loss);
  return l/(win+l)*100;
}
// 2시간 묶음 분봉(캐시 우선). 받지 못하면 null. 빈 묶음은 저장하지 않는다(일시 오류를 빈 날로 굳히지 않게)
async function btMinChunk(dp,code,date,from,end){
  const key=`btm_${code}_${date}_${end}`;
  try{const v=await dp.get(key); if(v&&v.length)return v;}catch(e){}
  await dp.sleep(BT_GAP);
  const j=await dp.minute(code,date,end,120);
  if(j.error)return null;
  const cs=(j.candles||[]).filter(c=>c.time>from&&c.time<=end).map(c=>({time:c.time,open:c.open,high:c.high,low:c.low,close:c.close}));
  if(cs.length){try{await dp.set(key,cs);}catch(e){}}
  return cs;
}
// 하루치 경주. d: btDay 결과, hi·lo: 그날 일봉 고가·저가, prevClose: 전날 종가. 분봉을 받지 못하면 null
async function btRaceDay(dp,code,date,d,hi,lo,prevClose,p){
  const stop=d.last*(1-p.stop/100), target=d.last*(1+p.stop*p.rr/100);
  if(lo>stop&&hi<target)return {hit:"none",x:null};
  const late=+d.t1.slice(0,2)-9, lowLimit=prevClose>0?prevClose*0.7:0;
  let from=d.t1, prevTime=d.t1;
  for(const hh of [11,13,15]){
    const end=String(hh+late).padStart(2,"0")+"3000";
    const cs=await btMinChunk(dp,code,date,from,end);
    if(cs===null)return null;
    const r=btRace(cs,d.last,stop,target,prevTime,lowLimit);
    if(r.hit!=="none")return r;
    if(cs.length)prevTime=cs[cs.length-1].time;
    from=end;
  }
  return {hit:"none",x:null};
}
// 경주 결과 집계. 승률 = 목표 먼저 ÷ (목표 먼저 + 손절 먼저). 손익분기는 손절·목표 가격에 정확히 팔렸을 때 기준
function btRaceStats(src,p){
  const list=src.filter(d=>d.race);
  if(!list.length)return null;
  const s={n:list.length,target:0,stop:0,none:0,both:0,skip:{limit:0,vi:0,close:0,gap:0},sum:0,cnt:0,be:0,beN:0};
  const tx=1+p.stop*p.rr/100, sx=1-p.stop/100;
  for(const d of list){
    const r=d.race;
    s[r.hit]++;
    if(r.skip)s.skip[r.skip]++;
    const w=btRaceRet(tx,p.fee,p.tax,d.etf), l=btRaceRet(sx,p.fee,p.tax,d.etf), b=btBreakeven(w,l);
    if(b!=null){s.be+=b;s.beN++;}
    // 한 번 평균: 닿은 쪽 가격(건너뛰면 그 봉 시가), 둘 다 안 닿으면 그날 종가. 같은 분봉 둘 다는 알 수 없어 뺀다
    const x=r.hit==="none"?d.closeX:r.x;
    if(x!=null){s.sum+=btRaceRet(x,p.fee,p.tax,d.etf);s.cnt++;}
  }
  const dec=s.target+s.stop;
  s.dec=dec; s.win=dec?s.target/dec*100:null; s.be=s.beN?s.be/s.beN:null; s.mean=s.cnt?s.sum/s.cnt:null;
  s.skipN=Object.values(s.skip).reduce((a,v)=>a+v,0);
  return s;
}
// 매도 시점 key(ret 그날 종가·retN 다음 날 종가·retS 시초가 손절)의 수익률로 집계. 그 값이 없는 날은 빠진다
function btStats(src,key){
  const list=src.filter(d=>d[key]!=null).map(d=>({...d,ret:d[key]}));
  if(!list.length)return null;
  const rs=list.map(d=>d.ret).sort((a,b)=>a-b), n=rs.length;
  const mid=n%2?rs[(n-1)/2]:(rs[n/2-1]+rs[n/2])/2;
  return {n, mean:rs.reduce((s,v)=>s+v,0)/n, median:mid, win:list.filter(d=>d.ret>0).length/n*100,
    move:list.reduce((s,d)=>s+d.move,0)/n};
}
// 판정 카드 "오늘 판단"이 읽는 요약(localStorage btSummary). at: 실행한 날 "YYYY-MM-DD". 손절 보기는 효과가 없어 넣지 않는다
function btSummarize(days,months,stocks,at){
  const out={at,months,stocks,n:days.length,k:{}};
  for(const k of ["ret","retN"]){
    const m=f=>{const s=btStats(days.filter(f),k);return s?{m:s.mean,n:s.n}:null;};
    const all=btStats(days,k);
    out.k[k]={all:all?all.mean:null, g:m(d=>d.rule===3||d.rule===5), r:m(d=>d.rule===2||d.rule===4),
      dn:m(d=>d.down7===true), up:m(d=>d.down7===false)};
  }
  const all=btStats(days,"ret"), c=btStats(days.filter(d=>d.rule===1),"ret");
  out.flat=c&&all?{move:c.move,all:all.move,n:c.n}:null;
  return out;
}
// 한 종목 하루(cs[i]) 평가: 첫 30분 분봉(캐시 우선) → btDay → 시초가 손절 → (켰으면) 먼저 닿은 쪽.
// closes = cs의 종가 배열, today(YYYYMMDD)는 종가 확정 전이라 다음 날 종가로 쓰지 않는다.
// opt: {flatPct, etf, raceP(null이면 경주 안 함)}. stage(이름, 이번에 분봉을 새로 받았나): 화면 진행 표시용(없어도 됨)
// 돌려줌 {d(판정 불가면 null), fetched, failed(첫 30분 분봉을 받지 못함), stopHit, stopFail, raceFail}
async function btEvalDay(dp,s,cs,closes,i,today,opt,stage){
  const date=cs[i].date, key=`bt_${s.code}_${date}`;
  const out={d:null,fetched:false,failed:false,stopHit:false,stopFail:false,raceFail:false};
  let mins=null;
  try{mins=await dp.get(key);}catch(e){}
  // 화면은 빈 기록을 믿지 않고 다시 받는다. 2026-11-19 전에는 KIS 일시 오류를 빈 분봉으로 저장해 그날이 영영 빠졌다.
  // 서버(keepEmpty)는 오류를 error로만 받으므로 빈 분봉(휴장·1년 넘은 날)도 짧게 저장해 이어 받기가 같은 날을 계속 부르지 않게 한다
  if(!Array.isArray(mins)||!(mins.length||dp.keepEmpty)){
    await dp.sleep(BT_GAP);
    try{
      const j=await dp.openMinutes(s.code,date);
      if(j.error){out.failed=true;return out;}
      mins=j.candles||[];
      out.fetched=true;
      if(mins.length||dp.keepEmpty){try{await dp.set(key,mins);}catch(e){}} // 저장 실패해도 계산은 계속
    }catch(e){out.failed=true;return out;}
  }
  const nx=cs[i+1]&&cs[i+1].date<today?cs[i+1].close:null; // 다음 거래일이 오늘이면 종가 확정 전
  const d=btDay(mins,cs[i].close,nx,closes.slice(0,i),opt.flatPct,opt.etf);
  if(!d)return out;
  // 시초가 손절: 09:30가 시초가 이상인 날만. 일봉 저가가 시초가 이상이면 종가도 시초가 아래로 갈 수 없어 분봉을 받지 않는다
  if(d.last>=d.o){
    if(cs[i].low>=d.o)d.retS=d.ret;
    else{
      if(stage)stage("stop",out.fetched);
      const p=await btStopScan(dp,s.code,date,d.o,d.t1);
      if(p===null)out.stopFail=true;
      else{ if(p>0)out.stopHit=true; d.retS=p>0?d.sellRet(p):d.ret; }
    }
  }
  delete d.sellRet;
  if(opt.raceP){
    if(stage)stage("race",out.fetched);
    d.etf=opt.etf; d.closeX=cs[i].close/d.last;
    d.race=await btRaceDay(dp,s.code,date,d,cs[i].high,cs[i].low,i>0?cs[i-1].close:0,opt.raceP);
    if(!d.race)out.raceFail=true;
  }
  out.d=d;
  return out;
}
/* ===== 7번(60일선 장기 하락) 장기 과거 검증 — 일봉만 =====
   (2026-12-03 개발팀 지시·주인 결정) 분봉은 약 1년만 있어 2~3년을 보려면 일봉만 쓴다. 서버 action=backtest7(lib/bt-ma60.js)
   - 판정: 그날 종가까지의 종가로 longDownTrend(op-judge.js — 화면 7번과 같은 함수·같은 기준). 가격은 그날 종가
     (화면 판정이 지난 날을 볼 때도 그날까지 일봉의 마지막 종가를 쓴다)
   - 거래: 그날 종가에 사서 다음 거래일 종가에 판다. chg = 등락(%, 비용 전), ret = 비용 차감 수익률(btCost)
     이긴 날 = ret > 0 = 손익분기(왕복 비용)를 넘은 날
   - 다음 거래일이 오늘이면 종가 확정 전이라 뺀다. 수정주가 어긋남(BT_ADJ 넘게 다름)·80거래일 미만(null)도 뺀다 */
const BT7_GROUPS={all:()=>true, down7:d=>d.down7===true, notDown7:d=>d.down7===false};
// cs: 일봉(과거→최신, start보다 80거래일 이상 앞부터). 돌려줌 [{date, down7, chg, ret, move}]
function btMa60Days(cs,start,today,etf){
  const closes=cs.map(c=>c.close), out=[];
  for(let i=0;i+1<cs.length;i++){
    const c=cs[i], n=cs[i+1];
    if(c.date<start||n.date>=today)continue;
    if(!(c.close>0)||!(n.close>0)||Math.abs(n.close/c.close-1)>BT_ADJ)continue;
    const t=btOp.longDownTrend(closes.slice(Math.max(0,i-79),i+1)); // longDownTrend는 마지막 80개만 본다
    if(!t)continue;
    const buy=c.close+btCost(c.close,false,etf), chg=(n.close/c.close-1)*100;
    out.push({date:c.date, down7:t.down, chg, ret:(n.close-btCost(n.close,true,etf)-buy)/buy*100, move:Math.abs(chg)});
  }
  return out;
}
// 손익분기 등락(%) — 그날 종가에 사서 다음 날 종가에 팔 때 비용을 메우려면 오르는 폭
function btMa60Breakeven(etf){return ((1+BT_FEE)/(1-BT_FEE-(etf?0:BT_TAX))-1)*100;}
// 묶음별 건수·승률(비용 차감 > 0)·등락 평균·중앙값·비용 차감 평균. diff = 7번 걸린 날 − 안 걸린 날
function btMa60Stats(days){
  const out={breakeven:btMa60Breakeven(false)};
  for(const g of Object.keys(BT7_GROUPS)){
    const l=days.filter(BT7_GROUPS[g]), r=btStats(l,"ret"), c=btStats(l,"chg");
    out[g]=r&&{n:r.n, win:r.win, chgMean:c.mean, chgMedian:c.median, retMean:r.mean, retMedian:r.median, few:r.n<BT_MIN_N};
  }
  const a=out.down7, b=out.notDown7;
  out.diff=a&&b?{win:a.win-b.win, chgMean:a.chgMean-b.chgMean, chgMedian:a.chgMedian-b.chgMedian, retMean:a.retMean-b.retMean}:null;
  return out;
}
if(typeof module!=="undefined"&&module.exports)module.exports={BT7_GROUPS,btMa60Days,btMa60Breakeven,btMa60Stats,BT_MIN_N,BT_ADJ,BT_GAP,BT_FEE,BT_TAX,ETF_KW,isEtfName,btCost,btDay,btStopScan,
  BR_DEFAULT,BR_VI_GAP_MIN,BR_LIMIT_NEAR,BR_SKIP,brMin,btSkipCause,btRace,btRaceRet,btBreakeven,btMinChunk,btRaceDay,btRaceStats,
  btStats,btSummarize,btEvalDay};
