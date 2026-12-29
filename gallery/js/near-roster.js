// The member list for POST /api/admin/near {action:'roster'}. Pure: no DOM, no network.
// Students of one batch who have a registration number. `close` holds each one's strongest edges to others on the list.
const KEEP = 40;
const REGNO = /^\d{4,6}$/;

export function nearRoster(people, edges, batch) {
  const list = [];
  const byId = new Map();
  for (const p of people || []) {
    if (p.kind !== 'student' || p.batch !== batch || p.hidden) continue;
    const regno = p.reg_no == null ? '' : String(p.reg_no).trim();
    if (!REGNO.test(regno) || byId.has(p.id)) continue;
    const item = { regno, pid: p.id, name: p.name, close: {} };
    byId.set(p.id, item);
    list.push(item);
  }
  const links = new Map(list.map((item) => [item, []]));
  for (const e of edges || []) {
    const a = byId.get(e.a), b = byId.get(e.b);
    if (!a || !b || a === b || !Number.isFinite(e.weight)) continue;
    links.get(a).push({ other: b, weight: e.weight });
    links.get(b).push({ other: a, weight: e.weight });
  }
  for (const item of list) {
    const best = links.get(item).sort((x, y) => y.weight - x.weight || Number(x.other.regno) - Number(y.other.regno)).slice(0, KEEP);
    for (const { other, weight } of best) item.close[other.regno] = weight;
  }
  return list;
}
