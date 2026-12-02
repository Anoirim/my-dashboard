// api/kis.js·api/sync.js 공용 접근 검사.
// - DASH_TOKEN: 전체 권한. 미설정이면 모두 통과시켜 환경변수를 넣기 전에도 대시보드가 동작한다(기존 정책 그대로)
// - DASH_READ_TOKEN: 읽기 전용(투자팀·실루페 같은 봇용). READ_ACTIONS에 있는 kis 동작만 허용하고 나머지는 403.
//   허용 목록 방식이라 kis.js에 새 action이 생겨도 읽기 토큰에는 기본으로 막힌다. sync(기기 사이 저장소)는 읽기·쓰기 모두 막는다
// 토큰은 헤더(x-dash-token)로만 받는다(쿼리스트링은 브라우저 히스토리·서버 로그에 남는다)
// api/ 밖에 두는 이유: Vercel이 api/ 안의 파일을 각각 함수로 만들기 때문(공식 문서 권장)

const READ_ACTIONS = ["opBrief", "balance", "trades", "realized"];

// 길이가 같을 때는 앞부분만 비교해 시간차가 새지 않도록 전체를 훑는다
function sameToken(got, want) {
  if (!want || got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

// "full" | "read" | null(토큰 틀림 → 401)
function authLevel(req, env) {
  env = env || process.env;
  const full = env.DASH_TOKEN || "", read = env.DASH_READ_TOKEN || "";
  const got = String((req.headers && req.headers["x-dash-token"]) || "");
  if (sameToken(got, full)) return "full";
  if (sameToken(got, read)) return "read";
  return full ? null : "full";
}

// 응답을 보냈으면 true. kis.js는 action, sync.js는 action 없이(null) 부른다
function rejectByAuth(req, res, action, env) {
  const lv = authLevel(req, env);
  if (!lv) { res.status(401).json({ error: "접근 토큰이 필요합니다.", needToken: true }); return true; }
  if (lv === "read" && !(action && READ_ACTIONS.includes(action))) {
    res.status(403).json({ error: "읽기 전용 토큰으로는 쓸 수 없는 동작입니다.", allowed: READ_ACTIONS });
    return true;
  }
  return false;
}

module.exports = { READ_ACTIONS, authLevel, rejectByAuth };
