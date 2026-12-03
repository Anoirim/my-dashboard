/* ===== 매매 기록·복기 — 계산 =====
   화면(index.html, <script src="journal-calc.js">), 단위 테스트(tests/journal-calc.test.js),
   투자팀 파일 옮기기(lib/journal-migrate.js)가 같이 쓴다. 저장·네트워크는 여기 없다.
   - 자동 체결 줄(서버 dash_jr_fills, 같은 날·계좌·종목·매수/매도 = 1줄)을 계좌+종목마다 날짜 순으로 더하고 빼서
     0에서 시작해 0으로 돌아오면 한 건(closed), 남아 있으면 open
   - 일부만 판 매도는 그 건 안의 "부분 청산" 줄(평균가 기준 손익)이고 건은 open 그대로
   - 조회 범위 앞부터 들고 있던 몫(시작 수량 모름)은 잔고 수량에 맞춰 "시작 기록 없음"으로 두고 손익은 계산하지 않는다
   - 손익은 실현손익 공식 그대로 (매도가×(1−수수료−세금) − 평균가×(1+수수료))×수량 (CLAUDE.md 중복 주의 지점)
   브라우저에서는 최상위 선언이 그대로 전역이 되므로 이름을 바꾸면 index.html도 함께 고칠 것 */

// 실수 종류 고정 목록(투자팀 파일 그대로). 화면에서 그 밖의 말을 더 적을 수 있다
const JR_MISTAKES=["늦은 손절","손절가 없이 진입","VI·급등 추격","동시호가 시가 추격","목표 전 조기 청산","계획 없는 물타기","한도 초과"];
// 매매 건 id = 계좌|종목코드|첫 매수일(YYYYMMDD). 시작 기록이 없으면 날짜 앞에 "~"(그날 또는 그 전에 시작)
const jrPosId=(acct,code,date)=>acct+"|"+code+"|"+date;
function jrIdParts(id){
  const s=String(id||""), i=s.lastIndexOf("|"), d=s.slice(i+1);
  return {key:s.slice(0,i),tilde:d[0]==="~",date:d.replace("~","")};
}
// "YYYYMMDD" 두 날 사이 날 수
function jrDays(a,b){
  const t=s=>Date.UTC(+s.slice(0,4),+s.slice(4,6)-1,+s.slice(6,8));
  return Math.round((t(b)-t(a))/864e5);
}
const jrSellPnl=(price,avg,qty,fee,tax)=>(price*(1-fee-tax)-avg*(1+fee))*qty;

// fills: [{acct,date,code,name,side,qty,amt}]
// opts.bal: 잔고 {"계좌|코드":{qty,name}} — null이면 잔고를 아직 안 받은 것(수량 맞춤·검사 안 함)
// opts.cost(acct,name) → {fee,tax}, opts.today: "YYYYMMDD"(보유 일수 계산용)
function jrGroup(fills,opts){
  opts=opts||{};
  const bal=opts.bal||null, cost=opts.cost||(()=>({fee:0,tax:0})), today=opts.today||null;
  const by=new Map();
  (fills||[]).forEach(f=>{
    if(!f||!(f.qty>0)||!(f.amt>0)||(f.side!=="buy"&&f.side!=="sell"))return;
    const k=f.acct+"|"+f.code;
    if(!by.has(k))by.set(k,[]);
    by.get(k).push(f);
  });
  if(bal)Object.keys(bal).forEach(k=>{if(!by.has(k))by.set(k,[]);});
  const out=[];
  for(const [k,list] of by){
    const cut=k.lastIndexOf("|"), acct=k.slice(0,cut), code=k.slice(cut+1);
    // 같은 날 사고판 날은 산 뒤 판 것으로 본다(당일 매매)
    list.sort((a,b)=>a.date.localeCompare(b.date)||(a.side===b.side?0:a.side==="buy"?-1:1));
    let run=0,min=0;
    list.forEach(f=>{run+=f.side==="buy"?f.qty:-f.qty;if(run<min)min=run;});
    const b=bal&&bal[k];
    let start=-min, mismatch=false;
    if(b){const need=b.qty-run;if(need>=start)start=need;else mismatch=true;}
    else if(bal&&run+start>0)mismatch=true; // 잔고에 없는데 체결로는 남아 있음
    const name=(list.find(f=>f.name)||{}).name||(b&&b.name)||"";
    const {fee,tax}=cost(acct,name);
    let cur=null, qty=start, avg=null;
    const open=(date,unknown)=>{
      cur={acct,code,name,startUnknown:unknown,startQty:unknown?qty:0,firstDate:date,
        buys:[],sells:[],buyQty:0,buyAmt:0,status:"open",exitDate:null};
      if(!unknown)avg=0;
    };
    const finish=()=>{
      const c=cur; cur=null;
      c.id=jrPosId(acct,code,c.startUnknown?"~"+(c.firstDate||""):c.firstDate);
      c.openQty=c.status==="open"?qty:0;
      c.avgBuy=c.buyQty?c.buyAmt/c.buyQty:null;
      c.avgCost=avg;
      const unk=c.sells.some(s=>s.pnl==null);
      c.realized=unk?null:c.sells.reduce((t,s)=>t+s.pnl,0);
      const basis=c.sells.reduce((t,s)=>t+(s.basis||0),0);
      c.realizedPct=c.realized!=null&&basis>0?c.realized/(basis*(1+fee))*100:null;
      c.partial=c.status==="open"&&c.sells.length>0;
      const end=c.exitDate||today||(c.sells.length?c.sells[c.sells.length-1].date:null);
      c.holdDays=c.firstDate&&end?jrDays(c.firstDate,end):null;
      c.fee=fee; c.tax=tax;
      out.push(c);
    };
    if(start>0)open(list.length?list[0].date:null,true);
    list.forEach(f=>{
      if(f.side==="buy"){
        if(!cur)open(f.date,false);
        cur.buys.push(f); cur.buyQty+=f.qty; cur.buyAmt+=f.amt;
        avg=avg==null?null:(avg*qty+f.amt)/(qty+f.qty);
        qty+=f.qty;
      }else{
        const price=f.amt/f.qty;
        cur.sells.push({date:f.date,qty:f.qty,price,amt:f.amt,
          pnl:avg==null?null:jrSellPnl(price,avg,f.qty,fee,tax),basis:avg==null?null:avg*f.qty});
        qty-=f.qty;
        if(qty<=0){cur.status="closed";cur.exitDate=f.date;qty=0;finish();avg=null;}
      }
    });
    if(cur){
      const last=cur;
      finish();
      last.balQty=b?b.qty:null;
      last.qtyMismatch=mismatch;
    }
  }
  return out.sort((a,b)=>(a.firstDate||"").localeCompare(b.firstDate||"")||a.id.localeCompare(b.id));
}

// 손으로 적은 기록(서버 dash_jr_pos)을 매매 건에 붙인다. { map:{건 id: 기록}, orphans:[붙을 곳 없는 기록] }
// 1) id가 같으면 그대로
// 2) 시작 기록이 없는 건 ← 같은 계좌·종목에서 그 건 첫 체결일 이하 날짜의 기록(가장 늦은 것)
// 3) "~날짜" 기록 ← 같은 계좌·종목에서 그 날짜를 보유 기간에 품은 건 (조회 범위를 넓혀 시작일이 밝혀진 경우)
function jrMatch(positions,notes){
  const live=(notes||[]).filter(n=>n&&n.id&&!n.deletedAt);
  const byId=new Map(live.map(n=>[n.id,n])), used=new Set(), map={};
  positions.forEach(p=>{const n=byId.get(p.id);if(n){map[p.id]=n;used.add(n.id);}});
  positions.forEach(p=>{
    if(map[p.id])return;
    const key=p.acct+"|"+p.code, end=p.exitDate||"99999999";
    let best=null, bd="";
    live.forEach(n=>{
      if(used.has(n.id))return;
      const q=jrIdParts(n.id);
      if(q.key!==key)return;
      const ok=(p.startUnknown&&(!p.firstDate||q.date<=p.firstDate))
        ||(q.tilde&&q.date&&p.firstDate&&p.firstDate<=q.date&&q.date<=end);
      if(ok&&(!best||q.date>=bd)){best=n;bd=q.date;}
    });
    if(best){map[p.id]=best;used.add(best.id);}
  });
  return {map,orphans:live.filter(n=>!used.has(n.id))};
}

// 월별 복기 자동 집계 — 그 달에 판(부분 청산 포함) 건마다 1건. 승패는 그 달 매도 손익 합의 부호.
// 시작 기록이 없어 손익을 모르는 건은 unknown으로만 센다
function jrMonthly(positions,noteMap){
  const m={};
  positions.forEach(p=>{
    const per={};
    p.sells.forEach(s=>{
      const ym=s.date.slice(0,4)+"-"+s.date.slice(4,6);
      const x=per[ym]||(per[ym]={pnl:0,unk:false});
      if(s.pnl==null)x.unk=true;else x.pnl+=s.pnl;
    });
    Object.keys(per).forEach(ym=>{
      const r=m[ym]||(m[ym]={ym,n:0,win:0,lose:0,unknown:0,pnl:0,mistakes:{}});
      const x=per[ym];
      r.n++;
      if(x.unk)r.unknown++;
      else{r.pnl+=x.pnl;if(x.pnl>0)r.win++;else if(x.pnl<0)r.lose++;}
      const note=noteMap&&noteMap[p.id];
      ((note&&note.mistakes)||[]).forEach(w=>{r.mistakes[w]=(r.mistakes[w]||0)+1;});
    });
  });
  return Object.values(m).map(r=>{
    const top=Math.max(0,...Object.values(r.mistakes));
    return {...r,top:top?Object.keys(r.mistakes).filter(w=>r.mistakes[w]===top):[]};
  }).sort((a,b)=>b.ym.localeCompare(a.ym));
}

// 보유 중 최대 손실/이익 — 보유 기간 일봉의 가장 낮은 저가·가장 높은 고가를 기준가(평균 매수가)와 비교.
// 첫 매수일의 저가는 산 시각 전일 수 있어 근사치다
function jrExcursion(candles,from,to,basis){
  const cs=(candles||[]).filter(c=>c&&c.date>=from&&c.date<=to&&c.high>0&&c.low>0);
  if(!cs.length||!(basis>0))return null;
  let low=Infinity,high=0,lowAt="",highAt="";
  cs.forEach(c=>{if(c.low<low){low=c.low;lowAt=c.date;}if(c.high>high){high=c.high;highAt=c.date;}});
  return {from,to,basis,low,high,lowAt,highAt};
}
const jrExcPct=e=>e&&e.basis>0?{loss:(e.low/e.basis-1)*100,gain:(e.high/e.basis-1)*100}:null;

if(typeof module!=="undefined"&&module.exports)module.exports={JR_MISTAKES,jrPosId,jrIdParts,jrDays,jrSellPnl,jrGroup,jrMatch,jrMonthly,jrExcursion,jrExcPct};
