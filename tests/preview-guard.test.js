// 미리보기 차단·DASH_TOKEN 미설정 거부 단위 테스트. 실행: node tests/preview-guard.test.js
// 표: 환경 3가지(production·preview·DASH_TOKEN 없음) × 토큰 4종(전체·읽기·journal·틀림/없음) × 동작
// 실제 api/kis.js·api/sync.js·api/journal.js 핸들러에 가짜 요청을 넣는다. 네트워크에 닿기 전에 끝나는 경로만 쓴다
// (KV·계좌 미설정이라 인증을 지난 요청은 opBrief 200 no_store, balance·trades·realized 200 "계좌가 설정되지 않았습니다",
//  backtest 400(codes 없음), 주문(가상) 400(symbol 틀림), sync·journal 503에서 멈춘다)
const assert = require("assert");
delete process.env.KV_REST_API_URL; delete process.env.UPSTASH_REDIS_REST_URL;
for (let i = 1; i <= 4; i++) delete process.env["KIS_ACCT" + i + "_NO"];
process.env.KIS_APPKEY = "test-app"; process.env.KIS_APPSECRET = "test-secret"; // 가짜 값(호출 안 함)
const FULL = "full-token-for-test", READ = "read-token-for-test", JOURNAL = "journal-token-for-test";

const { PREVIEW_MSG } = require("../lib/dash-auth.js");
const kis = require("../api/kis.js");
const sync = require("../api/sync.js");
const journal = require("../api/journal.js");

let pass = 0;
async function test(label, fn) { await fn(); pass++; console.log("통과:", label); }
const req = (tok, query, method = "GET") => ({ method, query, headers: tok ? { "x-dash-token": tok } : {} });
function res() {
  const r = { code: 0, body: null };
  r.setHeader = () => {};
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.end = () => r;
  return r;
}
async function call(h, rq) { const r = res(); await h(rq, r); return r; }

const ENVS = {
  production: { VERCEL_ENV: "production", DASH_TOKEN: FULL, DASH_READ_TOKEN: READ, DASH_JOURNAL_TOKEN: JOURNAL },
  preview: { VERCEL_ENV: "preview", DASH_TOKEN: FULL, DASH_READ_TOKEN: READ, DASH_JOURNAL_TOKEN: JOURNAL },
  "DASH_TOKEN 없음": { VERCEL_ENV: "production", DASH_TOKEN: "", DASH_READ_TOKEN: READ, DASH_JOURNAL_TOKEN: JOURNAL },
};
function useEnv(e) { for (const [k, v] of Object.entries(e)) { if (v) process.env[k] = v; else delete process.env[k]; } }

// [이름, 핸들러, 쿼리, 메서드, 인증 통과 때 코드, 쓰기(미리보기 차단 대상)인지]
const ROWS = [
  ["주문(가상 order)", kis, { action: "order", symbol: "x" }, "GET", 400, true],
  ["주문(가상 orderCash, POST)", kis, { action: "orderCash", symbol: "x" }, "POST", 400, true],
  ["journal 쓰기", journal, { kind: "pos" }, "POST", 503, true],
  ["journal 의견 쓰기", journal, { kind: "opinion" }, "POST", 503, true],
  ["sync 쓰기", sync, { key: "watchStocks" }, "POST", 503, true],
  ["opBrief", kis, { action: "opBrief" }, "GET", 200, false],
  ["balance", kis, { action: "balance" }, "GET", 200, false],
  ["trades", kis, { action: "trades" }, "GET", 200, false],
  ["realized", kis, { action: "realized" }, "GET", 200, false],
  ["backtest", kis, { action: "backtest" }, "GET", 400, false],
  ["backtest7", kis, { action: "backtest7" }, "GET", 400, false],
  ["daily", kis, { action: "daily", symbol: "x" }, "GET", 400, false],
  ["journal 읽기", journal, { kind: "opinion" }, "GET", 503, false],
  ["sync 읽기", sync, { key: "foods" }, "GET", 503, false],
];
// 토큰 단계별로 열리는 동작(환경과 무관)
const OPEN = {
  full: () => true,
  read: (n) => ["opBrief", "balance", "trades", "realized"].includes(n),
  journal: (n) => ["opBrief", "balance", "trades", "realized", "backtest", "backtest7", "daily", "journal 쓰기", "journal 의견 쓰기", "journal 읽기"].includes(n),
};
const TOKENS = [["전체", FULL], ["읽기", READ], ["journal", JOURNAL], ["틀림", "wrong-token"], ["없음", ""]];

function expect(envName, tok, row) {
  const [name, , , , okCode, write] = row;
  if (envName === "preview" && write) return 403; // 토큰과 상관없이
  const lv = tok === FULL ? (envName === "DASH_TOKEN 없음" ? null : "full") : tok === READ ? "read" : tok === JOURNAL ? "journal" : null;
  if (!lv) return 401;
  return OPEN[lv](name) ? okCode : 403;
}

(async () => {
  const summary = {};
  for (const [envName, env] of Object.entries(ENVS)) {
    useEnv(env);
    for (const [tname, tok] of TOKENS) {
      for (const row of ROWS) {
        const want = expect(envName, tok, row);
        await test(`${envName} × ${tname} × ${row[0]} → ${want}`, async () => {
          const r = await call(row[1], req(tok, row[2], row[3]));
          assert.strictEqual(r.code, want, JSON.stringify(r.body));
          if (envName === "preview" && row[5]) { assert.strictEqual(r.body.error, PREVIEW_MSG); assert.strictEqual(r.body.preview, true); }
          else assert.ok(!(r.body && r.body.preview), "미리보기 표시가 붙으면 안 됨");
        });
        summary[`${envName}|${tname}`] = (summary[`${envName}|${tname}`] || "") + (want === 401 ? "X" : want === 403 ? "-" : "O");
      }
    }
  }

  await test("env 동작 — 토큰 없이 미리보기 여부만", async () => {
    for (const [envName, want] of [["production", false], ["preview", true], ["DASH_TOKEN 없음", false]]) {
      useEnv(ENVS[envName]);
      const r = await call(kis, req("", { action: "env" }));
      assert.strictEqual(r.code, 200);
      assert.deepStrictEqual(r.body, { preview: want });
    }
  });
  await test("미리보기 — 모르는 kis 동작은 쓰기로 보고 막는다(허용 목록)", async () => {
    useEnv(ENVS.preview);
    for (const action of ["sell", "buy", "cancel", "journal", "env2"]) {
      const r = await call(kis, req(FULL, { action, symbol: "005930" }));
      assert.strictEqual(r.code, 403, action); assert.strictEqual(r.body.preview, true);
    }
  });
  await test("미리보기 — 모든 kis 조회 동작은 전체 토큰으로 인증을 지난다", async () => {
    useEnv(ENVS.preview);
    const { KIS_READ_ACTIONS } = require("../lib/dash-auth.js");
    for (const action of KIS_READ_ACTIONS) {
      if (["price", "quote", "daily", "finance", "minute"].includes(action)) {
        const r = await call(kis, req(FULL, { action, symbol: "x" })); // symbol 틀림 → 입력 검사 400
        assert.strictEqual(r.code, 400, action);
      }
    }
  });

  console.log("\n표(O 통과 · - 403 · X 401), 동작 순서:", ROWS.map((r) => r[0]).join(" / "));
  for (const [k, v] of Object.entries(summary)) console.log(k.padEnd(24), v);
  console.log(`\n${pass}개 통과`);
})().catch((e) => { console.error(e); process.exit(1); });
