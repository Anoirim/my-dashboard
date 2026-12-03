// 서버 판정 요약(lib/op-brief.js) 단위 테스트. 실행: node tests/op-brief.test.js
// KIS·KV는 가짜(deps)로 바꿔 거래일 판단·응답 모양·캐시 저장 조건을 본다(네트워크 없음)
const assert = require("assert");
const { buildOpBrief, prevTradingDays, dayCacheable, OP_CACHE_DAYS } = require("../lib/op-brief.js");

let pass = 0;
async function test(label, fn) { await fn(); pass++; console.log("통과:", label); }

const line = (a, b, n) => Array.from({ length: n }, (_, i) => a + (b - a) * (i + 1) / n);
function bars(o, closes, h = "09") {
  let prev = o;
  return closes.map((c, i) => {
    const b = { time: h + String(i).padStart(2, "0") + "00", open: prev, high: Math.max(prev, c), low: Math.min(prev, c), close: c };
    prev = c; return b;
  });
}
const SHAPE = {
  2: bars(10000, [...line(10000, 10400, 15), ...line(10400, 9900, 16)]),
  3: bars(10000, [...line(10000, 10400, 15), ...line(10400, 10150, 16)]),
  1: bars(10000, line(10000, 10050, 31)),
  5: bars(10000, [...line(10000, 9600, 15), ...line(9600, 10200, 16)]),
};
// 130거래일 일봉(마지막 날짜 = to). 하락 종목이면 꾸준히 내린다
function daily(name, to, down) {
  const out = []; const d = new Date(Date.UTC(+to.slice(0, 4), +to.slice(4, 6) - 1, +to.slice(6)));
  for (let i = 0; out.length < 130; i++) {
    const x = new Date(d - i * 864e5); if (x.getUTCDay() % 6 === 0) continue;
    out.unshift({ date: x.toISOString().slice(0, 10).replace(/-/g, ""), close: 0 });
  }
  out.forEach((c, i) => { c.close = down ? 20000 - i * 50 : 10000 + i * 10; });
  return { name, candles: out };
}

// 가짜 KIS·KV. plan[code][date] = 규칙 번호 | "fail" | "none" | "late3"
function fake({ watch, plan, today = "20261203", idx, store = {}, dailyFail = {}, down = {} }) {
  const calls = { minute: 0, daily: 0, index: 0, set: [] };
  const d = {
    hasKv: true,
    kvGet: async (k) => (k === "dash_watchStocks" ? (watch ? JSON.stringify({ data: watch }) : null) : (store[k] || null)),
    kvSet: async (k, v, ex) => { store[k] = v; calls.set.push({ k, ex }); },
    getIndex: async () => { calls.index++; return { candles: (idx || ["20261128", "20261201", "20261202", "20261203"]).map((date) => ({ date, close: 1 })) }; },
    getDaily: async (code, from, to) => { calls.daily++; return dailyFail[code] ? { name: null, candles: [] } : daily(code + "이름", to, down[code]); },
    getMinutes: async (code, date, hour) => {
      calls.minute++;
      const p = plan[code][date];
      if (p === "fail") return { error: "KIS 일시 오류(3번 시도): x", kisFail: true, candles: [] };
      if (p === "none") return { candles: [] };
      if (p === "late3") return hour === "093000" ? { candles: [] } : { candles: SHAPE[3].map((b) => ({ ...b, time: "10" + b.time.slice(2) })) };
      return { candles: SHAPE[p] };
    },
    sleep: async () => {},
    today: () => today,
  };
  return { d, calls, store };
}
const W = [{ code: "005930", name: "삼성전자" }, { code: "000660", name: "SK하이닉스" }];

(async () => {
  // ==== 거래일 판단
  await test("거래일 — 오늘은 빼고 직전 두 거래일", () => {
    assert.deepStrictEqual(prevTradingDays([{ date: "20261201" }, { date: "20261202" }, { date: "20261203" }], "20261203"), ["20261202", "20261201"]);
  });
  await test("거래일 — 월요일 아침이면 금·목", () => {
    assert.deepStrictEqual(prevTradingDays(["20261126", "20261127"].map((date) => ({ date })), "20261130"), ["20261127", "20261126"]);
  });
  await test("거래일 — 연휴(지수 일봉 없는 날)는 건너뜀, 정렬 안 된 입력·중복도 처리", () => {
    assert.deepStrictEqual(prevTradingDays(["20261002", "20260930", "20261002", "20260929"].map((date) => ({ date })), "20261010"), ["20261002", "20260930"]);
  });
  await test("거래일 — 하나뿐이면 그 전 날 null, 없으면 null", () => {
    assert.deepStrictEqual(prevTradingDays([{ date: "20261202" }], "20261203"), ["20261202", null]);
    assert.strictEqual(prevTradingDays([], "20261203"), null);
    assert.strictEqual(prevTradingDays([{ date: "20261203" }], "20261203"), null);
  });

  // ==== 응답 모양
  await test("ok — 모양, 문장, 바뀐 신호, 요약", async () => {
    const { d, calls } = fake({ watch: W, plan: { "005930": { "20261202": 3, "20261201": 2 }, "000660": { "20261202": 1, "20261201": 1 } } });
    const r = await buildOpBrief(d, { flat: 1 });
    assert.strictEqual(r.status, "ok"); assert.strictEqual(r.date, "20261202"); assert.strictEqual(r.prev, "20261201");
    assert.strictEqual(r.flatPct, 1); assert.strictEqual(r.cached, false); assert.strictEqual(r.items.length, 2);
    const s = r.items[0];
    for (const k of ["code", "name", "rule", "label", "o", "last", "pct", "range", "down", "late", "prevRule", "changed", "line"]) assert.ok(k in s, k);
    assert.strictEqual(s.rule, 3); assert.strictEqual(s.prevRule, 2); assert.strictEqual(s.changed, true);
    assert.strictEqual(s.name, "005930이름"); // 일봉 이름 우선
    assert.ok(/^005930이름 12\/02 🟢 상승 가능\(3번, 09:30 시초가 대비 \+1\.5%\) ← 12\/01 🔴 매수 금지\(2번\) · 신호 바뀜$/.test(s.line), s.line);
    assert.ok(/12\/01 같음$/.test(r.items[1].line), r.items[1].line);
    assert.strictEqual(r.summary, "관심종목 2개 (12/02): 🟢 1 · 🔴 0 · ⚪ 1 (12/01보다 🟢 +1 · 🔴 −1), 바뀐 종목 1개");
    assert.strictEqual(calls.daily, 2); // 7번용 일봉은 종목당 1번
    assert.ok(!/사라|팔라/.test(JSON.stringify(r)));
  });
  await test("7번 장기 하락 표시", async () => {
    const { d } = fake({ watch: W.slice(0, 1), plan: { "005930": { "20261202": 5, "20261201": 5 } }, down: { "005930": true } });
    const r = await buildOpBrief(d, {});
    assert.strictEqual(r.items[0].down, true); assert.ok(r.items[0].line.includes("⚠7번 장기 하락"));
  });
  await test("늦게 연 날 — 10:30 기준으로 다시 받고 (10시 개장)", async () => {
    const { d } = fake({ watch: W.slice(0, 1), plan: { "005930": { "20261202": "late3", "20261201": 3 } } });
    const r = await buildOpBrief(d, {});
    assert.strictEqual(r.items[0].late, true); assert.ok(r.items[0].line.includes("(10시 개장)"), r.items[0].line);
  });
  await test("no_watch / no_store / no_market", async () => {
    assert.strictEqual((await buildOpBrief(fake({ watch: [], plan: {} }).d, {})).status, "no_watch");
    assert.strictEqual((await buildOpBrief(fake({ watch: null, plan: {} }).d, {})).status, "no_watch");
    const ns = fake({ watch: W, plan: {} }); ns.d.hasKv = false;
    assert.strictEqual((await buildOpBrief(ns.d, {})).status, "no_store");
    assert.strictEqual((await buildOpBrief(fake({ watch: W, plan: {}, idx: [] }).d, {})).status, "no_market");
    const kd = fake({ watch: W, plan: {} }); kd.d.kvGet = async () => { throw new Error("KV 500"); };
    assert.strictEqual((await buildOpBrief(kd.d, {})).status, "no_store");
  });
  await test("지수 조회가 예외면 kis_fail", async () => {
    const f = fake({ watch: W, plan: {} }); f.d.getIndex = async () => { throw new Error("down"); };
    assert.strictEqual((await buildOpBrief(f.d, {})).status, "kis_fail");
  });

  // ==== 캐시 저장 조건
  await test("전 종목 성공한 날만 저장(40일 만료), 실패가 섞인 날은 저장 안 함 → partial", async () => {
    const { d, calls, store } = fake({ watch: W, plan: { "005930": { "20261202": 3, "20261201": 2 }, "000660": { "20261202": "fail", "20261201": 1 } } });
    const r = await buildOpBrief(d, {});
    assert.strictEqual(r.status, "partial");
    assert.ok(r.items[1].err && r.items[1].rule === null);
    assert.ok(r.items[1].line.includes("판정 없음(KIS 조회 실패)"));
    assert.deepStrictEqual(calls.set.map((x) => x.k), ["dash_op_20261201"]);
    assert.strictEqual(calls.set[0].ex, OP_CACHE_DAYS * 86400);
    assert.ok(!store["dash_op_20261202"]);
  });
  await test("전 종목 실패 → kis_fail, 저장 없음", async () => {
    const { d, calls } = fake({ watch: W, plan: { "005930": { "20261202": "fail", "20261201": "fail" }, "000660": { "20261202": "fail", "20261201": "fail" } } });
    const r = await buildOpBrief(d, {});
    assert.strictEqual(r.status, "kis_fail"); assert.strictEqual(calls.set.length, 0);
  });
  await test("일봉 실패(빈 일봉)는 판정은 하되 그날 저장 안 함", async () => {
    const { d, calls } = fake({ watch: W.slice(0, 1), plan: { "005930": { "20261202": 3, "20261201": 3 } }, dailyFail: { "005930": true } });
    const r = await buildOpBrief(d, {});
    assert.strictEqual(r.status, "partial"); assert.strictEqual(r.items[0].rule, 3);
    assert.ok(r.items[0].line.includes("(7번 확인 못 함)")); assert.strictEqual(calls.set.length, 0);
  });
  await test("분봉 없음(거래정지 등)은 정상 결과로 저장", async () => {
    const { d, calls } = fake({ watch: W.slice(0, 1), plan: { "005930": { "20261202": "none", "20261201": 1 } } });
    const r = await buildOpBrief(d, {});
    assert.strictEqual(r.status, "ok"); assert.strictEqual(r.items[0].rule, null);
    assert.strictEqual(calls.set.length, 2);
  });
  await test("저장된 날은 KIS를 다시 부르지 않음(cached), 기준 %가 다르면 다시 계산", async () => {
    const plan = { "005930": { "20261202": 3, "20261201": 2 }, "000660": { "20261202": 1, "20261201": 1 } };
    const first = fake({ watch: W, plan });
    await buildOpBrief(first.d, { flat: 1 });
    const again = fake({ watch: W, plan, store: first.store });
    const r = await buildOpBrief(again.d, { flat: 1 });
    assert.strictEqual(r.cached, true); assert.strictEqual(again.calls.minute, 0); assert.strictEqual(again.calls.daily, 0);
    assert.strictEqual(r.status, "ok");
    const other = fake({ watch: W, plan, store: first.store });
    await buildOpBrief(other.d, { flat: 2 });
    assert.ok(other.calls.minute > 0);
  });
  await test("관심종목이 늘면 새 종목만 계산하고 저장본에 합침", async () => {
    const plan = { "005930": { "20261202": 3, "20261201": 2 }, "000660": { "20261202": 1, "20261201": 1 }, "035720": { "20261202": 5, "20261201": 2 } };
    const first = fake({ watch: W, plan });
    await buildOpBrief(first.d, {});
    const more = fake({ watch: [...W, { code: "035720", name: "카카오" }], plan, store: first.store });
    const r = await buildOpBrief(more.d, {});
    assert.strictEqual(more.calls.daily, 1); assert.strictEqual(more.calls.minute, 2);
    assert.strictEqual(Object.keys(JSON.parse(first.store["dash_op_20261202"]).items).length, 3);
    assert.strictEqual(r.items[2].rule, 5);
  });
  await test("dayCacheable — 빠진 종목·err·trendErr가 있으면 false", () => {
    assert.strictEqual(dayCacheable({ a: { rule: 1 } }, ["a"]), true);
    assert.strictEqual(dayCacheable({ a: { rule: 1 } }, ["a", "b"]), false);
    assert.strictEqual(dayCacheable({ a: { rule: null, err: "x" } }, ["a"]), false);
    assert.strictEqual(dayCacheable({ a: { rule: 1, trendErr: "x" } }, ["a"]), false);
  });
  // ==== 투자 의견 한 줄(3단계) — 가짜 종목·의견만
  const OPN = (id, code, extra) => ({ id, createdAt: "2026-11-20T09:00:00+09:00", stock: { code, name: "가짜" + code }, held: "관심", horizon: "중기",
    direction: "중립", summary: "실적 발표 전 관망 의견", confidence: "보통", revisitDate: "2026-12-20", status: "유효", ...extra });
  const fmStore = () => ({
    dash_fm_202612: JSON.stringify({ data: [OPN("20261202-000001-1", "000001", { createdAt: "2026-12-02T09:00:00+09:00", direction: "긍정" })] }),
    dash_fm_202611: JSON.stringify({ data: [
      OPN("20261120-000001-1", "000001"), // 같은 종목의 옛 의견 → 최근 것만
      OPN("20261120-000002-1", "000002", { status: "무효" }),
      OPN("20261110-000003-1", "000003", { revisitDate: "2026-12-01" }), // 기간 지남 + 판정 대기
    ] }),
    dash_fm_202606: JSON.stringify({ data: [OPN("20260601-000004-1", "000004", { createdAt: "2026-06-01T09:00:00+09:00", revisitDate: "2027-01-01" })] }), // 6달 밖
  });
  await test("의견 — 유효한 것만 종목마다 최근 한 줄, 판정 대기 수", async () => {
    const { d } = fake({ watch: W, plan: { "005930": { "20261202": 3, "20261201": 2 }, "000660": { "20261202": 1, "20261201": 1 } }, store: fmStore() });
    const r = await buildOpBrief(d, {});
    assert.strictEqual(r.status, "ok");
    assert.deepStrictEqual(r.opinions.items.map((x) => x.id), ["20261202-000001-1"]);
    assert.strictEqual(r.opinions.items[0].line, "가짜000001 투자 의견: 긍정 · 확신 보통 · 실적 발표 전 관망 의견 (다시 볼 날 12/20)");
    assert.strictEqual(r.opinions.waiting, 1);
    assert.ok(!/사라|팔라|추천/.test(JSON.stringify(r.opinions)));
  });
  await test("의견 — 판정이 안 되는 날(no_watch·kis_fail)에도 붙음, KV 오류는 error만", async () => {
    const nw = await buildOpBrief(fake({ watch: [], plan: {}, store: fmStore() }).d, {});
    assert.strictEqual(nw.status, "no_watch"); assert.strictEqual(nw.opinions.items.length, 1);
    const kf = fake({ watch: W, plan: {}, store: fmStore() }); kf.d.getIndex = async () => { throw new Error("down"); };
    assert.strictEqual((await buildOpBrief(kf.d, {})).opinions.items.length, 1);
    const ke = fake({ watch: W, plan: {} }); ke.d.kvGet = async () => { throw new Error("KV 500"); };
    const r = await buildOpBrief(ke.d, {});
    assert.strictEqual(r.status, "no_store"); assert.ok(r.opinions.error.includes("KV 500")); assert.deepStrictEqual(r.opinions.items, []);
    const ns = fake({ watch: W, plan: {} }); ns.d.hasKv = false;
    assert.strictEqual((await buildOpBrief(ns.d, {})).opinions, undefined);
  });
  console.log(`\n${pass}개 통과`);
})().catch((e) => { console.error(e); process.exit(1); });
