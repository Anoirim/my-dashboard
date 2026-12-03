// /api/journal 요청 처리 — 매매 기록(자동 체결 줄·매매 건·월별 복기)과 투자 의견의 읽기·쓰기.
// HTTP·인증은 api/journal.js, 검사 규칙은 lib/journal-core.js. KV는 deps로 받아 단위 테스트에서 가짜로 바꾼다.
//   deps: { kvGet(key)→string|null, kvSet(key,val), now()→Date }
// 실제 삭제는 없다. 매매 건은 툼스톤(deletedAt), 의견은 상태 "무효"로만 끈다. 주문 동작과는 아무 연결이 없다
const C = require("./journal-core.js");

const KEYS = { fills: "dash_jr_fills", pos: "dash_jr_pos", month: "dash_jr_month" };
const FM_KEY = (yyyymm) => "dash_fm_" + yyyymm; // 의견은 달별로 나눠 값 하나가 커지지 않게
const KINDS = ["fills", "pos", "month", "opinion"];
const BODY_MAX = 200 * 1024;

const ok = (body) => ({ code: 200, body });
const bad = (code, error, extra) => ({ code, body: { error, ...(extra || {}) } });
const kstMonth = (d) => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 7).replace("-", "");

async function load(deps, key, empty) {
  const raw = await deps.kvGet(key);
  if (!raw) return { data: empty, updatedAt: null };
  try {
    const j = JSON.parse(raw);
    return { data: j && j.data != null ? j.data : empty, updatedAt: (j && j.updatedAt) || null };
  } catch (e) {
    // 깨진 값을 빈 값으로 덮어쓰면 기록이 사라진다. 쓰기를 멈춘다
    throw Object.assign(new Error("저장된 값을 읽을 수 없습니다(" + key + ")."), { status: 500 });
  }
}
async function save(deps, key, data, nowIso) {
  await deps.kvSet(key, JSON.stringify({ data, updatedAt: nowIso }));
}

// r: { method, kind, query, body(객체), by("주인"|"투자팀") } → { code, body }
async function journalRequest(deps, r) {
  const kind = String(r.kind || "");
  if (!KINDS.includes(kind)) return bad(400, "kind는 " + KINDS.join("·") + " 중 하나입니다.", { allowed: KINDS });
  if (r.method === "DELETE") return bad(405, "실제 삭제는 하지 않습니다. 매매 건은 op=delete(툼스톤), 의견은 status=무효로 끕니다.");
  if (r.method !== "GET" && r.method !== "POST") return bad(405, "GET 또는 POST만 됩니다.");
  const now = deps.now(), nowIso = now.toISOString();

  if (r.method === "GET") {
    if (kind === "opinion") {
      const ym = r.query && r.query.ym ? String(r.query.ym) : kstMonth(now);
      if (!/^\d{4}(0[1-9]|1[0-2])$/.test(ym)) return bad(400, "ym은 YYYYMM입니다.");
      return ok({ ym, ...(await load(deps, FM_KEY(ym), [])) });
    }
    return ok(await load(deps, KEYS[kind], kind === "month" ? {} : []));
  }

  const body = r.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad(400, "본문은 JSON 객체여야 합니다.");
  if (JSON.stringify(body).length > BODY_MAX) return bad(413, "본문이 너무 큽니다(200KB 이하).");
  const by = r.by;

  if (kind === "fills") {
    const v = C.buildFills(body.fills);
    if (!v.ok) return bad(400, "저장하지 않았습니다.", { errors: v.errors });
    const cur = await load(deps, KEYS.fills, []);
    const map = new Map(cur.data.map((f) => [f.id, f]));
    // 같은 id는 덮어쓴다 — 다시 가져와도 중복이 생기지 않고, 장중에 가져온 반쪽 날도 바로잡힌다
    for (const f of v.fills) map.set(f.id, { ...f, importedAt: nowIso, by });
    await save(deps, KEYS.fills, [...map.values()], nowIso);
    return ok({ ok: true, count: v.fills.length, total: map.size, updatedAt: nowIso });
  }

  if (kind === "pos") {
    const op = body.op == null ? "put" : body.op;
    if (op !== "put" && op !== "delete") return bad(400, "op는 put·delete(툼스톤)만 됩니다. 실제 삭제는 하지 않습니다.");
    const cur = await load(deps, KEYS.pos, []);
    const id = body.item && body.item.id;
    const idx = cur.data.findIndex((p) => p.id === id);
    const existing = idx >= 0 ? cur.data[idx] : null;
    let next;
    if (op === "delete") {
      if (!existing) return bad(404, "없는 매매 건입니다.");
      if (C.revConflict(existing, body.rev)) return bad(409, "다른 쪽이 먼저 고쳤습니다. 최신을 다시 받아 확인하세요.", { current: existing });
      next = { ...existing, deletedAt: nowIso };
    } else {
      const v = C.validatePos(body.item);
      if (!v.ok) return bad(400, "저장하지 않았습니다.", { errors: v.errors });
      if (C.revConflict(existing, body.rev)) return bad(409, "다른 쪽이 먼저 고쳤습니다. 최신을 다시 받아 확인하세요.", { current: existing });
      next = { ...(existing || {}), ...v.item };
      delete next.deletedAt; // 툼스톤된 건을 다시 쓰면 되살린다
    }
    next.rev = (existing ? Number(existing.rev) || 0 : 0) + 1;
    next.updatedAt = nowIso; next.by = by;
    if (existing) cur.data[idx] = next; else cur.data.push(next);
    await save(deps, KEYS.pos, cur.data, nowIso);
    return ok({ ok: true, item: next });
  }

  if (kind === "month") {
    const v = C.validateMonth(body);
    if (!v.ok) return bad(400, "저장하지 않았습니다.", { errors: v.errors });
    const cur = await load(deps, KEYS.month, {});
    const existing = cur.data[v.ym] || null;
    if (C.revConflict(existing, body.rev)) return bad(409, "다른 쪽이 먼저 고쳤습니다. 최신을 다시 받아 확인하세요.", { current: existing });
    const next = { ...v.item, rev: (existing ? Number(existing.rev) || 0 : 0) + 1, updatedAt: nowIso, by };
    cur.data[v.ym] = next;
    await save(deps, KEYS.month, cur.data, nowIso);
    return ok({ ok: true, ym: v.ym, item: next });
  }

  // opinion
  const op = body.op == null ? "put" : body.op;
  if (!["put", "status", "judge"].includes(op)) return bad(400, "op는 put·status·judge만 됩니다. 의견은 지우지 않고 status=무효로 끕니다.");
  const id = op === "put" ? body.opinion && body.opinion.id : body.id;
  const ym = C.opinionMonth(id);
  if (!ym) return bad(400, "저장하지 않았습니다.", { errors: ["id 형식이 틀림(날짜-코드-순번, 예: 20261203-005930-1)"] });
  const cur = await load(deps, FM_KEY(ym), []);
  const idx = cur.data.findIndex((o) => o.id === id);
  let next;
  if (op === "put") {
    const v = C.validateOpinion(body.opinion);
    if (!v.ok) return bad(400, "저장하지 않았습니다.", { errors: v.errors });
    next = v.opinion; // 같은 id를 다시 올리면 고쳐 쓰기
  } else {
    if (idx < 0) return bad(404, "없는 의견입니다.");
    next = { ...cur.data[idx] };
    if (op === "status") {
      if (!C.OP_STATUS.includes(body.status)) return bad(400, "저장하지 않았습니다.", { errors: ["status는 " + C.OP_STATUS.join("/") + " 중 하나(기간 지남은 저장하지 않음)"] });
      next.status = body.status;
    } else {
      const j = C.checkJudge(body.judge);
      if (j.errors.length) return bad(400, "저장하지 않았습니다.", { errors: j.errors });
      next.judge = j.judge;
    }
  }
  next.updatedAt = nowIso; next.by = by;
  if (idx >= 0) cur.data[idx] = next; else cur.data.push(next);
  await save(deps, FM_KEY(ym), cur.data, nowIso);
  return ok({ ok: true, ym, item: next });
}

module.exports = { journalRequest, KEYS, FM_KEY, BODY_MAX };
