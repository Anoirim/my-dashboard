// 매매 기록·투자 의견 공용 계산(순수 함수). 서버(lib/journal-store.js)가 쓰고, 2단계 화면도 같은 규칙을 쓴다.
// 저장·네트워크는 여기 없다. 단위 테스트: node tests/journal-core.test.js
// 화면(index.html <script src="lib/journal-core.js">)도 같은 검사(지시 문장 등)를 쓴다. 브라우저에서는 전역 JournalCore 하나만 생긴다
(function (root) {

// ===== 투자 의견 칸의 정해진 낱말 (투자팀 정의 bot-10/fund-manager-opinion-spec.md) =====
const OP_HELD = ["보유", "관심"];
const OP_HORIZON = ["단기", "중기", "장기"];
const OP_DIRECTION = ["긍정", "중립", "부정"];
const OP_CONFIDENCE = ["높음", "보통", "낮음"];
const OP_EVIDENCE_TYPE = ["공시", "재무", "대시보드 판정", "시세", "뉴스"];
// "기간 지남"은 저장하지 않는다. 화면이 다시 볼 날로 계산한다(저장하면 날마다 고쳐야 함)
const OP_STATUS = ["유효", "무효"];
const OP_JUDGE = ["맞음", "틀림", "판단 불가"];
const OP_SUMMARY_MAX = 80;
const OP_REVISIT_DAYS = { 단기: 7, 중기: 30, 장기: 90 };

// ===== 지시 문장 — 목록은 이 한 곳. 투자팀과 맞춘다 =====
// 한국어는 띄어쓰기로 낱말을 못 가르므로, 흔한 다른 뜻(사라지다·팔라듐)을 뒤 글자로 빼 준다
const DIRECTIVE_RULES = [
  { word: "사라", re: /사라(?![지져졌진짐])/ },
  { word: "사세요", re: /사\s*세요/ },
  { word: "사야", re: /사야\s*(?:한다|합니다|함|해)/ },
  { word: "팔라", re: /팔라(?![듐우])/ },
  { word: "팔아라", re: /팔아\s*라/ },
  { word: "파세요", re: /파\s*세요/ },
  { word: "팔아야", re: /팔아야\s*(?:한다|합니다|함|해)/ },
  { word: "매수하라", re: /매수\s*하\s*(?:라|세요|십시오)/ },
  { word: "매도하라", re: /매도\s*하\s*(?:라|세요|십시오)/ },
  { word: "매수 추천", re: /매수\s*추천/ },
  { word: "매도 추천", re: /매도\s*추천/ },
  { word: "목표가", re: /목표\s*가/ },
];
const DIRECTIVE_WORDS = DIRECTIVE_RULES.map((r) => r.word);

// 걸린 지시 낱말 목록(없으면 빈 배열)
function findDirectives(text) {
  const s = String(text == null ? "" : text);
  return DIRECTIVE_RULES.filter((r) => r.re.test(s)).map((r) => r.word);
}

// ===== 날짜 =====
const isYmdDash = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T00:00:00Z"))
  && new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s;
const isYmd8 = (s) => typeof s === "string" && /^\d{8}$/.test(s) && isYmdDash(s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6));
function addDays(ymdDash, n) {
  const d = new Date(ymdDash + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// KST 기준 날짜(YYYY-MM-DD)
const kstDate = (iso) => new Date(Date.parse(iso) + 9 * 3600e3).toISOString().slice(0, 10);

const CODE_RE = /^[0-9A-Z]{6}$/;
const OP_ID_RE = /^(\d{8})-([0-9A-Z]{6})-(\d{1,3})$/;
const str = (v) => typeof v === "string" && v.trim() !== "";
const strList = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");

// 의견 id에서 저장할 달(YYYYMM). id가 틀리면 null
function opinionMonth(id) {
  const m = OP_ID_RE.exec(String(id || ""));
  return m && isYmd8(m[1]) ? m[1].slice(0, 6) : null;
}

// 의견 한 건 검사. { ok, errors[], opinion(저장할 모양) }. 정해진 칸만 남기고 나머지는 버린다
function validateOpinion(src) {
  const e = [];
  const o = src && typeof src === "object" && !Array.isArray(src) ? src : {};
  const id = String(o.id || "");
  const idm = OP_ID_RE.exec(id);
  if (!idm || !isYmd8(idm[1])) e.push("id 형식이 틀림(날짜-코드-순번, 예: 20261203-005930-1)");
  if (!str(o.createdAt) || isNaN(Date.parse(o.createdAt))) e.push("createdAt(작성일시)이 없거나 시각이 아님");
  const stock = o.stock && typeof o.stock === "object" ? o.stock : {};
  if (!CODE_RE.test(String(stock.code || ""))) e.push("stock.code(종목코드 6자리)가 없음");
  else if (idm && idm[2] !== stock.code) e.push("id의 종목코드와 stock.code가 다름");
  if (!str(stock.name)) e.push("stock.name(종목 이름)이 없음");
  if (!OP_HELD.includes(o.held)) e.push("held는 " + OP_HELD.join("/") + " 중 하나");
  if (!OP_HORIZON.includes(o.horizon)) e.push("horizon은 " + OP_HORIZON.join("/") + " 중 하나");
  if (!OP_DIRECTION.includes(o.direction)) e.push("direction은 " + OP_DIRECTION.join("/") + " 중 하나");
  if (!OP_CONFIDENCE.includes(o.confidence)) e.push("confidence는 " + OP_CONFIDENCE.join("/") + " 중 하나");
  const status = o.status == null ? "유효" : o.status;
  if (!OP_STATUS.includes(status)) e.push("status는 " + OP_STATUS.join("/") + " 중 하나(기간 지남은 저장하지 않음)");

  if (!str(o.summary)) e.push("summary(한 줄 요지)가 없음");
  else if ([...o.summary].length > OP_SUMMARY_MAX) e.push(`summary가 ${OP_SUMMARY_MAX}자를 넘음`);

  const ev = Array.isArray(o.evidence) ? o.evidence : [];
  if (!ev.length) e.push("evidence(근거)가 1개 이상 필요");
  const evidence = ev.map((x, i) => {
    x = x && typeof x === "object" ? x : {};
    const n = `evidence[${i}]`;
    if (!OP_EVIDENCE_TYPE.includes(x.type)) e.push(`${n}.type은 ${OP_EVIDENCE_TYPE.join("/")} 중 하나`);
    if (!str(x.content)) e.push(`${n}.content(내용)가 없음`);
    if (!str(x.source)) e.push(`${n}.source(출처)가 없음`);
    if (!isYmdDash(x.date)) e.push(`${n}.date(자료 날짜 YYYY-MM-DD)가 없거나 틀림`);
    if (x.link != null && x.link !== "" && !/^https?:\/\//.test(String(x.link))) e.push(`${n}.link는 http(s) 주소만`);
    const out = { type: x.type, content: x.content, source: x.source, date: x.date };
    if (x.link) out.link = x.link;
    return out;
  });

  if (!strList(o.counter) || !o.counter.some(str)) e.push("counter(반대 의견)가 1개 이상 필요");
  if (!strList(o.revisitIf) || !o.revisitIf.some(str)) e.push("revisitIf(다시 볼 조건)가 1개 이상 필요");
  if (o.costNote != null && typeof o.costNote !== "string") e.push("costNote는 문자열");
  if (o.unverified != null && !strList(o.unverified)) e.push("unverified는 문자열 목록");

  let revisitDate = o.revisitDate;
  if (revisitDate == null || revisitDate === "") {
    if (OP_HORIZON.includes(o.horizon) && str(o.createdAt) && !isNaN(Date.parse(o.createdAt)))
      revisitDate = addDays(kstDate(o.createdAt), OP_REVISIT_DAYS[o.horizon]);
  } else if (!isYmdDash(revisitDate)) e.push("revisitDate(다시 볼 날 YYYY-MM-DD)가 틀림");

  let judge;
  if (o.judge != null) {
    const j = checkJudge(o.judge); e.push(...j.errors); judge = j.judge;
  }

  // 지시 문장: 요지·근거·반대 의견·비용 메모·사후 판정 메모
  const texts = [["summary", o.summary], ["costNote", o.costNote], ["judge.memo", o.judge && o.judge.memo]];
  ev.forEach((x, i) => texts.push([`evidence[${i}].content`, x && x.content]));
  (Array.isArray(o.counter) ? o.counter : []).forEach((x, i) => texts.push([`counter[${i}]`, x]));
  for (const [where, t] of texts) {
    const hit = findDirectives(t);
    if (hit.length) e.push(`${where}에 지시 문장(${hit.join("·")})이 있음`);
  }

  if (e.length) return { ok: false, errors: e };
  const opinion = {
    id, createdAt: o.createdAt, stock: { code: stock.code, name: stock.name }, held: o.held, horizon: o.horizon,
    direction: o.direction, summary: o.summary, evidence, counter: o.counter.filter(str), confidence: o.confidence,
    revisitIf: o.revisitIf.filter(str), revisitDate, status,
  };
  if (str(o.costNote)) opinion.costNote = o.costNote;
  if (o.unverified && o.unverified.some(str)) opinion.unverified = o.unverified.filter(str);
  if (judge) opinion.judge = judge;
  return { ok: true, errors: [], opinion };
}

// 사후 판정 { result, memo } 검사
function checkJudge(j) {
  const e = [];
  j = j && typeof j === "object" ? j : {};
  if (!OP_JUDGE.includes(j.result)) e.push("judge.result는 " + OP_JUDGE.join("/") + " 중 하나");
  if (j.memo != null && typeof j.memo !== "string") e.push("judge.memo는 문자열");
  const hit = findDirectives(j.memo);
  if (hit.length) e.push(`judge.memo에 지시 문장(${hit.join("·")})이 있음`);
  const judge = { result: j.result };
  if (str(j.memo)) judge.memo = j.memo;
  return { errors: e, judge };
}

// ===== 자동 체결 줄 =====
// 같은 날·계좌·종목·매수/매도 = 1줄. 계좌는 이름표(KIS_ACCTn_NAME)만 — 계좌번호처럼 보이는 숫자열은 받지 않는다
const FILL_SIDES = ["buy", "sell"];
const fillId = (f) => [f.acct, f.date, f.code, f.side].join("|");

// 올라온 줄 검사 + 같은 id 합치기(수량·금액 합, 평균가 = 금액 합 ÷ 수량 합). { ok, errors, fills }
function buildFills(rows) {
  const e = [];
  if (!Array.isArray(rows) || !rows.length) return { ok: false, errors: ["fills는 1개 이상의 배열"] };
  const by = new Map();
  rows.forEach((r, i) => {
    r = r && typeof r === "object" ? r : {};
    const n = `fills[${i}]`, before = e.length;
    if (!str(r.acct) || r.acct.length > 20) e.push(`${n}.acct(계좌 이름표)가 없거나 김`);
    else if (/\d{6,}/.test(r.acct)) e.push(`${n}.acct에 계좌번호로 보이는 숫자가 있음(이름표만 저장)`);
    if (!isYmd8(r.date)) e.push(`${n}.date(YYYYMMDD)가 틀림`);
    if (!CODE_RE.test(String(r.code || ""))) e.push(`${n}.code(종목코드 6자리)가 틀림`);
    if (!FILL_SIDES.includes(r.side)) e.push(`${n}.side는 buy/sell`);
    if (!(Number.isFinite(r.qty) && r.qty > 0 && Number.isInteger(r.qty))) e.push(`${n}.qty(체결 수량)는 양의 정수`);
    if (!(Number.isFinite(r.amt) && r.amt > 0)) e.push(`${n}.amt(체결 금액)는 양수`);
    if (e.length > before) return;
    const id = fillId(r), cur = by.get(id);
    if (cur) { cur.qty += r.qty; cur.amt += r.amt; if (!cur.name && str(r.name)) cur.name = r.name; }
    else by.set(id, { id, acct: r.acct, date: r.date, code: r.code, name: str(r.name) ? r.name : "", side: r.side, qty: r.qty, amt: r.amt });
  });
  if (e.length) return { ok: false, errors: e };
  const fills = [...by.values()].map((f) => ({ ...f, avg: Math.round((f.amt / f.qty) * 100) / 100 }));
  return { ok: true, errors: [], fills };
}

// ===== 매매 건의 손으로 적는 칸 =====
const POS_HORIZON = ["", "단기", "중기", "장기"];
const POS_RULE = ["", "예", "아니오", "일부"];
const POS_STATUS = ["open", "closed"];
const POS_TEXT_MAX = 2000;

// 매매 건 한 건 검사. 정해진 칸만 남긴다(id·rev·updatedAt·by·deletedAt은 서버가 붙임). { ok, errors, item }
function validatePos(src) {
  const e = [];
  const p = src && typeof src === "object" && !Array.isArray(src) ? src : {};
  if (!str(p.id) || p.id.length > 100) e.push("id가 없거나 100자를 넘음");
  const item = {};
  const take = (k, ok, msg) => { if (p[k] === undefined) return; if (ok(p[k])) item[k] = p[k]; else e.push(msg); };
  take("acct", (v) => str(v) && v.length <= 20 && !/\d{6,}/.test(v), "acct는 계좌 이름표(숫자열 금지)");
  take("code", (v) => CODE_RE.test(String(v)), "code는 종목코드 6자리");
  take("name", (v) => typeof v === "string" && v.length <= 50, "name은 50자 이하 문자열");
  take("status", (v) => POS_STATUS.includes(v), "status는 open/closed");
  take("horizon", (v) => POS_HORIZON.includes(v), "horizon은 단기/중기/장기 또는 빈 값");
  take("thesis", (v) => typeof v === "string" && v.length <= POS_TEXT_MAX, `thesis(가설)는 ${POS_TEXT_MAX}자 이하`);
  take("stop", (v) => v === null || (Number.isFinite(v) && v > 0), "stop(손절가)은 양수 또는 null(정하지 않음)");
  take("target", (v) => v === null || (Number.isFinite(v) && v > 0), "target(목표가)은 양수 또는 null(정하지 않음)");
  take("rule", (v) => POS_RULE.includes(v), "rule(규칙 지킴)은 예/아니오/일부 또는 빈 값");
  take("mistakes", (v) => strList(v) && v.length <= 20, "mistakes(실수 종류)는 문자열 목록");
  take("lesson", (v) => typeof v === "string" && v.length <= POS_TEXT_MAX, `lesson(교훈)은 ${POS_TEXT_MAX}자 이하`);
  take("opinionIds", (v) => Array.isArray(v) && v.every((x) => opinionMonth(x)), "opinionIds는 의견 id 목록");
  // 보유 중 최대 손실/이익(2단계). 일봉으로 한 번 계산해 저장해 두고 다시 받지 않는다(journal-calc.js jrExcursion)
  if (p.excursion !== undefined) {
    const x = p.excursion;
    const pos = (v) => Number.isFinite(v) && v > 0;
    if (x === null) item.excursion = null;
    else if (x && typeof x === "object" && isYmd8(x.from) && isYmd8(x.to) && x.from <= x.to && pos(x.basis) && pos(x.low) && pos(x.high) && x.low <= x.high
      && (x.lowAt == null || isYmd8(x.lowAt)) && (x.highAt == null || isYmd8(x.highAt))) {
      item.excursion = { from: x.from, to: x.to, basis: x.basis, low: x.low, high: x.high };
      if (x.lowAt) item.excursion.lowAt = x.lowAt;
      if (x.highAt) item.excursion.highAt = x.highAt;
    } else e.push("excursion은 {from,to(YYYYMMDD),basis,low,high(양수)} 또는 null");
  }
  if (e.length) return { ok: false, errors: e };
  item.id = p.id;
  return { ok: true, errors: [], item };
}

// 월별 복기 메모 검사. { ok, errors, ym, item }
function validateMonth(src) {
  const p = src && typeof src === "object" ? src : {};
  const e = [];
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(p.ym || ""))) e.push("ym은 YYYY-MM");
  if (typeof p.nextFix !== "string" || p.nextFix.length > POS_TEXT_MAX) e.push(`nextFix(다음 달 고칠 것)는 ${POS_TEXT_MAX}자 이하 문자열`);
  return e.length ? { ok: false, errors: e } : { ok: true, errors: [], ym: p.ym, item: { nextFix: p.nextFix } };
}

// 고쳐 쓰기 충돌 검사(두 쓰는 쪽이 같은 칸을 동시에 고칠 때 조용히 덮어쓰지 않게).
// 있던 항목이면 보낸 rev가 서버 rev와 같아야 하고, 새 항목이면 rev가 없거나 0이어야 한다
function revConflict(existing, givenRev) {
  const cur = existing ? Number(existing.rev) || 0 : 0;
  const got = givenRev == null || givenRev === "" ? 0 : Number(givenRev);
  return got !== cur;
}

const api = {
  OP_HELD, OP_HORIZON, OP_DIRECTION, OP_CONFIDENCE, OP_EVIDENCE_TYPE, OP_STATUS, OP_JUDGE, OP_SUMMARY_MAX, OP_REVISIT_DAYS,
  DIRECTIVE_WORDS, findDirectives, validateOpinion, checkJudge, opinionMonth,
  fillId, buildFills, validatePos, validateMonth, revConflict, isYmd8, isYmdDash,
};
if (typeof module !== "undefined" && module.exports) module.exports = api;
else root.JournalCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
