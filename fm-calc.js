/* ===== 투자 의견(펀드매니저) — 계산 =====
   화면(index.html, <script src="fm-calc.js">), 아침 요약(lib/op-brief.js), 단위 테스트(tests/fm-calc.test.js)가 같이 쓴다.
   저장·네트워크는 여기 없다. 의견 검사(지시 문장·출처 없는 근거)는 lib/journal-core.js 한 곳.
   - 상태: 저장된 "유효"·"무효"에 더해, 다시 볼 날이 지난 유효 의견은 "기간 지남"(저장하지 않고 여기서 계산)
   - 판정 대기: 사후 판정이 없고 무효가 아닌 의견 중 오늘이 다시 볼 날이거나 지난 것
   - 의견은 표시만 한다. "사라·팔라"·종목 추천 문구를 만들지 않고, 주문과는 아무 연결이 없다
   브라우저에서는 최상위 선언이 그대로 전역이 되므로 이름을 바꾸면 index.html도 함께 고칠 것 */

const FM_MIN_N=30;          // 성적표: 판정 30건 미만은 흐리게(과거 검증 BT_MIN_N과 같은 기준)
const FM_LOAD_MONTHS=12;    // 화면이 받아 오는 달 수(이번 달 포함). 성적표·후보에 쓴다
const FM_BRIEF_MONTHS=6;    // 아침 요약이 읽는 달 수. 기본 다시 볼 날(장기 90일)을 넉넉히 덮는다
const FM_CONF=["높음","보통","낮음"];

// ISO 시각 → KST 날짜 "YYYY-MM-DD"
const fmKstDate=iso=>{const t=Date.parse(iso);return isNaN(t)?"":new Date(t+9*3600e3).toISOString().slice(0,10);};
// 오늘(KST) "YYYY-MM-DD"
const fmToday=now=>new Date((now?now.getTime():Date.now())+9*3600e3).toISOString().slice(0,10);
// 이번 달부터 거꾸로 n달 "YYYYMM"
function fmMonths(todayDash,n){
  const out=[];let y=+todayDash.slice(0,4),m=+todayDash.slice(5,7);
  for(let i=0;i<n;i++){out.push(y+String(m).padStart(2,"0"));if(--m<1){m=12;y--;}}
  return out;
}
// "유효" | "기간 지남" | "무효"
function fmState(o,todayDash){
  if(o.status==="무효")return "무효";
  return o.revisitDate&&todayDash>o.revisitDate?"기간 지남":"유효";
}
const fmWaiting=(o,todayDash)=>!o.judge&&o.status!=="무효"&&!!o.revisitDate&&todayDash>=o.revisitDate;
// 최근 작성 순
const fmSort=ops=>ops.slice().sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt))||String(b.id).localeCompare(String(a.id)));
// 그 종목의 지금 유효한 의견 중 가장 최근 것(없으면 null)
function fmCurrent(ops,code,todayDash){
  return fmSort(ops.filter(o=>o.stock&&o.stock.code===code&&fmState(o,todayDash)==="유효"))[0]||null;
}
// 한 줄: 방향 · 확신 · 요지. 요지는 서버 검사(지시 문장 거부)를 거친 글 그대로
const fmLine=o=>`${o.direction} · 확신 ${o.confidence} · ${o.summary}`;
// 보유종목 표의 작은 표시 글자: 확신 첫 글자(높·보·낮). 방향은 색 점으로 따로 보인다
const fmMarkText=o=>String(o.confidence||"").slice(0,1);

// 확신 정도별 성적표. 맞음÷(맞음+틀림), 판단 불가는 따로 센다. 판정 없는 의견은 넣지 않는다
function fmScore(ops){
  const rows=FM_CONF.map(conf=>{
    const js=ops.filter(o=>o.confidence===conf&&o.judge);
    const hit=js.filter(o=>o.judge.result==="맞음").length, miss=js.filter(o=>o.judge.result==="틀림").length;
    const unknown=js.length-hit-miss, n=hit+miss;
    return {conf,hit,miss,unknown,n,rate:n?hit/n*100:null,dim:n<FM_MIN_N};
  });
  return rows;
}

// 매매 건과 이어 볼 만한 의견 후보: 같은 종목이고 보유 기간[첫 매수일, 청산일(보유 중이면 오늘)]과 의견의 유효 기간[작성일, 다시 볼 날]이 겹침.
// 자동 연결은 하지 않는다(의견을 보고 산 건지는 사람만 안다). p.firstDate·exitDate는 YYYYMMDD
function fmCandidates(ops,p,todayDash){
  const d8=s=>String(s||"").replace(/-/g,"");
  const start=p.firstDate||"00000000", end=p.exitDate||d8(todayDash);
  return fmSort(ops.filter(o=>o.stock&&o.stock.code===p.code&&d8(fmKstDate(o.createdAt))<=end&&(!o.revisitDate||d8(o.revisitDate)>=start)));
}

// 의견을 연결한 매매 vs 연결 없는 매매의 비용 뺀 손익(판 몫이 있고 손익을 아는 건만). map = 건 id → 손으로 적은 기록
function fmLinkStats(ps,map){
  const z=()=>({n:0,win:0,pnl:0});
  const out={linked:z(),unlinked:z()};
  ps.forEach(p=>{
    if(typeof p.realized!=="number"||!(p.status==="closed"||p.partial))return;
    const note=map&&map[p.id], g=note&&(note.opinionIds||[]).length?out.linked:out.unlinked;
    g.n++; g.pnl+=p.realized; if(p.realized>0)g.win++;
  });
  return out;
}

// 아침 요약(opBrief)용: 종목마다 지금 유효한 가장 최근 의견 한 줄 + 판정 대기 수
function fmBrief(ops,todayDash){
  const codes=[...new Set(ops.filter(o=>o.stock&&fmState(o,todayDash)==="유효").map(o=>o.stock.code))];
  const items=codes.map(c=>fmCurrent(ops,c,todayDash)).filter(Boolean).map(o=>({
    id:o.id,code:o.stock.code,name:o.stock.name,direction:o.direction,confidence:o.confidence,summary:o.summary,revisitDate:o.revisitDate,
    line:`${o.stock.name} 투자 의견: ${fmLine(o)} (다시 볼 날 ${String(o.revisitDate||"").slice(5).replace("-","/")})`,
  }));
  return {items,waiting:ops.filter(o=>fmWaiting(o,todayDash)).length};
}

if(typeof module!=="undefined"&&module.exports)module.exports={FM_MIN_N,FM_LOAD_MONTHS,FM_BRIEF_MONTHS,FM_CONF,fmKstDate,fmToday,fmMonths,fmState,fmWaiting,fmSort,fmCurrent,fmLine,fmMarkText,fmScore,fmCandidates,fmLinkStats,fmBrief};
