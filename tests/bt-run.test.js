// 서버 과거 검증(lib/bt-run.js, action=backtest) 단위 테스트. 실행: node tests/bt-run.test.js
// KIS·KV·시계는 가짜(deps). 시세는 tests/bt-fake.js(실제 종목 아님). 화면 결과와 같은지는 tests/bt-screen.js로 화면 코드를 돌려 비교한다
const assert = require("assert");
const BC = require("../bt-calc.js");
const { parseBacktestQuery, runServerBacktest, monthsBack, BT_TTL, BT_LOCK } = require("../lib/bt-run.js");
const { makeMarket } = require("./bt-fake.js");
const { newHtml, sandbox, SHARED, TODAY } = require("./bt-screen.js");

let pass = 0;
async function test(label, fn) { await fn(); pass++; console.log("통과:", label); }

const names = { "900001": "가짜하나", "900002": "가짜둘", "900004": "가짜ETF" };
const CODES = Object.keys(names);
const mk = makeMarket({ names, lateDates: ["20261119"], failRate: 0.01, last: TODAY });

// 가짜 deps. 시계는 sleep과 KIS 호출 지연(lat ms)만큼 간다. store는 KV(값은 문자열)
function fakeDeps({ hasKv = true, store = new Map(), lat = 150, market = mk, dailyFail = [] } = {}) {
  const log = { minute: [], daily: 0, set: [], mget: 0, starts: [] };
  let clock = 0;
  const d = {
    hasKv,
    kvMget: async (keys) => { log.mget++; return keys.map((k) => (store.has(k) ? store.get(k) : null)); },
    kvSet: async (k, v, ex) => { store.set(k, v); log.set.push({ k, ex }); },
    kvLock: async (k) => { if (store.has(k)) return false; store.set(k, "1"); return true; },
    kvDel: async (k) => { store.delete(k); },
    getDaily: async (code, from, to) => { log.daily++; log.starts.push(clock); clock += lat * 6; return dailyFail.includes(code) ? { name: null, candles: [] } : market.daily(code, from, to); },
    getMinutes: async (code, date, hour, count) => { log.minute.push(`${code}_${date}_${hour}`); log.starts.push(clock); clock += lat; return market.minute(code, date, hour, count); },
    sleep: async (ms) => { clock += ms; },
    today: () => TODAY,
    now: () => clock,
  };
  return { d, log, store };
}
const opt = (q) => { const o = parseBacktestQuery(q); assert.ok(!o.error, o.error); return o; };
// 끝날 때까지 같은 주소로 다시 부른다(이어 받기). 돌려줌: 마지막 응답과 부른 횟수
async function runAll(q, f) {
  const store = (f && f.store) || new Map(); let out, n = 0, minute = 0;
  do {
    const x = fakeDeps({ ...f, store });
    out = await runServerBacktest(x.d, opt(q)); n++; minute += x.log.minute.length;
  } while (!out.complete && n < 100);
  return { out, n, store, minute };
}
const r3 = (v) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, r3(x)])) : v);

(async () => {
  // ==== 입력 검사
  await test("입력 — 기본값(12개월·flat 1·30초·경주 끔)", () => {
    const o = opt({ codes: "900001, 900002,900001" });
    assert.deepStrictEqual(o, { codes: ["900001", "900002"], months: 12, signal: null, flat: 1, budgetMs: 30000, raceP: null });
  });
  await test("입력 — 경주 켜기와 값", () => {
    const o = opt({ codes: "900001", race: "1", stop: "1.5", rr: "2" });
    assert.deepStrictEqual(o.raceP, { on: true, stop: 1.5, rr: 2, fee: 0.015, tax: 0.2 });
  });
  await test("입력 — 틀린 값은 error", () => {
    const bad = [{}, { codes: "" }, { codes: "12345" }, { codes: "900001;DROP" }, { codes: Array.from({ length: 21 }, (_, i) => String(900100 + i)).join(",") },
      { codes: "900001", months: "0" }, { codes: "900001", months: "25" }, { codes: "900001", months: "1.5" }, { codes: "900001", months: "x" },
      { codes: "900001", signal: "all" }, { codes: "900001", signal: "buy" }, { codes: "900001", flat: "0" }, { codes: "900001", flat: "-1" },
      { codes: "900001", budget: "4" }, { codes: "900001", budget: "31" },
      { codes: "900001", race: "1", stop: "0" }, { codes: "900001", race: "1", rr: "11" }, { codes: "900001", race: "1", fee: "1" }, { codes: "900001", race: "1", tax: "-0.1" }];
    for (const q of bad) assert.ok(parseBacktestQuery(q).error, JSON.stringify(q));
  });
  await test("기간 — 화면 runBacktest와 같은 날짜 계산", () => {
    assert.strictEqual(monthsBack("20261203", 3, 0), "20260903");
    assert.strictEqual(monthsBack("20261203", 12, 0), "20251203");
    assert.strictEqual(monthsBack("20260331", 1, 0), "20260303"); // new Date(2026, 1, 31) = 3월 3일
    const loc = new Date(2026, 11 - 3, 3 - 183); // 화면 계산 그대로
    assert.strictEqual(monthsBack("20261203", 3, -183), loc.toLocaleDateString("sv-SE").replace(/-/g, ""));
  });

  // ==== 화면과 같은 결과
  for (const race of [null, { stop: 2, rr: 1 }]) {
    const tag = race ? "경주 켬" : "경주 끔";
    await test(`${tag} — 서버 요약·집계 = 화면 실행 결과(3종목·3개월)`, async () => {
      const q = { codes: CODES.join(","), months: "3", budget: "30", ...(race ? { race: "1", stop: String(race.stop), rr: String(race.rr) } : {}) };
      const { out } = await runAll(q);
      assert.strictEqual(out.complete, true); assert.strictEqual(out.status, "partial"); // 가짜 시세에 실패한 날이 섞여 있다
      const raceP = race ? { on: true, ...race, fee: 0.015, tax: 0.2 } : { ...BC.BR_DEFAULT };
      const NEW_EXTRA = { ...BC };
      const sc = sandbox(newHtml, SHARED, NEW_EXTRA, mk, raceP, CODES.map((code) => ({ code, name: names[code] })), 3);
      await sc.api.run();
      const days = sc.api.last.days;
      assert.deepStrictEqual(out.stats.summary, r3(sc.env.saved[0]));
      assert.strictEqual(out.progress.days, days.length);
      for (const k of ["ret", "retN", "retS"]) {
        const want = BC.btStats(days.filter((x) => x.rule === 3 || x.rule === 5), k);
        assert.strictEqual(out.stats.sell[k].green.n, want.n); assert.strictEqual(out.stats.sell[k].green.mean, r3(want.mean));
        assert.strictEqual(out.stats.sell[k].all.n, BC.btStats(days, k).n);
      }
      assert.strictEqual(out.stats.sell.retS.red, null); // 화면처럼 손절 보기에서 🔴는 뺀다
      if (race) {
        const want = BC.btRaceStats(days, raceP);
        assert.strictEqual(out.stats.race.groups.all.target, want.target); assert.strictEqual(out.stats.race.groups.all.stop, want.stop);
        assert.strictEqual(out.stats.race.groups.all.win, r3(want.win));
        assert.ok(out.stats.race.breakeven > 50 && out.stats.race.breakevenNoCost === 50);
      } else assert.strictEqual(out.stats.race, null);
      // 받지 못한 날 수도 화면 안내와 같다
      const m = /받지 못한 날 (\d+)건/.exec(sc.api.last.info);
      assert.strictEqual(out.failed.minute, m ? +m[1] : 0);
    });
  }

  // ==== 시간 나누기·이어 받기
  await test("시간 제한 — 5초씩 끊어 부르면 continue → 이어서 → 한 번에 돌린 것과 같은 결과", async () => {
    const q = { codes: CODES.join(","), months: "3", race: "1", budget: "5" };
    const once = await runAll({ ...q, budget: "30" });
    const store = new Map(); let out, n = 0, minuteCalls = 0;
    do {
      const f = fakeDeps({ store });
      out = await runServerBacktest(f.d, opt(q)); n++; minuteCalls += f.log.minute.length;
      if (!out.complete) { assert.strictEqual(out.status, "continue"); assert.strictEqual(out.stats, null); assert.ok(/다시 부르면/.test(out.msg)); }
      assert.ok(out.progress.elapsedMs < 5000 + 8000, "한 번 부를 때 예산 + 하루치를 넘음 " + out.progress.elapsedMs);
    } while (!out.complete && n < 50);
    assert.ok(n > 2, "나눠지지 않음 " + n);
    assert.ok(n > once.n, `${n} vs ${once.n}`);
    assert.deepStrictEqual(out.stats, once.out.stats);
    // 실패한 날(가짜 KIS 오류)만 다시 부르므로 한 번에 돌린 것보다 아주 조금만 많다
    assert.ok(minuteCalls <= once.minute * 1.15, `${minuteCalls} vs ${once.minute}`);
  });
  await test("캐시 — 끝난 뒤 다시 부르면 분봉·일봉을 받지 않음(KV 읽기만)", async () => {
    const store = new Map();
    await runAll({ codes: CODES.join(","), months: "3", race: "1" }, { store, market: makeMarket({ names, last: TODAY }) });
    const f = fakeDeps({ store, market: makeMarket({ names, last: TODAY }) });
    const out = await runServerBacktest(f.d, opt({ codes: CODES.join(","), months: "3", race: "1" }));
    assert.strictEqual(out.status, "ok");
    assert.strictEqual(f.log.minute.length, 0); assert.strictEqual(f.log.daily, 0); assert.strictEqual(out.progress.kisCalls, 0);
    assert.strictEqual(f.log.mget, 1, "KV 읽기 횟수"); // 끝난 종목은 하루 결과 묶음(btr_) 한 번에 읽는다
    // 손절·목표 폭이 다르면 묶음을 쓰지 않고 분봉 캐시로 다시 계산한다(분봉은 다시 받지 않음)
    const g = fakeDeps({ store, market: makeMarket({ names, last: TODAY }) });
    const o2 = await runServerBacktest(g.d, opt({ codes: CODES.join(","), months: "3", race: "1", stop: "3" }));
    assert.ok(g.log.mget > 3); assert.notDeepStrictEqual(o2.stats.race, out.stats.race);
  });
  await test("캐시 키·만료 — dash_ 접두사, 분봉 400일·빈 분봉 7일·일봉 1일", async () => {
    const market = makeMarket({ names, last: TODAY, emptyDates: ["20261110"] });
    const f = fakeDeps({ market });
    await runServerBacktest(f.d, opt({ codes: "900001", months: "1", race: "1" }));
    assert.ok(f.log.set.every((s) => s.k.startsWith("dash_bt")));
    assert.strictEqual(f.log.set.find((s) => s.k === "dash_bt_900001_20261110").ex, BT_TTL.empty);
    assert.strictEqual(f.log.set.find((s) => s.k === "dash_bt_900001_20261111").ex, BT_TTL.min);
    assert.strictEqual(f.log.set.find((s) => s.k.startsWith("dash_btd_900001_")).ex, BT_TTL.daily);
    // 빈 분봉 날은 다음 호출에서 다시 받지 않는다
    const g = fakeDeps({ market, store: f.store });
    await runServerBacktest(g.d, opt({ codes: "900001", months: "1", race: "1" }));
    assert.ok(!g.log.minute.some((m) => m.includes("20261110")));
  });
  await test("실패 표시 — 실패한 날은 10분 표시를 남기고 다음 호출에서 다시 부르지 않음", async () => {
    const market = makeMarket({ names, last: TODAY, failRate: 0.05 });
    const f = fakeDeps({ market });
    const a = await runServerBacktest(f.d, opt({ codes: "900001", months: "1" }));
    assert.ok(a.failed.minute > 0, "가짜 실패가 없음");
    const marks = f.log.set.filter((s) => s.k.startsWith("dash_btf_"));
    assert.strictEqual(marks.length, a.failed.minute + a.failed.stop + a.failed.race); // 손절·경주 분봉 실패도 그날 표시assert.ok(marks.every((s) => s.ex === BT_TTL.fail && BT_TTL.fail === 600));
    const g = fakeDeps({ market, store: f.store });
    const b = await runServerBacktest(g.d, opt({ codes: "900001", months: "1" }));
    assert.strictEqual(g.log.minute.length, 0); assert.deepStrictEqual(b.failed, a.failed);
    assert.ok(![...f.store.keys()].some((k) => k.startsWith("dash_btr_")), "실패가 있는 종목은 묶음을 저장하지 않음");
  });
  await test("KIS 간격 — 연달아 부르는 KIS 호출 사이 200ms 이상", async () => {
    const f = fakeDeps({ lat: 0 });
    await runServerBacktest(f.d, opt({ codes: CODES.join(","), months: "2", race: "1" }));
    const st = f.log.starts;
    assert.ok(st.length > 50);
    for (let i = 1; i < st.length; i++) assert.ok(st[i] - st[i - 1] >= 200, `${i}번째 간격 ${st[i] - st[i - 1]}`);
  });

  // ==== 그 밖
  await test("잠금 — 돌고 있으면 busy, 끝나면 풀림(오류가 나도)", async () => {
    const store = new Map([[BT_LOCK.key, "1"]]);
    const f = fakeDeps({ store });
    const a = await runServerBacktest(f.d, opt({ codes: "900001", months: "1" }));
    assert.strictEqual(a.status, "busy"); assert.strictEqual(f.log.minute.length, 0); assert.strictEqual(f.log.daily, 0);
    store.delete(BT_LOCK.key);
    await runServerBacktest(fakeDeps({ store }).d, opt({ codes: "900001", months: "1" }));
    assert.ok(!store.has(BT_LOCK.key));
    const g = fakeDeps({ store: new Map() }); g.d.getDaily = async () => { throw new Error("가짜 오류"); };
    g.d.kvMget = async () => { throw new Error("가짜 KV 오류"); };
    const b = await runServerBacktest(g.d, opt({ codes: "900001", months: "1" }));
    assert.deepStrictEqual(b.failed.daily, ["900001"]);
  });
  await test("KV 없음 — 짧으면 끝나고, 끊기면 줄이라는 안내", async () => {
    const a = await runServerBacktest(fakeDeps({ hasKv: false }).d, opt({ codes: "900001", months: "1" }));
    assert.strictEqual(a.complete, true); assert.ok(a.stats);
    const b = await runServerBacktest(fakeDeps({ hasKv: false }).d, opt({ codes: CODES.join(","), months: "6", budget: "5" }));
    assert.strictEqual(b.status, "continue"); assert.ok(/줄여/.test(b.msg));
  });
  await test("일봉 실패 — 그 종목만 빠지고 partial", async () => {
    const { out } = await runAll({ codes: CODES.join(","), months: "1" }, { dailyFail: ["900002"], market: makeMarket({ names, last: TODAY }) });
    assert.deepStrictEqual(out.failed.daily, ["900002"]); assert.strictEqual(out.status, "partial"); assert.ok(out.stats);
  });
  await test("신호 고르기 — all과 고른 신호만", async () => {
    const { out } = await runAll({ codes: "900001", months: "2", signal: "down7", race: "1" });
    assert.deepStrictEqual(Object.keys(out.stats.sell.ret), ["all", "down7"]);
    assert.deepStrictEqual(Object.keys(out.stats.race.groups), ["all", "down7"]);
    assert.ok(out.stats.sell.ret.down7 === null || typeof out.stats.sell.ret.down7.vsAll === "number");
  });
  await test("응답 — 주문·지시 문구 없음, 표본 적음 표시", async () => {
    const { out } = await runAll({ codes: "900001", months: "1" });
    const txt = JSON.stringify(out);
    for (const w of ["사라", "팔라", "매수하세요", "매도하세요", "주문하"]) assert.ok(!txt.includes(w), w);
    assert.strictEqual(out.stats.sell.ret.all.few, out.stats.sell.ret.all.n < BC.BT_MIN_N);
  });

  console.log(`\n모두 통과 ${pass}개`);
})().catch((e) => { console.error("실패:", e.stack || e.message); process.exit(1); });
