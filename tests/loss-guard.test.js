// 계좌 손실 차단 표시 계산(loss-guard.js) 단위 테스트. 실행: node tests/loss-guard.test.js
// 종목코드는 가짜 값만 쓴다(000001 등)
const assert = require("assert");
const { lgMonday, lgFetchFrom, lgDayNet, lgCalc, LG_DEFAULT } = require("../loss-guard.js");

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };
const row = (date, code, realized, fee = 0, tax = 0) => ({ date, code, name: "가짜" + code, realized, fee, tax, sell: 1 });
const cfg = (o) => ({ ...LG_DEFAULT, ...o });
const item = (r, k) => r.items.find((i) => i.key === k);

t("주 경계: 월요일 계산", () => {
  assert.strictEqual(lgMonday("20261203"), "20261130"); // 목 → 월
  assert.strictEqual(lgMonday("20261130"), "20261130"); // 월 → 그대로
  assert.strictEqual(lgMonday("20261206"), "20261130"); // 일 → 앞 월요일
  assert.strictEqual(lgMonday("20260101"), "20251229"); // 해 넘김
});

t("받기 시작일 = 1일과 그 주 월요일 중 이른 날", () => {
  assert.strictEqual(lgFetchFrom("20261203"), "20261130"); // 주가 지난달에 걸침 → 월요일
  assert.strictEqual(lgFetchFrom("20261215"), "20261201"); // 1일이 더 이름
  assert.strictEqual(lgFetchFrom("20260101"), "20251229");
});

t("주 경계: 지난주 손실은 이번 주에 안 들어감", () => {
  const rows = [row("20261127", "000001", -50000), row("20261130", "000001", -10000), row("20261203", "000002", -20000)];
  const r = lgCalc(rows, cfg({ week: "100000" }), "20261203", null);
  assert.strictEqual(item(r, "week").loss, 30000);
});

t("월 경계: 지난달 손실은 이번 달에 안 들어감, 이익과 상쇄", () => {
  const rows = [row("20261130", "000001", -50000), row("20261201", "000001", -30000), row("20261202", "000002", 10000)];
  const r = lgCalc(rows, cfg({ month: "100000" }), "20261203", null);
  assert.strictEqual(item(r, "month").loss, 20000);
  const r2 = lgCalc([row("20261201", "000001", 5000)], cfg({ month: "100000" }), "20261203", null);
  assert.strictEqual(item(r2, "month").loss, 0); // 이익이면 손실 0
});

t("연속 손실: 이익 난 날에서 끊김, 매매 없는 날은 건너뜀", () => {
  const rows = [row("20261125", "000001", -1), row("20261126", "000001", 5), row("20261127", "000001", -1),
    row("20261201", "000001", -1), row("20261203", "000002", -1)];
  const r = lgCalc(rows, cfg({ streak: "3" }), "20261203", null);
  assert.strictEqual(item(r, "streak").loss, 3);
  assert.strictEqual(item(r, "streak").open, false);
  assert.strictEqual(item(r, "streak").state, "hit");
  // 받은 기간 처음부터 전부 손실이면 "이상"
  const r2 = lgCalc([row("20261201", "000001", -1), row("20261202", "000001", -1)], cfg({ streak: "5" }), "20261203", null);
  assert.strictEqual(item(r2, "streak").loss, 2);
  assert.strictEqual(item(r2, "streak").open, true);
  // 0원인 날도 끊김
  const r3 = lgCalc([row("20261201", "000001", -1), row("20261202", "000001", 0)], cfg({ streak: "5" }), "20261203", null);
  assert.strictEqual(item(r3, "streak").loss, 0);
});

t("제외 종목: 장기 체크 종목은 모든 계산에서 빠짐", () => {
  const rows = [row("20261203", "000001", -90000), row("20261203", "000002", -10000), row("20261202", "000001", -5000)];
  const c = cfg({ day: "50000", streak: "2", long: { "000001": "가짜1" } });
  const r = lgCalc(rows, c, "20261203", null);
  assert.strictEqual(item(r, "day").loss, 10000);
  assert.strictEqual(item(r, "streak").loss, 1); // 12/2는 장기 종목만 매매 → 그날은 없는 셈
  assert.deepStrictEqual(Object.keys(lgDayNet(rows, c)), ["20261203"]);
});

t("% 단위: 분모(순투입) 대비, 분모 없으면 계산 전", () => {
  const rows = [row("20261203", "000001", -80000)];
  const r = lgCalc(rows, cfg({ day: "1", unit: "pct" }), "20261203", 10000000);
  assert.strictEqual(item(r, "day").limit, 100000);
  assert.strictEqual(item(r, "day").state, "near"); // 80%
  assert.strictEqual(r.state, "near");
  const r2 = lgCalc(rows, cfg({ day: "1", unit: "pct" }), "20261203", null);
  assert.strictEqual(item(r2, "day").state, "nobase");
  assert.strictEqual(r2.state, "nobase");
});

t("근접 70% / 도달 / 여유", () => {
  const c = cfg({ day: "100000" });
  assert.strictEqual(lgCalc([row("20261203", "000001", -69999)], c, "20261203").state, "ok");
  assert.strictEqual(lgCalc([row("20261203", "000001", -70000)], c, "20261203").state, "near");
  assert.strictEqual(lgCalc([row("20261203", "000001", -100000)], c, "20261203").state, "hit");
  assert.strictEqual(lgCalc([], c, "20261203").state, "ok");
});

t("한도 비어 있으면 끔", () => {
  const rows = [row("20261203", "000001", -999999)];
  assert.strictEqual(lgCalc(rows, cfg({}), "20261203", 1000).state, "off");
  assert.strictEqual(lgCalc(rows, cfg({ day: "", week: "0", month: "abc", streak: "" }), "20261203").state, "off");
});

t("비용 포함 설정: 켜면 그대로, 끄면 수수료·세금을 뺌", () => {
  const rows = [row("20261203", "000001", -10000, 300, 2000)];
  const on = lgCalc(rows, cfg({ day: "100000", costIncl: true }), "20261203");
  assert.strictEqual(item(on, "day").loss, 10000);
  const off = lgCalc(rows, cfg({ day: "100000", costIncl: false }), "20261203");
  assert.strictEqual(item(off, "day").loss, 12300);
  // 이익 난 날도 비용을 빼면 손실이 될 수 있다
  const off2 = lgCalc([row("20261203", "000001", 1000, 500, 800)], cfg({ day: "100000", costIncl: false }), "20261203");
  assert.strictEqual(item(off2, "day").loss, 300);
  // 기본값은 포함됨
  assert.strictEqual(LG_DEFAULT.costIncl, true);
});

t("미래 날짜 행은 무시", () => {
  const r = lgCalc([row("20261204", "000001", -50000)], cfg({ day: "1000", streak: "1" }), "20261203");
  assert.strictEqual(item(r, "day").loss, 0);
  assert.strictEqual(item(r, "streak").loss, 0);
});

console.log(`\n${n}개 통과`);
