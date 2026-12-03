// 서버 과거 검증(lib/bt-run.js)이 종목 수·기간별로 몇 번 불러야 끝나는지 로컬에서 잰다(네트워크 없음, 가짜 시세).
// 실행: node scripts/bt-bench.js [KIS 지연 ms, 기본 150] [KV 지연 ms, 기본 30] [7 = 7번 장기 검증(action=backtest7)만]
// - 시간은 가짜 시계: KIS 한 번 = 지연 ms, KV 한 번 = KV 지연 ms, 쉬는 시간(200ms 등)은 그대로 더한다. 계산 시간은 실제로 잰 값을 더한다
// - 지연 값은 실측이 아니다(검증 필요). 배포본 KIS 응답 시간을 재면 그 값을 넣어 다시 돌린다
const { parseBacktestQuery, runServerBacktest } = require("../lib/bt-run.js");
const { makeMarket } = require("../tests/bt-fake.js");
const { parseMa60Query, runServerMa60 } = require("../lib/bt-ma60.js");
const { monthsBack } = require("../lib/bt-run.js");
const { splitPeriods } = require("../api/kis.js"); // 일봉을 몇 구간(KIS 몇 번)으로 나눠 받는지 실제 코드와 같은 계산

const LAT = +process.argv[2] || 150, KV = +process.argv[3] || 30;
const TODAY = "20261203";

async function measure(n, months, race) {
  const codes = Array.from({ length: n }, (_, i) => String(900001 + i));
  const mk = makeMarket({ last: TODAY });
  const store = new Map();
  const q = parseBacktestQuery({ codes: codes.join(","), months: String(months), race: race ? "1" : "" });
  let calls = 0, total = 0, maxOne = 0, out, kis = 0;
  do {
    let clock = 0;
    const real0 = Date.now();
    const d = {
      hasKv: true,
      kvMget: async (keys) => { clock += KV; return keys.map((k) => store.get(k) || null); },
      kvSet: async (k, v) => { clock += KV; store.set(k, v); },
      kvLock: async () => { clock += KV; return true; }, kvDel: async () => { clock += KV; },
      // 일봉은 3개월씩 나눠 받고 사이에 120ms 쉰다(api/kis.js getDaily)
      getDaily: async (c, f, t) => { const p = Math.ceil((months + 6) / 3); clock += p * LAT + (p - 1) * 120; return mk.daily(c, f, t); },
      getMinutes: async (c, dt, h, k) => { clock += LAT; return mk.minute(c, dt, h, k); },
      sleep: async (ms) => { clock += ms; },
      today: () => TODAY,
      now: () => clock + (Date.now() - real0),
    };
    out = await runServerBacktest(d, q);
    const one = clock + (Date.now() - real0);
    calls++; total += one; maxOne = Math.max(maxOne, one); kis += out.progress.kisCalls;
  } while (!out.complete && calls < 500);
  // 다 받은 뒤 한 번 더(캐시만)
  let clock = 0; const real0 = Date.now();
  const warm = await runServerBacktest({
    hasKv: true, kvMget: async (keys) => { clock += KV; return keys.map((k) => store.get(k) || null); }, kvSet: async () => { clock += KV; }, kvLock: async () => true, kvDel: async () => {},
    getDaily: async () => { throw new Error("캐시에 있어야 함"); }, getMinutes: async () => { throw new Error("캐시에 있어야 함"); },
    sleep: async (ms) => { clock += ms; }, today: () => TODAY, now: () => clock + (Date.now() - real0),
  }, q);
  return { n, months, race, calls, total, maxOne, kis, days: out.progress.days, warm: clock + (Date.now() - real0), warmOk: warm.complete };
}

// 7번 장기 검증(action=backtest7): 일봉만. 종목마다 getDaily 한 번 = 3개월 구간 수만큼 KIS 호출 + 사이 120ms
async function measure7(n, months) {
  const codes = Array.from({ length: n }, (_, i) => String(900001 + i));
  const mk = makeMarket({ first: "20221201", last: TODAY });
  const store = new Map();
  const q = parseMa60Query({ codes: codes.join(","), months: String(months) });
  const parts = splitPeriods(monthsBack(TODAY, months, -183), TODAY).length;
  let calls = 0, total = 0, maxOne = 0, out, kis = 0;
  do {
    let clock = 0;
    const real0 = Date.now();
    const d = {
      hasKv: true,
      kvMget: async (keys) => { clock += KV; return keys.map((k) => store.get(k) || null); },
      kvSet: async (k, v) => { clock += KV; store.set(k, v); },
      kvLock: async () => { clock += KV; return true; }, kvDel: async () => { clock += KV; },
      getDaily: async (c, f, t) => { clock += parts * LAT + (parts - 1) * 120; return { ...mk.daily(c, f, t), calls: parts, fails: 0 }; },
      sleep: async (ms) => { clock += ms; }, today: () => TODAY, now: () => clock + (Date.now() - real0),
    };
    out = await runServerMa60(d, q);
    const one = clock + (Date.now() - real0);
    calls++; total += one; maxOne = Math.max(maxOne, one); kis += out.progress.kisCalls;
  } while (!out.complete && calls < 100);
  return { n, months, parts, calls, total, maxOne, kis, days: out.progress.days };
}

(async () => {
  if (process.argv[4] === "7") {
    console.log(`[7번 장기 검증] KIS 지연 ${LAT}ms · KV 지연 ${KV}ms · 한 번 부를 때 예산 30초`);
    console.log("종목 | 개월 | 종목당 일봉 구간(KIS 호출) | 부른 횟수 | 합계(초) | 한 번 최대(초) | KIS 호출 | 판정된 날");
    for (const [n, m] of [[1, 24], [1, 36], [5, 36], [10, 24], [10, 36], [20, 36]]) {
      const r = await measure7(n, m);
      console.log([r.n, r.months, r.parts, r.calls, (r.total / 1000).toFixed(1), (r.maxOne / 1000).toFixed(1), r.kis, r.days].join(" | "));
    }
    return;
  }
  console.log(`KIS 지연 ${LAT}ms · KV 지연 ${KV}ms · 한 번 부를 때 예산 30초(함수 제한 60초)`);
  console.log("종목 | 개월 | 경주 | 부른 횟수 | 합계(초) | 한 번 최대(초) | KIS 호출 | 판정된 날 | 캐시만(초)");
  for (const [n, m] of [[1, 3], [1, 12], [5, 3], [5, 12], [10, 6], [10, 12], [20, 12]]) {
    for (const race of [false, true]) {
      const r = await measure(n, m, race);
      console.log([r.n, r.months, race ? "켬" : "끔", r.calls, (r.total / 1000).toFixed(0), (r.maxOne / 1000).toFixed(1), r.kis, r.days,
        (r.warm / 1000).toFixed(1) + (r.warmOk ? "" : " (안 끝남)")].join(" | "));
    }
  }
})();
