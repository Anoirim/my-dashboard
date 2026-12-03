// 매매 기록·투자 의견(lib/journal-core.js·lib/journal-store.js) 단위 테스트. 실행: node tests/journal-core.test.js
// KV는 메모리 가짜로 바꾼다(네트워크 없음). 종목·금액은 가짜 값
const assert = require("assert");
const C = require("../lib/journal-core.js");
const { journalRequest, KEYS, FM_KEY } = require("../lib/journal-store.js");

let pass = 0;
async function test(label, fn) { await fn(); pass++; console.log("통과:", label); }

function fakeKv() {
  const m = new Map();
  return { m, kvGet: async (k) => (m.has(k) ? m.get(k) : null), kvSet: async (k, v) => { m.set(k, v); }, now: () => new Date("2026-12-03T01:00:00Z") };
}
const post = (d, kind, body, by = "투자팀") => journalRequest(d, { method: "POST", kind, query: {}, body, by });
const get = (d, kind, query = {}) => journalRequest(d, { method: "GET", kind, query, by: "투자팀" });

const OPN = () => ({
  id: "20261203-000001-1", createdAt: "2026-12-03T09:10:00+09:00",
  stock: { code: "000001", name: "가짜전자" }, held: "보유", horizon: "단기", direction: "긍정",
  summary: "분기 실적이 예상보다 좋았고 위험 공시는 없음",
  evidence: [{ type: "공시", content: "3분기 영업이익 전년 대비 증가", source: "DART", date: "2026-11-14", link: "https://dart.fss.or.kr/" }],
  counter: ["이미 주가에 반영됐을 수 있음"], confidence: "보통", revisitIf: ["다음 분기 실적 발표"],
});

(async () => {
  // ===== 지시 문장 =====
  await test("지시 문장 — 걸리는 말", () => {
    for (const t of ["지금 사라", "여기서 사세요", "팔아라", "내일 팔라", "매수하세요", "매도 하라", "매수 추천", "매도추천", "목표가 12만원", "지금 사야 한다", "팔아야 합니다", "파세요"])
      assert.ok(C.findDirectives(t).length, t);
  });
  await test("지시 문장 — 다른 뜻은 통과(사라지다·팔라듐 등)", () => {
    for (const t of ["위험이 사라짐", "악재가 사라졌다", "팔라듐 가격 상승", "매수세 유입", "매도 물량 증가", "외국인 매수", "사업 다각화"])
      assert.deepStrictEqual(C.findDirectives(t), [], t);
  });

  // ===== 의견 검사 =====
  await test("의견 — 정상 의견은 통과, 다시 볼 날 기본값(단기 7일)", () => {
    const v = C.validateOpinion(OPN());
    assert.ok(v.ok, v.errors.join());
    assert.strictEqual(v.opinion.revisitDate, "2026-12-10");
    assert.strictEqual(v.opinion.status, "유효");
  });
  await test("의견 — 모르는 칸은 버림", () => {
    const v = C.validateOpinion({ ...OPN(), order: { qty: 10 }, extra: 1 });
    assert.ok(v.ok); assert.strictEqual(v.opinion.order, undefined); assert.strictEqual(v.opinion.extra, undefined);
  });
  const reject = (label, patch, re) => test("의견 거부 — " + label, () => {
    const o = OPN(); patch(o);
    const v = C.validateOpinion(o);
    assert.ok(!v.ok, "통과하면 안 됨");
    assert.ok(v.errors.some((e) => re.test(e)), v.errors.join(" / "));
  });
  await reject("요지에 지시 문장", (o) => { o.summary = "지금 사라"; }, /summary.*지시/);
  await reject("근거 내용에 목표가", (o) => { o.evidence[0].content = "목표가 9만원 제시"; }, /evidence\[0\]\.content.*지시/);
  await reject("반대 의견에 지시", (o) => { o.counter = ["손실 나면 팔아라"]; }, /counter\[0\].*지시/);
  await reject("비용 메모에 지시", (o) => { o.costNote = "단기라 매수 추천 안 함"; }, /costNote.*지시/);
  await reject("사후 판정 메모에 지시", (o) => { o.judge = { result: "맞음", memo: "더 사세요" }; }, /judge\.memo.*지시/);
  await reject("근거 출처 없음", (o) => { delete o.evidence[0].source; }, /source/);
  await reject("근거 날짜 없음", (o) => { delete o.evidence[0].date; }, /date/);
  await reject("근거 날짜 틀림", (o) => { o.evidence[0].date = "2026-13-40"; }, /date/);
  await reject("근거 없음", (o) => { o.evidence = []; }, /evidence/);
  await reject("반대 의견 없음", (o) => { o.counter = []; }, /counter/);
  await reject("다시 볼 조건 없음", (o) => { delete o.revisitIf; }, /revisitIf/);
  await reject("요지 80자 초과", (o) => { o.summary = "가".repeat(81); }, /80자/);
  await reject("방향 낱말 밖", (o) => { o.direction = "매수"; }, /direction/);
  await reject("확신 낱말 밖", (o) => { o.confidence = "매우 높음"; }, /confidence/);
  await reject("상태 '기간 지남'은 저장 안 함", (o) => { o.status = "기간 지남"; }, /기간 지남/);
  await reject("id와 종목코드 다름", (o) => { o.id = "20261203-000002-1"; }, /id의 종목코드/);
  await reject("링크가 http 아님", (o) => { o.evidence[0].link = "javascript:alert(1)"; }, /link/);
  await test("의견 — 80자 딱 맞으면 통과", () => {
    const o = OPN(); o.summary = "가".repeat(80); assert.ok(C.validateOpinion(o).ok);
  });

  // ===== 자동 체결 줄 =====
  await test("체결 — 같은 날·계좌·종목·매수는 한 줄로 합침(평균가 = 금액 합 ÷ 수량 합)", () => {
    const v = C.buildFills([
      { acct: "일반", date: "20261202", code: "000001", name: "가짜전자", side: "buy", qty: 10, amt: 100000 },
      { acct: "일반", date: "20261202", code: "000001", name: "가짜전자", side: "buy", qty: 30, amt: 330000 },
      { acct: "일반", date: "20261202", code: "000001", name: "가짜전자", side: "sell", qty: 5, amt: 60000 },
    ]);
    assert.ok(v.ok, v.errors && v.errors.join());
    assert.strictEqual(v.fills.length, 2);
    const b = v.fills.find((f) => f.side === "buy");
    assert.strictEqual(b.id, "일반|20261202|000001|buy");
    assert.strictEqual(b.qty, 40); assert.strictEqual(b.avg, 10750);
  });
  await test("체결 거부 — 계좌번호로 보이는 숫자, 수량 0", () => {
    const v = C.buildFills([
      { acct: "12345678-01", date: "20261202", code: "000001", side: "buy", qty: 1, amt: 1 },
      { acct: "일반", date: "20261202", code: "000001", side: "buy", qty: 0, amt: 1 },
    ]);
    assert.ok(!v.ok); assert.ok(v.errors.some((e) => /계좌번호/.test(e))); assert.ok(v.errors.some((e) => /qty/.test(e)));
  });

  // ===== 저장소(가짜 KV) =====
  await test("저장 — 체결 다시 올리면 같은 id 덮어쓰기(중복 없음)", async () => {
    const d = fakeKv();
    const row = { acct: "일반", date: "20261202", code: "000001", name: "가짜전자", side: "buy", qty: 10, amt: 100000 };
    assert.strictEqual((await post(d, "fills", { fills: [row] })).code, 200);
    const r = await post(d, "fills", { fills: [{ ...row, qty: 20, amt: 200000 }] });
    assert.strictEqual(r.body.total, 1);
    const g = await get(d, "fills");
    assert.strictEqual(g.body.data.length, 1); assert.strictEqual(g.body.data[0].qty, 20); assert.strictEqual(g.body.data[0].by, "투자팀");
  });
  await test("저장 — 매매 건 rev: 새 건 rev 0 → 1, 낡은 rev는 409로 거절", async () => {
    const d = fakeKv();
    const a = await post(d, "pos", { item: { id: "일반|000001|20261202", thesis: "실적 개선 기대", stop: 9000, target: null }, rev: 0 });
    assert.strictEqual(a.code, 200); assert.strictEqual(a.body.item.rev, 1);
    const b = await post(d, "pos", { item: { id: "일반|000001|20261202", lesson: "손절가를 지킴" }, rev: 1 }, "주인");
    assert.strictEqual(b.body.item.rev, 2); assert.strictEqual(b.body.item.thesis, "실적 개선 기대"); assert.strictEqual(b.body.item.by, "주인");
    const c = await post(d, "pos", { item: { id: "일반|000001|20261202", lesson: "덮어쓰기 시도" }, rev: 1 });
    assert.strictEqual(c.code, 409); assert.strictEqual(c.body.current.lesson, "손절가를 지킴");
  });
  await test("저장 — 매매 건 삭제는 툼스톤만(항목은 남음), 실제 삭제 요청은 거부", async () => {
    const d = fakeKv();
    await post(d, "pos", { item: { id: "p1", thesis: "x" } });
    const del = await post(d, "pos", { op: "delete", item: { id: "p1" }, rev: 1 });
    assert.strictEqual(del.code, 200); assert.ok(del.body.item.deletedAt);
    const g = await get(d, "pos");
    assert.strictEqual(g.body.data.length, 1); assert.ok(g.body.data[0].deletedAt);
    assert.strictEqual((await journalRequest(d, { method: "DELETE", kind: "pos", query: {}, body: { item: { id: "p1" } } })).code, 405);
    assert.strictEqual((await post(d, "pos", { op: "purge", item: { id: "p1" } })).code, 400);
    assert.strictEqual((await post(d, "opinion", { op: "delete", id: "20261203-000001-1" })).code, 400);
    assert.strictEqual(JSON.parse(d.m.get(KEYS.pos)).data.length, 1);
  });
  await test("저장 — 의견은 id의 달(dash_fm_YYYYMM)에, 거부되면 아무것도 쓰지 않음", async () => {
    const d = fakeKv();
    const bad = OPN(); bad.summary = "지금 사라";
    const r1 = await post(d, "opinion", { opinion: bad });
    assert.strictEqual(r1.code, 400); assert.ok(r1.body.errors.length); assert.strictEqual(d.m.size, 0);
    const r2 = await post(d, "opinion", { opinion: OPN() });
    assert.strictEqual(r2.code, 200); assert.ok(d.m.has(FM_KEY("202612")));
    const g = await get(d, "opinion");
    assert.strictEqual(g.body.ym, "202612"); assert.strictEqual(g.body.data.length, 1);
  });
  await test("저장 — 의견 상태 바꾸기·사후 판정은 그 칸만", async () => {
    const d = fakeKv();
    await post(d, "opinion", { opinion: OPN() });
    assert.strictEqual((await post(d, "opinion", { op: "status", id: "20261203-000001-1", status: "무효" })).body.item.status, "무효");
    assert.strictEqual((await post(d, "opinion", { op: "status", id: "20261203-000001-1", status: "기간 지남" })).code, 400);
    const j = await post(d, "opinion", { op: "judge", id: "20261203-000001-1", judge: { result: "맞음", memo: "실적 발표 뒤 방향대로 움직임" } });
    assert.strictEqual(j.code, 200); assert.strictEqual(j.body.item.judge.result, "맞음"); assert.strictEqual(j.body.item.summary, OPN().summary);
    assert.strictEqual((await post(d, "opinion", { op: "judge", id: "20261203-000001-1", judge: { result: "맞음", memo: "더 팔아라" } })).code, 400);
    assert.strictEqual((await post(d, "opinion", { op: "judge", id: "20261203-000009-1", judge: { result: "맞음" } })).code, 404);
  });
  await test("저장 — 월별 복기 메모 rev", async () => {
    const d = fakeKv();
    assert.strictEqual((await post(d, "month", { ym: "2026-12", nextFix: "손절가 먼저 적기" })).body.item.rev, 1);
    assert.strictEqual((await post(d, "month", { ym: "2026-12", nextFix: "다른 내용" })).code, 409);
    assert.strictEqual((await post(d, "month", { ym: "2026-12", nextFix: "다른 내용", rev: 1 })).body.item.rev, 2);
  });
  await test("저장 — 모르는 kind·큰 본문·배열 본문 거부", async () => {
    const d = fakeKv();
    assert.strictEqual((await post(d, "foods", { x: 1 })).code, 400);
    assert.strictEqual((await post(d, "pos", { item: { id: "p", thesis: "가".repeat(10) }, pad: "x".repeat(210 * 1024) })).code, 413);
    assert.strictEqual((await post(d, "pos", [1, 2])).code, 400);
    assert.strictEqual(d.m.size, 0);
  });
  await test("저장 — 깨진 저장값 위에는 쓰지 않음(기록 보호)", async () => {
    const d = fakeKv(); d.m.set(KEYS.pos, "{깨짐");
    await assert.rejects(() => post(d, "pos", { item: { id: "p" } }), /읽을 수 없습니다/);
    assert.strictEqual(d.m.get(KEYS.pos), "{깨짐");
  });

  await test("매매 건: 최대 손실/이익(excursion) 칸 검사·저장", async () => {
    const ok = C.validatePos({ id: "가|000001|20260105", excursion: { from: "20260105", to: "20260120", basis: 10000, low: 9000, high: 12000, lowAt: "20260110", extra: 1 } });
    assert.ok(ok.ok);
    assert.deepStrictEqual(ok.item.excursion, { from: "20260105", to: "20260120", basis: 10000, low: 9000, high: 12000, lowAt: "20260110" });
    assert.ok(C.validatePos({ id: "x", excursion: null }).ok);
    assert.ok(!C.validatePos({ id: "x", excursion: { from: "20260120", to: "20260105", basis: 1, low: 1, high: 2 } }).ok); // 날짜 거꾸로
    assert.ok(!C.validatePos({ id: "x", excursion: { from: "20260105", to: "20260120", basis: 1, low: 3, high: 2 } }).ok); // 저가 > 고가
    const d = fakeKv();
    const r = await post(d, "pos", { item: { id: "가|000001|20260105", excursion: ok.item.excursion } }, "주인");
    assert.strictEqual(r.code, 200);
    assert.strictEqual(r.body.item.excursion.high, 12000);
  });

  console.log(`\n${pass}개 통과`);
})().catch((e) => { console.error(e); process.exit(1); });
