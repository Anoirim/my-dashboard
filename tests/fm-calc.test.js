// 투자 의견 계산(fm-calc.js) 단위 테스트. 실행: node tests/fm-calc.test.js
// 종목·금액은 가짜 값만 쓴다. 의견 모양은 서버 검사(lib/journal-core.js validateOpinion)를 통과하는 것으로 만든다
const assert = require("assert");
const F = require("../fm-calc.js");
const C = require("../lib/journal-core.js");

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };
const op = (id, extra) => {
  const code = id.split("-")[1];
  const src = {
    id, createdAt: id.slice(0, 4) + "-" + id.slice(4, 6) + "-" + id.slice(6, 8) + "T08:30:00+09:00",
    stock: { code, name: "가짜" + code }, held: "관심", horizon: "단기", direction: "긍정", summary: "거래량이 늘며 공시가 이어지는 중",
    evidence: [{ type: "공시", content: "분기 실적 공시", source: "가짜 공시 사이트", date: "2026-11-01" }],
    counter: ["이미 가격에 반영됐을 수 있음"], confidence: "보통", revisitIf: ["분기 실적 발표"], ...extra,
  };
  const v = C.validateOpinion(src);
  assert.ok(v.ok, v.errors.join(", "));
  return { ...v.opinion, ...(extra && extra.judge ? { judge: extra.judge } : {}) };
};

t("가짜 의견이 서버 검사를 통과하고 다시 볼 날 기본값(단기 7일)", () => {
  assert.strictEqual(op("20261201-000001-1").revisitDate, "2026-12-08");
});

t("상태: 유효 / 기간 지남(다시 볼 날 다음 날부터) / 무효", () => {
  const o = op("20261201-000001-1");
  assert.strictEqual(F.fmState(o, "2026-12-08"), "유효");
  assert.strictEqual(F.fmState(o, "2026-12-09"), "기간 지남");
  assert.strictEqual(F.fmState({ ...o, status: "무효" }, "2026-12-02"), "무효");
});

t("판정 대기: 다시 볼 날 당일부터, 판정 있거나 무효면 아님", () => {
  const o = op("20261201-000001-1");
  assert.strictEqual(F.fmWaiting(o, "2026-12-07"), false);
  assert.strictEqual(F.fmWaiting(o, "2026-12-08"), true);
  assert.strictEqual(F.fmWaiting({ ...o, judge: { result: "맞음" } }, "2026-12-10"), false);
  assert.strictEqual(F.fmWaiting({ ...o, status: "무효" }, "2026-12-10"), false);
});

t("종목의 지금 의견 = 유효한 것 중 가장 최근", () => {
  const ops = [op("20261201-000001-1"), op("20261203-000001-1", { direction: "부정" }), op("20261204-000001-2", { status: "무효" }), op("20261203-000002-1")];
  assert.strictEqual(F.fmCurrent(ops, "000001", "2026-12-05").id, "20261203-000001-1");
  assert.strictEqual(F.fmCurrent(ops, "000009", "2026-12-05"), null);
  assert.strictEqual(F.fmCurrent(ops, "000001", "2026-12-30"), null); // 모두 기간 지남
});

t("한 줄 문구에 지시 낱말이 없다", () => {
  const line = F.fmLine(op("20261201-000001-1"));
  assert.strictEqual(line, "긍정 · 확신 보통 · 거래량이 늘며 공시가 이어지는 중");
  assert.deepStrictEqual(C.findDirectives(line), []);
});

t("보유종목 표 작은 표시: 확신 첫 글자만", () => {
  assert.strictEqual(F.fmMarkText(op("20261201-000001-1")), "보");
  assert.strictEqual(F.fmMarkText({ confidence: "높음" }), "높");
  assert.strictEqual(F.fmMarkText({}), "");
});

t("성적표: 확신별 맞음÷(맞음+틀림), 판단 불가 따로, 30건 미만 흐리게", () => {
  const J = (r) => ({ judge: { result: r } });
  const ops = [
    op("20261101-000001-1", { confidence: "높음", ...J("맞음") }), op("20261102-000001-1", { confidence: "높음", ...J("맞음") }),
    op("20261103-000001-1", { confidence: "높음", ...J("틀림") }), op("20261104-000001-1", { confidence: "높음", ...J("판단 불가") }),
    op("20261105-000001-1", { confidence: "낮음" }), // 판정 없음 → 안 셈
  ];
  const [hi, mid, lo] = F.fmScore(ops);
  assert.deepStrictEqual([hi.conf, hi.hit, hi.miss, hi.unknown, hi.n, Math.round(hi.rate), hi.dim], ["높음", 2, 1, 1, 3, 67, true]);
  assert.strictEqual(mid.rate, null); assert.strictEqual(lo.n, 0);
  const many = Array.from({ length: 30 }, (_, i) => op(`202610${String(i + 1).padStart(2, "0")}-000001-1`, { confidence: "보통", ...J("맞음") }));
  assert.strictEqual(F.fmScore(many)[1].dim, false);
});

t("매매 후보: 같은 종목 + 보유 기간과 유효 기간이 겹치는 것만", () => {
  const ops = [
    op("20261101-000001-1"),                       // 11/01~11/08
    op("20261110-000001-1"),                       // 11/10~11/17
    op("20261120-000001-1"),                       // 11/20~11/27 (매도 뒤 작성)
    op("20261110-000002-1"),                       // 다른 종목
  ];
  const p = { code: "000001", firstDate: "20261105", exitDate: "20261115" };
  assert.deepStrictEqual(F.fmCandidates(ops, p, "2026-12-01").map((o) => o.id), ["20261110-000001-1", "20261101-000001-1"]);
  // 보유 중이면 끝 = 오늘
  assert.strictEqual(F.fmCandidates(ops, { code: "000001", firstDate: "20261105" }, "2026-12-01").length, 3);
});

t("의견 연결 매매 vs 연결 없는 매매 손익(판 몫이 있고 손익 아는 건만)", () => {
  const ps = [
    { id: "a", status: "closed", realized: 1000 }, { id: "b", status: "closed", realized: -400 },
    { id: "c", status: "open", partial: true, realized: 200 }, { id: "d", status: "open", realized: 0 },
    { id: "e", status: "closed", realized: null },
  ];
  const map = { a: { opinionIds: ["20261101-000001-1"] }, c: { opinionIds: [] } };
  const s = F.fmLinkStats(ps, map);
  assert.deepStrictEqual(s.linked, { n: 1, win: 1, pnl: 1000 });
  assert.deepStrictEqual(s.unlinked, { n: 2, win: 1, pnl: -200 });
});

t("달 목록: 이번 달부터 거꾸로, 해 넘김", () => {
  assert.deepStrictEqual(F.fmMonths("2026-02-15", 3), ["202602", "202601", "202512"]);
  assert.strictEqual(F.fmMonths("2026-12-03", F.FM_LOAD_MONTHS).length, 12);
});

t("KST 날짜: 자정 넘긴 UTC 시각", () => {
  assert.strictEqual(F.fmKstDate("2026-12-01T16:00:00Z"), "2026-12-02");
  assert.strictEqual(F.fmToday(new Date("2026-12-01T15:30:00Z")), "2026-12-02");
});

t("화면 사후 판정 검사 = 서버 검사(지시 문장 거부)", () => {
  assert.ok(C.checkJudge({ result: "틀림", memo: "그때 사세요라고 했어야" }).errors.length);
  assert.deepStrictEqual(C.checkJudge({ result: "맞음", memo: "실적이 예상대로 나옴" }).errors, []);
});

console.log(`\n${n}개 통과`);
