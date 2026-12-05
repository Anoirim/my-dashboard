// GET /api/kis?action=opBrief — 관심종목의 전 거래일·그 전 거래일 시초가 30분 판정과 "어제와 비교" 문장.
// 대시보드 판정은 버튼식이라 주인이 안 누른 날은 기록이 없어서, 서버가 직접 계산하고 날짜별로 KV에 남긴다.
// 투자 의견(dash_fm_YYYYMM)의 유효한 한 줄도 opinions 칸으로 붙인다(fm-calc.js fmBrief).
// 판정은 화면과 같은 op-judge.js를 쓴다. KIS·KV 호출은 deps로 받아(api/kis.js가 넘김) 단위 테스트에서 가짜로 바꿀 수 있다.
//   deps: { hasKv, kvGet(key)→string|null, kvSet(key,val,exSec), getIndex(code,from,to), getDaily(code,from,to),
//           getMinutes(code,date,hour,count), sleep(ms), today()→YYYYMMDD(KST) }
const { OP_RULES, opJudge, longDownTrend } = require("../op-judge.js");
const { fmMonths, fmBrief, FM_BRIEF_MONTHS } = require("../fm-calc.js");

const OP_CACHE_DAYS = 40;       // 날짜별 판정 캐시 만료. 비교에는 이틀치만 쓰므로 쌓이지 않게만 둔다
const OP_KIS_GAP = 200;         // KIS 초당 호출 제한(화면 judgeOpen과 같은 간격)
const OP_TREND_DAYS = 183;      // 7번용 일봉 기간(화면 judgeOpen과 같음: 60일선 + 20거래일 전 60일선에 80거래일 필요)
const OP_KEY = (ymd) => "dash_op_" + ymd;
const WATCH_KEY = "dash_watchStocks"; // api/sync.js가 저장하는 관심종목 사본({data,updatedAt})

const shiftYmd = (ymd, days) => {
  const d = new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8) + days));
  return d.toISOString().slice(0, 10).replace(/-/g, "");
};
const md = (ymd) => ymd.slice(4, 6) + "/" + ymd.slice(6, 8);
const hm = (t) => t.slice(0, 2) + ":" + t.slice(2, 4);
const sgn = (v, d) => (v >= 0 ? "+" : "−") + Math.abs(v).toFixed(d);

// 코스피 지수 일봉(과거→최신)에서 오늘(KST) 이전 마지막 두 거래일. 공휴일 목록 없이 장이 열린 날을 안다.
// [전 거래일, 그 전 거래일(없으면 null)] 또는 null(거래일을 못 찾음)
function prevTradingDays(candles, todayYmd) {
  const ds = [...new Set((candles || []).map((c) => String(c.date)))]
    .filter((d) => /^\d{8}$/.test(d) && d < todayYmd).sort();
  if (!ds.length) return null;
  return [ds[ds.length - 1], ds.length > 1 ? ds[ds.length - 2] : null];
}

// 그날 첫 30분 분봉. 09:30 기준이 비면(수능일 등 늦게 연 날) 10:30 기준으로 한 번 더 받는다(화면 fetchOpenMinutes와 같은 규칙).
// 서버 과거 검증(lib/bt-run.js)도 이것을 쓴다
async function openMinutes(d, code, date) {
  const j = await d.getMinutes(code, date, "093000", 31);
  if (j.error || (j.candles || []).length) return j;
  await d.sleep(OP_KIS_GAP);
  const k = await d.getMinutes(code, date, "103000", 31);
  // 10:00 봉이 있어야 늦게 연 날로 본다. 거래가 드문 종목이 그냥 10시 넘어 처음 체결된 날을 늦은 개장으로 착각하지 않게
  return !k.error && (k.candles || []).length && k.candles[0].time === "100000" ? k : j;
}

// 한 종목·한 날짜 판정. daily: {name, candles} 또는 {err}
async function judgeStockDay(d, s, date, daily, flat) {
  const it = { code: s.code, name: (daily && daily.name) || s.name || s.code };
  if (daily.err) { it.down = null; it.trendErr = daily.err; }
  else {
    // 화면과 같이 판정 날짜까지 183일 일봉으로 본다(그날 종가 기준)
    const from = shiftYmd(date, -OP_TREND_DAYS);
    const tr = longDownTrend(daily.candles.filter((c) => c.date >= from && c.date <= date).map((c) => c.close));
    it.down = tr ? tr.down : null; // null = 일봉 80거래일 미만이라 판단 안 함
  }
  const j = await openMinutes(d, s.code, date);
  if (j.error) { it.rule = null; it.err = j.error; return it; }
  const r = opJudge(j.candles || [], flat);
  if (!r) { it.rule = null; it.msg = "그날 첫 30분 분봉이 없습니다."; return it; }
  if (!r.ready) { it.rule = null; it.msg = "첫 30분 분봉이 다 차지 않았습니다."; return it; }
  Object.assign(it, {
    rule: r.rule, label: OP_RULES[r.rule].label, o: r.o, last: r.last, lastT: r.lastT,
    pct: +((r.last - r.o) / r.o * 100).toFixed(2), range: +r.range.toFixed(2), late: r.late,
  });
  return it;
}

// 실패(KIS 오류·일봉 실패)가 하나라도 있으면 그날은 저장하지 않는다. 실패를 빈 결과로 저장하면 다음 호출이 다시 계산하지 않는다
function dayCacheable(items, codes) {
  return codes.every((c) => items[c] && !items[c].err && !items[c].trendErr);
}

async function loadDay(d, date, flat) {
  try {
    const c = JSON.parse((await d.kvGet(OP_KEY(date))) || "null");
    return c && c.flatPct === flat && c.items ? c.items : {}; // "변동 없음" 기준이 다르면 다시 계산
  } catch (e) { return {}; }
}

function ruleText(it) {
  if (it.err) return "판정 없음(KIS 조회 실패)";
  if (it.rule == null) return `판정 없음(${it.msg})`;
  const why = it.rule === 1 ? `30분 폭 ${it.range.toFixed(1)}%` : `${hm(it.lastT)} 시초가 대비 ${sgn(it.pct, 1)}%`;
  return `${it.label}(${it.rule}번, ${why})` + (it.late ? ` (${+it.lastT.slice(0, 2)}시 개장)` : "");
}
// 종목 한 줄. "사라·팔라"는 쓰지 않는다(화면 opAdvice와 같은 원칙)
function lineOf(cur, prev, date, prevDate) {
  let s = `${cur.name} ${md(date)} ${ruleText(cur)}`;
  if (cur.down) s += " ⚠7번 장기 하락";
  else if (cur.trendErr) s += " (7번 확인 못 함)";
  if (!prevDate) return s;
  if (!prev || prev.rule == null) return s + ` ← ${md(prevDate)} ${prev ? ruleText(prev) : "판정 없음"}`;
  if (cur.rule === prev.rule) return s + ` ← ${md(prevDate)} 같음`;
  const p = `${prev.label}(${prev.rule}번)`;
  return s + ` ← ${md(prevDate)} ${p}` + (cur.rule != null ? " · 신호 바뀜" : "");
}

const GROUP = { 1: "flat", 2: "red", 3: "green", 4: "red", 5: "green" };
function countRules(list) {
  const n = { green: 0, red: 0, flat: 0, none: 0 };
  list.forEach((it) => { n[(it && GROUP[it.rule]) || "none"]++; });
  return n;
}
function summaryOf(items, prevItems, date, prevDate) {
  const n = countRules(items);
  let s = `관심종목 ${items.length}개 (${md(date)}): 🟢 ${n.green} · 🔴 ${n.red} · ⚪ ${n.flat}`;
  if (n.none) s += ` · 판정 없음 ${n.none}`;
  if (prevDate) {
    const p = countRules(prevItems);
    const diff = [["🟢", n.green - p.green], ["🔴", n.red - p.red]].filter((x) => x[1])
      .map((x) => `${x[0]} ${x[1] > 0 ? "+" : "−"}${Math.abs(x[1])}`);
    if (diff.length) s += ` (${md(prevDate)}보다 ${diff.join(" · ")})`;
    const changed = items.filter((it) => it.changed).length;
    s += `, 바뀐 종목 ${changed}개`;
  }
  return s;
}

// 유효한 투자 의견 한 줄씩(3단계). 판정과 따로 읽어서, 판정이 실패해도(KIS·관심종목 없음) 의견은 보인다.
// 의견 KV(dash_fm_YYYYMM)는 이번 달부터 FM_BRIEF_MONTHS달. 읽기 실패는 opinions.error로만 알리고 status는 바꾸지 않는다
async function loadOpinions(d) {
  const t = d.today(), todayDash = t.slice(0, 4) + "-" + t.slice(4, 6) + "-" + t.slice(6, 8);
  try {
    const ops = [];
    for (const ym of fmMonths(todayDash, FM_BRIEF_MONTHS)) {
      const j = JSON.parse((await d.kvGet("dash_fm_" + ym)) || "null");
      if (j && Array.isArray(j.data)) ops.push(...j.data.filter((o) => o && o.stock));
    }
    return fmBrief(ops, todayDash);
  } catch (e) { return { items: [], waiting: 0, error: "투자 의견을 읽지 못했습니다: " + e.message }; }
}

async function buildOpBrief(d, opt) {
  const out = await briefCore(d, opt);
  if (d.hasKv) out.opinions = await loadOpinions(d);
  return out;
}

async function briefCore(d, opt) {
  const flat = opt && opt.flat > 0 ? opt.flat : 1;
  if (!d.hasKv) return { status: "no_store", msg: "저장소(KV)가 연결되지 않았습니다." };
  let raw;
  try { raw = await d.kvGet(WATCH_KEY); }
  catch (e) { return { status: "no_store", msg: "저장소(KV)를 읽지 못했습니다: " + e.message }; }
  let watch = [];
  try { const w = JSON.parse(raw || "null"); watch = (w && Array.isArray(w.data)) ? w.data : []; }
  catch (e) { watch = []; }
  watch = watch.filter((s) => s && /^[0-9A-Z]{6}$/.test(String(s.code)));
  if (!watch.length) return { status: "no_watch", msg: "대시보드에서 관심종목을 저장하면 채워집니다." };

  const today = d.today();
  let days;
  try {
    const idx = await d.getIndex("0001", shiftYmd(today, -20), today);
    if (idx.error) throw new Error(idx.error); // KIS 실패를 "거래일 없음"으로 속지 않게
    days = prevTradingDays(idx.candles, today);
  }
  catch (e) { return { status: "kis_fail", msg: "지수 일봉을 받지 못했습니다: " + e.message }; }
  if (!days) return { status: "no_market", msg: "최근 거래일을 찾지 못했습니다(KIS 연결 실패일 수도 있습니다)." };
  const [date, prevDate] = days;
  const dates = prevDate ? [date, prevDate] : [date];

  const byDate = {};
  for (const dt of dates) byDate[dt] = await loadDay(d, dt, flat);
  const codes = watch.map((s) => s.code);
  let fresh = 0, calls = 0;
  const gap = async () => { if (calls++) await d.sleep(OP_KIS_GAP); };

  for (const s of watch) {
    const need = dates.filter((dt) => !byDate[dt][s.code]);
    if (!need.length) continue;
    // 7번용 일봉은 종목당 1번만 받아 두 날짜에 함께 쓴다
    const lo = need.reduce((a, b) => (a < b ? a : b)), hi = need.reduce((a, b) => (a > b ? a : b));
    let daily;
    await gap();
    try {
      daily = await d.getDaily(s.code, shiftYmd(lo, -OP_TREND_DAYS), hi);
      // getDaily는 KIS 실패를 빈 목록으로 돌려준다. 거래한 날을 판정하므로 일봉이 비었으면 실패로 본다
      if (!daily || !(daily.candles || []).length) daily = { err: "일봉이 비었습니다(KIS 일시 오류일 수 있음)." };
    } catch (e) { daily = { err: e.message }; }
    for (const dt of need) {
      await gap();
      try { byDate[dt][s.code] = await judgeStockDay(d, s, dt, daily, flat); }
      catch (e) { byDate[dt][s.code] = { code: s.code, name: s.name || s.code, rule: null, err: "불러오기 실패: " + e.message }; }
      fresh++;
    }
  }

  for (const dt of dates) {
    if (!dayCacheable(byDate[dt], codes)) continue;
    const keep = {}; codes.forEach((c) => { keep[c] = byDate[dt][c]; });
    try { await d.kvSet(OP_KEY(dt), JSON.stringify({ date: dt, flatPct: flat, items: keep }), OP_CACHE_DAYS * 86400); }
    catch (e) { /* 저장 실패는 다음 호출에 다시 계산하면 된다 */ }
  }

  const prevItems = prevDate ? codes.map((c) => byDate[prevDate][c]) : [];
  const items = codes.map((c, i) => {
    const cur = byDate[date][c], prev = prevDate ? prevItems[i] : null;
    const out = { ...cur, prevRule: prev ? prev.rule : null, prevLabel: prev && prev.rule ? prev.label : null };
    out.changed = !!(prev && cur.rule != null && prev.rule != null && cur.rule !== prev.rule);
    out.line = lineOf(cur, prev, date, prevDate);
    return out;
  });
  const failedNow = items.filter((it) => it.err).length;
  const anyFail = dates.some((dt) => codes.some((c) => byDate[dt][c].err || byDate[dt][c].trendErr));
  const status = failedNow === items.length ? "kis_fail" : anyFail ? "partial" : "ok";
  return {
    status, date, prev: prevDate, flatPct: flat,
    summary: summaryOf(items, prevItems, date, prevDate),
    items, cached: fresh === 0,
  };
}

module.exports = { buildOpBrief, openMinutes, prevTradingDays, dayCacheable, shiftYmd, lineOf, summaryOf, OP_CACHE_DAYS };
