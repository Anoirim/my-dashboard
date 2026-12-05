// KIS(한국투자증권) OpenAPI 프록시 - Vercel 서버리스 함수
// 환경변수: KIS_APPKEY, KIS_APPSECRET  (모의투자면 KIS_ENV=mock 추가), 계좌별 KIS_ACCT{1..4}_*, ECOS_KEY, DASH_TOKEN, KIS_HTS_ID(조건검색)
// 호출(?action=):
//   price(기본, symbol) 현재가+이름+일봉+재무/ETF · quote(symbol) 경량 현재가 · daily(symbol) 일봉 · finance(symbol) 재무비율
//   minute(symbol, date, hour, count) 1분봉(실전계좌 전용) · rank(market, sort, rate1, rate2) 등락률 순위
//   cond 조건검색 목록 · condResult(seq) 조건검색 결과 (KIS_HTS_ID 필요)
//   balance 잔고 · trades(from,to) 체결내역 · realized(from,to) 일별 실현손익 · index(code) 지수 일봉
//   macro(stat,item | kind=list/items) 한국은행 ECOS · news(q) 구글 뉴스 RSS
//   opBrief(flat) 관심종목 전 거래일·그 전 거래일 시초가 판정과 비교 문장(lib/op-brief.js)
//   backtest(codes, months, signal, flat, race·stop·rr·fee·tax, budget) 시초가 판정 과거 검증(lib/bt-run.js, 이어 받기)
//   backtest7(codes, months 6~36, budget) 7번(60일선 장기 하락) 일봉 과거 검증(lib/bt-ma60.js, 이어 받기)
//   env 미리보기 배포인지 {preview} (토큰 없이 됨)
// 주문 기능은 없다(조회 전용). 읽기 전용 토큰(DASH_READ_TOKEN)은 lib/dash-auth.js의 READ_ACTIONS만 쓸 수 있다

const IS_MOCK = /^(mock|vts|모의)$/i.test(process.env.KIS_ENV || "");
const BASE = IS_MOCK
  ? "https://openapivts.koreainvestment.com:29443" // 모의투자
  : "https://openapi.koreainvestment.com:9443";    // 실전

// --- Vercel KV / Upstash 토큰 저장소 (있으면 사용) ---
const KV_URL = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const KV_TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
async function kvGet(key) {
  if (!KV_URL || !KV_TOKEN) return null;
  try {
    const r = await fetch(`${KV_URL}/get/${key}`, { headers: { Authorization: `Bearer ${KV_TOKEN}` } });
    const j = await r.json();
    return j.result || null;
  } catch (e) { return null; }
}
async function kvSet(key, val, exSec) {
  if (!KV_URL || !KV_TOKEN) return;
  try {
    await fetch(`${KV_URL}/set/${key}/${encodeURIComponent(val)}?EX=${exSec}`, {
      headers: { Authorization: `Bearer ${KV_TOKEN}` },
    });
  } catch (e) {}
}

// 앱키별 토큰 캐시 (계좌마다 키가 다르므로 키별로 관리)
const tokenCaches = {};
async function getTokenFor(appkey, appsecret) {
  if (!appkey || !appsecret) throw new Error("APPKEY/APPSECRET 누락");
  const c = tokenCaches[appkey];
  if (c && Date.now() < c.exp) return c.token;
  const kvKey = "kis_token_" + appkey.slice(0, 16);
  const saved = await kvGet(kvKey);
  if (saved) {
    // 만료 시각을 함께 저장한다. 예전 형식(토큰 문자열만)은 남은 수명을 모르니 5분만 메모리에 둔다
    // (예전에는 무조건 1시간을 둬서, 만료 직전에 읽으면 만료된 토큰을 최대 55분 동안 썼다)
    let tok = saved, exp = Date.now() + 5 * 60 * 1000;
    try { const o = JSON.parse(saved); if (o && o.token) { tok = o.token; exp = o.exp; } } catch (e) {}
    if (Date.now() < exp) { tokenCaches[appkey] = { token: tok, exp }; return tok; }
  }
  const r = await fetch(BASE + "/oauth2/tokenP", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", appkey, appsecret }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(j.error_description || j.msg1 || "토큰 발급 실패");
  const lifeSec = j.expires_in ? j.expires_in : 23 * 3600;
  const exp = Date.now() + (lifeSec - 60) * 1000;
  tokenCaches[appkey] = { token: j.access_token, exp };
  await kvSet(kvKey, JSON.stringify({ token: j.access_token, exp }), lifeSec - 300);
  return j.access_token;
}
// 시세용(계좌 무관): 기본 키 사용
async function getToken() {
  return getTokenFor(process.env.KIS_APPKEY, process.env.KIS_APPSECRET);
}

function headers(token, tr_id, key, secret) {
  return {
    "content-type": "application/json",
    authorization: "Bearer " + token,
    appkey: key || process.env.KIS_APPKEY,
    appsecret: secret || process.env.KIS_APPSECRET,
    tr_id,
    custtype: "P",
  };
}

// KIS 조회 공용: rt_cd가 "0"이 아니면 쉬었다가 다시 부른다.
// KIS는 천천히 불러도 가끔 "호출 후처리(MCI전송) 오류"(rt_cd≠"0")를 준다(2026-11-19 분봉 실측, 6일 중 2일).
// 실패를 빈 output으로 넘기면 화면은 "데이터 없음"으로 속고 백테스트는 빈 날을 저장하므로, ok가 false면 호출 쪽이 error를 돌려준다.
// waits = 재시도 전 쉬는 시간(ms), 길이가 곧 재시도 횟수. okMsgCd = rt_cd≠"0"이어도 정상으로 볼 msg_cd(조건검색 0건 MCA05918)
const KIS_WAITS = [500, 1000];
const ACCT_WAITS = [1000]; // 계좌 조회는 계좌 간 600ms 지연이 있고 계좌·구간이 많아, 예전처럼 1초 쉬고 1번만 다시 부른다
async function kisGet(url, h, waits = KIS_WAITS, okMsgCd) {
  let j = null, trCont = "", t = 0;
  for (;; t++) {
    if (t) await sleep(waits[t - 1]);
    const r = await fetch(url, { headers: h });
    trCont = r.headers.get("tr_cont") || "";
    // 호출 제한·서버 오류 때 JSON이 아닌 응답이 올 수 있다. 읽기 실패도 실패 응답으로 보고 다시 부른다
    j = await r.json().catch(() => ({ msg1: "응답을 읽지 못했습니다(HTTP " + r.status + ")." }));
    if (j.rt_cd === "0" || (okMsgCd && j.msg_cd === okMsgCd) || t >= waits.length) break;
  }
  return { j, trCont, ok: j.rt_cd === "0" || (!!okMsgCd && j.msg_cd === okMsgCd), tries: t + 1 };
}
const kisFailText = (k) => "KIS 조회 실패(" + k.tries + "번 시도): " + (k.j.msg1 || "응답 실패");
const kisFail = (k, extra) => ({ ...extra, error: kisFailText(k) + " 잠시 뒤 다시 눌러 보세요.", kisFail: true });

const num = (v) => (v === undefined || v === null || v === "" ? null : Number(v));
const ymd = (d) => d.toISOString().slice(0, 10).replace(/-/g, ""); // UTC 필드 기준(splitPeriods의 UTC 날짜와 짝)
// 서버(Vercel)는 UTC라 그냥 new Date()로 자르면 한국 자정~오전 9시에는 어제 날짜가 된다. 한국 시간으로 옮겨 자른다
const kstNow = () => new Date(Date.now() + 9 * 3600 * 1000);
const today = () => ymd(kstNow());
const monthsAgo = (n) => { const d = kstNow(); d.setUTCMonth(d.getUTCMonth() - n); return ymd(d); };
const dt = (v, def) => (/^\d{8}$/.test(v) ? v : def); // YYYYMMDD 아니면 기본값
const pick = (o, keys) => { for (const k of keys) if (o[k] !== undefined && o[k] !== "") return o[k]; return null; };

async function getPrice(symbol) {
  const token = await getToken();
  const url =
    BASE + "/uapi/domestic-stock/v1/quotations/inquire-price" +
    "?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=" + symbol;
  const k = await kisGet(url, headers(token, "FHKST01010100"));
  if (!k.ok) return kisFail(k);
  const o = k.j.output || {};
  if (!o.stck_prpr) return { error: "데이터 없음", raw: k.j.msg1 || null };
  return {
    name: o.hts_kor_isnm || symbol,
    price: num(o.stck_prpr), diff: num(o.prdy_vrss), rate: num(o.prdy_ctrt),
    open: num(o.stck_oprc), high: num(o.stck_hgpr), low: num(o.stck_lwpr),
    prevClose: num(o.stck_sdpr), per: num(o.per), pbr: num(o.pbr), eps: num(o.eps),
    w52high: num(o.w52_hgpr), w52low: num(o.w52_lwpr),
    volume: num(o.acml_vol), marketCap: num(o.hts_avls), // 시가총액(억)
  };
}

// 일봉은 1회 응답이 약 100건(5개월)으로 잘려서, 긴 기간은 3개월씩 나눠 받아 합친다.
// calls = KIS를 부른 횟수(재시도 포함), fails = 다시 불러도 받지 못한 구간 수(rt_cd≠"0").
// 한 구간이라도 받지 못하면 받은 것까지 버리고 error + 빈 candles + fails를 돌려준다(7번 장기 검증 lib/bt-ma60.js는 fails로 실패를 센다)
async function getDaily(symbol, from, to) {
  const token = await getToken();
  from = dt(from, monthsAgo(5)); to = dt(to, today()); // 기본 약 5개월
  let name = null, calls = 0, fails = 0;
  const map = {};
  const periods = splitPeriods(from, to);
  for (let i = 0; i < periods.length; i++) {
    if (i > 0) await sleep(120);
    const url =
      BASE + "/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice" +
      "?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=" + symbol +
      "&FID_INPUT_DATE_1=" + periods[i][0] + "&FID_INPUT_DATE_2=" + periods[i][1] +
      "&FID_PERIOD_DIV_CODE=D&FID_ORG_ADJ_PRC=0";
    const k = await kisGet(url, headers(token, "FHKST03010100"));
    calls += k.tries;
    // 구간 하나라도 빠지면 그 몇 달이 조용히 비므로(장기 하락 판정·백테스트가 틀어진다) 받은 것까지 버리고 error로 돌려준다
    if (!k.ok) return kisFail(k, { name, candles: [], calls, fails: fails + 1 });
    const j = k.j;
    if (!name) name = (j.output1 && (j.output1.hts_kor_isnm || j.output1.prdt_name)) || null;
    (j.output2 || []).forEach((x) => {
      if (x.stck_bsop_date && x.stck_clpr)
        map[x.stck_bsop_date] = { date: x.stck_bsop_date, close: num(x.stck_clpr), vol: num(x.acml_vol),
          open: num(x.stck_oprc), low: num(x.stck_lwpr), high: num(x.stck_hgpr) }; // open·low·high는 과거 검증의 손절·목표 계산이 쓴다
    });
  }
  const candles = Object.keys(map).sort().map((k) => map[k]); // 과거→최근
  return { name, candles, calls, fails };
}

// 분봉(1분) 조회 — 주식일별분봉조회 FHKST03010230
// 당일분봉(FHKST03010200)은 1회 30건·당일만이지만, 이 TR은 1회 120건·약 1년을 받으므로
// 당일 날짜를 넣으면 당일 데이터도 나와 TR 하나로 통일할 수 있다.
// hour(HHMMSS)를 기준으로 그 시각까지의 과거 분봉을 최신→과거 순으로 돌려주므로 뒤집어 과거→최신으로 맞춘다.
// 주의: 이 TR은 실전계좌 전용이라 KIS_ENV=mock에서는 쓸 수 없다.
// output2 필드명은 공식 문서에 없어 2026-11-18 배포본 실측으로 확정했다
// (stck_prpr = 그 1분의 종가, cntg_vol = 그 1분의 거래량).
// 과거 데이터 포함(Y)이라 요청 시각이 이르면 전날 봉까지 섞여 오므로 요청 날짜만 남긴다.
async function getMinutes(symbol, date, hour, count) {
  if (IS_MOCK)
    return { error: "분봉 조회(FHKST03010230)는 실전계좌 전용입니다. KIS_ENV=mock에서는 쓸 수 없습니다.", candles: [] };
  const token = await getToken();
  const url =
    BASE + "/uapi/domestic-stock/v1/quotations/inquire-time-dailychartprice" +
    "?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=" + symbol +
    "&FID_INPUT_DATE_1=" + date + "&FID_INPUT_HOUR_1=" + hour +
    "&FID_PW_DATA_INCU_YN=Y&FID_FAKE_TICK_INCU_YN=N";
  // 실패를 빈 분봉으로 넘기면 화면은 "분봉 없음"으로 속고 백테스트는 빈 날을 저장해 버린다(kisGet 주석)
  const k = await kisGet(url, headers(token, "FHKST03010230"));
  if (!k.ok) return kisFail(k, { date, hour, candles: [] });
  const rows = k.j.output2 || [];
  const candles = rows
    .filter((x) => x.stck_bsop_date === date && x.stck_cntg_hour && x.stck_prpr)
    .map((x) => ({
      time: String(x.stck_cntg_hour).padStart(6, "0"),
      open: num(x.stck_oprc), high: num(x.stck_hgpr), low: num(x.stck_lwpr),
      close: num(x.stck_prpr), vol: num(x.cntg_vol),
    }))
    .sort((a, b) => (a.time < b.time ? -1 : 1)); // 과거→최신
  return {
    date, hour,
    candles: candles.slice(-count),
    msg: candles.length ? null : "그날 분봉이 없습니다.", // KIS는 정상 응답(rt_cd "0")에 봉만 없는 경우 = 휴장일·장 시작 전
  };
}

// 등락률 순위 — 국내주식 등락률 순위 FHPST01700000 (7대 기술 6번 후보 고르기용)
// 파라미터 이름·기본값은 공식 예제(open-trading-api examples_llm/domestic_stock/fluctuation)를 그대로 따른다.
// 아직 실측 전: 한 번에 몇 건 오는지, 등락 비율(rsfl_rate1/2)로 서버가 걸러 주는지 확인하려고
// 응답 원본 칸(rawKeys)과 다음 장 표시(trCont)를 함께 돌려준다.
async function getRank(market, sort, rate1, rate2) {
  const token = await getToken();
  const q = {
    fid_cond_mrkt_div_code: "J", fid_cond_scr_div_code: "20170", fid_input_iscd: market,
    fid_rank_sort_cls_code: sort, fid_input_cnt_1: "0", fid_prc_cls_code: "0",
    fid_input_price_1: "", fid_input_price_2: "", fid_vol_cnt: "",
    fid_trgt_cls_code: "0", fid_trgt_exls_cls_code: "0", fid_div_cls_code: "0",
    fid_rsfl_rate1: rate1, fid_rsfl_rate2: rate2,
  };
  const url = BASE + "/uapi/domestic-stock/v1/ranking/fluctuation?" + new URLSearchParams(q).toString();
  const k = await kisGet(url, headers(token, "FHPST01700000"));
  if (!k.ok) return kisFail(k, { market, sort, rate1, rate2, rows: [] });
  const j = k.j;
  const rows = j.output || j.output1 || [];
  return {
    market, sort, rate1, rate2,
    count: rows.length,
    trCont: k.trCont,
    rows: rows.map((x) => ({
      rank: num(x.data_rank), code: x.stck_shrn_iscd, name: x.hts_kor_isnm,
      price: num(x.stck_prpr), rate: num(x.prdy_ctrt), vol: num(x.acml_vol),
    })),
    rawKeys: rows.length ? Object.keys(rows[0]) : null,
    rtCd: j.rt_cd, msg: j.msg1 || null,
  };
}

// 종목조건검색 — HTS [0110]에 저장한 사용자 조건으로 KIS가 걸러 준 종목을 받는다 (7대 기술 6번 후보 고르기)
// 등락률 순위는 1회 30건·다음 장 없음이라 3~8% 종목이 대부분 잘린다(2026-11-19 실측). 그래서 이 방식을 쓴다.
// - 목록 HHKST03900300 psearch-title(output2의 seq가 조건 키), 결과 HHKST03900400 psearch-result(조건당 최대 100건)
// - user_id는 HTS ID라 코드에 두지 않고 환경변수 KIS_HTS_ID로 받는다
// - HTS에서 조건을 바꾸면 [0110] 화면 왼쪽 아래 "사용자조건 서버저장"을 눌러야 API에 반영된다(공식 예제 주석)
// - 결과가 0개면 KIS가 "종목코드 오류"(MCA05918)를 준다 → 빈 목록으로 바꿔 돌려준다
// 응답 칸 이름은 공식 예제의 COLUMN_MAPPING을 따랐고 단위(시가총액 등)는 실측 전이라 rawSample을 함께 준다.
function htsId() {
  const id = process.env.KIS_HTS_ID;
  if (!id) throw new Error("Vercel 환경변수 KIS_HTS_ID(HTS 로그인 ID)가 설정되지 않았습니다.");
  return id;
}
async function getCondList() {
  const token = await getToken();
  const url = BASE + "/uapi/domestic-stock/v1/quotations/psearch-title?user_id=" + encodeURIComponent(htsId());
  const k = await kisGet(url, headers(token, "HHKST03900300"));
  if (!k.ok) return kisFail(k, { conds: [] });
  const j = k.j;
  const rows = j.output2 || [];
  return {
    conds: rows.map((x) => ({ seq: String(x.seq), name: x.condition_nm || x.cond_nm || x.name || null })),
    rawKeys: rows.length ? Object.keys(rows[0]) : null,
    rtCd: j.rt_cd, msg: j.msg1 || null,
  };
}
async function getCondResult(seq) {
  const token = await getToken();
  const url = BASE + "/uapi/domestic-stock/v1/quotations/psearch-result?user_id=" + encodeURIComponent(htsId()) + "&seq=" + seq;
  const k = await kisGet(url, headers(token, "HHKST03900400"), KIS_WAITS, "MCA05918");
  if (!k.ok) return kisFail(k, { seq, rows: [], count: 0 });
  const j = k.j;
  if (j.msg_cd === "MCA05918") return { seq, rows: [], count: 0, msg: "조건에 맞는 종목이 없습니다." };
  const rows = j.output2 || [];
  return {
    seq, count: rows.length,
    rows: rows.map((x) => ({
      code: x.code, name: x.name, price: num(x.price), rate: num(x.chgrate),
      vol: num(x.acml_vol), volRate: num(x.chgrate2), cap: num(x.stotprice),
    })),
    rawKeys: rows.length ? Object.keys(rows[0]) : null,
    rawSample: rows[0] || null,
    rtCd: j.rt_cd, msgCd: j.msg_cd || null, msg: j.msg1 || null,
  };
}

// 국내 지수 일별 시세 (KOSPI 0001 / KOSDAQ 1001)
// output2 필드명이 공식 문서로 확정되지 않아 후보 키를 순회한다. rawKeys로 실제 키를 진단할 수 있다.
const IDX_F = {
  date: ["stck_bsop_date", "bsop_date", "stck_cntg_hour"],
  close: ["bstp_nmix_prpr", "stck_clpr", "bstp_nmix_prdy_clpr", "prpr"],
};
async function getIndex(code, from, to) {
  const token = await getToken();
  from = dt(from, monthsAgo(5)); to = dt(to, today());
  const map = {};
  let rawKeys = null;
  const periods = splitPeriods(from, to);
  for (let i = 0; i < periods.length; i++) {
    if (i > 0) await sleep(120);
    const url =
      BASE + "/uapi/domestic-stock/v1/quotations/inquire-daily-indexchartprice" +
      "?FID_COND_MRKT_DIV_CODE=U&FID_INPUT_ISCD=" + code +
      "&FID_INPUT_DATE_1=" + periods[i][0] + "&FID_INPUT_DATE_2=" + periods[i][1] +
      "&FID_PERIOD_DIV_CODE=D";
    const k = await kisGet(url, headers(token, "FHKUP03500100"));
    if (!k.ok) return kisFail(k, { code, candles: [], rawKeys }); // 구간이 조용히 빠지지 않게(getDaily와 같은 이유)
    const rows = k.j.output2 || [];
    if (!rawKeys && rows.length) rawKeys = Object.keys(rows[0]);
    rows.forEach((x) => {
      const d = pick(x, IDX_F.date), c = num(pick(x, IDX_F.close));
      if (d && c) map[String(d)] = { date: String(d), close: c };
    });
  }
  return { code, candles: Object.keys(map).sort().map((k) => map[k]), rawKeys };
}

// 구글 뉴스 RSS는 비공식 엔드포인트다. 서버에서 막힐 수 있어 status/sample로 원인을 진단한다.
function unesc(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&apos;/g, "'").replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, "").trim();
}
async function getNews(q, from, to, limit) {
  const dash = (v) => v.slice(0, 4) + "-" + v.slice(4, 6) + "-" + v.slice(6, 8);
  let query = q;
  if (/^\d{8}$/.test(from || "")) query += " after:" + dash(from);
  if (/^\d{8}$/.test(to || "")) query += " before:" + dash(to);
  const url = "https://news.google.com/rss/search?q=" + encodeURIComponent(query) + "&hl=ko&gl=KR&ceid=KR:ko";
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; my-dashboard/1.0)" } });
  const xml = await r.text();
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, limit).map((m) => {
    const g = (t) => {
      const x = new RegExp("<" + t + "[^>]*>(.*?)</" + t + ">", "s").exec(m[1]);
      return x ? unesc(x[1]) : "";
    };
    // 구글 뉴스 제목은 "제목 - 매체" 형식이라 매체를 따로 보여주면 중복된다
    const source = g("source");
    let title = g("title");
    if (source && title.endsWith(" - " + source)) title = title.slice(0, -(source.length + 3)).trim();
    return { title, link: g("link"), pubDate: g("pubDate"), source };
  });
  return { q: query, status: r.status, count: items.length, items, sample: items.length ? null : xml.slice(0, 300) };
}

// 금리·환율은 KIS에 없어 한국은행 ECOS를 쓴다. 통계표/항목 코드는 kind=list, kind=items로 직접 확인한다.
const ECOS = "https://ecos.bok.or.kr/api";
async function ecosFetch(path) {
  const key = process.env.ECOS_KEY;
  if (!key) return { error: "환경변수 ECOS_KEY가 설정되지 않았습니다." };
  const j = await (await fetch(ECOS + "/" + path.replace("{key}", encodeURIComponent(key)))).json();
  if (j.RESULT) return { error: j.RESULT.CODE + " " + j.RESULT.MESSAGE };
  return j;
}
function ecosRows(j, key) {
  return (j[key] && j[key].row) || [];
}
async function getMacro(kind, stat, item, from, to, q) {
  if (kind === "list") {
    const j = await ecosFetch("StatisticTableList/{key}/json/kr/1/1000/");
    if (j.error) return j;
    let rows = ecosRows(j, "StatisticTableList").map((x) => ({ stat: x.STAT_CODE, name: x.STAT_NAME, cycle: x.CYCLE }));
    if (q) rows = rows.filter((x) => String(x.name || "").includes(q));
    return { count: rows.length, rows };
  }
  if (kind === "items") {
    if (!stat) return { error: "stat(통계표코드)을 입력하세요." };
    const j = await ecosFetch("StatisticItemList/{key}/json/kr/1/1000/" + stat);
    if (j.error) return j;
    let rows = ecosRows(j, "StatisticItemList").map((x) => ({ item: x.ITEM_CODE, name: x.ITEM_NAME, cycle: x.CYCLE, unit: x.UNIT_NAME }));
    if (q) rows = rows.filter((x) => String(x.name || "").includes(q));
    return { stat, count: rows.length, rows };
  }
  if (!stat || !item) return { error: "stat(통계표코드)과 item(항목코드)을 입력하세요." };
  const j = await ecosFetch(`StatisticSearch/{key}/json/kr/1/1000/${stat}/D/${from}/${to}/${item}`);
  if (j.error) return j;
  const rows = ecosRows(j, "StatisticSearch");
  return {
    stat, item,
    name: rows.length ? rows[0].ITEM_NAME1 : null,
    unit: rows.length ? rows[0].UNIT_NAME : null,
    series: rows
      .map((x) => ({ date: String(x.TIME || ""), value: Number(String(x.DATA_VALUE || "").replace(/,/g, "")) }))
      .filter((x) => /^\d{8}$/.test(x.date) && isFinite(x.value)),
  };
}

async function getFinance(symbol) {
  const token = await getToken();
  const url =
    BASE + "/uapi/domestic-stock/v1/finance/financial-ratio" +
    "?FID_DIV_CLS_CODE=0&fid_cond_mrkt_div_code=J&fid_input_iscd=" + symbol;
  const k = await kisGet(url, headers(token, "FHKST66430300"));
  if (!k.ok) return kisFail(k);
  const j = k.j;
  const o = (j.output && j.output[0]) || null;
  if (!o) return { error: "재무 데이터 없음" };
  return {
    period: o.stac_yymm || null,       // 결산년월
    roe: num(o.roe_val),               // ROE
    debtRatio: num(o.lblt_rate),       // 부채비율
    salesGrowth: num(o.grs),           // 매출액증가율
    opGrowth: num(o.bsop_prfi_inrt),   // 영업이익증가율
    eps: num(o.eps), bps: num(o.bps),
  };
}

async function getEtf(symbol) {
  const token = await getToken();
  const url =
    BASE + "/uapi/etfetn/v1/quotations/inquire-price" +
    "?FID_COND_MRKT_DIV_CODE=J&FID_INPUT_ISCD=" + symbol;
  const k = await kisGet(url, headers(token, "FHPST02400000"));
  if (!k.ok) return kisFail(k, { nav: null, navRate: null });
  const o = k.j.output || {};
  return { nav: num(o.nav), navRate: num(o.nav_prdy_ctrt) };
}

// 한 번의 호출로 현재가+종목명+일별차트+(주식:재무 / ETF:NAV)를 모두 반환 (토큰 1개 공유)
async function getFull(symbol) {
  const p = await getPrice(symbol);          // 토큰 최초 발급(캐시)
  if (p.error) return p;
  // 일봉·재무·NAV는 없어도 현재가는 보여 주되, 빠진 이유를 warn으로 함께 돌려준다(화면이 "데이터 없음"으로 속지 않게)
  const warn = [];
  let name = p.name, candles = [];
  try {
    const dd = await getDaily(symbol);
    if (dd.error) warn.push("일봉 " + dd.error);
    name = dd.name || name; candles = dd.candles;
  } catch (e) { warn.push("일봉 " + e.message); }
  // ETF는 PER·PBR이 0으로 온다. 값이 없으면 num()이 null을 주고 null===0은 false라
  // 응답이 빠진 일반주가 ETF로 오분류되지는 않는다(느슨한 비교로 바꾸지 말 것).
  const isEtf = p.per === 0 && p.pbr === 0;
  if (isEtf) {
    let nav = null, navRate = null;
    try {
      const e = await getEtf(symbol);
      if (e.error) warn.push("NAV " + e.error);
      nav = e.nav; navRate = e.navRate;
    } catch (err) { warn.push("NAV " + err.message); }
    const disparity = nav && p.price ? ((p.price - nav) / nav) * 100 : null; // 괴리율
    return { ...p, name, candles, isEtf: true, nav, navRate, disparity, warn: warn.length ? warn : null };
  }
  let roe = null, debtRatio = null;
  try {
    const f = await getFinance(symbol);
    // "재무 데이터 없음"(정상 응답에 칸이 빈 종목)은 경고하지 않는다. KIS 조회 실패만 알린다
    if (f.kisFail) warn.push("재무 " + f.error);
    else if (!f.error) { roe = f.roe; debtRatio = f.debtRatio; }
  } catch (e) { warn.push("재무 " + e.message); }
  return { ...p, name, candles, isEtf: false, roe, debtRatio, warn: warn.length ? warn : null };
}

// --- 잔고조회 (계좌별 각자의 API 키 사용) ---
// 환경변수 (계좌마다):
//   KIS_ACCT1_NAME, KIS_ACCT1_NO, KIS_ACCT1_APPKEY, KIS_ACCT1_APPSECRET
//   KIS_ACCT2_NAME, KIS_ACCT2_NO, KIS_ACCT2_APPKEY, KIS_ACCT2_APPSECRET  (최대 4개)
function acctConfigs() {
  const list = [];
  for (let i = 1; i <= 4; i++) {
    const no = process.env["KIS_ACCT" + i + "_NO"];
    if (!no) continue;
    list.push({
      label: process.env["KIS_ACCT" + i + "_NAME"] || ("계좌" + i),
      no: no.replace(/[^0-9]/g, ""),
      key: process.env["KIS_ACCT" + i + "_APPKEY"] || process.env.KIS_APPKEY,
      secret: process.env["KIS_ACCT" + i + "_APPSECRET"] || process.env.KIS_APPSECRET,
    });
  }
  return list.filter((a) => a.no.length >= 10);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function balanceOnce(a, trId) {
  const token = await getTokenFor(a.key, a.secret); // 계좌별 키로 토큰
  const q = new URLSearchParams({
    CANO: a.no.slice(0, 8), ACNT_PRDT_CD: a.no.slice(8, 10), AFHR_FLPR_YN: "N", OFL_YN: "",
    INQR_DVSN: "02", UNPR_DVSN: "01", FUND_STTL_ICLD_YN: "N",
    FNCG_AMT_AUTO_RDPT_YN: "N", PRCS_DVSN: "00", CTX_AREA_FK100: "", CTX_AREA_NK100: "",
  }).toString();
  const url = BASE + "/uapi/domestic-stock/v1/trading/inquire-balance?" + q;
  return kisGet(url, headers(token, trId, a.key, a.secret), ACCT_WAITS);
}
async function getBalance() {
  const accts = acctConfigs();
  if (!accts.length) return { error: "계좌가 설정되지 않았습니다 (KIS_ACCT1_NO 등)" };
  const trId = IS_MOCK ? "VTTC8434R" : "TTTC8434R";
  const holdings = [];
  const errors = [];
  const summary = [];
  for (let i = 0; i < accts.length; i++) {
    const a = accts[i];
    if (i > 0) await sleep(600); // 계좌 간 간격(초당 제한 회피)
    try {
      // 예전에는 초당 제한일 때만 다시 불렀다. MCI전송 오류 같은 일시 실패도 같은 1회 재시도로 받는다(kisGet)
      const k = await balanceOnce(a, trId);
      if (!k.ok) { errors.push(a.label + ": " + kisFailText(k)); continue; }
      const j = k.j;
      (j.output1 || []).forEach((o) => {
        const qty = num(o.hldg_qty);
        if (!qty) return;
        holdings.push({
          account: a.label, code: o.pdno, name: o.prdt_name, qty,
          avg: num(o.pchs_avg_pric), price: num(o.prpr),
          evalAmt: num(o.evlu_amt), pnl: num(o.evlu_pfls_amt), pnlRate: num(o.evlu_pfls_rt),
        });
      });
      // 예수금·순자산은 output2에 있다(계좌 요약). 총손익 계산에 필요해 함께 반환한다.
      const o2 = Array.isArray(j.output2) ? (j.output2[0] || {}) : (j.output2 || {});
      summary.push({
        account: a.label,
        cash: num(o2.dnca_tot_amt),          // 예수금총금액
        cashD2: num(o2.prvs_rcdl_excc_amt),  // 가수도정산금액(D+2)
        stockEval: num(o2.scts_evlu_amt),    // 유가평가금액
        totalEval: num(o2.tot_evlu_amt),     // 총평가금액
        netAsset: num(o2.nass_amt),          // 순자산금액
        purchase: num(o2.pchs_amt_smtl_amt), // 매입금액합계
        evalPnl: num(o2.evlu_pfls_smtl_amt), // 평가손익합계
      });
    } catch (e) { errors.push(a.label + ": " + e.message); }
  }
  const sum = (k) => summary.reduce((s, x) => s + (x[k] || 0), 0);
  return {
    holdings, summary,
    cash: sum("cash"), netAsset: sum("netAsset"), stockEval: sum("stockEval"),
    cashD2: sum("cashD2"), totalEval: sum("totalEval"),
    purchase: sum("purchase"), evalPnl: sum("evalPnl"),
    errors: errors.length ? errors : null,
  };
}

// --- 주문체결내역 조회 (계좌별 각자의 API 키 사용) ---
// 조회 시작일이 3개월 이전이면 별도 TR을 쓴다. 3개월 경계를 걸치는 기간은 단일 TR로 완전히 커버되지 않을 수 있다.
function tradeTrId(fromYmd) {
  const limit = kstNow();
  limit.setUTCMonth(limit.getUTCMonth() - 3);
  const isOld = String(fromYmd) < ymd(limit);
  if (IS_MOCK) return isOld ? "VTSC9215R" : "VTTC0081R";
  return isOld ? "CTSC9215R" : "TTTC0081R";
}
async function tradesOnce(a, trId, from, to, fk, nk) {
  const token = await getTokenFor(a.key, a.secret); // 계좌별 키로 토큰
  const q = new URLSearchParams({
    CANO: a.no.slice(0, 8), ACNT_PRDT_CD: a.no.slice(8, 10),
    INQR_STRT_DT: from, INQR_END_DT: to,
    SLL_BUY_DVSN_CD: "00", PDNO: "", CCLD_DVSN: "01",
    INQR_DVSN: "00", INQR_DVSN_1: "", INQR_DVSN_3: "00",
    // KRX로 고정하면 넥스트레이드(NXT)·SOR 경유 체결분이 통째로 빠진다. ALL이 전체 거래소.
    ORD_GNO_BRNO: "", ODNO: "", EXCG_ID_DVSN_CD: "ALL",
    CTX_AREA_FK100: fk, CTX_AREA_NK100: nk,
  }).toString();
  const url = BASE + "/uapi/domestic-stock/v1/trading/inquire-daily-ccld?" + q;
  const h = headers(token, trId, a.key, a.secret);
  if (fk || nk) h.tr_cont = "N"; // 다음 페이지 요청
  return kisGet(url, h, ACCT_WAITS);
}
// KIS는 3개월 경계로 TR이 갈려 긴 기간을 한 번에 못 받는다. 3개월 미만 구간으로 잘라 순차 조회한다.
const parseYmd = (s) => new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
function splitPeriods(from, to) {
  const end = parseYmd(to);
  const out = [];
  let cur = parseYmd(from);
  while (cur <= end && out.length < 24) {
    const stop = new Date(cur);
    stop.setUTCMonth(stop.getUTCMonth() + 3);
    stop.setUTCDate(stop.getUTCDate() - 1);
    out.push([ymd(cur), ymd(stop > end ? end : stop)]);
    cur = new Date(stop);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}
async function tradesPaged(a, from, to, trades, errors) {
  const trId = tradeTrId(from);
  let fk = "", nk = "";
  for (let page = 0; page < 20; page++) { // 연속조회 무한루프 방지
    if (page > 0) await sleep(200);
    const k = await tradesOnce(a, trId, from, to, fk, nk); // 실패하면 같은 페이지를 1초 뒤 1회 재시도(kisGet)
    if (!k.ok) { errors.push(a.label + " " + from + ": " + kisFailText(k)); return; }
    const j = k.j, trCont = k.trCont;
    // 체결내역 필드명이 확정되지 않아 임의 변환 없이 원본 키를 그대로 보존한다
    (j.output1 || []).forEach((o) => trades.push({ account: a.label, ...o }));
    if (trCont !== "M" && trCont !== "F") return;
    const o2 = j.output2 || {};
    fk = o2.ctx_area_fk100 || "";
    nk = o2.ctx_area_nk100 || "";
    if (!fk && !nk) return; // 연속키가 없으면 더 받을 수 없음
  }
}
async function getTrades(from, to) {
  const accts = acctConfigs();
  if (!accts.length) return { error: "계좌가 설정되지 않았습니다 (KIS_ACCT1_NO 등)" };
  const periods = splitPeriods(from, to);
  const trades = [];
  const errors = [];
  for (let i = 0; i < accts.length; i++) {
    const a = accts[i];
    if (i > 0) await sleep(600); // 계좌 간 간격(초당 제한 회피)
    for (let p = 0; p < periods.length; p++) {
      if (p > 0) await sleep(250);
      try { await tradesPaged(a, periods[p][0], periods[p][1], trades, errors); }
      catch (e) { errors.push(a.label + ": " + e.message); }
    }
  }
  return { trades, from, to, periods, errors: errors.length ? errors : null };
}

// --- 기간별 실현손익 일별 조회 (TTTC8708R, 계좌별 각자의 API 키) ---
// output1 필드 중 trad_dt(매매일자)·rlzt_pfls(실현손익)만 공식 확정. 나머지는 후보키로 매핑하고 rawKeys로 진단한다.
const RLZ_F = {
  date: ["trad_dt", "bass_dt", "stck_bsop_date"],
  realized: ["rlzt_pfls", "pfls_amt", "evlu_pfls_amt"],
  fee: ["fee", "tl_fee", "brkg_fee", "tot_fee"],
  tax: ["tl_tax", "tax", "tot_tax"],
  sell: ["sll_amt", "sll_amt_smtl", "sll_excc_amt"],
};
async function realizedOnce(a, trId, from, to, fk, nk) {
  const token = await getTokenFor(a.key, a.secret);
  const q = new URLSearchParams({
    CANO: a.no.slice(0, 8), ACNT_PRDT_CD: a.no.slice(8, 10),
    INQR_STRT_DT: from, INQR_END_DT: to,
    SORT_DVSN: "00", INQR_DVSN: "00", CBLC_DVSN: "00", PDNO: "",
    CTX_AREA_FK100: fk, CTX_AREA_NK100: nk,
  }).toString();
  const url = BASE + "/uapi/domestic-stock/v1/trading/inquire-period-profit?" + q;
  const h = headers(token, trId, a.key, a.secret);
  if (fk || nk) h.tr_cont = "N";
  return kisGet(url, h, ACCT_WAITS);
}
async function realizedPaged(a, from, to, byDate, diag, errors) {
  const trId = IS_MOCK ? "VTTC8708R" : "TTTC8708R";
  let fk = "", nk = "";
  for (let page = 0; page < 20; page++) {
    if (page > 0) await sleep(200);
    const k = await realizedOnce(a, trId, from, to, fk, nk);
    if (!k.ok) { errors.push(a.label + " " + from + ": " + kisFailText(k)); return; }
    const j = k.j, trCont = k.trCont;
    const rows = j.output1 || [];
    if (!diag.rawKeys && rows.length) { diag.rawKeys = Object.keys(rows[0]); diag.raw1 = rows[0]; }
    rows.forEach((o) => {
      const d = pick(o, RLZ_F.date); if (!d) return;
      const key = String(d);
      const rec = byDate[key] || (byDate[key] = { date: key, realized: 0, fee: 0, tax: 0, sell: 0 });
      rec.realized += num(pick(o, RLZ_F.realized)) || 0;
      rec.fee += num(pick(o, RLZ_F.fee)) || 0;
      rec.tax += num(pick(o, RLZ_F.tax)) || 0;
      rec.sell += num(pick(o, RLZ_F.sell)) || 0;
    });
    if (trCont !== "M" && trCont !== "F") return;
    fk = j.ctx_area_fk100 || (j.output2 && j.output2.ctx_area_fk100) || "";
    nk = j.ctx_area_nk100 || (j.output2 && j.output2.ctx_area_nk100) || "";
    if (!fk && !nk) return;
  }
}
// --- 종목별 매매 손익 (TTTC8715R 기간별매매손익현황조회) — 손실 차단 표시의 "장기" 종목 제외용 ---
// 칸 이름 출처: koreainvestment/open-trading-api examples_llm/domestic_stock/inquire_period_trade_profit
// (trad_dt 매매일자, pdno 상품번호, prdt_name 상품명, rlzt_pfls 실현손익, fee 수수료, tl_tax 제세금, sll_amt 매도금액)
// 모의투자 tr_id는 확인하지 못해 실전계좌에서만 부른다
async function tradeProfitOnce(a, from, to, fk, nk) {
  const token = await getTokenFor(a.key, a.secret);
  const q = new URLSearchParams({
    CANO: a.no.slice(0, 8), ACNT_PRDT_CD: a.no.slice(8, 10),
    SORT_DVSN: "00", INQR_STRT_DT: from, INQR_END_DT: to, CBLC_DVSN: "00", PDNO: "",
    CTX_AREA_FK100: fk, CTX_AREA_NK100: nk,
  }).toString();
  const url = BASE + "/uapi/domestic-stock/v1/trading/inquire-period-trade-profit?" + q;
  const h = headers(token, "TTTC8715R", a.key, a.secret);
  if (fk || nk) h.tr_cont = "N";
  return kisGet(url, h, ACCT_WAITS);
}
async function tradeProfitPaged(a, from, to, byKey, errors) {
  let fk = "", nk = "";
  for (let page = 0; page < 20; page++) {
    if (page > 0) await sleep(200);
    const k = await tradeProfitOnce(a, from, to, fk, nk);
    if (!k.ok) { errors.push(a.label + " 종목별 " + from + ": " + kisFailText(k)); return; }
    const j = k.j, trCont = k.trCont;
    (j.output1 || []).forEach((o) => {
      const d = o.trad_dt, code = String(o.pdno || "").trim();
      if (!d || !code) return;
      const key = d + "|" + code;
      const rec = byKey[key] || (byKey[key] = { date: String(d), code, name: o.prdt_name || code, realized: 0, fee: 0, tax: 0, sell: 0 });
      rec.realized += num(o.rlzt_pfls) || 0;
      rec.fee += num(o.fee) || 0;
      rec.tax += num(o.tl_tax) || 0;
      rec.sell += num(o.sll_amt) || 0;
    });
    if (trCont !== "M" && trCont !== "F") return;
    fk = j.ctx_area_fk100 || "";
    nk = j.ctx_area_nk100 || "";
    if (!fk && !nk) return;
  }
}
async function getTradeProfit(accts, from, to) {
  if (IS_MOCK) return { rows: null, errors: ["종목별 손익은 모의투자에서 조회하지 않습니다"] };
  const byKey = {};
  const errors = [];
  for (let i = 0; i < accts.length; i++) {
    await sleep(600); // 바로 앞 일별 조회와 계좌 간 간격(초당 제한 회피)
    for (const [f, t] of splitPeriods(from, to)) {
      try { await tradeProfitPaged(accts[i], f, t, byKey, errors); }
      catch (e) { errors.push(accts[i].label + " 종목별: " + e.message); }
    }
  }
  const rows = Object.keys(byKey).sort().map((k) => byKey[k]).filter((r) => r.realized !== 0 || r.sell !== 0);
  return { rows, errors };
}
// codeFrom이 있으면 그날부터 to까지 종목별 행(byCode)도 함께 준다. 기존 days는 그대로
async function getRealized(from, to, codeFrom) {
  const accts = acctConfigs();
  if (!accts.length) return { error: "계좌가 설정되지 않았습니다 (KIS_ACCT1_NO 등)" };
  const periods = splitPeriods(from, to);
  const byDate = {};
  const diag = { rawKeys: null, raw1: null };
  const errors = [];
  for (let i = 0; i < accts.length; i++) {
    const a = accts[i];
    if (i > 0) await sleep(600); // 계좌 간 간격(초당 제한 회피)
    for (let p = 0; p < periods.length; p++) {
      if (p > 0) await sleep(250);
      try { await realizedPaged(a, periods[p][0], periods[p][1], byDate, diag, errors); }
      catch (e) { errors.push(a.label + ": " + e.message); }
    }
  }
  const days = Object.keys(byDate).sort().map((k) => byDate[k]).filter((d) => d.realized !== 0 || d.sell !== 0);
  const out = { days, rawKeys: diag.rawKeys, raw1: diag.raw1, from, to, periods, errors: errors.length ? errors : null };
  if (codeFrom) {
    const bc = await getTradeProfit(accts, codeFrom, to);
    out.byCode = bc.rows; out.byCodeFrom = codeFrom; out.byCodeErrors = bc.errors.length ? bc.errors : null;
  }
  return out;
}

// 접근 검사는 sync.js와 공용(lib/dash-auth.js). DASH_TOKEN 미설정이면 401, DASH_READ_TOKEN은 읽기 동작만, 미리보기는 저장·주문 403
const { rejectByAuth, isPreview } = require("../lib/dash-auth.js");
const { buildOpBrief } = require("../lib/op-brief.js");
const { parseBacktestQuery, runServerBacktest } = require("../lib/bt-run.js");
const { parseMa60Query, runServerMa60 } = require("../lib/bt-ma60.js");

// Upstash 명령을 JSON 배열 본문으로 보낸다. 판정 캐시는 값이 길어 URL 경로(kvSet)에 넣지 않는다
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

module.exports = async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "x-dash-token");
  if (req.method === "OPTIONS") return res.status(204).end();
  try {
    const action = String(req.query.action || "price");
    // 화면이 미리보기 띠를 띄울지 묻는다. 토큰 없이 열어도 띠가 보여야 해서 인증 전에 답하고, 미리보기 여부만 준다
    if (action === "env") return res.status(200).json({ preview: isPreview() });
    if (rejectByAuth(req, res, action)) return;
    if (!process.env.KIS_APPKEY || !process.env.KIS_APPSECRET)
      return res.status(500).json({ error: "환경변수(KIS_APPKEY/KIS_APPSECRET)가 설정되지 않았습니다." });

    // 관심종목(KV 사본)의 전 거래일·그 전 거래일 시초가 판정. HTTP는 200이고 status로 구분한다(lib/op-brief.js)
    if (action === "opBrief") {
      const flat = Number(req.query.flat);
      res.status(200).json(await buildOpBrief({
        hasKv: !!(KV_URL && KV_TOKEN),
        kvGet: (k) => kvCmd(["GET", k]),
        kvSet: (k, v, ex) => kvCmd(["SET", k, v, "EX", String(ex)]),
        getIndex, getDaily, getMinutes, sleep, today,
      }, { flat: flat > 0 ? flat : 1 }));
      return;
    }

    // 시초가 판정 과거 검증. 시간 안에 다 못 받으면 status "continue" — 같은 주소로 다시 부르면 이어서 받는다(lib/bt-run.js)
    if (action === "backtest") {
      const opt = parseBacktestQuery(req.query);
      if (opt.error) return res.status(400).json({ error: opt.error });
      res.status(200).json(await runServerBacktest({
        hasKv: !!(KV_URL && KV_TOKEN),
        kvMget: (keys) => kvCmd(["MGET", ...keys]),
        kvSet: (k, v, ex) => kvCmd(["SET", k, v, "EX", String(ex)]),
        kvLock: async (k, ex) => (await kvCmd(["SET", k, "1", "NX", "EX", String(ex)])) === "OK",
        kvDel: (k) => kvCmd(["DEL", k]),
        getDaily, getMinutes, sleep, today, now: Date.now,
      }, opt));
      return;
    }

    // 7번(60일선 장기 하락) 일봉만으로 2~3년 과거 검증. 이어 받기 방식은 backtest와 같다(lib/bt-ma60.js)
    if (action === "backtest7") {
      const opt = parseMa60Query(req.query);
      if (opt.error) return res.status(400).json({ error: opt.error });
      res.status(200).json(await runServerMa60({
        hasKv: !!(KV_URL && KV_TOKEN),
        kvMget: (keys) => kvCmd(["MGET", ...keys]),
        kvSet: (k, v, ex) => kvCmd(["SET", k, v, "EX", String(ex)]),
        kvLock: async (k, ex) => (await kvCmd(["SET", k, "1", "NX", "EX", String(ex)])) === "OK",
        kvDel: (k) => kvCmd(["DEL", k]),
        getDaily, sleep, today, now: Date.now,
      }, opt));
      return;
    }

    // 잔고조회는 종목코드 불필요
    if (action === "balance") { res.status(200).json(await getBalance()); return; }

    // 금리·환율은 한국은행 ECOS라 KIS 토큰도 종목코드도 필요 없다
    if (action === "macro") {
      res.status(200).json(await getMacro(
        String(req.query.kind || "series"),
        String(req.query.stat || "").trim(),
        String(req.query.item || "").trim(),
        dt(String(req.query.from || ""), monthsAgo(5)),
        dt(String(req.query.to || ""), today()),
        String(req.query.q || "").trim()));
      return;
    }

    // 뉴스는 외부 소스라 KIS 토큰도 종목코드도 필요 없다
    if (action === "news") {
      const q = String(req.query.q || "").trim();
      if (!q) return res.status(400).json({ error: "q(검색어)를 입력하세요." });
      const lim = Math.min(parseInt(req.query.limit, 10) || 10, 30);
      res.status(200).json(await getNews(q, String(req.query.from || ""), String(req.query.to || ""), lim));
      return;
    }

    // 지수 조회도 종목코드 불필요 (지수코드 사용)
    if (action === "index") {
      const code = /^\d{4}$/.test(String(req.query.code || "")) ? String(req.query.code) : "0001";
      res.status(200).json(await getIndex(code, String(req.query.from || ""), String(req.query.to || "")));
      return;
    }

    // 등락률 순위도 종목코드 불필요. market 0000 전체 / 0001 코스피 / 1001 코스닥, rate1·rate2는 등락 비율 범위(빈 값이면 제한 없음)
    if (action === "rank") {
      const mk = /^\d{4}$/.test(String(req.query.market || "")) ? String(req.query.market) : "0000";
      const sort = /^\d{1,4}$/.test(String(req.query.sort || "")) ? String(req.query.sort) : "0";
      const rate = (v) => (/^-?\d+(\.\d+)?$/.test(String(v || "")) ? String(v) : "");
      res.status(200).json(await getRank(mk, sort, rate(req.query.rate1), rate(req.query.rate2)));
      return;
    }

    // 조건검색: cond = HTS에 저장한 조건 목록, condResult(seq) = 그 조건의 종목(최대 100)
    if (action === "cond") { res.status(200).json(await getCondList()); return; }
    if (action === "condResult") {
      const seq = String(req.query.seq || "");
      if (!/^\d{1,4}$/.test(seq)) return res.status(400).json({ error: "seq(조건 번호)를 입력하세요." });
      res.status(200).json(await getCondResult(seq));
      return;
    }

    // 기간별 실현손익(일별)도 종목코드 불필요 (기간만 사용)
    if (action === "realized") {
      const from = dt(String(req.query.from || ""), monthsAgo(6)); // 기본 6개월
      const to = dt(String(req.query.to || ""), today());
      const cf = String(req.query.codeFrom || "");
      res.status(200).json(await getRealized(from, to, /^\d{8}$/.test(cf) ? cf : ""));
      return;
    }

    // 체결내역도 종목코드 불필요 (기간만 사용)
    if (action === "trades") {
      const from = dt(String(req.query.from || ""), monthsAgo(3)); // 기본 3개월
      const to = dt(String(req.query.to || ""), today());
      res.status(200).json(await getTrades(from, to));
      return;
    }

    // ETF·신주인수권 등은 단축코드 끝자리에 영문이 들어간다(예: 0117V0). 숫자 6자리로만 막으면 이들이 조회에서 빠진다.
    const symbol = String(req.query.symbol || "").trim().toUpperCase();
    if (!/^[0-9A-Z]{6}$/.test(symbol))
      return res.status(400).json({ error: "6자리 종목코드를 입력하세요 (예: 005930)" });

    let out;
    if (action === "minute") {
      const hhmmss = String(req.query.hour || "").replace(/\D/g, "");
      out = await getMinutes(
        symbol,
        dt(String(req.query.date || ""), today()),
        /^\d{6}$/.test(hhmmss) ? hhmmss : "093000",
        Math.min(Math.max(parseInt(req.query.count, 10) || 31, 1), 120));
    }
    else if (action === "daily") out = await getDaily(symbol, String(req.query.from || ""), String(req.query.to || ""));
    else if (action === "finance") out = await getFinance(symbol);
    else if (action === "quote") out = await getPrice(symbol);   // 실시간용(가벼움)
    else out = await getFull(symbol);                            // 기본: 전체(현재가+이름+차트+재무)
    res.status(200).json(out);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};
// opBrief 첫 계산은 관심종목마다 KIS를 여러 번 불러 수십 초가 걸릴 수 있다(검증 필요: CommonJS에서 이 설정을 읽는지).
// backtest는 이 60초 안에 끝나도록 budget(기본 30초)까지만 받고 멈춘다(lib/bt-run.js BT_BUDGET)
module.exports.config = { maxDuration: 60 };
module.exports.splitPeriods = splitPeriods; // scripts/bt-bench.js가 일봉 나눠 받기 횟수를 같은 계산으로 센다
