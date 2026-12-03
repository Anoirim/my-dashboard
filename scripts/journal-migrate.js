// 투자팀 매매 기록 파일 → 대시보드 서버(/api/journal) 한 번 옮기기. 외부 패키지 없음(Node 18+ fetch)
//
//   미리보기(서버 읽기만):  node scripts/journal-migrate.js <trade-journal.md 경로>
//   실제로 올리기:          node scripts/journal-migrate.js <trade-journal.md 경로> --apply
//   환경변수: DASH_URL(배포 주소, 예 https://<배포 주소>), DASH_JOURNAL_TOKEN(투자팀 토큰)
//   - 토큰은 헤더로만 보내고 화면에 찍지 않는다
//   - 서버에 이미 있는 매매 건·월별 메모는 덮어쓰지 않는다(다시 실행해도 안전). 예외: 2026-12 "시험" 메모(lib/journal-migrate.js TEST_MEMO)
//   - 요청 하나라도 실패하면 거기서 멈춘다. 지우는 요청은 없다
// 바꾸기 규칙은 lib/journal-migrate.js 맨 위
const fs = require("fs");
const { parseJournalMd, planMigration } = require("../lib/journal-migrate.js");

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const apply = args.includes("--apply");
const URL_ = (process.env.DASH_URL || "").replace(/\/+$/, "");
const TOKEN = process.env.DASH_JOURNAL_TOKEN || "";

async function api(kind, method, body) {
  const r = await fetch(`${URL_}/api/journal?kind=${kind}`, {
    method,
    headers: { "x-dash-token": TOKEN, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const j = await r.json().catch(() => ({ error: "응답을 읽지 못함" }));
  return { status: r.status, j };
}

(async () => {
  if (!file) { console.error("사용법: node scripts/journal-migrate.js <trade-journal.md 경로> [--apply]"); process.exit(2); }
  const parsed = parseJournalMd(fs.readFileSync(file, "utf8"));
  console.log(`파일에서 읽음: 매매 건 기록 ${parsed.pos.length}개, 월별 메모 ${parsed.months.length}개`);
  parsed.notes.forEach((n) => console.log("  - " + n));
  if (parsed.extraMistakes.length) console.log("  - 고정 목록 밖 실수 종류(화면에서 '그 밖'으로 적을 수 있음): " + parsed.extraMistakes.join(", "));
  if (parsed.problems.length) { console.log("바꾸지 못한 것:"); parsed.problems.forEach((p) => console.log("  ! " + p)); }

  let server = { pos: [], month: {} };
  if (URL_ && TOKEN) {
    const p = await api("pos", "GET"), m = await api("month", "GET");
    if (p.status !== 200 || m.status !== 200) {
      console.error(`서버 읽기 실패(pos ${p.status}, month ${m.status}): ${p.j.error || m.j.error || ""}`); process.exit(1);
    }
    server = { pos: p.j.data || [], month: m.j.data || {} };
    console.log(`서버 현재: 매매 건 기록 ${server.pos.length}개, 월별 메모 ${Object.keys(server.month).length}개`);
  } else {
    console.log("DASH_URL·DASH_JOURNAL_TOKEN이 없어 서버를 비어 있다고 보고 계획만 보여줌");
    if (apply) { console.error("--apply는 DASH_URL·DASH_JOURNAL_TOKEN이 있어야 합니다."); process.exit(2); }
  }

  const plan = planMigration(parsed, server);
  console.log(`보낼 요청 ${plan.steps.length}개:`);
  plan.steps.forEach((s, i) => console.log(`  ${i + 1}. ${s.kind} ${s.kind === "pos" ? s.body.item.id + " (" + s.body.item.status + ")" : s.body.ym}${s.note ? " — " + s.note : ""}`));
  plan.skipped.forEach((s) => console.log("  건너뜀: " + s));
  if (parsed.problems.length) console.log("※ 바꾸지 못한 것이 있습니다. 위 목록을 확인하고 필요하면 대시보드 화면에서 손으로 적으세요.");
  if (!apply) { console.log("미리보기만 했습니다. 올리려면 --apply를 붙여 다시 실행하세요."); return; }

  for (let i = 0; i < plan.steps.length; i++) {
    const s = plan.steps[i];
    const r = await api(s.kind, "POST", s.body);
    if (r.status !== 200) {
      console.error(`${i + 1}번째 요청 실패(${r.status}): ${r.j.error || ""} ${(r.j.errors || []).join(", ")}`);
      console.error("여기서 멈춥니다. 앞의 요청은 이미 저장됐습니다. 원인을 고친 뒤 다시 실행하면 저장된 것은 건너뜁니다.");
      process.exit(1);
    }
    console.log(`  ${i + 1}. 저장됨 (rev ${(r.j.item && r.j.item.rev) || "?"})`);
  }
  console.log("옮기기 끝. 투자팀 파일 맨 위에 '원본은 대시보드' 한 줄을 넣고, 대시보드 '매매 기록·복기' 카드에서 확인하세요.");
})().catch((e) => { console.error("실패: " + ((e && e.message) || e)); process.exit(1); });
