// 접근 토큰(lib/dash-auth.js) 단위 테스트. 실행: node tests/dash-auth.test.js
// 실제 api/kis.js·api/sync.js 핸들러에 가짜 요청을 넣어 본다. 네트워크에 닿기 전에 끝나는 경로만 쓴다
// (KV 미연결 상태라 opBrief는 no_store, sync는 503에서 멈춘다)
const assert = require("assert");
delete process.env.KV_REST_API_URL; delete process.env.UPSTASH_REDIS_REST_URL;
process.env.KIS_APPKEY = "test-app"; process.env.KIS_APPSECRET = "test-secret"; // 가짜 값(호출 안 함)
const FULL = "full-token-for-test", READ = "read-token-for-test";
process.env.DASH_TOKEN = FULL; process.env.DASH_READ_TOKEN = READ;

const { authLevel, READ_ACTIONS } = require("../lib/dash-auth.js");
const kis = require("../api/kis.js");
const sync = require("../api/sync.js");

let pass = 0;
async function test(label, fn) { await fn(); pass++; console.log("통과:", label); }
const req = (tok, query, method = "GET") => ({ method, query, headers: tok ? { "x-dash-token": tok } : {} });
function res() {
  const r = { code: 0, body: null, headers: {} };
  r.setHeader = (k, v) => { r.headers[k] = v; };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.end = () => r;
  return r;
}
async function call(h, rq) { const r = res(); await h(rq, r); return r; }

(async () => {
  await test("authLevel — 전체·읽기·틀림·없음", () => {
    const env = { DASH_TOKEN: FULL, DASH_READ_TOKEN: READ };
    assert.strictEqual(authLevel(req(FULL), env), "full");
    assert.strictEqual(authLevel(req(READ), env), "read");
    assert.strictEqual(authLevel(req("wrong"), env), null);
    assert.strictEqual(authLevel(req(""), env), null);
    assert.strictEqual(authLevel(req(READ + "x"), env), null);
  });
  await test("authLevel — DASH_TOKEN 미설정이면 기존처럼 모두 통과", () => {
    assert.strictEqual(authLevel(req(""), {}), "full");
    assert.strictEqual(authLevel(req("아무거나"), {}), "full");
  });
  await test("허용 목록 = opBrief·balance·trades·realized", () => {
    assert.deepStrictEqual(READ_ACTIONS, ["opBrief", "balance", "trades", "realized"]);
  });

  await test("읽기 토큰 — opBrief 통과(KV 없음 → no_store 200)", async () => {
    const r = await call(kis, req(READ, { action: "opBrief" }));
    assert.strictEqual(r.code, 200); assert.strictEqual(r.body.status, "no_store");
  });
  for (const action of ["price", "quote", "daily", "minute", "finance", "rank", "cond", "condResult", "index", "news", "macro", "order", "placeOrder", undefined]) {
    await test(`읽기 토큰 — ${action || "(action 없음 = price)"} 거부 403`, async () => {
      const r = await call(kis, req(READ, action ? { action, symbol: "005930" } : { symbol: "005930" }));
      assert.strictEqual(r.code, 403); assert.ok(r.body.allowed);
    });
  }
  await test("토큰 없음·틀림 — 401", async () => {
    for (const t of ["", "wrong"]) {
      const r = await call(kis, req(t, { action: "opBrief" }));
      assert.strictEqual(r.code, 401); assert.strictEqual(r.body.needToken, true);
    }
  });
  await test("전체 토큰 — opBrief 통과, 기존 동작은 인증 단계에서 막히지 않음", async () => {
    assert.strictEqual((await call(kis, req(FULL, { action: "opBrief" }))).code, 200);
    // symbol이 틀린 price는 인증을 지나 입력 검사(400)에서 멈춘다 = 인증은 통과
    assert.strictEqual((await call(kis, req(FULL, { action: "price", symbol: "x" }))).code, 400);
  });

  await test("sync — 읽기 토큰은 쓰기(POST)·읽기(GET) 모두 403", async () => {
    for (const m of ["POST", "GET"]) {
      const r = await call(sync, req(READ, { key: "watchStocks" }, m));
      assert.strictEqual(r.code, 403, m);
    }
  });
  await test("sync — 토큰 없음 401, 전체 토큰은 인증 통과(KV 없음 → 503)", async () => {
    assert.strictEqual((await call(sync, req("", { key: "foods" }, "POST"))).code, 401);
    assert.strictEqual((await call(sync, req(FULL, { key: "watchStocks" }, "POST"))).code, 503);
  });
  console.log(`\n${pass}개 통과`);
})().catch((e) => { console.error(e); process.exit(1); });
