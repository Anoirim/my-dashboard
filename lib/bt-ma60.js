// GET /api/kis?action=backtest7 — 7번(60일선 장기 하락)을 일봉만으로 2~3년 과거 검증한다(2026-12-03 개발팀 지시·주인 결정).
// 계산은 화면과 같은 bt-calc.js(btMa60Days·btMa60Stats, 판정은 op-judge.js longDownTrend). 여기는 입력 검사·캐시·시간 나누기·응답 모양만.
// - 분봉을 쓰지 않아 종목마다 일봉 한 번(getDaily가 3개월씩 나눠 받음 — KIS 한 번 응답이 약 100건이라)이면 끝난다
// - 시간 제한: action=backtest와 같은 방식. budget(기본 30초)을 넘으면 다음 종목을 받지 않고 status "continue".
//   다 끝난 종목의 하루 결과는 KV(dash_btr7_…)에 하루 남아, 같은 주소로 다시 부르면 그 종목은 건너뛴다
// - 일봉 중 한 구간이라도 받지 못하면(getDaily fails) 그 종목은 실패로 세고 저장하지 않는다(60일선이 비어 틀리게 나오지 않게)
// - 잠금은 action=backtest와 같은 것(withBtLock). 주문과 연결 없음, "사라·팔라"는 쓰지 않는다
//   deps: { hasKv, kvMget, kvSet, kvLock, kvDel, getDaily(code,from,to)→{name,candles,calls,fails}, sleep, today, now }
const C = require("../bt-calc.js");
const { withBtLock, prefetch, round3, monthsBack, BT_MAX_CODES, BT_BUDGET, KV_PREFIX } = require("./bt-run.js");

const BT7_MONTHS = { def: 36, min: 6, max: 36 };
const BT7_TTL = 86400; // 하루 결과 묶음(오늘 날짜가 키에 들어가 다음 날에는 새로 받는다)
const GROUP_TEXT = { all: "모든 날", down7: "7번 걸린 날(장기 하락)", notDown7: "7번 안 걸린 날" };

const num = (v) => (v === undefined || v === null || v === "" ? NaN : Number(v));
function parseMa60Query(q) {
  q = q || {};
  const codes = [...new Set(String(q.codes || "").toUpperCase().split(",").map((s) => s.trim()).filter(Boolean))];
  if (!codes.length) return { error: "codes(종목코드, 쉼표로 구분)를 입력하세요." };
  if (codes.length > BT_MAX_CODES) return { error: `종목은 한 번에 ${BT_MAX_CODES}개까지입니다.` };
  const bad = codes.find((c) => !/^[0-9A-Z]{6}$/.test(c));
  if (bad) return { error: "6자리 종목코드가 아닙니다: " + bad.slice(0, 12) };
  const months = q.months == null || q.months === "" ? BT7_MONTHS.def : num(q.months);
  if (!Number.isInteger(months) || months < BT7_MONTHS.min || months > BT7_MONTHS.max) return { error: `months는 ${BT7_MONTHS.min}~${BT7_MONTHS.max} 정수입니다.` };
  const budget = q.budget == null || q.budget === "" ? BT_BUDGET.def : num(q.budget);
  if (!(budget >= BT_BUDGET.min && budget <= BT_BUDGET.max)) return { error: `budget(초)은 ${BT_BUDGET.min}~${BT_BUDGET.max}입니다.` };
  return { codes, months, budgetMs: budget * 1000 };
}

// KV에는 짧게 [날짜, 7번(1·0), 등락, 비용 차감] 배열로 둔다(종목당 약 750일)
const pack = (d) => [d.date, d.down7 ? 1 : 0, Math.round(d.chg * 1e4) / 1e4, Math.round(d.ret * 1e4) / 1e4];
const unpack = (a) => ({ date: a[0], down7: a[1] === 1, chg: a[2], ret: a[3], move: Math.abs(a[2]) });

function runServerMa60(d, opt) { return withBtLock(d, () => runMa60Locked(d, opt)); }

async function runMa60Locked(d, opt) {
  const t0 = d.now(), today = d.today();
  const start = monthsBack(today, opt.months, 0), from = monthsBack(today, opt.months, -183); // 첫날에도 80거래일이 있게
  const resKey = (code) => `btr7_${code}_${start}_${today}`;
  const cache = await prefetch(d, opt.codes.map(resKey));
  const days = [], perCode = {}, failed = [];
  let kisCalls = 0, fetched = 0, stocksDone = 0, cut = false;
  for (const code of opt.codes) {
    const done = cache.get(resKey(code));
    let list = done && Array.isArray(done.days) ? done.days.map(unpack) : null;
    if (!list) {
      if (d.now() - t0 > opt.budgetMs) { cut = true; break; } // 캐시에 있는 종목은 시간과 상관없이 읽는다
      if (fetched++) await d.sleep(C.BT_GAP);
      let dd = null;
      try { dd = await d.getDaily(code, from, today); } catch (e) { dd = null; }
      kisCalls += (dd && dd.calls) || 1;
      if (!dd || !Array.isArray(dd.candles) || !dd.candles.length || dd.fails) { failed.push(code); stocksDone++; continue; }
      list = C.btMa60Days(dd.candles, start, today, C.isEtfName(dd.name));
      if (d.hasKv) { try { await d.kvSet(KV_PREFIX + resKey(code), JSON.stringify({ days: list.map(pack) }), BT7_TTL); } catch (e) { /* 다음에 다시 받으면 된다 */ } }
    }
    days.push(...list);
    perCode[code] = { n: list.length, down7: list.filter((x) => x.down7).length };
    stocksDone++;
  }
  const complete = !cut;
  const status = !complete ? "continue" : !days.length ? "no_data" : failed.length ? "partial" : "ok";
  const out = {
    status, complete,
    params: { codes: opt.codes.length, months: opt.months, start, end: today,
      rule: "7번: 그날 종가 < 60일선 그리고 60일선 < 20거래일 전 60일선(화면 7번과 같은 longDownTrend)",
      trade: "그날 종가에 사서 다음 거래일 종가에 판다", groups: GROUP_TEXT,
      cost: `수수료 ${C.BT_FEE * 100}%(매수·매도 각각) + 매도 거래세 ${C.BT_TAX * 100}%(ETF 면제)`,
      win: "비용 차감 수익률 > 0인 날의 비율(손익분기 기준 승률)" },
    progress: { stocksDone, stocks: opt.codes.length, days: days.length, kisCalls, elapsedMs: d.now() - t0 },
    failed: { daily: failed },
    perCode,
    stats: complete && days.length ? round3(C.btMa60Stats(days)) : null,
    note: "과거 결과이고 앞으로도 같다는 보장은 없습니다. 주문과 연결되지 않습니다.",
  };
  if (!complete) out.msg = d.hasKv ? "시간 안에 다 받지 못했습니다. 같은 주소로 다시 부르면 받은 종목은 건너뛰고 이어서 받습니다."
    : "저장소(KV)가 없어 이어 받을 수 없습니다. 종목 수나 기간을 줄여 다시 부르세요.";
  return out;
}

module.exports = { parseMa60Query, runServerMa60, BT7_MONTHS, BT7_TTL };
