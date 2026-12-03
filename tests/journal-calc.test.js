// 매매 기록 계산(journal-calc.js) 단위 테스트. 실행: node tests/journal-calc.test.js
// 계좌·종목·금액은 가짜 값만 쓴다
const assert = require("assert");
const J = require("../journal-calc.js");

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };
const f = (date, side, qty, price, code = "000001", acct = "가") => ({ acct, date, code, name: "가짜" + code, side, qty, amt: qty * price });
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const COST = () => ({ fee: 0.001, tax: 0.002 });

t("0에서 시작해 0으로 돌아오면 끝난 건 1개", () => {
  const ps = J.jrGroup([f("20260105", "buy", 10, 1000), f("20260110", "sell", 10, 1100)], { cost: COST, bal: {} });
  assert.strictEqual(ps.length, 1);
  const p = ps[0];
  assert.strictEqual(p.status, "closed");
  assert.strictEqual(p.id, "가|000001|20260105");
  assert.strictEqual(p.exitDate, "20260110");
  assert.strictEqual(p.holdDays, 5);
  near(p.realized, (1100 * (1 - 0.003) - 1000 * 1.001) * 10); // 실현손익 공식 그대로
  near(p.realizedPct, p.realized / (1000 * 10 * 1.001) * 100);
  assert.strictEqual(p.qtyMismatch, undefined);
});

t("나눠 사고 나눠 팔기: 평균가 기준 손익, 다시 사면 새 건", () => {
  const ps = J.jrGroup([
    f("20260105", "buy", 10, 1000), f("20260106", "buy", 10, 2000), // 평균 1500
    f("20260107", "sell", 5, 1800), f("20260108", "sell", 15, 1200),
    f("20260201", "buy", 3, 1000),
  ], { cost: () => ({ fee: 0, tax: 0 }), bal: { "가|000001": { qty: 3 } }, today: "20260210" });
  assert.strictEqual(ps.length, 2);
  near(ps[0].realized, (1800 - 1500) * 5 + (1200 - 1500) * 15);
  assert.strictEqual(ps[0].avgBuy, 1500);
  assert.strictEqual(ps[1].status, "open");
  assert.strictEqual(ps[1].id, "가|000001|20260201");
  assert.strictEqual(ps[1].openQty, 3);
  assert.strictEqual(ps[1].holdDays, 9);
  assert.strictEqual(ps[1].qtyMismatch, false);
});

t("일부만 팔면 건은 open, 판 몫은 부분 청산 줄", () => {
  const ps = J.jrGroup([f("20260105", "buy", 10, 1000), f("20260110", "sell", 4, 1100)], { cost: () => ({ fee: 0, tax: 0 }), bal: { "가|000001": { qty: 6 } } });
  assert.strictEqual(ps.length, 1);
  assert.strictEqual(ps[0].status, "open");
  assert.ok(ps[0].partial);
  assert.strictEqual(ps[0].openQty, 6);
  near(ps[0].realized, 400);
});

t("같은 날 사고팔기(당일 매매)는 산 뒤 판 것으로 본다", () => {
  const ps = J.jrGroup([f("20260105", "sell", 5, 1100), f("20260105", "buy", 5, 1000)], { cost: () => ({ fee: 0, tax: 0 }), bal: {} });
  assert.strictEqual(ps.length, 1);
  assert.strictEqual(ps[0].status, "closed");
  near(ps[0].realized, 500);
});

t("조회 범위 앞부터 보유: 잔고에 맞춰 시작 기록 없음, 손익 계산 안 함", () => {
  const ps = J.jrGroup([f("20260105", "sell", 4, 1100)], { cost: COST, bal: { "가|000001": { qty: 6 } } });
  assert.strictEqual(ps.length, 1);
  const p = ps[0];
  assert.ok(p.startUnknown);
  assert.strictEqual(p.startQty, 10);
  assert.strictEqual(p.id, "가|000001|~20260105");
  assert.strictEqual(p.realized, null);
  assert.strictEqual(p.openQty, 6);
});

t("체결 없이 잔고에만 있는 종목도 건으로 보인다", () => {
  const ps = J.jrGroup([], { bal: { "나|000002": { qty: 7, name: "가짜2" } } });
  assert.strictEqual(ps.length, 1);
  assert.strictEqual(ps[0].id, "나|000002|~");
  assert.strictEqual(ps[0].name, "가짜2");
  assert.strictEqual(ps[0].openQty, 7);
});

t("수량 안 맞음: 잔고가 체결보다 적음 / 잔고에 없음", () => {
  const a = J.jrGroup([f("20260105", "buy", 10, 1000)], { bal: { "가|000001": { qty: 3 } } });
  assert.strictEqual(a[0].qtyMismatch, true);
  const b = J.jrGroup([f("20260105", "buy", 10, 1000)], { bal: {} });
  assert.strictEqual(b[0].qtyMismatch, true);
  const c = J.jrGroup([f("20260105", "buy", 10, 1000)], { bal: null }); // 잔고 안 받음 → 검사 안 함
  assert.strictEqual(c[0].qtyMismatch, false);
});

t("계좌가 다르면 따로 건", () => {
  const ps = J.jrGroup([f("20260105", "buy", 1, 1000, "000001", "가"), f("20260105", "buy", 1, 1000, "000001", "나")], {});
  assert.deepStrictEqual(ps.map((p) => p.id).sort(), ["가|000001|20260105", "나|000001|20260105"]);
});

t("기록 붙이기: 같은 id / 시작 모름 건 ← 이전 날짜 기록 / ~날짜 기록 ← 그 날을 품은 건", () => {
  const ps = J.jrGroup([f("20260301", "sell", 2, 1100)], { bal: { "가|000001": { qty: 8 } } }); // 가|000001|~20260301
  const notes = [{ id: "가|000001|20260105", thesis: "옮긴 기록" }, { id: "가|000001|20260401", thesis: "더 늦음" }];
  const m1 = J.jrMatch(ps, notes);
  assert.strictEqual(m1.map["가|000001|~20260301"].thesis, "옮긴 기록");
  assert.deepStrictEqual(m1.orphans.map((x) => x.id), ["가|000001|20260401"]);

  const ps2 = J.jrGroup([f("20260105", "buy", 10, 1000), f("20260301", "sell", 2, 1100)], { bal: { "가|000001": { qty: 8 } } });
  const m2 = J.jrMatch(ps2, [{ id: "가|000001|~20260301", thesis: "범위 넓히기 전" }]);
  assert.strictEqual(m2.map["가|000001|20260105"].thesis, "범위 넓히기 전");
  assert.strictEqual(m2.orphans.length, 0);

  const m3 = J.jrMatch(ps2, [{ id: "가|000001|20260105", deletedAt: "x" }]); // 툼스톤은 안 붙음
  assert.strictEqual(m3.map["가|000001|20260105"], undefined);
});

t("월별 복기: 그 달에 판 건 수·승패·손익·가장 많은 실수", () => {
  const ps = J.jrGroup([
    f("20260105", "buy", 10, 1000, "000001"), f("20260120", "sell", 10, 1100, "000001"),
    f("20260105", "buy", 10, 1000, "000002"), f("20260125", "sell", 5, 900, "000002"), f("20260205", "sell", 5, 1200, "000002"),
  ], { cost: () => ({ fee: 0, tax: 0 }) });
  const notes = { [ps[0].id]: { mistakes: ["늦은 손절"] }, [ps[1].id]: { mistakes: ["늦은 손절", "한도 초과"] } };
  const ms = J.jrMonthly(ps, notes);
  assert.deepStrictEqual(ms.map((m) => m.ym), ["2026-02", "2026-01"]);
  const jan = ms[1];
  assert.strictEqual(jan.n, 2); assert.strictEqual(jan.win, 1); assert.strictEqual(jan.lose, 1);
  near(jan.pnl, 1000 - 500);
  assert.deepStrictEqual(jan.top, ["늦은 손절"]);
  assert.strictEqual(ms[0].n, 1); near(ms[0].pnl, 1000);
});

t("최대 손실/이익: 보유 기간 일봉만, 기준가 대비 %", () => {
  const cs = [
    { date: "20260102", low: 500, high: 5000 }, // 보유 전 — 빠짐
    { date: "20260105", low: 950, high: 1050 },
    { date: "20260106", low: 900, high: 1200 },
    { date: "20260110", low: 980, high: 1100 },
  ];
  const e = J.jrExcursion(cs, "20260105", "20260110", 1000);
  assert.strictEqual(e.low, 900); assert.strictEqual(e.lowAt, "20260106");
  assert.strictEqual(e.high, 1200);
  const p = J.jrExcPct(e);
  near(p.loss, -10); near(p.gain, 20);
  assert.strictEqual(J.jrExcursion([], "20260105", "20260110", 1000), null);
});

console.log(`\n${n}개 통과`);
