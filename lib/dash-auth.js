// api/kis.js·api/sync.js·api/journal.js 공용 접근 검사.
// - DASH_TOKEN: 전체 권한. 미설정이면 모두 통과시켜 환경변수를 넣기 전에도 대시보드가 동작한다(기존 정책 그대로)
// - DASH_READ_TOKEN: 읽기 전용(투자팀·실루페 같은 봇용). READ_ACTIONS에 있는 kis 동작만 허용하고 나머지는 403.
//   허용 목록 방식이라 kis.js에 새 action이 생겨도 읽기 토큰에는 기본으로 막힌다. sync·journal은 읽기·쓰기 모두 막는다
// - DASH_JOURNAL_TOKEN: 투자팀 전용. JOURNAL_ACTIONS(읽기 4가지 + 일봉 + 과거 검증)와 journal(매매 기록·투자 의견) 읽기·쓰기만.
//   과거 검증(backtest)은 KIS를 수백 번 부르고 KV 캐시를 쓰므로 여러 봇이 쓰는 읽기 토큰(READ_ACTIONS)에는 넣지 않는다
//   sync와 그 밖의 kis 동작은 403. 주문 동작은 원래 없고, 생겨도 허용 목록 밖이라 막힌다
// 토큰은 헤더(x-dash-token)로만 받는다(쿼리스트링은 브라우저 히스토리·서버 로그에 남는다)
// api/ 밖에 두는 이유: Vercel이 api/ 안의 파일을 각각 함수로 만들기 때문(공식 문서 권장)

const READ_ACTIONS = ["opBrief", "balance", "trades", "realized"];
const JOURNAL_ACTIONS = [...READ_ACTIONS, "daily", "backtest"];

// kis 동작 이름(문자열)과 섞이지 않게 객체로 둔다. ?action=journal 같은 요청이 journal 범위로 읽히지 않는다
const SCOPE = Object.freeze({ SYNC: Object.freeze({ name: "sync" }), JOURNAL: Object.freeze({ name: "journal" }) });

// 길이가 같을 때는 앞부분만 비교해 시간차가 새지 않도록 전체를 훑는다
function sameToken(got, want) {
  if (!want || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

// "full" | "journal" | "read" | null(토큰 틀림 → 401)
// journal 토큰이 전체·읽기 토큰과 같은 값으로 잘못 넣어졌으면 journal 단계는 없는 것으로 본다(읽기 토큰에 쓰기가 붙지 않게)
function authLevel(req, env) {
  env = env || process.env;
  const full = env.DASH_TOKEN || "", read = env.DASH_READ_TOKEN || "";
  let journal = env.DASH_JOURNAL_TOKEN || "";
  if (journal === full || journal === read) journal = "";
  const got = String((req.headers && req.headers["x-dash-token"]) || "");
  if (sameToken(got, full)) return "full";
  if (sameToken(got, journal)) return "journal";
  if (sameToken(got, read)) return "read";
  return full ? null : "full";
}

// scope: kis.js는 action 이름(문자열), sync.js는 SCOPE.SYNC, journal.js는 SCOPE.JOURNAL
function allowed(lv, scope) {
  if (lv === "full") return true;
  if (lv === "read") return typeof scope === "string" && READ_ACTIONS.includes(scope);
  if (lv === "journal") return scope === SCOPE.JOURNAL || (typeof scope === "string" && JOURNAL_ACTIONS.includes(scope));
  return false;
}

// 응답을 보냈으면 true. 통과하면 false이고 req.authLevel에 단계를 남긴다(journal.js가 작성자 표시에 쓴다)
function rejectByAuth(req, res, scope, env) {
  const lv = authLevel(req, env);
  if (!lv) { res.status(401).json({ error: "접근 토큰이 필요합니다.", needToken: true }); return true; }
  if (!allowed(lv, scope)) {
    const list = lv === "journal" ? [...JOURNAL_ACTIONS, "journal"] : READ_ACTIONS;
    res.status(403).json({ error: lv === "journal" ? "매매 기록 토큰으로는 쓸 수 없는 동작입니다." : "읽기 전용 토큰으로는 쓸 수 없는 동작입니다.", allowed: list });
    return true;
  }
  req.authLevel = lv;
  return false;
}

module.exports = { READ_ACTIONS, JOURNAL_ACTIONS, SCOPE, authLevel, rejectByAuth };
