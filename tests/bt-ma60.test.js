// 7번(60일선 장기 하락) 일봉 장기 과거 검증 단위 테스트. 실행: node tests/bt-ma60.test.js
// 계산(bt-calc.js btMa60Days·btMa60Stats)과 서버 실행(lib/bt-ma60.js, action=backtest7). KIS·KV·시계는 가짜, 시세는 tests/bt-fake.js(실제 종목 아님)
const assert = require("assert");
const BC = require("../bt-calc.js");
const { longDownTrend } = require("../op-judge.js");
const { parseMa60Query, runServerMa60, BT7_TTL } = require("../lib/bt-ma60.js");
const { BT_LOCK } = require("../lib/bt-run.js");
const { makeMarket } = require("./bt-fake.js");

let pass = 0;
async function test(label, fn) { await fn(); pass++; console.log("통과:", label); }

const TODAY = "20261203";
const names = { "900001": "가짜하나", "900002": "가짜둘", "900004": "가짜ETF" };
const CODES = Object.keys(names);
const mk = makeMarket({ names, first: "20230101", last: TODAY });

// 가짜 deps. 일봉 한 번 = 3개월 구간마다 lat ms + 사이 120ms(api/kis.js getDaily와 같은 모양)
function fakeDeps({ hasKv = true, store = new Map(), lat = 150, failCodes = [], partCodes = [] } = {}) {
  const log = { daily: [], set: [], starts: [] };
  let clock = 0;
  const d = {
    hasKv,
    kvMget: async (keys) => keys.map((k) => (store.has(k) ? store.get(k) : null)),
    kvSet: async (k, v, ex) => { store.set(k, v); log.set.push({ k, ex }); },
    kvLock: async (k) => { if (store.has(k)) return false; store.set(k, "1"); return true; },
    kvDel: async (k) => { store.delete(k); },
    getDaily: async (code, from, to) => {
      log.daily.push(code); log.starts.push(clock);
      const p = 14; clock += p * lat + (p - 1) * 120;
      if (failCodes.includes(code)) return { name: null, candles: [], calls: p, fails: p };
      const r = mk.daily(code, from, to);
      return { ...r, calls: p, fails: partCodes.includes(code) ? 1 : 0 };
    },
    sleep: async (ms) => { clock += ms; },
    today: () => TODAY,
    now: () => clock,
  };
  return { d, log, store };
}
const opt = (q) => { const o = parseMa60Query(q); assert.ok(!o.error, o.error); return o; };
async function runAll(q, f) {
  const store = (f && f.store) || new Map(); let out, n = 0, daily = 0;
  do { const x = fakeDeps({ ...f, store }); out = await runServerMa60(x.d, opt(q)); n++; daily += x.log.daily.length; } while (!out.complete && n < 50);
  return { out, n, store, daily };
}

(async () => {
  // ==== 계산
  const cs = mk.daily("900001", "20230101", TODAY).candles;
  const start = "20240101";
  const days = BC.btMa60Days(cs, start, TODAY, false);

  await test("7번 판정 = 화면 longDownTrend(그날까지 전체 종가)와 같음", () => {
    assert.ok(days.length > 500, "날 수 " + days.length);
    const closes = cs.map((c) => c.close);
    for (const d of days) {
      const i = cs.findIndex((c) => c.date === d.date);
      assert.strictEqual(d.down7, longDownTrend(closes.slice(0, i + 1)).down, d.date);
    }
    assert.ok(days.some((d) => d.down7) && days.some((d) => !d.down7), "두 묶음 모두 있어야 함");
  });
  await test("등락·비용 차감 수익률 = 그날 종가 매수 → 다음 거래일 종가 매도", () => {
    for (const d of days.slice(0, 50)) {
      const i = cs.findIndex((c) => c.date === d.date), c0 = cs[i].close, c1 = cs[i + 1].close;
      assert.ok(Math.abs(d.chg - (c1 / c0 - 1) * 100) < 1e-9);
      const buy = c0 * (1 + BC.BT_FEE), sell = c1 * (1 - BC.BT_FEE - BC.BT_TAX);
      assert.ok(Math.abs(d.ret - (sell - buy) / buy * 100) < 1e-9);
    }
  });
  await test("손익분기 — 등락이 손익분기보다 크면 이김, 작으면 짐", () => {
    const be = BC.btMa60Breakeven(false);
    assert.ok(be > 0.2 && be < 0.25, "약 0.23%: " + be);
    for (const d of days) if (Math.abs(d.chg - be) > 1e-6) assert.strictEqual(d.ret > 0, d.chg > be, d.date);
    assert.ok(BC.btMa60Breakeven(true) < be, "ETF는 거래세 없음");
  });
  await test("빼는 날 — 시작 전·다음 날이 오늘·80거래일 미만·30% 넘는 어긋남", () => {
    assert.ok(days.every((d) => d.date >= start));
    const last = cs[cs.length - 1];
    assert.strictEqual(last.date, TODAY);
    assert.ok(!days.some((d) => d.date === cs[cs.length - 2].date), "다음 날이 오늘인 날은 종가 확정 전");
    // 80거래일 미만: 처음부터 시작하면 앞 79일은 판단 안 함
    const early = BC.btMa60Days(cs, "20230101", TODAY, false);
    assert.strictEqual(early[0].date, cs[79].date);
    // 액면분할처럼 종가가 반으로 떨어진 날은 뺀다
    const split = cs.map((c, i) => (i === 400 ? { ...c, close: c.close / 2 } : c));
    const sd = BC.btMa60Days(split, start, TODAY, false);
    assert.ok(!sd.some((d) => d.date === cs[399].date || d.date === cs[400].date));
  });
  await test("집계 — 건수·승률·평균·중앙값·차이", () => {
    const fake = [
      { down7: true, chg: 1, ret: 0.77, move: 1 }, { down7: true, chg: -2, ret: -2.2, move: 2 }, { down7: true, chg: 3, ret: 2.7, move: 3 },
      { down7: false, chg: 0.1, ret: -0.13, move: 0.1 }, { down7: false, chg: 0.5, ret: 0.27, move: 0.5 },
    ];
    const s = BC.btMa60Stats(fake);
    assert.strictEqual(s.all.n, 5); assert.strictEqual(s.down7.n, 3); assert.strictEqual(s.notDown7.n, 2);
    assert.ok(Math.abs(s.down7.win - 200 / 3) < 1e-9); assert.strictEqual(s.notDown7.win, 50);
    assert.strictEqual(s.down7.chgMedian, 1); assert.ok(Math.abs(s.down7.chgMean - 2 / 3) < 1e-9);
    assert.ok(Math.abs(s.notDown7.chgMedian - 0.3) < 1e-9);
    assert.ok(Math.abs(s.diff.chgMean - (2 / 3 - 0.3)) < 1e-9);
    assert.strictEqual(s.down7.few, true);
    assert.strictEqual(BC.btMa60Stats(fake.filter((d) => d.down7)).diff, null);
  });

  // ==== 입력
  await test("입력 — 기본 36개월·30초, 틀린 값은 error", () => {
    assert.deepStrictEqual(opt({ codes: "900001,900001, 900002" }), { codes: ["900001", "900002"], months: 36, budgetMs: 30000 });
    for (const q of [{}, { codes: "12345" }, { codes: "900001", months: "5" }, { codes: "900001", months: "37" }, { codes: "900001", months: "1.5" },
      { codes: "900001", budget: "4" }, { codes: Array.from({ length: 21 }, (_, i) => String(900100 + i)).join(",") }])
      assert.ok(parseMa60Query(q).error, JSON.stringify(q));
  });

  // ==== 서버 실행
  await test("서버 — 화면 계산(btMa60Days·btMa60Stats)과 같은 결과", async () => {
    const { out } = await runAll({ codes: CODES.join(","), months: "24" });
    assert.strictEqual(out.status, "ok");
    const st = "20241203", fr = "20240603";
    assert.strictEqual(out.params.start, st);
    const all = CODES.flatMap((c) => BC.btMa60Days(mk.daily(c, fr, TODAY).candles, st, TODAY, BC.isEtfName(names[c])));
    const want = BC.btMa60Stats(all);
    assert.strictEqual(out.stats.all.n, want.all.n);
    for (const g of ["all", "down7", "notDown7"]) for (const k of ["win", "chgMean", "chgMedian", "retMean"])
      assert.ok(Math.abs(out.stats[g][k] - want[g][k]) < 0.002, g + k);
    assert.strictEqual(out.perCode["900001"].n + out.perCode["900002"].n + out.perCode["900004"].n, want.all.n);
  });
  await test("서버 — 시간 넘으면 continue, 다시 부르면 받은 종목은 건너뜀", async () => {
    const codes = Array.from({ length: 12 }, (_, i) => String(900001 + i)).join(",");
    const r = await runAll({ codes, budget: "10" });
    assert.ok(r.n >= 3, "부른 횟수 " + r.n);
    assert.strictEqual(r.daily, 12, "종목마다 일봉은 한 번만");
    assert.strictEqual(r.out.status, "ok"); assert.strictEqual(r.out.progress.stocksDone, 12);
    // 다 받은 뒤에는 KIS를 부르지 않는다
    const x = fakeDeps({ store: r.store });
    const again = await runServerMa60(x.d, opt({ codes }));
    assert.strictEqual(x.log.daily.length, 0); assert.strictEqual(again.progress.kisCalls, 0);
    assert.deepStrictEqual(again.stats, r.out.stats);
  });
  await test("서버 — 일봉 호출 사이 200ms, 하루 결과 묶음은 하루 만료", async () => {
    const x = fakeDeps();
    await runServerMa60(x.d, opt({ codes: "900001,900002" }));
    const gap = x.log.starts[1] - x.log.starts[0];
    assert.strictEqual(gap, 14 * 150 + 13 * 120 + BC.BT_GAP);
    const sets = x.log.set.filter((s) => s.k.startsWith("dash_btr7_"));
    assert.strictEqual(sets.length, 2); assert.ok(sets.every((s) => s.ex === BT7_TTL));
  });
  await test("서버 — 일봉 실패·구간 빠짐은 partial, 저장 안 함", async () => {
    const x = fakeDeps({ failCodes: ["900002"], partCodes: ["900004"] });
    const out = await runServerMa60(x.d, opt({ codes: CODES.join(",") }));
    assert.strictEqual(out.status, "partial");
    assert.deepStrictEqual(out.failed.daily, ["900002", "900004"]);
    assert.ok(![...x.store.keys()].some((k) => k.includes("900002") || k.includes("900004")));
  });
  await test("서버 — 잠금이 잡혀 있으면 busy, KV 없으면 이어 받기 안내", async () => {
    const store = new Map([[BT_LOCK.key, "1"]]);
    const b = await runServerMa60(fakeDeps({ store }).d, opt({ codes: "900001" }));
    assert.strictEqual(b.status, "busy");
    const codes = Array.from({ length: 6 }, (_, i) => String(900001 + i)).join(",");
    const n = await runServerMa60(fakeDeps({ hasKv: false }).d, opt({ codes, budget: "5" }));
    assert.strictEqual(n.status, "continue"); assert.ok(/저장소\(KV\)가 없어/.test(n.msg));
  });
  await test("응답에 사라·팔라 문구 없음", async () => {
    const { out } = await runAll({ codes: "900001" });
    assert.ok(!/사라|팔라|매수하세요|매도하세요/.test(JSON.stringify(out)));
  });
  console.log(`\n${pass}개 통과`);
})().catch((e) => { console.error(e); process.exit(1); });
