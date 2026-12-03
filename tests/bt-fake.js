// 과거 검증 테스트·시간 재기용 가짜 시세(실제 종목·시세 아님). tests/bt-calc.test.js, tests/bt-run.test.js, scripts/bt-bench.js가 쓴다
// - 평일마다 1분봉 390개(09:00~15:29)를 씨앗값으로 만들고, 일봉은 그 분봉을 모은 값이라 둘이 어긋나지 않는다
// - lateDates의 날은 1시간 늦게 연다(10:00~16:29). emptyDates의 날은 분봉이 없다(휴장·1년 넘은 날 흉내)
// - failRate만큼 분봉 요청이 KIS 일시 오류({error})를 돌려준다(같은 요청은 늘 같은 결과)

function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let x = seed || 1; return () => { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return (x >>> 0) / 4294967296; }; }
function gauss(r) { return Math.sqrt(-2 * Math.log(r() || 1e-9)) * Math.cos(2 * Math.PI * r()); }
const ymd = (t) => new Date(t).toISOString().slice(0, 10).replace(/-/g, "");
const hhmm = (min) => String(Math.floor(min / 60)).padStart(2, "0") + String(min % 60).padStart(2, "0") + "00";

function makeMarket(opt) {
  opt = opt || {};
  const first = opt.first || "20240603", last = opt.last || "20261231";
  const late = new Set(opt.lateDates || []), empty = new Set(opt.emptyDates || []);
  const failRate = opt.failRate || 0;
  const dates = [];
  for (let t = Date.UTC(+first.slice(0, 4), +first.slice(4, 6) - 1, +first.slice(6)); ; t += 864e5) {
    const d = ymd(t); if (d > last) break;
    const w = new Date(t).getUTCDay(); if (w > 0 && w < 6) dates.push(d);
  }
  const series = {};
  // 종목마다 일봉 시가·종가(코드 끝 숫자가 홀수면 꾸준히 내리는 종목 — 7번 장기 하락이 걸리게)
  function daySeries(code) {
    if (series[code]) return series[code];
    const r = rng(hash("d" + code)), drift = +code.slice(-1) % 2 ? -0.004 : 0.001;
    let c = 10000 + Math.floor(r() * 40000);
    const out = {};
    for (const d of dates) {
      const o = Math.round(c * (1 + gauss(r) * 0.008));
      const cl = Math.max(100, Math.round(o * Math.exp(drift + gauss(r) * 0.02)));
      out[d] = { o, c: cl, prev: c }; c = cl;
    }
    return (series[code] = out);
  }
  const barCache = new Map();
  // 그날 1분봉 390개(시가 → 종가로 가는 브리지 + 흔들림, 가끔 VI처럼 2분 빈 곳)
  function bars(code, date) {
    const key = code + date;
    if (barCache.has(key)) return barCache.get(key);
    const s = daySeries(code)[date];
    if (!s || empty.has(date)) return [];
    const r = rng(hash("m" + code + date)), n = 390, w = [0];
    for (let i = 1; i <= n; i++) w.push(w[i - 1] + gauss(r));
    const vol = 0.0015 * s.o, base = late.has(date) ? 600 : 540;
    const out = []; let prev = s.o;
    for (let i = 1; i <= n; i++) {
      const p = i === n ? s.c : Math.max(1, Math.round(s.o + (s.c - s.o) * i / n + vol * (w[i] - w[n] * i / n)));
      const hi = Math.round(Math.max(prev, p) * (1 + r() * 0.002)), lo = Math.round(Math.min(prev, p) * (1 - r() * 0.002));
      out.push({ time: hhmm(base + i - 1), open: prev, high: hi, low: lo, close: p, vol: 100 });
      prev = p;
    }
    const gapped = out.filter((b, i) => !(i > 60 && hash(key + i) % 97 === 0)); // 드문 빈 분(VI 흉내)
    if (barCache.size > 4000) barCache.clear();
    barCache.set(key, gapped);
    return gapped;
  }
  function daily(code, from, to) {
    const s = daySeries(code);
    const candles = dates.filter((d) => d >= from && d <= to).map((d) => {
      const b = bars(code, d);
      if (!b.length) return { date: d, close: s[d].c, vol: 1, open: s[d].o, low: Math.min(s[d].o, s[d].c), high: Math.max(s[d].o, s[d].c) };
      return { date: d, close: b[b.length - 1].close, vol: 1, open: b[0].open, low: Math.min(...b.map((x) => x.low)), high: Math.max(...b.map((x) => x.high)) };
    });
    return { name: opt.names && opt.names[code] || null, candles };
  }
  function minute(code, date, hour, count) {
    if (failRate && hash("f" + code + date + hour) % 1000 < failRate * 1000)
      return { error: "KIS 일시 오류(3번 시도): 가짜", kisFail: true, date, hour, candles: [] };
    const cs = bars(code, date).filter((b) => b.time <= hour);
    return { date, hour, candles: cs.slice(-count).map((b) => ({ ...b })), msg: cs.length ? null : "그날 분봉이 없습니다." };
  }
  return { dates, daily, minute, bars };
}

module.exports = { makeMarket, hash };
