// GET /api/kis?action=backtest — 시초가 판정 과거 검증을 서버에서 돌린다(투자팀이 주인 손 없이 신호 효과를 재기 위함).
// 계산은 화면과 같은 bt-calc.js(btEvalDay·btStats·btRaceStats·btSummarize). 여기는 입력 검사·캐시·시간 나누기·응답 모양만.
// - 시간 제한: 한 번 부를 때 budget(기본 30초)까지만 새로 받고 멈춘다(status "continue"). 받은 분봉은 KV에 남으므로
//   같은 주소로 다시 부르면 이미 받은 날은 건너뛰고 이어서 받는다. 모두 끝난 호출만 stats를 준다(일부 결과를 결론으로 오해하지 않게)
// - KIS 호출: 화면과 같은 간격(BT_GAP 200ms)으로 한 번에 하나씩. 분봉 캐시는 화면 IndexedDB와 같은 키 이름에 "dash_"를 붙여 KV에 둔다
// - 주문과 연결 없음. "사라·팔라"는 쓰지 않는다
// - 한 번에 하나만: 여러 호출이 겹치면 KIS 호출이 몇 배가 되므로 KV 잠금(BT_LOCK)을 잡고, 이미 돌고 있으면 status "busy"
//   deps: { hasKv, kvMget(keys)→[string|null], kvSet(key,val,exSec), kvLock(key,exSec)→bool(새로 잡았나), kvDel(key),
//           getDaily(code,from,to), getMinutes(code,date,hour,count),
//           sleep(ms), today()→YYYYMMDD(KST), now()→ms }
const C = require("../bt-calc.js");
const { openMinutes } = require("./op-brief.js");

const BT_MAX_CODES = 20;       // 한 번에 받는 종목 수 상한
const BT_MAX_MONTHS = 24;      // KIS 분봉은 약 1년만 있어 12개월을 넘는 날은 대부분 "분봉 없음"으로 빠진다
const BT_BUDGET = { def: 30, min: 5, max: 30 }; // 초. 함수 제한 60초(kis.js config) − 하루치 최악(재시도 포함 약 20초)
// 분봉·손절 결과 / 빈 분봉 / 일봉(그날만) / 실패 표시. 실패한 날은 10분 동안 다시 부르지 않고 실패로 센다 —
// 같은 날이 계속 실패하면 이어 받기가 매번 그 날에 시간을 써서 앞으로 나아가지 못하기 때문
const BT_TTL = { min: 400 * 86400, empty: 7 * 86400, daily: 86400, fail: 600 };
const BT_MGET = 50;            // KV 한 번에 읽는 키 수(분봉 묶음 120봉 × 50 ≈ 0.5MB)
const KV_PREFIX = "dash_";
const BT_LOCK = { key: "dash_bt_lock", ex: 70 }; // 함수 제한(60초)보다 조금 길게. 함수가 죽어도 70초 뒤 풀린다

// 신호 묶음. 화면 결론과 같은 묶음(🟢 = 3·5번, 🔴 = 2·4번)에 번호별·7번을 더한다
const SIGNALS = {
  all: () => true,
  green: (d) => d.rule === 3 || d.rule === 5,
  red: (d) => d.rule === 2 || d.rule === 4,
  flat: (d) => d.rule === 1,
  r1: (d) => d.rule === 1, r2: (d) => d.rule === 2, r3: (d) => d.rule === 3, r4: (d) => d.rule === 4, r5: (d) => d.rule === 5,
  down7: (d) => d.down7 === true,
  notDown7: (d) => d.down7 === false,
};
// 시초가 손절(retS)은 09:30 가격이 시초가 이상인 날만이라 🔴(시초가 아래) 묶음은 화면처럼 뺀다
const NO_STOP_VIEW = ["red", "r2", "r4"];
const SELL_KEYS = { ret: "그날 종가", retN: "다음 거래일 종가", retS: "그날 종가(시초가 손절)" };

const num = (v) => (v === undefined || v === null || v === "" ? NaN : Number(v));
// 입력 검사. {error} 또는 실행 옵션
function parseBacktestQuery(q) {
  q = q || {};
  const codes = [...new Set(String(q.codes || "").toUpperCase().split(",").map((s) => s.trim()).filter(Boolean))];
  if (!codes.length) return { error: "codes(종목코드, 쉼표로 구분)를 입력하세요." };
  if (codes.length > BT_MAX_CODES) return { error: `종목은 한 번에 ${BT_MAX_CODES}개까지입니다.` };
  const bad = codes.find((c) => !/^[0-9A-Z]{6}$/.test(c));
  if (bad) return { error: "6자리 종목코드가 아닙니다: " + bad.slice(0, 12) };
  const months = q.months == null || q.months === "" ? 12 : num(q.months);
  if (!Number.isInteger(months) || months < 1 || months > BT_MAX_MONTHS) return { error: `months는 1~${BT_MAX_MONTHS} 정수입니다.` };
  const signal = q.signal ? String(q.signal) : null;
  if (signal && (signal === "all" || !SIGNALS[signal])) return { error: "signal은 " + Object.keys(SIGNALS).filter((k) => k !== "all").join("·") + " 중 하나입니다." };
  const flat = q.flat == null || q.flat === "" ? 1 : num(q.flat);
  if (!(flat > 0 && flat <= 10)) return { error: "flat(변동 없음 기준 %)은 0보다 크고 10 이하입니다." };
  const budget = q.budget == null || q.budget === "" ? BT_BUDGET.def : num(q.budget);
  if (!(budget >= BT_BUDGET.min && budget <= BT_BUDGET.max)) return { error: `budget(초)은 ${BT_BUDGET.min}~${BT_BUDGET.max}입니다.` };
  let raceP = null;
  if (String(q.race || "") === "1") {
    raceP = { ...C.BR_DEFAULT, on: true };
    for (const k of ["stop", "rr", "fee", "tax"]) {
      if (q[k] == null || q[k] === "") continue;
      const v = num(q[k]);
      const ok = k === "stop" ? v > 0 && v < 30 : k === "rr" ? v > 0 && v <= 10 : v >= 0 && v < 1;
      if (!ok) return { error: `${k} 값이 범위를 벗어났습니다(stop 0~30, rr 0~10, fee·tax 0~1 %).` };
      raceP[k] = v;
    }
  }
  return { codes, months, signal, flat, budgetMs: budget * 1000, raceP };
}

// 오늘(YYYYMMDD)에서 months달 + extraDays일 앞. 화면 runBacktest의 new Date(년, 월−months, 일+extraDays)와 같은 계산
function monthsBack(today, months, extraDays) {
  const d = new Date(Date.UTC(+today.slice(0, 4), +today.slice(4, 6) - 1 - months, +today.slice(6, 8) + extraDays));
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

function parseVal(v) {
  if (v == null) return null;
  try { return JSON.parse(v); } catch (e) { return null; }
}
// KV 여러 키를 나눠 읽어 Map(키 → 값|null)으로. 읽기 실패는 캐시 없음으로 본다(다시 받으면 된다)
async function prefetch(d, keys) {
  const m = new Map();
  if (!d.hasKv) return m;
  for (let i = 0; i < keys.length; i += BT_MGET) {
    const part = keys.slice(i, i + BT_MGET);
    let vals = [];
    try { vals = (await d.kvMget(part.map((k) => KV_PREFIX + k))) || []; } catch (e) { vals = []; }
    part.forEach((k, j) => m.set(k, parseVal(vals[j])));
  }
  return m;
}

// 숫자는 소수 셋째 자리까지(응답 길이 줄이기). 객체·배열은 안으로 들어간다
function round3(v) {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 1000) / 1000 : null;
  if (Array.isArray(v)) return v.map(round3);
  if (v && typeof v === "object") { const o = {}; for (const k in v) o[k] = round3(v[k]); return o; }
  return v;
}

function buildStats(days, opt, todayDash) {
  const groups = opt.signal ? ["all", opt.signal] : Object.keys(SIGNALS);
  const sell = {};
  for (const k of Object.keys(SELL_KEYS)) {
    const all = C.btStats(days, k);
    sell[k] = {};
    for (const g of groups) {
      const st = k === "retS" && NO_STOP_VIEW.includes(g) ? null : C.btStats(days.filter(SIGNALS[g]), k);
      sell[k][g] = st && { ...st, few: st.n < C.BT_MIN_N, vsAll: g === "all" || !all ? null : st.mean - all.mean };
    }
  }
  let race = null;
  if (opt.raceP) {
    const p = opt.raceP;
    const w = C.btRaceRet(1 + p.stop * p.rr / 100, p.fee, p.tax, false), l = C.btRaceRet(1 - p.stop / 100, p.fee, p.tax, false);
    race = { params: { stop: p.stop, rr: p.rr, fee: p.fee, tax: p.tax }, breakeven: C.btBreakeven(w, l), breakevenNoCost: 100 / (1 + p.rr), groups: {} };
    for (const g of groups) {
      const s = C.btRaceStats(days.filter(SIGNALS[g]), p);
      race.groups[g] = s && { ...s, few: s.dec < C.BT_MIN_N };
    }
  }
  return round3({ sell, race, summary: C.btSummarize(days, opt.months, opt.codes.length, todayDash) });
}

// KV 잠금을 잡고 run을 부른다. 7번 장기 검증(lib/bt-ma60.js)도 같은 잠금을 써서 KIS 호출이 겹치지 않게 한다
async function withBtLock(d, run) {
  if (d.hasKv) {
    let got = false;
    try { got = await d.kvLock(BT_LOCK.key, BT_LOCK.ex); } catch (e) { got = true; } // 잠금을 못 읽으면 막지 않는다(KIS 간격은 지킨다)
    if (!got) return { status: "busy", complete: false, stats: null, msg: "다른 과거 검증이 돌고 있습니다. 1분쯤 뒤 다시 부르세요." };
    try { return await run(); }
    finally { try { await d.kvDel(BT_LOCK.key); } catch (e) { /* 70초 뒤 저절로 풀린다 */ } }
  }
  return run();
}

function runServerBacktest(d, opt) { return withBtLock(d, () => runLocked(d, opt)); }

async function runLocked(d, opt) {
  const t0 = d.now(), today = d.today();
  const todayDash = today.slice(0, 4) + "-" + today.slice(4, 6) + "-" + today.slice(6, 8);
  const start = monthsBack(today, opt.months, 0), from = monthsBack(today, opt.months, -183); // 7번용 60일선 + 20거래일 여유
  const over = () => d.now() - t0 > opt.budgetMs;
  const days = [];
  const failed = { daily: [], minute: 0, stop: 0, race: 0 };
  let fetched = 0, stocksDone = 0, cut = false, kisCalls = 0, dailyCalls = 0;
  // 분봉 호출 수를 세려고 getMinutes만 감싼다(op-brief openMinutes도 이것을 부른다)
  const dk = { ...d, getMinutes: (...a) => { kisCalls++; return d.getMinutes(...a); } };

  const dailyKey = (code) => `btd_${code}_${from}_${today}`;
  // 다 끝난 종목의 하루 결과 묶음. 이어 받기 때 끝난 종목의 분봉 캐시를 다시 읽지 않게 한다(읽는 시간이 쌓여 예산을 먹는다).
  // 하루 결과는 flat·손절·목표 폭에 따라 달라지고 비용(fee·tax)은 집계 때만 쓰므로 키에 앞의 것만 넣는다
  const resKey = (code) => `btr_${code}_${start}_${today}_${opt.flat}_${opt.raceP ? opt.raceP.stop + "x" + opt.raceP.rr : "0"}`;
  const dailyCache = await prefetch(d, [...opt.codes.map(dailyKey), ...opt.codes.map(resKey)]);

  for (const code of opt.codes) {
    if (over()) { cut = true; break; }
    const done = dailyCache.get(resKey(code));
    if (done && Array.isArray(done.days)) { days.push(...done.days); stocksDone++; continue; }
    let dd = dailyCache.get(dailyKey(code));
    if (!dd || !Array.isArray(dd.candles) || !dd.candles.length) {
      if (dailyCalls++) await d.sleep(C.BT_GAP);
      kisCalls++;
      try { dd = await d.getDaily(code, from, today); } catch (e) { dd = null; }
      // getDaily는 KIS 실패를 빈 목록으로 돌려준다. 빈 일봉은 저장하지 않고 실패로 센다
      if (!dd || !Array.isArray(dd.candles) || !dd.candles.length) { failed.daily.push(code); stocksDone++; continue; }
      if (d.hasKv) { try { await d.kvSet(KV_PREFIX + dailyKey(code), JSON.stringify({ name: dd.name || null, candles: dd.candles }), BT_TTL.daily); } catch (e) { /* 다음에 다시 받으면 된다 */ } }
    }
    const s = { code, name: dd.name || code };
    const cs = dd.candles, closes = cs.map((c) => c.close);
    const idx = cs.map((c, i) => i).filter((i) => cs[i].date >= start && cs[i].date < today);
    const keys = [];
    for (const i of idx) {
      const dt = cs[i].date;
      keys.push(`bt_${code}_${dt}`, `bts1_${code}_${dt}`, `btf_${code}_${dt}`);
      if (opt.raceP) keys.push(`btm_${code}_${dt}_113000`, `btm_${code}_${dt}_133000`, `btm_${code}_${dt}_153000`);
    }
    const pre = await prefetch(d, keys);
    const dp = {
      minute: dk.getMinutes,
      openMinutes: (c, dt) => openMinutes(dk, c, dt),
      get: async (k) => {
        if (!d.hasKv) return null;
        if (pre.has(k)) return pre.get(k);
        const m = await prefetch(d, [k]); // 늦게 연 날의 분봉 묶음(끝 시각이 1시간 늦음)처럼 미리 읽지 않은 키
        return m.get(k);
      },
      set: async (k, v) => {
        pre.set(k, v);
        if (!d.hasKv) return;
        await d.kvSet(KV_PREFIX + k, JSON.stringify(v), Array.isArray(v) && !v.length ? BT_TTL.empty : BT_TTL.min);
      },
      sleep: d.sleep,
      keepEmpty: true,
    };
    // 최근 실패한 날: KIS를 부르지 않고 곧바로 실패로 돌려준다(캐시에 있는 분봉은 그대로 쓴다)
    const recentFail = async () => ({ error: "최근 10분 안에 실패한 날이라 다시 부르지 않았습니다." });
    const dpFail = { ...dp, minute: recentFail, openMinutes: recentFail, sleep: async () => {} };
    const optDay = { flatPct: opt.flat, etf: C.isEtfName(s.name), raceP: opt.raceP };
    const stockFrom = days.length;
    let stockFail = false;
    for (let k = 0; k < idx.length; k++) {
      if (over()) { cut = true; break; }
      const fk = `btf_${code}_${cs[idx[k]].date}`, wasFail = !!pre.get(fk);
      let r;
      try { r = await C.btEvalDay(wasFail ? dpFail : dp, s, cs, closes, idx[k], today, optDay); }
      catch (e) { r = { failed: true }; }
      if (!wasFail && (r.failed || r.stopFail || r.raceFail) && d.hasKv) {
        try { await d.kvSet(KV_PREFIX + fk, "1", BT_TTL.fail); } catch (e) { /* 표시를 못 남기면 다음에 다시 시도할 뿐 */ }
      }
      if (r.failed || r.stopFail || r.raceFail) stockFail = true;
      if (r.failed) { failed.minute++; continue; }
      if (r.fetched) fetched++;
      if (r.stopFail) failed.stop++;
      if (r.raceFail) failed.race++;
      if (r.d) days.push(r.d);
    }
    if (cut) break;
    stocksDone++;
    // 실패가 없던 종목만 묶음으로 저장한다(실패한 날이 하루 동안 굳지 않게)
    if (d.hasKv && !stockFail) {
      try { await d.kvSet(KV_PREFIX + resKey(code), JSON.stringify({ days: days.slice(stockFrom) }), BT_TTL.daily); } catch (e) { /* 다음에 다시 계산 */ }
    }
  }

  const complete = !cut;
  const anyFail = failed.daily.length || failed.minute || failed.stop || failed.race;
  const status = !complete ? "continue" : !days.length ? "no_data" : anyFail ? "partial" : "ok";
  const out = {
    status, complete,
    params: { codes: opt.codes.length, months: opt.months, start, end: today, flatPct: opt.flat, signal: opt.signal || null,
      race: opt.raceP ? { stop: opt.raceP.stop, rr: opt.raceP.rr, fee: opt.raceP.fee, tax: opt.raceP.tax } : null,
      cost: `수수료 ${C.BT_FEE * 100}%(매수·매도 각각) + 매도 거래세 ${C.BT_TAX * 100}%(ETF 면제)`, sellKeys: SELL_KEYS },
    progress: { stocksDone, stocks: opt.codes.length, days: days.length, fetchedDays: fetched, kisCalls, elapsedMs: d.now() - t0 },
    failed,
    stats: complete && days.length ? buildStats(days, opt, todayDash) : null,
    note: "과거 결과이고 앞으로도 같다는 보장은 없습니다. 주문과 연결되지 않습니다.",
  };
  if (!complete) out.msg = d.hasKv ? "시간 안에 다 받지 못했습니다. 같은 주소로 다시 부르면 받은 날은 건너뛰고 이어서 받습니다."
    : "저장소(KV)가 없어 이어 받을 수 없습니다. 종목 수나 기간을 줄여 다시 부르세요.";
  return out;
}

module.exports = { parseBacktestQuery, runServerBacktest, withBtLock, prefetch, round3, monthsBack, SIGNALS, KV_PREFIX, BT_MAX_CODES, BT_MAX_MONTHS, BT_BUDGET, BT_TTL, BT_LOCK };
