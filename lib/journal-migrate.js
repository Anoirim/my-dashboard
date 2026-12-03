// 투자팀 매매 기록 파일(마크다운) → 매매 기록 서버 칸(dash_jr_pos·dash_jr_month) 바꾸기. 순수 함수.
// 실행(서버 읽기·쓰기)은 scripts/journal-migrate.js, 단위 테스트는 tests/journal-migrate.test.js
// 바꾸기 규칙
//   - "## 보유 중" 표 한 줄 → 매매 건 기록 1개(open). id = 계좌|코드|첫 매수일 (화면이 체결로 묶은 건의 id와 같음)
//     손절가·목표가가 숫자가 아니면(예: "정하지 않음") null로 두고 원문은 가설 끝 괄호에 남긴다
//     손절가·가설 글에 "장기"가 있으면 기간 = 장기
//   - "## 매매 기록" 표 한 줄 → 종목 이름(계좌)으로 보유 표에서 코드를 찾는다
//     같은 계좌·코드·매수일의 보유 기록이 있으면(일부만 판 경우) 그 기록의 교훈 칸에 "[파일 매매 기록 #n] …"으로 붙인다
//     없으면 따로 closed 기록 1개. 손익·청산·최대 손실/이익 같은 자동 계산 칸은 원문 그대로 교훈 칸에 남긴다(화면은 체결로 다시 계산)
//   - "## 월별 복기" 표 → 달마다 "다음 달 고칠 것"만(나머지 칸은 화면이 자동 집계)
//   - 파일에 없는 칸은 만들지 않는다. 저장 전 검사는 서버와 같은 validatePos·validateMonth
const { jrPosId, JR_MISTAKES } = require("../journal-calc.js");
const C = require("./journal-core.js");

const RULES = ["예", "아니오", "일부"];
const squash = (s) => String(s || "").replace(/\s/g, "");

// "## 제목" 마다 { title, lines }
function sections(text) {
  const out = [];
  let cur = null;
  String(text || "").split(/\r?\n/).forEach((line) => {
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) { cur = { title: m[1], lines: [] }; out.push(cur); }
    else if (cur) cur.lines.push(line);
  });
  return out;
}
// 마크다운 표 → { head:[], rows:[[]] }. 구분 줄(---)은 건너뛴다
function table(lines) {
  const rows = lines.filter((l) => /^\s*\|/.test(l))
    .map((l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim()));
  const body = rows.slice(1).filter((r) => !r.every((c) => /^:?-{2,}:?$/.test(c) || c === ""));
  return { head: rows[0] || [], rows: body };
}
const findSec = (secs, name) => secs.find((s) => squash(s.title).startsWith(squash(name)));
function cellOf(head) {
  return (row, name) => {
    const i = head.findIndex((h) => squash(h).startsWith(squash(name)));
    return i >= 0 ? (row[i] || "").trim() : "";
  };
}
// 숫자만 있는 칸(쉼표·"원" 허용)만 값으로 본다
function num(s) {
  const m = /^(\d+(?:\.\d+)?)\s*원?$/.exec(String(s || "").replace(/,/g, "").trim());
  return m ? +m[1] : null;
}
function ymd8(s) {
  const m = /(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
  return m ? m[1] + m[2] + m[3] : null;
}

// text → { pos:[기록], months:[{ym,nextFix}], problems:[바꾸지 못한 것], notes:[바꾸며 한 일], extraMistakes:[] }
function parseJournalMd(text) {
  const secs = sections(text);
  const problems = [], notes = [], pos = [], months = [];
  const byId = new Map();

  const hold = findSec(secs, "보유 중");
  const holdRows = [];
  if (hold) {
    const t = table(hold.lines), cell = cellOf(t.head);
    t.rows.forEach((r, i) => {
      const name = cell(r, "종목"), code = cell(r, "코드"), acct = cell(r, "계좌"), d = ymd8(cell(r, "첫 매수일"));
      if (!/^[0-9A-Z]{6}$/.test(code) || !acct || !d) { problems.push(`보유 중 ${i + 1}번째 줄: 코드·계좌·첫 매수일 중 빈 칸이 있어 건너뜀`); return; }
      holdRows.push({ name, code, acct });
      const thesis = cell(r, "왜 샀나"), stopTxt = cell(r, "손절가"), targetTxt = cell(r, "목표가");
      const stop = num(stopTxt), target = num(targetTxt), memo = [];
      if (stopTxt && stop == null) memo.push("손절가: " + stopTxt);
      if (targetTxt && target == null) memo.push("목표가: " + targetTxt);
      const item = {
        id: jrPosId(acct, code, d), acct, code, name, status: "open",
        horizon: /장기/.test(stopTxt + " " + thesis) ? "장기" : "",
        thesis: thesis + (memo.length ? (thesis ? "\n" : "") + "(" + memo.join(" · ") + ")" : ""),
        stop, target,
      };
      if (byId.has(item.id)) { problems.push(`보유 중 ${i + 1}번째 줄: 같은 계좌·종목·첫 매수일이 이미 있어 건너뜀`); return; }
      byId.set(item.id, item); pos.push(item);
    });
  } else problems.push("'## 보유 중' 표를 찾지 못함");

  const trade = findSec(secs, "매매 기록");
  if (trade) {
    const t = table(trade.lines), cell = cellOf(t.head);
    t.rows.forEach((r, i) => {
      const no = cell(r, "#") || String(i + 1);
      const raw = cell(r, "종목"), m = /^(.*?)\s*\(([^)]+)\)\s*$/.exec(raw);
      const name = m ? m[1].trim() : raw, acct = m ? m[2].trim() : "";
      const hit = holdRows.filter((h) => h.name === name && (!acct || h.acct === acct));
      const code = hit.length ? hit[0].code : "";
      const buyTxt = cell(r, "매수일"), d = ymd8(buyTxt);
      if (!code || !acct || !d) { problems.push(`매매 기록 #${no}: 종목코드(보유 표에서 이름으로 찾음)·계좌·매수일을 알 수 없어 건너뜀 — 손으로 옮겨야 함`); return; }
      const ruleTxt = cell(r, "규칙"), hypo = cell(r, "가설"), stopTgt = cell(r, "손절·목표");
      const parts = [`[파일 매매 기록 #${no}] 매수 ${buyTxt}`];
      const add = (label, v) => { if (v) parts.push(`${label} ${v}`); };
      add("/ 청산", cell(r, "청산일"));
      add("/ 손익", cell(r, "비용 뺀 손익"));
      add("/ 보유 중 최대 손실·이익", cell(r, "보유 중 최대"));
      add("/ 손절·목표", stopTgt);
      if (ruleTxt && !RULES.includes(ruleTxt)) add("/ 규칙 지킴", ruleTxt);
      add("/ 교훈", cell(r, "한 줄 교훈"));
      const mistakes = cell(r, "실수 종류").split(/\s*[\/,]\s*/).map((x) => x.trim()).filter(Boolean);
      const id = jrPosId(acct, code, d), host = byId.get(id);
      if (host) {
        host.lesson = (host.lesson ? host.lesson + "\n" : "") + parts.join(" ") + (hypo ? ` / 가설: ${hypo}` : "");
        if (!host.rule && RULES.includes(ruleTxt)) host.rule = ruleTxt;
        if (mistakes.length) host.mistakes = [...new Set([...(host.mistakes || []), ...mistakes])];
        notes.push(`매매 기록 #${no}: 보유 기록(${acct}·${name}·첫 매수 같은 날)의 교훈 칸에 붙임 — 일부만 판 건이라 화면에서는 그 건 안의 부분 청산 줄`);
      } else {
        const item = { id, acct, code, name, status: "closed", thesis: hypo, lesson: parts.join(" ") };
        if (RULES.includes(ruleTxt)) item.rule = ruleTxt;
        if (mistakes.length) item.mistakes = mistakes;
        byId.set(id, item); pos.push(item);
        notes.push(`매매 기록 #${no}: 따로 끝난 건 기록 1개`);
      }
    });
  }

  const mon = findSec(secs, "월별 복기");
  if (mon) {
    const t = table(mon.lines), cell = cellOf(t.head);
    t.rows.forEach((r, i) => {
      const m = /(\d{4})-(\d{2})/.exec(cell(r, "달")), nextFix = cell(r, "다음 달 고칠 것");
      if (!m) { problems.push(`월별 복기 ${i + 1}번째 줄: 달(YYYY-MM)을 읽지 못해 건너뜀`); return; }
      if (nextFix) months.push({ ym: m[1] + "-" + m[2], nextFix });
    });
  }

  let extraMistakes = [];
  const mk = findSec(secs, "실수 종류");
  if (mk) {
    const line = mk.lines.find((l) => /^\s*-\s+/.test(l)) || "";
    extraMistakes = line.replace(/^\s*-\s+/, "").split(/\s*\/\s*/).map((x) => x.trim()).filter((x) => x && !JR_MISTAKES.includes(x));
  }

  // 서버와 같은 검사. 걸리면 그 기록은 빼고 이유를 남긴다
  const okPos = pos.filter((p) => {
    const v = C.validatePos(p);
    if (!v.ok) problems.push(`${p.id}: ${v.errors.join(", ")}`);
    return v.ok;
  });
  const okMonths = months.filter((m) => {
    const v = C.validateMonth(m);
    if (!v.ok) problems.push(`월별 복기 ${m.ym}: ${v.errors.join(", ")}`);
    return v.ok;
  });
  return { pos: okPos, months: okMonths, problems, notes, extraMistakes };
}

// 1단계 시험 때 남은 메모. 파일에 그 달 복기가 없어도 빈 값으로 덮어써(rev 올림) 화면에 "시험"이 남지 않게 한다.
// 지우지 않고 고쳐 쓰는 것이라 되돌리려면 같은 글을 다시 쓰면 된다
const TEST_MEMO = { ym: "2026-12", text: "시험" };

// parsed + 서버 현재 값 → 보낼 요청 목록. 서버에 이미 있는 기록은 덮어쓰지 않는다(다시 실행해도 안전)
// server: { pos:[…], month:{ "YYYY-MM": {nextFix, rev} } }
function planMigration(parsed, server, testMemo) {
  const tm = testMemo === undefined ? TEST_MEMO : testMemo;
  const sPos = (server && server.pos) || [], sMonth = (server && server.month) || {};
  const steps = [], skipped = [];
  parsed.pos.forEach((item) => {
    const ex = sPos.find((p) => p.id === item.id);
    if (ex && ex.deletedAt) { skipped.push(`${item.id}: 서버에서 지운 기록이 있어 되살리지 않음`); return; }
    if (ex) { skipped.push(`${item.id}: 서버에 이미 있음(덮어쓰지 않음)`); return; }
    steps.push({ kind: "pos", body: { op: "put", item, rev: 0 } });
  });
  const months = new Map(parsed.months.map((m) => [m.ym, m.nextFix]));
  const isTest = (ym) => tm && ym === tm.ym && sMonth[ym] && sMonth[ym].nextFix === tm.text;
  if (tm && !months.has(tm.ym) && isTest(tm.ym)) months.set(tm.ym, "");
  for (const [ym, nextFix] of months) {
    const ex = sMonth[ym];
    if (!ex) { if (nextFix) steps.push({ kind: "month", body: { ym, nextFix, rev: 0 } }); continue; }
    if (isTest(ym)) { steps.push({ kind: "month", body: { ym, nextFix, rev: Number(ex.rev) || 0 }, note: `${ym} 시험 메모를 ${nextFix ? "파일 내용으로" : "빈 값으로"} 덮어씀` }); continue; }
    if (ex.nextFix === nextFix) skipped.push(`${ym}: 서버와 같음`);
    else skipped.push(`${ym}: 서버에 다른 내용이 있어 덮어쓰지 않음 — 화면에서 확인 필요`);
  }
  return { steps, skipped };
}

module.exports = { parseJournalMd, planMigration, TEST_MEMO };
