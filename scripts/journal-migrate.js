// 투자팀 매매 기록 파일 → 대시보드 서버(/api/journal) 한 번 옮기기. 외부 패키지 없음(Node 18+ fetch)
//
//   미리보기(서버 읽기만):  node scripts/journal-migrate.js <trade-journal.md 경로> [--env <비밀 파일>]
//   실제로 올리기:          node scripts/journal-migrate.js <trade-journal.md 경로> [--env <비밀 파일>] --apply
//   연결 정보: 환경변수 DASH_URL(배포 주소), DASH_JOURNAL_TOKEN(투자팀 토큰), VERCEL_BYPASS(Vercel 보호 우회 값, 없으면 빈 값)
//     --env를 주면 그 파일(KEY=값 줄)에서 위 세 값만 읽는다. 환경변수가 이미 있으면 환경변수가 이긴다
//   - 토큰·우회 값은 헤더로만 보내고 화면·로그에 찍지 않는다. VERCEL_BYPASS가 비면 우회 헤더를 붙이지 않는다
//   - 응답이 200 + 기대한 JSON이 아니면(보호 화면·리디렉션·오류) 실패로 보고 상태 코드와 이유를 보여 준다.
//     읽기에 실패했는데 "서버 0개"로 보이거나, 쓰기에 실패했는데 "저장됨"으로 보이지 않게
//   - 서버에 이미 있는 매매 건·월별 메모는 덮어쓰지 않는다(다시 실행해도 안전). 예외: 2026-12 "시험" 메모(lib/journal-migrate.js TEST_MEMO)
//   - 요청 하나라도 실패하면 거기서 멈춘다. 지우는 요청은 없다
// 바꾸기 규칙은 lib/journal-migrate.js 맨 위. 단위 테스트: node tests/journal-migrate-cli.test.js
const fs = require("fs");
const { parseJournalMd, planMigration } = require("../lib/journal-migrate.js");

const ENV_KEYS = ["DASH_URL", "DASH_JOURNAL_TOKEN", "VERCEL_BYPASS"];

// 비밀 파일에서 연결 정보 세 값만 읽는다(값은 돌려주기만 하고 찍지 않는다). "export ", 따옴표 허용
function readEnvText(text) {
  const out = {};
  String(text || "").split(/\r?\n/).forEach((line) => {
    const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || !ENV_KEYS.includes(m[1])) return;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  });
  return out;
}

// 요청마다 { ok, status, j, reason }. ok = 200이고 JSON이며 모양이 맞을 때만
function makeApi({ url, token, bypass, fetchImpl }) {
  const base = String(url || "").replace(/\/+$/, "");
  const f = fetchImpl || globalThis.fetch;
  return async function api(kind, method, body) {
    const headers = { "x-dash-token": token };
    if (bypass) headers["x-vercel-protection-bypass"] = bypass;
    if (body) headers["content-type"] = "application/json";
    let r;
    try {
      // 리디렉션(로그인 화면 등)을 따라가면 200 HTML이 와서 성공처럼 보인다 → 따라가지 않고 실패로 본다
      r = await f(`${base}/api/journal?kind=${kind}`, { method, headers, redirect: "manual", ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch (e) {
      return { ok: false, status: 0, j: {}, reason: "연결 실패(" + ((e && e.message) || e) + ")" };
    }
    const text = await r.text().catch(() => "");
    let j = null;
    try { j = JSON.parse(text); } catch (e) { j = null; }
    if (!j || typeof j !== "object") {
      const hint = r.status === 401 || r.status === 403 || (r.status >= 300 && r.status < 400)
        ? " — Vercel 보호 화면일 수 있음: VERCEL_BYPASS 값을 확인하세요" : "";
      return { ok: false, status: r.status, j: {}, reason: "JSON이 아닌 응답" + hint };
    }
    const why = [j.error, ...(Array.isArray(j.errors) ? j.errors : [])].filter(Boolean).join(", ");
    if (r.status !== 200) return { ok: false, status: r.status, j, reason: why || "서버가 거절함" };
    const shapeOk = method === "GET"
      ? (kind === "month" ? j.data && typeof j.data === "object" && !Array.isArray(j.data) : Array.isArray(j.data))
      : j.ok === true;
    if (!shapeOk) return { ok: false, status: r.status, j, reason: "응답 모양이 예상과 다름(" + (method === "GET" ? "data 없음" : "ok 없음") + ")" };
    return { ok: true, status: r.status, j, reason: "" };
  };
}
const failText = (r) => `상태 ${r.status || "없음"}: ${r.reason}`;

// 서버의 매매 건·월별 메모를 읽는다. 하나라도 실패하면 { error }
async function readServer(api) {
  const p = await api("pos", "GET"), m = await api("month", "GET");
  if (!p.ok || !m.ok) {
    const parts = [];
    if (!p.ok) parts.push("매매 건 " + failText(p));
    if (!m.ok) parts.push("월별 메모 " + failText(m));
    return { error: parts.join(" / ") };
  }
  return { pos: p.j.data, month: m.j.data };
}

async function main(argv, env, log, err) {
  const args = argv.slice();
  const ei = args.indexOf("--env");
  let fileEnv = {};
  if (ei >= 0) {
    const p = args[ei + 1];
    if (!p) { err("--env 뒤에 비밀 파일 경로가 필요합니다."); return 2; }
    try { fileEnv = readEnvText(fs.readFileSync(p, "utf8")); } catch (e) { err("비밀 파일을 읽지 못했습니다(" + e.code + ")."); return 2; }
    args.splice(ei, 2);
  }
  const pick = (k) => (env[k] != null && env[k] !== "" ? env[k] : fileEnv[k] || "");
  const URL_ = pick("DASH_URL"), TOKEN = pick("DASH_JOURNAL_TOKEN"), BYPASS = pick("VERCEL_BYPASS");
  const file = args.find((a) => !a.startsWith("--"));
  const apply = args.includes("--apply");
  if (!file) { err("사용법: node scripts/journal-migrate.js <trade-journal.md 경로> [--env <비밀 파일>] [--apply]"); return 2; }

  const parsed = parseJournalMd(fs.readFileSync(file, "utf8"));
  log(`파일에서 읽음: 매매 건 기록 ${parsed.pos.length}개, 월별 메모 ${parsed.months.length}개`);
  parsed.notes.forEach((n) => log("  - " + n));
  if (parsed.extraMistakes.length) log("  - 고정 목록 밖 실수 종류(화면에서 '그 밖'으로 적을 수 있음): " + parsed.extraMistakes.join(", "));
  if (parsed.problems.length) { log("바꾸지 못한 것:"); parsed.problems.forEach((p) => log("  ! " + p)); }

  const api = makeApi({ url: URL_, token: TOKEN, bypass: BYPASS });
  let server = { pos: [], month: {} };
  if (URL_ && TOKEN) {
    log(`서버 연결: 보호 우회 헤더 ${BYPASS ? "붙임" : "안 붙임(VERCEL_BYPASS 없음)"}`);
    const s = await readServer(api);
    if (s.error) { err("서버 읽기 실패 — " + s.error); err("서버 내용을 모르므로 계획을 세우지 않고 멈춥니다."); return 1; }
    server = s;
    log(`서버 현재: 매매 건 기록 ${server.pos.length}개, 월별 메모 ${Object.keys(server.month).length}개`);
  } else {
    log("서버 확인 안 함(DASH_URL·DASH_JOURNAL_TOKEN 없음) — 서버가 비어 있다고 가정한 계획만 보여줌");
    if (apply) { err("--apply는 DASH_URL·DASH_JOURNAL_TOKEN이 있어야 합니다."); return 2; }
  }

  const plan = planMigration(parsed, server);
  log(`보낼 요청 ${plan.steps.length}개:`);
  plan.steps.forEach((s, i) => log(`  ${i + 1}. ${s.kind} ${s.kind === "pos" ? s.body.item.id + " (" + s.body.item.status + ")" : s.body.ym}${s.note ? " — " + s.note : ""}`));
  plan.skipped.forEach((s) => log("  건너뜀: " + s));
  if (parsed.problems.length) log("※ 바꾸지 못한 것이 있습니다. 위 목록을 확인하고 필요하면 대시보드 화면에서 손으로 적으세요.");
  if (!apply) { log("미리보기만 했습니다. 올리려면 --apply를 붙여 다시 실행하세요."); return 0; }

  for (let i = 0; i < plan.steps.length; i++) {
    const s = plan.steps[i];
    const r = await api(s.kind, "POST", s.body);
    if (!r.ok) {
      err(`${i + 1}번째 요청 실패 — ${failText(r)}`);
      err(i ? `여기서 멈춥니다. 앞의 ${i}개는 저장됐습니다. 원인을 고친 뒤 다시 실행하면 저장된 것은 건너뜁니다.` : "여기서 멈춥니다. 아무것도 저장되지 않았습니다.");
      return 1;
    }
    log(`  ${i + 1}. 저장됨 (rev ${(r.j.item && r.j.item.rev) || "?"})`);
  }
  // 올린 뒤 서버를 다시 읽어 실제로 들어갔는지 보여 준다
  const after = await readServer(api);
  if (after.error) { err("올린 뒤 확인 읽기 실패 — " + after.error); return 1; }
  log(`옮긴 뒤 서버: 매매 건 기록 ${after.pos.length}개, 월별 메모 ${Object.keys(after.month).length}개`);
  log("옮기기 끝. 투자팀 파일 맨 위에 '원본은 대시보드' 한 줄을 넣고, 대시보드 '매매 기록·복기' 카드에서 확인하세요.");
  return 0;
}

module.exports = { readEnvText, makeApi, readServer, main };

if (require.main === module) {
  main(process.argv.slice(2), process.env, (s) => console.log(s), (s) => console.error(s))
    .then((code) => { process.exitCode = code; })
    .catch((e) => { console.error("실패: " + ((e && e.message) || e)); process.exitCode = 1; });
}
