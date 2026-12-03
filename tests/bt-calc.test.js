// 과거 검증 공용 계산(bt-calc.js)으로 옮긴 뒤에도 화면 결과가 그대로인지 본다. 실행: node tests/bt-calc.test.js
// 옮기기 직전 커밋(ffe8967)의 index.html과 지금 index.html에서 runBacktest·renderBacktest를 꺼내(tests/bt-screen.js),
// 같은 가짜 시세(tests/bt-fake.js)로 각각 돌려 판정된 날·요약·화면 HTML·KIS 호출 순서를 비교한다(네트워크 없음)
const assert = require("assert");
const BC = require("../bt-calc.js");
const { makeMarket } = require("./bt-fake.js");

const { oldHtml, newHtml, extract, sandbox, SHARED, OLD_ONLY, TODAY } = require("./bt-screen.js");

let pass = 0;
async function test(label, fn) { await fn(); pass++; console.log("통과:", label); }

(async () => {
  await test("비용 — btCost = 화면 tradeCost(계좌 없음), isEtfName 같음", () => {
    const f = new Function("isEtfName", extract(newHtml, "acctFee") + "\n" + extract(newHtml, "tradeCost") + "\nreturn tradeCost;")(BC.isEtfName);
    const oldEtf = new Function(extract(oldHtml, "ETF_KW") + "\n" + extract(oldHtml, "isEtfName") + "\nreturn isEtfName;")();
    for (const name of ["가짜전자", "가짜ETF", "kodex 가짜", "", undefined]) {
      assert.strictEqual(BC.isEtfName(name), oldEtf(name));
      for (const amt of [0, 1, 9870, 123456.7, 5e7]) for (const sell of [true, false])
        assert.strictEqual(BC.btCost(amt, sell, BC.isEtfName(name)), f(amt, sell, "", name));
    }
  });

  const names = { "900001": "가짜하나", "900002": "가짜둘", "900004": "가짜ETF" };
  const watch = Object.keys(names).map((code) => ({ code, name: names[code] }));
  const mk = makeMarket({ names, lateDates: ["20261119"], failRate: 0.01, last: TODAY });
  const NEW_EXTRA = {}; for (const k of Object.keys(BC)) NEW_EXTRA[k] = BC[k];

  for (const race of [null, { on: true, stop: 2, rr: 1, fee: 0.015, tax: 0.2 }, { on: true, stop: 1, rr: 2, fee: 0.0016, tax: 0.18 }]) {
    const raceP = race || { ...BC.BR_DEFAULT };
    const tag = race ? `경주 켬(손절 ${race.stop}%, ×${race.rr})` : "경주 끔";
    const o = sandbox(oldHtml, [...OLD_ONLY, ...SHARED], {}, mk, raceP, watch.map((s) => ({ ...s })));
    const n = sandbox(newHtml, SHARED, NEW_EXTRA, mk, raceP, watch.map((s) => ({ ...s })));
    for (const round of ["처음(캐시 없음)", "두 번째(캐시 있음)"]) {
      o.calls.length = 0; n.calls.length = 0;
      await o.api.run(); await n.api.run();
      await test(`${tag} ${round} — 판정된 날·안내 문구 같음`, () => {
        assert.ok(o.api.last.days.length > 50, "판정된 날이 너무 적음 " + o.api.last.days.length);
        assert.deepStrictEqual(n.api.last.days, o.api.last.days);
        assert.strictEqual(n.api.last.info, o.api.last.info);
      });
      await test(`${tag} ${round} — KIS 호출 순서·캐시 같음`, () => {
        assert.deepStrictEqual(n.calls, o.calls);
        assert.deepStrictEqual([...n.store.entries()], [...o.store.entries()]);
      });
      await test(`${tag} ${round} — 판정 카드 요약 같음`, () => {
        assert.deepStrictEqual(n.env.saved, o.env.saved);
      });
      await test(`${tag} ${round} — 화면 HTML 같음(매도 시점 3가지)`, () => {
        for (const k of ["ret", "retN", "retS"]) assert.strictEqual(n.api.render(k), o.api.render(k), k);
      });
    }
    if (race) await test(`${tag} — 먼저 닿은 쪽이 실제로 계산됨`, () => {
      const d = n.api.last.days;
      assert.ok(d.some((x) => x.race && x.race.hit === "target") && d.some((x) => x.race && x.race.hit === "stop"));
    });
  }
  await test("가짜 시세가 늦게 연 날·실패한 날·손절 걸린 날을 실제로 거침", () => {
    const n = sandbox(newHtml, SHARED, NEW_EXTRA, mk, { ...BC.BR_DEFAULT }, watch);
    return n.api.run().then(() => {
      const info = n.api.last.info;
      assert.ok(/받지 못한 날 \d+건/.test(info), info);
      assert.ok(n.calls.some((q) => q.includes("date=20261119&hour=103000")), "늦게 연 날 10:30 다시 받기");
      assert.ok(!/시초가 손절 걸린 날 0건/.test(info), info);
    });
  });

  console.log(`\n모두 통과 ${pass}개`);
})().catch((e) => { console.error("실패:", e.message); process.exit(1); });
