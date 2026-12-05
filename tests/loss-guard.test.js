// 계좌 손실 차단 표시 계산(loss-guard.js) 단위 테스트. 실행: node tests/loss-guard.test.js
// 종목코드는 가짜 값만 쓴다(000001 등)
const assert = require("assert");
const { lgMonday, lgFetchFrom, lgDayNet, lgCalc, lgTopText, lgEffective, lgLoad, lgNeedCodes, LG_CODE_GAP_MS, LG_DEFAULT } = require("../loss-guard.js");

let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok -", name); };
const row = (date, code, realized, fee = 0, tax = 0) => ({ date, code, name: "가짜" + code, realized, fee, tax, sell: 1 });
// 기본 한도(이번 달·연속)를 끈 상태에서 시작해 각 시험이 정한 한도만 본다
const cfg = (o) => ({ ...LG_DEFAULT, month: "", streak: "", ...o });
const item = (r, k) => r.items.find((i) => i.key === k);

t("주 경계: 월요일 계산", () => {
  assert.strictEqual(lgMonday("20261203"), "20261130"); // 목 → 월
  assert.strictEqual(lgMonday("20261130"), "20261130"); // 월 → 그대로
  assert.strictEqual(lgMonday("20261206"), "20261130"); // 일 → 앞 월요일
  assert.strictEqual(lgMonday("20260101"), "20251229"); // 해 넘김
});

t("받기 시작일 = 연속 손실을 셀 수 있게 3달 전 다음 날부터(서버 한 번 조회)", () => {
  assert.strictEqual(lgFetchFrom("20261203"), "20260904");
  assert.strictEqual(lgFetchFrom("20260531"), "20260301"); // 2월 말일로 당긴 뒤 하루 뒤
  assert.strictEqual(lgFetchFrom("20260101"), "20251002");
});

t("연속 손실: 매도 없는 날(매수 수수료만)은 세지도 끊지도 않음", () => {
  const rows = [row("20261201", "000001", -1), { ...row("20261202", "000002", -300), sell: 0 }, row("20261203", "000001", -1)];
  const r = lgCalc(rows, cfg({ streak: "3", month: "1000000" }), "20261203", null);
  assert.strictEqual(item(r, "streak").loss, 2);
  assert.strictEqual(item(r, "month").loss, 302); // 월 합에는 넣음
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

// ===== 실제 기록(증권사 실현손익 조회, 투자팀 2026-12-05 확인)을 고정 값으로 넣은 시험 =====
// 매도일은 sell>0, 매수 수수료만 있는 날(05-08·05-12)은 sell 0. 종목코드는 가짜
const real = [
  { date: "20260508", realized: -1316, sell: 0 },
  { date: "20260512", realized: -189, sell: 0 },
  { date: "20260515", realized: -534658, sell: 1 },
  { date: "20260527", realized: -864068, sell: 1 },
  { date: "20260601", realized: -400376, sell: 1 },
  { date: "20260907", realized: 3534, sell: 1 },
  { date: "20260922", realized: 98116, sell: 1 },
  { date: "20260923", realized: 162483, sell: 1 },
].map((r) => ({ ...r, code: "000001", name: "가짜", fee: 0, tax: 0 }));
const onDay = (d) => lgCalc(real, { ...LG_DEFAULT }, d, null);

t("기본 한도 = 이번 달 1,000,000원 · 연속 3번", () => {
  const e = lgEffective(LG_DEFAULT);
  assert.strictEqual(e.month, "1000000");
  assert.strictEqual(e.streak, "3");
});

// ===== 고침 1: 옛 빈 값 이전 =====
t("이전: 버전 없는 옛 저장값의 빈 칸은 한 번만 기본값을 따름", () => {
  const old = JSON.stringify({ day: "", week: "", month: "", unit: "won", streak: "", costIncl: true, long: { "000009": "가짜" } });
  const { cfg, migrated } = lgLoad(old);
  assert.strictEqual(migrated, true);
  assert.strictEqual(cfg.v, 2);
  assert.strictEqual(lgEffective(cfg).month, "1000000");
  assert.strictEqual(lgEffective(cfg).streak, "3");
  assert.deepStrictEqual(cfg.long, { "000009": "가짜" }); // 장기 체크는 그대로
  // 실제 기록 06-01에 띠가 뜸
  assert.ok(lgTopText(lgCalc(real, cfg, "20260601", null)).includes("손실 3번"));
});

t("이전: 옛 값에 주인이 넣은 한도는 그대로", () => {
  const { cfg } = lgLoad(JSON.stringify({ month: "500000", unit: "won", streak: "5" }));
  assert.strictEqual(lgEffective(cfg).month, "500000");
  assert.strictEqual(lgEffective(cfg).streak, "5");
});

t("이전 뒤 주인이 일부러 비운 칸은 꺼진 채 유지", () => {
  const { cfg } = lgLoad(JSON.stringify({ month: "", unit: "won", streak: "" }));
  cfg.month = ""; cfg.streak = ""; // setLg가 빈 칸을 ""로 저장
  const again = lgLoad(JSON.stringify(cfg)); // 다음에 열 때
  assert.strictEqual(again.migrated, false);
  assert.strictEqual(lgEffective(again.cfg).month, "");
  assert.strictEqual(lgEffective(again.cfg).streak, "");
  assert.strictEqual(lgCalc(real, again.cfg, "20260601", null).state, "off");
});

t("이전: 저장값 없음·깨진 값이면 기본값, 옮김 표시 없음", () => {
  for (const raw of [null, "", "{깨짐"]) {
    const { cfg, migrated } = lgLoad(raw);
    assert.strictEqual(migrated, false);
    assert.strictEqual(lgEffective(cfg).month, "1000000");
  }
});

// ===== 고침 3: % 단위 =====
t("% 단위면 금액 기본값을 쓰지 않음 (이번 달 칸 꺼짐, 연속은 그대로)", () => {
  const e = lgEffective({ ...LG_DEFAULT, unit: "pct" });
  assert.strictEqual(e.month, "");
  assert.strictEqual(e.streak, "3");
  const r = lgCalc(real, { ...LG_DEFAULT, unit: "pct" }, "20260527", 10000000);
  assert.strictEqual(item(r, "month").state, "off");
  // 옛 % 값의 빈 이번 달 칸은 이전에서도 채우지 않음
  const { cfg } = lgLoad(JSON.stringify({ month: "", unit: "pct", streak: "" }));
  assert.strictEqual(cfg.month, "");
  assert.strictEqual(lgEffective({ ...cfg, unit: "won" }).month, ""); // 원으로 돌려도 비운 칸은 비운 채
  // % 칸에 값을 넣으면 그 %로 계산
  const r2 = lgCalc(real, { ...LG_DEFAULT, unit: "pct", month: "10" }, "20260527", 10000000);
  assert.strictEqual(item(r2, "month").state, "hit"); // 1,400,231 ≥ 1,000,000(10%)
});

// ===== 고침 2: 조회 간격 =====
t("종목별 손익 다시 받기: 화면 연 뒤 처음은 받고, 그 뒤 10분 안에는 안 받음", () => {
  const now = 1_000_000_000;
  assert.strictEqual(lgNeedCodes(0, now), true);
  assert.strictEqual(lgNeedCodes(now - 60_000, now), false); // 1분 뒤 자동 갱신
  assert.strictEqual(lgNeedCodes(now - LG_CODE_GAP_MS + 1, now), false);
  assert.strictEqual(lgNeedCodes(now - LG_CODE_GAP_MS, now), true);
});

t("실제 기록 05-15: 띠 안 뜸 (월 −536,163 · 연속 1번, 수수료만 낸 날은 안 셈)", () => {
  const r = onDay("20260515");
  assert.strictEqual(item(r, "month").loss, 536163);
  assert.strictEqual(item(r, "streak").loss, 1);
  assert.strictEqual(lgTopText(r), "");
});

t("실제 기록 05-27 두 번째 손절 직후: 띠 뜸 (월 −1,400,231 ≤ −1,000,000)", () => {
  const r = onDay("20260527");
  assert.strictEqual(item(r, "month").loss, 1400231);
  assert.strictEqual(item(r, "month").state, "hit");
  assert.strictEqual(item(r, "streak").loss, 2);
  assert.strictEqual(lgTopText(r), "⏸ 새 매매 보류 표시: 이번 달 실현손실 −1,400,231원 (한도 −1,000,000원)");
});

t("실제 기록 06-01: 띠 뜸 (달이 바뀌어 월 −400,376이지만 손실 3번 연속)", () => {
  const r = onDay("20260601");
  assert.strictEqual(item(r, "month").loss, 400376);
  assert.strictEqual(item(r, "month").state, "ok");
  assert.strictEqual(item(r, "streak").loss, 3);
  assert.strictEqual(item(r, "streak").state, "hit");
  // 기록이 05-08부터라 그 앞 매도를 몰라 "이상"이 붙는다. 앞에 이익 매도일이 있으면 "3번 연속"
  assert.strictEqual(lgTopText(r), "⏸ 새 매매 보류 표시: 손실 3번 이상 연속 (한도 3번)");
  const withPrev = [{ ...real[0], date: "20260420", realized: 5000, sell: 1 }, ...real];
  assert.strictEqual(lgTopText(lgCalc(withPrev, { ...LG_DEFAULT }, "20260601", null)), "⏸ 새 매매 보류 표시: 손실 3번 연속 (한도 3번)");
});

t("실제 기록 09-07 이익 뒤: 연속 0번, 띠 없음 (09-23까지)", () => {
  for (const d of ["20260907", "20260922", "20260923"]) {
    const r = onDay(d);
    assert.strictEqual(item(r, "streak").loss, 0, d);
    assert.strictEqual(lgTopText(r), "", d);
  }
});

t("문구에 권유 낱말 없음", () => {
  const txt = lgTopText(lgCalc(real, { ...LG_DEFAULT, day: "1", week: "1" }, "20260527", null));
  assert.ok(txt.startsWith("⏸ 새 매매 보류 표시: "));
  assert.ok(!/사라|팔라|매수하|매도하/.test(txt), txt);
});

console.log(`\n${n}개 통과`);
