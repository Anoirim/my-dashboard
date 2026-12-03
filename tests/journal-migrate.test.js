// 투자팀 매매 기록 파일 → 서버 칸 바꾸기(lib/journal-migrate.js) 단위 테스트. 실행: node tests/journal-migrate.test.js
// 투자팀 파일과 같은 모양의 가짜 표만 쓴다(종목·계좌·금액·글은 가짜). 실제 파일은 읽지 않는다
const assert = require("assert");
const { parseJournalMd, planMigration } = require("../lib/journal-migrate.js");
const { jrGroup, jrMatch } = require("../journal-calc.js");
const C = require("../lib/journal-core.js");
const { journalRequest } = require("../lib/journal-store.js");

let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log("ok -", name); };

const MD = `# 매매 기록·복기

- 안내 문장

## 실수 종류 (고정 목록, 필요하면 추가)

- 늦은 손절 / 손절가 없이 진입 / VI·급등 추격 / 동시호가 시가 추격 / 목표 전 조기 청산 / 계획 없는 물타기 / 한도 초과 / 가짜 실수

## 보유 중 (가짜 안내)

| 종목 | 코드 | 계좌 | 첫 매수일 | 평균가 | 수량 | 평가손익(원·%) | 왜 샀나(가설) | 손절가 | 목표가 |
|---|---|---|---|---|---|---|---|---|---|
| 가짜A | 000001 | 갑 | 2026-01-12 | 1,000 | 3 | −100 (−3%) | 오래 들고 갈 생각 | 정하지 않음, 장기 보유 | |
| 가짜A | 000001 | 을 | 2026-01-27 | 1,100 | 4 | −200 (−4%) | 오래 들고 갈 생각 | 정하지 않음, 장기 보유 | |
| 가짜B | 000002 | 갑 | 2026-01-08 | 2,000 | 25 | −300 (−5%) | 반등 기대 | 1,800 | 2,400원 |

- 표 아래 메모

## 매매 기록

| # | 종목 | 매수일·가격·수량 | 가설 | 손절·목표 | 청산일·가격 | 비용 뺀 손익(원·%) | 보유 중 최대 손실/이익 | 규칙 지킴? | 실수 종류 | 한 줄 교훈 |
|---|---|---|---|---|---|---|---|---|---|---|
| 1 | 가짜B (갑) | 2026-01-08 · 평균 2,050 · 38주 중 24주분 | 단타 | | 2026-03-07~03-23 (8번 나눠 매도) · 평균 2,100 · 24주 | +1,000원 (+2%) | | 일부 | 늦은 손절 / VI·급등 추격 | 결과: 이득 |
| 2 | 가짜C (갑) | 2026-02-01 · 1,000 · 5주 | 시험 | | 2026-02-10 | +10원 | | 예 | | 모르는 종목 |

## 월별 복기

| 달 | 거래 수 | 승/패 | 비용 뺀 손익 | 가장 많은 실수 | 다음 달 고칠 것 |
|---|---|---|---|---|---|
| 2026-03 | 1 | 1/0 | +1,000 | 늦은 손절 | 손절가 먼저 정하기 |
`;

(async () => {
  const p = parseJournalMd(MD);

  await t("보유 표 → open 기록, 숫자 아닌 손절가는 null + 원문 보존, 장기", () => {
    const a = p.pos.find((x) => x.id === "갑|000001|20260112");
    assert.ok(a);
    assert.strictEqual(a.status, "open");
    assert.strictEqual(a.stop, null);
    assert.strictEqual(a.target, null);
    assert.strictEqual(a.horizon, "장기");
    assert.strictEqual(a.thesis, "오래 들고 갈 생각\n(손절가: 정하지 않음, 장기 보유)");
    assert.ok(p.pos.find((x) => x.id === "을|000001|20260127"));
    const b = p.pos.find((x) => x.id === "갑|000002|20260108");
    assert.strictEqual(b.stop, 1800);
    assert.strictEqual(b.target, 2400);
    assert.strictEqual(b.horizon, "");
  });

  await t("매매 기록 줄이 같은 계좌·종목·매수일 보유 기록에 붙음(부분 청산)", () => {
    const b = p.pos.find((x) => x.id === "갑|000002|20260108");
    assert.ok(b.lesson.startsWith("[파일 매매 기록 #1] 매수 2026-01-08 · 평균 2,050 · 38주 중 24주분"));
    assert.ok(b.lesson.includes("/ 손익 +1,000원 (+2%)"));
    assert.ok(b.lesson.includes("/ 교훈 결과: 이득"));
    assert.ok(b.lesson.endsWith("/ 가설: 단타"));
    assert.strictEqual(b.rule, "일부");
    assert.deepStrictEqual(b.mistakes, ["늦은 손절", "VI·급등 추격"]);
    assert.strictEqual(b.status, "open");
    assert.strictEqual(p.pos.length, 3); // 따로 건을 만들지 않음
  });

  await t("코드를 찾을 수 없는 줄은 건너뛰고 알림", () => {
    assert.ok(p.problems.some((x) => x.startsWith("매매 기록 #2")));
  });

  await t("월별 복기는 다음 달 고칠 것만, 고정 목록 밖 실수 종류 알림", () => {
    assert.deepStrictEqual(p.months, [{ ym: "2026-03", nextFix: "손절가 먼저 정하기" }]);
    assert.deepStrictEqual(p.extraMistakes, ["가짜 실수"]);
  });

  await t("바꾼 기록은 모두 서버 검사(validatePos) 통과", () => {
    p.pos.forEach((x) => assert.ok(C.validatePos(x).ok, x.id));
  });

  await t("바꾼 기록이 화면의 매매 건 묶기와 붙는다(id 규칙 일치)", () => {
    const fills = [
      { acct: "갑", date: "20260108", code: "000002", name: "가짜B", side: "buy", qty: 49, amt: 49 * 2000 },
      { acct: "갑", date: "20260307", code: "000002", name: "가짜B", side: "sell", qty: 24, amt: 24 * 2100 },
    ];
    const ps = jrGroup(fills, { bal: { "갑|000002": { qty: 25 }, "갑|000001": { qty: 3 } } });
    const m = jrMatch(ps, p.pos);
    assert.strictEqual(m.map["갑|000002|20260108"].id, "갑|000002|20260108"); // 체결로 묶은 건과 그대로
    assert.strictEqual(m.map["갑|000001|~"].id, "갑|000001|20260112");          // 체결 범위 밖 보유 → 시작 모름 건에 붙음
    assert.deepStrictEqual(m.orphans.map((x) => x.id), ["을|000001|20260127"]); // 잔고 안 넣은 계좌는 연결 안 됨으로 보임
  });

  await t("계획: 빈 서버 → 기록 3개 + 월 메모 1개, 시험 메모 없음", () => {
    const plan = planMigration(p, { pos: [], month: {} });
    assert.strictEqual(plan.steps.filter((s) => s.kind === "pos").length, 3);
    assert.deepStrictEqual(plan.steps.filter((s) => s.kind === "month").map((s) => s.body), [{ ym: "2026-03", nextFix: "손절가 먼저 정하기", rev: 0 }]);
  });

  await t("계획: 2026-12 시험 메모는 빈 값으로 덮어씀(rev 맞춤), 다른 내용은 덮어쓰지 않음", () => {
    const plan = planMigration(p, { pos: [], month: { "2026-12": { nextFix: "시험", rev: 1 }, "2026-03": { nextFix: "주인이 쓴 글", rev: 2 } } });
    const dec = plan.steps.find((s) => s.kind === "month" && s.body.ym === "2026-12");
    assert.deepStrictEqual(dec.body, { ym: "2026-12", nextFix: "", rev: 1 });
    assert.ok(!plan.steps.some((s) => s.body.ym === "2026-03"));
    assert.ok(plan.skipped.some((s) => s.startsWith("2026-03: 서버에 다른 내용")));
    // 시험 메모가 이미 바뀌었으면 손대지 않음
    const again = planMigration(p, { pos: [], month: { "2026-12": { nextFix: "", rev: 2 } } });
    assert.ok(!again.steps.some((s) => s.body.ym === "2026-12"));
  });

  await t("가짜 서버에 실제로 실행 → 다시 실행하면 보낼 것 없음(덮어쓰기 없음)", async () => {
    const m = new Map();
    const deps = { kvGet: async (k) => (m.has(k) ? m.get(k) : null), kvSet: async (k, v) => { m.set(k, v); }, now: () => new Date("2026-12-03T01:00:00Z") };
    const call = (method, kind, body) => journalRequest(deps, { method, kind, query: {}, body, by: "투자팀" });
    await call("POST", "month", { ym: "2026-12", nextFix: "시험" }); // 1단계 시험 때 남은 메모
    const server = async () => ({ pos: (await call("GET", "pos")).body.data, month: (await call("GET", "month")).body.data });
    const plan = planMigration(p, await server());
    for (const s of plan.steps) assert.strictEqual((await call("POST", s.kind, s.body)).code, 200);
    const after = await server();
    assert.strictEqual(after.pos.length, 3);
    assert.ok(after.pos.every((x) => x.rev === 1 && x.by === "투자팀"));
    assert.deepStrictEqual({ nextFix: after.month["2026-12"].nextFix, rev: after.month["2026-12"].rev }, { nextFix: "", rev: 2 });
    const plan2 = planMigration(p, after);
    assert.strictEqual(plan2.steps.length, 0);
  });

  await t("지운 기록(툼스톤)은 되살리지 않음", () => {
    const plan = planMigration(p, { pos: [{ id: "갑|000001|20260112", deletedAt: "x", rev: 2 }], month: {} });
    assert.ok(!plan.steps.some((s) => s.kind === "pos" && s.body.item.id === "갑|000001|20260112"));
    assert.ok(plan.skipped.some((s) => s.includes("되살리지 않음")));
  });

  console.log(`\n${n}개 통과`);
})().catch((e) => { console.error(e); process.exit(1); });
