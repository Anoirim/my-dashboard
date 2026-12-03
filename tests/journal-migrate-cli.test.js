// 옮기기 명령(scripts/journal-migrate.js)의 서버 연결 부분 단위 테스트. 실행: node tests/journal-migrate-cli.test.js
// 네트워크 없음: fetch를 가짜로 바꾼다. 토큰·우회 값은 가짜 문자열이고, 출력에 찍히지 않는지 본다
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { readEnvText, makeApi, main } = require("../scripts/journal-migrate.js");

let pass = 0;
async function test(label, fn) { await fn(); pass++; console.log("통과:", label); }

const TOKEN = "fake-token-xyz", BYPASS = "fake-bypass-abc";
// 가짜 응답: (url, opt) → { status, body(문자열) }
function fakeFetch(route) {
  const calls = [];
  const f = async (url, opt) => {
    calls.push({ url, opt });
    const r = route(url, opt);
    return { status: r.status, text: async () => r.body };
  };
  return { f, calls };
}
const J = (o) => JSON.stringify(o);

(async () => {
  await test("비밀 파일에서 세 값만 읽음(export·따옴표 허용, 다른 키 무시)", () => {
    const e = readEnvText(`# 주석\nDASH_URL=https://example.test/\nexport DASH_JOURNAL_TOKEN="${TOKEN}"\nVERCEL_BYPASS=\nDASH_READ_TOKEN=x\n`);
    assert.deepStrictEqual(e, { DASH_URL: "https://example.test/", DASH_JOURNAL_TOKEN: TOKEN, VERCEL_BYPASS: "" });
  });

  await test("우회 값이 있으면 헤더를 붙이고, 비면 안 붙임. 리디렉션은 따라가지 않음", async () => {
    const a = fakeFetch(() => ({ status: 200, body: J({ data: [] }) }));
    await makeApi({ url: "https://x.test/", token: TOKEN, bypass: BYPASS, fetchImpl: a.f })("pos", "GET");
    assert.strictEqual(a.calls[0].url, "https://x.test/api/journal?kind=pos");
    assert.strictEqual(a.calls[0].opt.headers["x-vercel-protection-bypass"], BYPASS);
    assert.strictEqual(a.calls[0].opt.headers["x-dash-token"], TOKEN);
    assert.strictEqual(a.calls[0].opt.redirect, "manual");
    const b = fakeFetch(() => ({ status: 200, body: J({ data: [] }) }));
    await makeApi({ url: "https://x.test", token: TOKEN, bypass: "", fetchImpl: b.f })("pos", "GET");
    assert.ok(!("x-vercel-protection-bypass" in b.calls[0].opt.headers));
  });

  await test("보호 화면(401 HTML)·리디렉션·200 HTML은 실패 + 상태 코드와 이유", async () => {
    for (const [status, body] of [[401, "<html>Authentication Required</html>"], [307, ""], [200, "<!doctype html><title>login</title>"]]) {
      const r = await makeApi({ url: "u", token: TOKEN, fetchImpl: fakeFetch(() => ({ status, body })).f })("pos", "GET");
      assert.strictEqual(r.ok, false); assert.strictEqual(r.status, status);
      assert.ok(r.reason.startsWith("JSON이 아닌 응답"), r.reason);
      if (status !== 200) assert.ok(r.reason.includes("VERCEL_BYPASS"));
    }
  });

  await test("200 JSON이라도 모양이 다르면 실패(읽기 data 없음, 쓰기 ok 없음), 400은 서버 이유", async () => {
    const mk = (status, body) => makeApi({ url: "u", token: TOKEN, fetchImpl: fakeFetch(() => ({ status, body: J(body) })).f });
    assert.strictEqual((await mk(200, {})("pos", "GET")).ok, false);
    assert.strictEqual((await mk(200, { data: [] })("month", "GET")).ok, false); // month는 객체
    assert.strictEqual((await mk(200, { data: {} })("month", "GET")).ok, true);
    assert.strictEqual((await mk(200, { error: "x" })("pos", "POST", { item: {} })).ok, false);
    const r = await mk(400, { error: "저장하지 않았습니다.", errors: ["id가 없음"] })("pos", "POST", { item: {} });
    assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, "저장하지 않았습니다., id가 없음");
  });

  // ==== main 전체 흐름(가짜 파일 + 가짜 서버)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jr-cli-"));
  const md = path.join(dir, "journal.md");
  fs.writeFileSync(md, "# 빈 파일\n");
  const envFile = path.join(dir, "dashboard.env");
  fs.writeFileSync(envFile, `DASH_URL=https://x.test\nDASH_JOURNAL_TOKEN=${TOKEN}\nVERCEL_BYPASS=${BYPASS}\n`);
  const run = async (route, extra = []) => {
    const out = [], err = [];
    const orig = globalThis.fetch;
    globalThis.fetch = fakeFetch(route).f;
    try {
      const code = await main([md, "--env", envFile, ...extra], {}, (s) => out.push(s), (s) => err.push(s));
      return { code, out: out.join("\n"), err: err.join("\n") };
    } finally { globalThis.fetch = orig; }
  };

  await test("읽기가 막히면 '서버 현재 0개'가 아니라 실패(상태·이유)로 멈춤", async () => {
    const r = await run(() => ({ status: 401, body: "<html>blocked</html>" }));
    assert.strictEqual(r.code, 1);
    assert.ok(!r.out.includes("서버 현재"), r.out);
    assert.ok(r.err.includes("서버 읽기 실패") && r.err.includes("상태 401") && r.err.includes("VERCEL_BYPASS"), r.err);
  });

  await test("정상 읽기면 서버 개수와 우회 헤더 여부만 찍고, 토큰·우회 값은 출력에 없음", async () => {
    const r = await run((url) => ({ status: 200, body: J({ data: url.endsWith("month") ? { "2026-11": { nextFix: "", rev: 1 } } : [] }) }));
    assert.strictEqual(r.code, 0);
    assert.ok(r.out.includes("서버 현재: 매매 건 기록 0개, 월별 메모 1개"), r.out);
    assert.ok(r.out.includes("보호 우회 헤더 붙임"));
    assert.ok(!(r.out + r.err).includes(TOKEN) && !(r.out + r.err).includes(BYPASS));
  });

  await test("빈 환경변수는 비밀 파일 값을 덮지 않음", async () => {
    const out = [];
    const orig = globalThis.fetch; const ff = fakeFetch(() => ({ status: 200, body: J({ data: [] }) }));
    globalThis.fetch = async (u, o) => (u.endsWith("month") ? { status: 200, text: async () => J({ data: {} }) } : ff.f(u, o));
    try { await main([md, "--env", envFile], { VERCEL_BYPASS: "" }, (s) => out.push(s), () => {}); }
    finally { globalThis.fetch = orig; }
    assert.ok(out.join("\n").includes("보호 우회 헤더 붙임")); // 빈 환경변수는 파일 값을 덮지 않는다
  });

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\n${pass}개 통과`);
})().catch((e) => { console.error(e); process.exit(1); });
