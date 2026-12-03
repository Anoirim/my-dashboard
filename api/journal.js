// 매매 기록·투자 의견 저장소. 원본은 서버 KV(대시보드·투자팀 둘 다 닿는 곳)
// GET  /api/journal?kind=fills|pos|month          → { data, updatedAt }
// GET  /api/journal?kind=opinion[&ym=YYYYMM]       → { ym, data, updatedAt } (기본 이번 달, KST)
// POST /api/journal?kind=fills    { fills:[{acct,date,code,name,side,qty,amt}] }  같은 날·계좌·종목·매수/매도는 덮어쓰기
// POST /api/journal?kind=pos      { op?:"put"|"delete", item:{id,…손으로 적는 칸}, rev }  delete는 툼스톤
// POST /api/journal?kind=month    { ym:"YYYY-MM", nextFix, rev }
// POST /api/journal?kind=opinion  { opinion } | { op:"status", id, status } | { op:"judge", id, judge:{result,memo} }
// 인증: 전체 토큰(주인) 또는 DASH_JOURNAL_TOKEN(투자팀). 읽기 전용 토큰은 403. 주문 API와는 연결이 없다
// 처리 규칙은 lib/journal-store.js, 검사는 lib/journal-core.js
const { rejectByAuth, SCOPE } = require("../lib/dash-auth.js");
const { journalRequest, BODY_MAX } = require("../lib/journal-store.js");

const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

// Upstash 명령을 JSON 배열 본문으로 보낸다(값이 길어 URL 경로에 넣지 않는다). 만료 없음
async function kvCmd(args) {
  const r = await fetch(KV_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${KV_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error("KV " + (j.error || r.status));
  return j.result;
}

// Vercel은 JSON 본문을 req.body에 객체로 넣어 준다. 없으면 직접 읽는다
function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body !== "string") return Promise.resolve(req.body);
    return Promise.resolve(JSON.parse(req.body));
  }
  return new Promise((resolve, reject) => {
    let s = "";
    req.on("data", (c) => { s += c; if (s.length > BODY_MAX) reject(Object.assign(new Error("본문이 너무 큽니다(200KB 이하)."), { status: 413 })); });
    req.on("end", () => { try { resolve(s ? JSON.parse(s) : null); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "x-dash-token, content-type");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();

  try {
    if (rejectByAuth(req, res, SCOPE.JOURNAL)) return;
    if (!KV_URL || !KV_TOKEN)
      return res.status(503).json({ error: "저장소(KV)가 연결되지 않았습니다. Vercel Storage를 확인하세요." });

    let body = null;
    if (req.method === "POST") {
      try { body = await readBody(req); } catch (e) {
        if (e.status === 413) return res.status(413).json({ error: e.message });
        return res.status(400).json({ error: "본문이 JSON이 아닙니다." });
      }
    }
    const out = await journalRequest(
      { kvGet: (k) => kvCmd(["GET", k]), kvSet: (k, v) => kvCmd(["SET", k, v]), now: () => new Date() },
      { method: req.method, kind: req.query.kind, query: req.query, body, by: req.authLevel === "journal" ? "투자팀" : "주인" },
    );
    return res.status(out.code).json(out.body);
  } catch (e) {
    // 본문 내용을 오류 메시지에 넣지 않는다(매매 기록이 로그에 남지 않게)
    return res.status(e.status || 500).json({ error: String((e && e.message) || e) });
  }
};
