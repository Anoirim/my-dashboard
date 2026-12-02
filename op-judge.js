/* ===== 시초가 30분 판정 — 공용 계산 =====
   화면(index.html, <script src="op-judge.js">)과 서버(api/kis.js의 opBrief, require)가 같은 판정을 쓰도록 한 곳에 둔다.
   노션 "주식으로 돈 버는 사람들의 7대 핵심 기술" 1~5번을 09:00~09:30 1분봉에 적용한다.
   - 시초가 = 09:00 봉 시가. 이탈·돌파는 09:30 가격(마지막 봉 종가)으로 본다(2026-11-18 사용자 결정:
     한 틱만 스쳐도 판정이 뒤집히는 고가·저가 기준보다 덜 흔들린다)
   - 30분 중간에 고점을 찍고 내려왔으면 "상승 후 하락"(2·3번), 중간에 저점을 찍고 올라왔으면 "하락 후 반등"(4·5번)
   - 고가·저가 차이가 시초가의 flatPct% 미만이면 1번(변동 없음). 기본 1%
   브라우저에서는 최상위 선언이 그대로 전역이 되므로 이름을 바꾸면 index.html도 함께 고칠 것 */
const OP_RULES={
  1:{sig:"flat",label:"⚪ 큰 움직임 없음",txt:"장 시작 후 30분 동안 변동이 없으면, 당일 큰 움직임이 나올 가능성은 낮다."},
  2:{sig:"no",  label:"🔴 매수 금지",     txt:"30분 내 상승 후 하락하고, 시초가를 하향 이탈하면 매수 금지."},
  3:{sig:"up",  label:"🟢 상승 가능",     txt:"30분 내 상승 후 하락하되, 시초가를 이탈하지 않으면 이후 상승 가능성 높음."},
  4:{sig:"no",  label:"🔴 매수 금지",     txt:"30분 내 하락 후 반등했지만, 시초가를 넘지 못하면 매수 금지."},
  5:{sig:"up2", label:"🟢🟢 강한 상승 가능",txt:"30분 내 하락 후 반등하여 시초가를 돌파하면 이후 강한 상승 가능."},
};
// 1분봉(과거→최신)을 받아 판정 결과를 돌려준다. 09:30 봉이 아직 없으면 rule 없이 ready:false
// 장 시작 시각은 첫 봉에서 알아낸다(수능일 등 늦게 연 날은 10:00 봉부터 온다 — fetchOpenMinutes)
function opJudge(cs,flatPct){
  const h=cs.length?cs[0].time.slice(0,2):"09", t0=h+"0000", t1=h+"3000";
  const win=cs.filter(c=>c.time>=t0&&c.time<=t1);
  if(!win.length)return null;
  const o=win[0].open, end=win.length-1, last=win[end];
  let hiI=0, loI=0;
  win.forEach((c,i)=>{if(c.high>win[hiI].high)hiI=i; if(c.low<win[loI].low)loI=i;});
  const hi=win[hiI], lo=win[loI];
  const r={o,hi:hi.high,hiT:hi.time,lo:lo.low,loT:lo.time,last:last.close,lastT:last.time,
    range:(hi.high-lo.low)/o*100, ready:last.time>=t1, late:h!=="09", t1};
  if(!r.ready)return r;
  if(r.range<flatPct){r.rule=1;return r;}
  // 방향은 30분 "중간에 꺾인 곳"으로 정한다. 고가·저가가 첫 봉(시초가)이나 마지막 봉(09:30)에 있으면 꺾인 곳이 아니다.
  // "먼저 나온 극값"으로 정하면 시초가 자체가 저가인 날(올랐다 시초가 위에서 멈춤)을 하락 후 반등으로 거꾸로 본다
  const inner=i=>i>0&&i<end;
  let upFirst; // true = 상승 후 하락(2·3번), false = 하락 후 반등(4·5번)
  if(inner(hiI)&&inner(loI))
    upFirst=hiI===loI?hi.close<hi.open  // 한 봉 안에 둘 다 있으면 그 봉이 음봉일 때 올랐다 내린 것으로 본다
      :hiI>loI;                          // 두 번 꺾였으면 나중에 꺾인 쪽이 마지막 흐름
  else if(inner(hiI))upFirst=true;
  else if(inner(loI))upFirst=false;
  else upFirst=r.last<o; // 꺾임 없이 곧장 내리면 2번(매수 금지), 곧장 오르면 5번
  if(upFirst)r.rule=r.last<o?2:3;
  else r.rule=r.last<=o?4:5;
  return r;
}
// 노션 "7대 핵심 기술" 7번(장기 하락 추세 접근 금지)의 숫자 기준(2026-11-19 사용자 결정):
// 현재가 < 60일 평균(60일선) 그리고 60일선 < 20거래일 전의 60일선 → 장기 하락.
// 하나만 보면 일시적인 눌림까지 걸린다. closes는 과거→최신 종가, 80개 미만이면 판단하지 않는다(null).
// 시초가 판정과 주식 분석의 쉬운 해석이 같이 쓴다
function longDownTrend(closes,price){
  const n=closes.length;
  if(n<80)return null;
  const ma60=end=>{let s=0;for(let i=end-60;i<end;i++)s+=closes[i];return s/60;};
  const now=ma60(n), prev=ma60(n-20), p=price!=null?price:closes[n-1];
  return {down:p<now&&now<prev, price:p, ma60:now, ma60prev:prev};
}
if(typeof module!=="undefined"&&module.exports)module.exports={OP_RULES,opJudge,longDownTrend};
