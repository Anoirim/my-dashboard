// 시초가 판정 공용 파일(op-judge.js) 단위 테스트. 실행: node tests/op-judge.test.js
// 공용 파일로 옮기기 전 index.html(커밋 26907f8)의 opJudge·longDownTrend·OP_RULES와 같은 결과인지 비교한다
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { execSync } = require("child_process");
const { OP_RULES, opJudge, longDownTrend } = require("../op-judge.js");

const BASE = "26907f8"; // 옮기기 직전 커밋
const oldHtml = execSync(`git show ${BASE}:index.html`, { cwd: path.join(__dirname, ".."), encoding: "utf8", maxBuffer: 1 << 26 });
function extract(name) {
  const fn = oldHtml.indexOf(`\nfunction ${name}(`);
  if (fn >= 0) {
    let i = oldHtml.indexOf("{", fn), depth = 0;
    for (; i < oldHtml.length; i++) {
      if (oldHtml[i] === "{") depth++;
      else if (oldHtml[i] === "}" && --depth === 0) break;
    }
    return oldHtml.slice(fn + 1, i + 1);
  }
  const c = oldHtml.indexOf(`\nconst ${name}=`);
  if (c < 0) throw new Error(`${name}을 옛 index.html에서 찾지 못함`);
  let i = oldHtml.indexOf("{", c), depth = 0; // 여러 줄 객체
  for (; i < oldHtml.length; i++) {
    if (oldHtml[i] === "{") depth++;
    else if (oldHtml[i] === "}" && --depth === 0) break;
  }
  return oldHtml.slice(c + 1, i + 2);
}
const old = new Function(["OP_RULES", "opJudge", "longDownTrend"].map(extract).join("\n") + "\nreturn {OP_RULES,opJudge,longDownTrend};")();

let pass = 0;
function test(label, fn) { fn(); pass++; console.log("통과:", label); }

// 09:00~09:30 31개 1분봉. path는 각 봉 종가(시초가 = o)
function bars(o, closes, h = "09", wick = 0) {
  let prev = o;
  return closes.map((c, i) => {
    const t = h + String(i).padStart(2, "0") + "00";
    const b = { time: t, open: prev, high: Math.max(prev, c) + wick, low: Math.min(prev, c) - wick, close: c };
    prev = c; return b;
  });
}
const line = (a, b, n) => Array.from({ length: n }, (_, i) => a + (b - a) * (i + 1) / n);

test("OP_RULES 문구가 옮기기 전과 같음", () => assert.deepStrictEqual(OP_RULES, old.OP_RULES));

const cases = {
  "1번 변동 없음": [bars(10000, line(10000, 10050, 31)), 1],
  "2번 상승 후 시초가 아래": [bars(10000, [...line(10000, 10400, 15), ...line(10400, 9900, 16)]), 2],
  "3번 상승 후 시초가 위": [bars(10000, [...line(10000, 10400, 15), ...line(10400, 10150, 16)]), 3],
  "4번 하락 후 시초가 못 넘음": [bars(10000, [...line(10000, 9600, 15), ...line(9600, 9950, 16)]), 4],
  "5번 하락 후 시초가 돌파": [bars(10000, [...line(10000, 9600, 15), ...line(9600, 10200, 16)]), 5],
  "곧장 하락 = 2번": [bars(10000, line(10000, 9700, 31)), 2],
  "곧장 상승 = 5번": [bars(10000, line(10000, 10300, 31)), 5],
};
for (const [label, [cs, rule]] of Object.entries(cases)) {
  test(label, () => {
    const r = opJudge(cs, 1);
    assert.strictEqual(r.rule, rule);
    assert.deepStrictEqual(r, old.opJudge(cs, 1));
  });
}
test("늦게 연 날(10시) — 10:00~10:30으로 판정, late 표시", () => {
  const cs = bars(10000, [...line(10000, 10400, 15), ...line(10400, 10150, 16)], "10");
  const r = opJudge(cs, 1);
  assert.strictEqual(r.late, true); assert.strictEqual(r.t1, "103000"); assert.strictEqual(r.rule, 3);
  assert.deepStrictEqual(r, old.opJudge(cs, 1));
});
test("30분이 다 차지 않음 → ready false, rule 없음", () => {
  const cs = bars(10000, line(10000, 10300, 10));
  const r = opJudge(cs, 1);
  assert.strictEqual(r.ready, false); assert.strictEqual(r.rule, undefined);
  assert.deepStrictEqual(r, old.opJudge(cs, 1));
});
test("분봉 없음 → null", () => { assert.strictEqual(opJudge([], 1), null); assert.strictEqual(old.opJudge([], 1), null); });

// 무작위 1분봉 3000개 날짜로 옛 판정과 비교(변동 없음 기준도 바꿔 가며)
let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
test("무작위 3000일 — 옛 opJudge와 결과 같음", () => {
  for (let k = 0; k < 3000; k++) {
    const o = 1000 + Math.round(rnd() * 100000);
    let p = o; const cl = [];
    const n = rnd() < 0.05 ? 1 + Math.floor(rnd() * 30) : 31;
    for (let i = 0; i < n; i++) { p = Math.max(1, Math.round(p * (1 + (rnd() - 0.5) * 0.02))); cl.push(p); }
    const cs = bars(o, cl, rnd() < 0.1 ? "10" : "09", Math.round(rnd() * o * 0.002));
    const flat = [0.5, 1, 1.5, 2][k % 4];
    assert.deepStrictEqual(opJudge(cs, flat), old.opJudge(cs, flat), `case ${k}`);
  }
});
test("무작위 2000개 종가 — 옛 longDownTrend와 결과 같음", () => {
  for (let k = 0; k < 2000; k++) {
    const n = 60 + Math.floor(rnd() * 80);
    let p = 10000; const cl = [];
    const drift = (rnd() - 0.5) * 0.01;
    for (let i = 0; i < n; i++) { p = p * (1 + drift + (rnd() - 0.5) * 0.03); cl.push(p); }
    const price = rnd() < 0.5 ? undefined : p * (0.9 + rnd() * 0.2);
    assert.deepStrictEqual(longDownTrend(cl, price), old.longDownTrend(cl, price), `case ${k}`);
  }
});
test("longDownTrend — 80개 미만 null, 꾸준한 하락은 down", () => {
  assert.strictEqual(longDownTrend(line(100, 50, 79)), null);
  assert.strictEqual(longDownTrend(line(100, 50, 120)).down, true);
  assert.strictEqual(longDownTrend(line(50, 100, 120)).down, false);
});

// 화면이 쓰는 전역 이름이 그대로 남는지: index.html이 op-judge.js를 먼저 불러오고, 옮긴 선언이 중복되지 않음
test("index.html — op-judge.js를 인라인 스크립트보다 먼저 불러오고 같은 선언을 다시 하지 않음", () => {
  const h = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  const src = h.indexOf('<script src="op-judge.js"></script>'), inline = h.indexOf("<script>");
  assert.ok(src > 0 && src < inline);
  for (const n of ["function opJudge(", "function longDownTrend(", "const OP_RULES="]) assert.ok(!h.includes(n), n);
});

console.log(`\n${pass}개 통과`);
