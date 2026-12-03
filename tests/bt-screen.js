// 과거 검증 화면 코드(index.html)를 꺼내 가짜 환경에서 돌리는 도우미. tests/bt-calc.test.js·tests/bt-run.test.js가 쓴다(네트워크 없음)
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");
const OJ = require("../op-judge.js");

const ROOT = path.join(__dirname, "..");
const BASE = "ffe8967"; // 옮기기 직전 커밋
const oldHtml = execSync(`git show ${BASE}:index.html`, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
const newHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

// 최상위 "function 이름(" · "async function 이름(" · "const 이름=" 선언을 잘라낸다
function extract(html, name) {
  for (const head of [`\nasync function ${name}(`, `\nfunction ${name}(`]) {
    const fn = html.indexOf(head);
    if (fn < 0) continue;
    let i = html.indexOf("{", fn), depth = 0;
    for (; i < html.length; i++) {
      if (html[i] === "{") depth++;
      else if (html[i] === "}" && --depth === 0) break;
    }
    return html.slice(fn + 1, i + 1);
  }
  const c = html.indexOf(`\nconst ${name}=`);
  if (c < 0) throw new Error(`${name}을 찾지 못함`);
  return html.slice(c + 1, html.indexOf("\n", c + 1));
}

const SHARED = ["BT_EDGE", "BT_CALM", "OP_DESC", "BT_SELL", "btRaceHtml", "btRowHtml", "btVerdicts", "renderBacktest", "btSellCompare",
  "runBacktest", "fetchOpenMinutes", "tradeCost", "acctFee"];
const OLD_ONLY = ["BT_MIN_N", "BT_ADJ", "ETF_KW", "isEtfName", "btSummarize", "btDay", "btStopScan", "BR_DEFAULT", "BR_VI_GAP_MIN",
  "BR_LIMIT_NEAR", "BR_SKIP", "brMin", "btSkipCause", "btRace", "btRaceRet", "btBreakeven", "btMinChunk", "btRaceDay", "btRaceStats", "btStats"];

const TODAY = "20261203";
const FIXED = new Date(2026, 11, 3, 12, 0, 0).getTime(); // 로컬 시각 12시(날짜가 시간대에 흔들리지 않게)
class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(FIXED); } static now() { return FIXED; } }

// html에서 꺼낸 화면 코드를 가짜 환경에서 돌린다. 돌려줌: { run(), render(key), state }
function sandbox(html, names, extra, mk, raceP, watch, months) {
  const calls = [], store = new Map(), el = {};
  const $ = (id) => (el[id] = el[id] || { textContent: "", innerHTML: "", value: id === "btPeriod" ? String(months || 3) : "" });
  const kisFetch = async (q) => {
    calls.push(q);
    const p = new URLSearchParams(q.slice(1));
    if (p.get("action") === "daily") return mk.daily(p.get("symbol"), p.get("from"), p.get("to"));
    if (p.get("action") === "minute") return mk.minute(p.get("symbol"), p.get("date"), p.get("hour"), +p.get("count"));
    throw new Error("모르는 요청 " + q);
  };
  const env = {
    $, kisFetch, idbGet: async (k) => (store.has(k) ? JSON.parse(store.get(k)) : undefined), idbSet: async (k, v) => { store.set(k, JSON.stringify(v)); },
    setTimeout: (f) => Promise.resolve().then(f), Date: FakeDate, watchStocks: watch, opFlatPct: 1,
    saved: [], OP_RULES: OJ.OP_RULES, opJudge: OJ.opJudge, longDownTrend: OJ.longDownTrend, ...extra,
  };
  env.saveBtSummary = (s) => env.saved.push(JSON.parse(JSON.stringify(s)));
  const src = names.map((n) => extract(html, n)).join("\n");
  const body = `let btStop=false, btBusy=false, btKey="ret", btLast=null; let btRaceP=${JSON.stringify(raceP)};\n${src}\n` +
    `return {run:runBacktest, render:(k)=>{btKey=k; renderBacktest(btLast.days,btLast.info); return $("btOut").innerHTML;}, get last(){return btLast;}};`;
  const api = new Function(...Object.keys(env), body)(...Object.values(env));
  return { api, calls, env, store };
}

module.exports = { oldHtml, newHtml, extract, sandbox, SHARED, OLD_ONLY, TODAY, FakeDate };
