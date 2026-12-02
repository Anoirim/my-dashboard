// 과거 검증 "손절·목표 먼저 닿은 쪽" 계산 단위 테스트. 실행: node tests/bt-race.test.js
// index.html의 인라인 스크립트에서 순수 계산 함수만 꺼내 실행한다(화면·KIS 호출 없음)
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");

// "function 이름(" 또는 "const 이름=" 으로 시작하는 최상위 선언을 괄호 짝으로 잘라낸다
function extract(name) {
  const fn = html.indexOf(`\nfunction ${name}(`);
  if (fn >= 0) {
    let i = html.indexOf("{", fn), depth = 0;
    for (; i < html.length; i++) {
      if (html[i] === "{") depth++;
      else if (html[i] === "}" && --depth === 0) break;
    }
    return html.slice(fn + 1, i + 1);
  }
  const c = html.indexOf(`\nconst ${name}=`);
  if (c < 0) throw new Error(`${name}을 index.html에서 찾지 못함`);
  return html.slice(c + 1, html.indexOf("\n", c + 1));
}

const names = ["BT_MIN_N", "BR_DEFAULT", "BR_VI_GAP_MIN", "BR_LIMIT_NEAR", "BR_SKIP", "brMin",
  "btSkipCause", "btRace", "btRaceRet", "btBreakeven", "btRaceStats"];
const api = new Function(names.map(extract).join("\n") + `\nreturn {${names.join(",")}};`)();
const { btRace, btRaceRet, btBreakeven, btRaceStats, btSkipCause } = api;

let pass = 0;
function test(label, fn) { fn(); pass++; console.log("통과:", label); }
const bar = (time, open, high, low, close) => ({ time, open, high, low, close });
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} ≠ ${b}`);

// ==== 먼저 닿은 쪽
test("목표가 먼저", () => {
  const r = btRace([bar("093100", 100, 101, 99.5, 100.5), bar("093200", 100.5, 102.1, 100.2, 102)], 100, 98, 102, "093000", 70);
  assert.strictEqual(r.hit, "target"); assert.strictEqual(r.time, "093200"); near(r.x, 1.02);
});
test("손절가 먼저 (건너뜀 없음)", () => {
  const r = btRace([bar("093100", 100, 100.5, 97.9, 98.2), bar("093200", 98.2, 103, 98, 102.5)], 100, 98, 102, "093000", 70);
  assert.strictEqual(r.hit, "stop"); near(r.x, 0.98); assert.strictEqual(r.skip, null);
});
test("한 분봉 안에서 둘 다 → both", () => {
  const r = btRace([bar("093100", 100, 102.5, 97.5, 100)], 100, 98, 102, "093000", 70);
  assert.strictEqual(r.hit, "both"); assert.strictEqual(r.x, null);
});
test("봉 시가가 이미 손절가 아래면 범위가 목표까지 닿아도 손절 먼저", () => {
  const r = btRace([bar("093100", 97, 103, 96.5, 102)], 100, 98, 102, "093000", 70);
  assert.strictEqual(r.hit, "stop"); near(r.x, 0.97);
});
test("봉 시가가 이미 목표가 위면 목표 먼저(목표가로 셈)", () => {
  const r = btRace([bar("093100", 103, 103.5, 97, 98)], 100, 98, 102, "093000", 70);
  assert.strictEqual(r.hit, "target"); near(r.x, 1.02);
});
test("둘 다 안 닿음", () => {
  const r = btRace([bar("093100", 100, 101, 99, 100), bar("153000", 100, 100.2, 99.8, 100.1)], 100, 98, 102, "093000", 70);
  assert.strictEqual(r.hit, "none");
});

// ==== 건너뜀 판정 (모두 추정)
test("직전 봉과 1분 간격 갭 → 그 밖의 갭", () => {
  const r = btRace([bar("093100", 99, 99, 98.5, 98.6), bar("093200", 97.5, 97.8, 97, 97.2)], 100, 98, 102, "093000", 70);
  assert.strictEqual(r.hit, "stop"); assert.strictEqual(r.skip, "gap"); near(r.x, 0.975);
});
test("직전 체결과 2분 이상 빈 뒤 갭 → VI 추정", () => {
  const r = btRace([bar("100000", 99, 99, 98.5, 98.6), bar("100300", 95, 95.5, 94, 95)], 100, 98, 102, "093000", 70);
  assert.strictEqual(r.skip, "vi");
});
test("하한가 근처 시가 → 하한가 추정 (VI보다 우선)", () => {
  const r = btRace([bar("093100", 99, 99, 98.5, 98.6), bar("100500", 70.2, 70.2, 70.2, 70.2)], 100, 98, 102, "093000", 70);
  assert.strictEqual(r.skip, "limit");
});
test("15:20 뒤 갭 → 장 마감 동시호가", () => {
  assert.strictEqual(btSkipCause(bar("153000", 96, 96, 96, 96), "151900", 70), "close");
});
test("전날 종가 모르면 하한가 추정 안 함", () => {
  assert.strictEqual(btSkipCause(bar("093100", 60, 60, 60, 60), "093000", 0), "gap");
});
test("손절가와 시가가 같으면 건너뜀 아님", () => {
  const r = btRace([bar("093100", 98, 98.5, 97.5, 98)], 100, 98, 102, "093000", 70);
  assert.strictEqual(r.hit, "stop"); assert.strictEqual(r.skip, null);
});

// ==== 비용·손익분기 승률
test("비용 0이면 손익분기 = 1/(1+R)", () => {
  const w = btRaceRet(1.02, 0, 0, false), l = btRaceRet(0.98, 0, 0, false);
  near(btBreakeven(w, l), 50);
  near(btBreakeven(btRaceRet(1.04, 0, 0, false), l), 100 / 3);
});
test("수수료·거래세 수익률 공식", () => {
  // (1.02×(1−0.00015−0.002) − 1.00015) ÷ 1.00015
  near(btRaceRet(1.02, 0.015, 0.2, false), (1.02 * (1 - 0.00015 - 0.002) - 1.00015) / 1.00015 * 100);
  near(btRaceRet(1.02, 0.015, 0.2, true), (1.02 * (1 - 0.00015) - 1.00015) / 1.00015 * 100); // ETF 거래세 면제
});
test("메모 예시: 위험 폭 1.6%, 1R, 왕복 약 0.23% → 약 57%", () => {
  const w = btRaceRet(1.016, 0.015, 0.2, false), l = btRaceRet(0.984, 0.015, 0.2, false);
  const be = btBreakeven(w, l);
  assert.ok(be > 56 && be < 58, String(be));
});
test("목표에 닿아도 비용을 못 넘으면 null", () => {
  assert.strictEqual(btBreakeven(btRaceRet(1.001, 0.015, 0.2, false), btRaceRet(0.999, 0.015, 0.2, false)), null);
});

// ==== 집계
test("집계: 목표·손절·안 닿음·같은 분봉·건너뜀", () => {
  const p = { stop: 2, rr: 1, fee: 0, tax: 0 };
  const days = [
    { race: { hit: "target", x: 1.02 }, closeX: 1.01 },
    { race: { hit: "target", x: 1.02 }, closeX: 1.01 },
    { race: { hit: "stop", x: 0.97, skip: "vi" }, closeX: 0.96 },
    { race: { hit: "none", x: null }, closeX: 1.005 },
    { race: { hit: "both", x: null }, closeX: 1 },
    { closeX: 1 }, // 경주를 못 한 날(분봉 실패)은 빠진다
  ];
  const s = btRaceStats(days, p);
  assert.strictEqual(s.n, 5); assert.strictEqual(s.target, 2); assert.strictEqual(s.stop, 1);
  assert.strictEqual(s.none, 1); assert.strictEqual(s.both, 1); assert.strictEqual(s.skipN, 1); assert.strictEqual(s.skip.vi, 1);
  near(s.win, 200 / 3); near(s.be, 50);
  near(s.mean, (2 + 2 - 3 + 0.5) / 4, 1e-9); // 같은 분봉 둘 다는 평균에서 뺀다
});

console.log(`\n${pass}개 통과`);
