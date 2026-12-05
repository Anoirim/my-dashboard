// KIS 조회 재시도(kisGet) 단위 테스트 — 가짜 fetch로 api/kis.js 핸들러를 부른다(실제 KIS 호출 없음)
// node tests/kis-retry.test.js
const assert = require("assert");

process.env.KIS_APPKEY = "fake-key-0000000000";
process.env.KIS_APPSECRET = "fake-secret";
process.env.KIS_ACCT1_NO = "1234567801"; // 가짜 계좌
process.env.KIS_ACCT1_NAME = "가짜";
process.env.DASH_TOKEN = "fake-dash";
for (const k of ["DASH_READ_TOKEN", "DASH_JOURNAL_TOKEN", "VERCEL_ENV", "KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) delete process.env[k];

// 경로 조각 → 응답 목록(차례대로 쓰고 마지막 것을 되풀이)
let plan = {}, hits = {};
global.fetch = async (url) => {
  const u = String(url);
  if (u.includes("/oauth2/tokenP")) return resp({ access_token: "t", expires_in: 86400 });
  const key = Object.keys(plan).find((k) => u.includes(k));
  if (!key) throw new Error("예상 못 한 호출: " + u);
  const i = (hits[key] = (hits[key] || 0) + 1) - 1;
  const list = plan[key];
  return resp(list[Math.min(i, list.length - 1)]);
};
function resp(body) {
  return { status: 200, headers: { get: () => "" }, json: async () => (body === "BAD" ? Promise.reject(new Error("x")) : body) };
}
const handler = require("../api/kis.js");
function call(query) {
  return new Promise((ok) => {
    const res = { code: 0, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { ok({ code: this.code, body: b }); }, end() { ok({ code: this.code }); } };
    handler({ method: "GET", query, headers: { "x-dash-token": "fake-dash" } }, res);
  });
}
const FAIL = { rt_cd: "1", msg1: "호출 후처리(MCI전송) 오류" };
const PRICE = { rt_cd: "0", output: { stck_prpr: "1000", prdy_vrss: "10", prdy_ctrt: "1.0" } };

(async () => {
  // 1) 현재가: 두 번 실패 뒤 성공하면 값을 준다
  plan = { "inquire-price": [FAIL, FAIL, PRICE] }; hits = {};
  let r = await call({ action: "quote", symbol: "005930" });
  assert.strictEqual(r.body.price, 1000); assert.strictEqual(hits["inquire-price"], 3);

  // 2) 현재가: 세 번 다 실패하면 빈 값이 아니라 error + kisFail
  plan = { "inquire-price": [FAIL] }; hits = {};
  r = await call({ action: "quote", symbol: "005930" });
  assert.ok(r.body.kisFail && /3번 시도/.test(r.body.error), JSON.stringify(r.body));

  // 3) JSON이 아닌 응답도 실패로 보고 다시 부른다
  plan = { "inquire-price": ["BAD", PRICE] }; hits = {};
  r = await call({ action: "quote", symbol: "005930" });
  assert.strictEqual(r.body.price, 1000);

  // 4) 일봉: 한 구간이라도 실패하면 받은 구간까지 버리고 error + fails (7번 장기 검증이 fails로 실패를 센다)
  const DAY = { rt_cd: "0", output1: { hts_kor_isnm: "가짜" }, output2: [{ stck_bsop_date: "20261201", stck_clpr: "100" }] };
  plan = { "inquire-daily-itemchartprice": [DAY, FAIL] }; hits = {};
  r = await call({ action: "daily", symbol: "005930", from: "20260101", to: "20261201" });
  assert.ok(r.body.kisFail); assert.deepStrictEqual(r.body.candles, []); assert.strictEqual(r.body.fails, 1);
  assert.strictEqual(r.body.calls, 1 + 3);

  // 5) 일봉: 성공이면 calls·fails 그대로
  plan = { "inquire-daily-itemchartprice": [DAY] }; hits = {};
  r = await call({ action: "daily", symbol: "005930", from: "20261101", to: "20261201" });
  assert.strictEqual(r.body.fails, 0); assert.strictEqual(r.body.candles.length, 1); assert.ok(!r.body.error);

  // 6) 분봉: 실패를 빈 분봉으로 넘기지 않는다
  plan = { "inquire-time-dailychartprice": [FAIL] }; hits = {};
  r = await call({ action: "minute", symbol: "005930", date: "20261201" });
  assert.ok(r.body.kisFail); assert.deepStrictEqual(r.body.candles, []);

  // 7) 잔고: 계좌 조회는 1초 쉬고 1번만 다시 부른다. 실패는 errors에 시도 횟수와 함께
  plan = { "inquire-balance": [FAIL] }; hits = {};
  r = await call({ action: "balance" });
  assert.strictEqual(hits["inquire-balance"], 2);
  assert.ok(JSON.stringify(r.body).includes("2번 시도"), JSON.stringify(r.body));

  // 8) 조건검색 0건(MCA05918)은 다시 부르지 않고 빈 목록
  process.env.KIS_HTS_ID = "fake";
  plan = { "psearch-result": [{ rt_cd: "1", msg_cd: "MCA05918", msg1: "종목코드 오류" }] }; hits = {};
  r = await call({ action: "condResult", seq: "0" });
  assert.strictEqual(hits["psearch-result"], 1); assert.strictEqual(r.body.count, 0); assert.ok(!r.body.error);

  console.log("kis-retry: 8개 통과");
})().catch((e) => { console.error(e); process.exit(1); });
