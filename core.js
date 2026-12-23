// In-browser backend: everything the local server did, minus the server.
// Your OpenRouter key and chats stay in this browser (localStorage). Nothing else is sent anywhere except to openrouter.ai.
function norm(s) {
  return String(s || '')
    .replace(/===== PAGE \d+ =====/g, ' ')
    .replace(/[\u2018\u2019\u201A\u2032`´]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\u00AD/g, '')
    .replace(/ﬁ/g, 'fi').replace(/ﬂ/g, 'fl').replace(/ﬀ/g, 'ff').replace(/ﬃ/g, 'ffi')
    .replace(/(\w)-\s*\n\s*(\w)/g, '$1$2')
    .toLowerCase()
    .replace(/[^a-z0-9'"%.,;:!?()\-\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function looseNorm(s) { return norm(s).replace(/[^a-z0-9]+/g, ''); }
function makeChecker(paperText) {
  const n = norm(paperText), l = looseNorm(paperText);
  return quote => {
    const q = String(quote || '').trim();
    if (!q) return null;
    const parts = q.split(/\s*(?:\.\.\.|…|\[\.\.\.\]|\[…\])\s*/).map(p => p.replace(/^\(|\)$/g, '').trim()).filter(p => looseNorm(p).length >= 8);
    if (!parts.length) return null;
    return parts.every(p => n.includes(norm(p)) || l.includes(looseNorm(p)));
  };
}

// ---------- JSON extraction from model output ----------
function extractJSON(text) {
  if (!text) return { ok: false, error: 'Empty output' };
  const candidates = [];
  const fence = /```(?:json)?\s*([\s\S]*?)```/gi; let m;
  while ((m = fence.exec(text))) candidates.push(m[1]);
  const first = text.search(/[\[{]/), lastObj = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
  if (first >= 0 && lastObj > first) candidates.push(text.slice(first, lastObj + 1));
  candidates.sort((a, b) => b.length - a.length);
  let lastErr = 'No JSON found';
  for (const c of candidates) {
    for (const t of [c, c.replace(/,\s*([}\]])/g, '$1')]) {
      try { return { ok: true, value: JSON.parse(t) }; } catch (e) { lastErr = e.message; }
    }
  }
  return { ok: false, error: lastErr };
}

// ---------- map (graph) handling ----------
function asArr(x) { return Array.isArray(x) ? x : x == null ? [] : [x]; }
function normEvidence(ev) {
  return asArr(ev).map(e => typeof e === 'string' ? { quote: e } : {
    quote: e.quote ?? e.q ?? e.text ?? '',
    page: e.page ?? e.p ?? null,
    section: e.section ?? e.s ?? null,
    who: e.who ?? e.participant ?? null,
    kind: e.kind ?? e.k ?? null,
  }).filter(e => e.quote);
}
function normalizeMap(v) {
  if (!v || typeof v !== 'object') return null;
  const g = Array.isArray(v) ? { nodes: v } : v;
  const nodes = asArr(g.nodes || g.elements || g.entities);
  const edges = asArr(g.edges || g.links || g.relations || g.relationships);
  const lanes = asArr(g.lanes || g.stakeholders || g.rows);
  const phases = asArr(g.phases || g.columns || g.stages);
  if (!nodes.length && !edges.length && !lanes.length && !phases.length) return null;
  const lab = x => typeof x === 'string' ? { id: x, label: x } : { ...x, id: String(x.id ?? x.label ?? x.name), label: x.label ?? x.name ?? x.id };
  return {
    lanes: lanes.map(lab),
    phases: phases.map(lab),
    nodes: nodes.map((n, i) => {
      const { id, label, name, lane, stakeholder, phase, type, category, valence, evidence, ev, ...rest } = n;
      return {
        ...rest,
        id: String(id ?? `N${i + 1}`),
        label: label ?? name ?? String(id ?? `Node ${i + 1}`),
        lane: lane ?? stakeholder ?? n.sh ?? null,
        phase: Array.isArray(phase) ? phase[0] ?? null : phase ?? null,
        phases: Array.isArray(phase) ? phase : phase != null ? [phase] : [],
        type: type ?? category ?? n.tax ?? null,
        valence: valence ?? n.val ?? null,
        evidence: normEvidence(evidence ?? ev),
      };
    }),
    edges: edges.map((e, i) => {
      const { source, target, from, to, relation, type, evidence, ev, quote, ...rest } = e;
      return {
        ...rest,
        id: String(e.id ?? `E${i + 1}`),
        source: String(source ?? from ?? e.f ?? ''),
        target: String(target ?? to ?? e.t ?? ''),
        relation: relation ?? type ?? e.r ?? null,
        evidence: normEvidence(evidence ?? ev ?? quote ?? e.q),
      };
    }).filter(e => e.source && e.target),
  };
}
function checkMap(map, check) {
  let total = 0, ok = 0, bad = 0;
  const mark = ev => ev.map(e => { const v = check(e.quote); if (v !== null) { total++; v ? ok++ : bad++; } return { ...e, verified: v }; });
  map.nodes = map.nodes.map(n => ({ ...n, evidence: mark(n.evidence) }));
  map.edges = map.edges.map(e => ({ ...e, evidence: mark(e.evidence) }));
  const ids = new Set(map.nodes.map(n => n.id));
  const dangling = map.edges.filter(e => !ids.has(e.source) || !ids.has(e.target)).map(e => e.id);
  return { quotes: total, verified: ok, unverified: bad, danglingEdges: dangling };
}

function figureFrom(text, paperText) {
  const blocks = [...text.matchAll(/```(\w*)\s*([\s\S]*?)```/g)].map(m => ({ lang: m[1].toLowerCase(), body: m[2] }));
  for (const bl of blocks) {
    if (!/^\s*[\[{]/.test(bl.body)) continue;
    const j = extractJSON(bl.body);
    if (!j.ok) continue;
    const map = normalizeMap(j.value);
    if (!map || !map.nodes.length) continue;
    map.title = j.value.title || '';
    const check = paperText ? checkMap(map, makeChecker(paperText)) : null;
    return { kind: 'map', map, check };
  }
  const MER = /^\s*(graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(-v2)?|erDiagram|journey|gantt|pie|mindmap|timeline|quadrantChart|sankey-beta|block-beta|gitGraph|requirementDiagram|C4\w*|xychart-beta|architecture-beta|kanban|packet-beta)\b/;
  const mer = blocks.find(b => b.lang === 'mermaid' || (!b.lang && MER.test(b.body)));
  if (mer && mer.body.trim()) return { kind: 'mermaid', code: mer.body.trim() };
  const svg = blocks.find(b => /^\s*<svg[\s>]/i.test(b.body)) || (text.match(/<svg[\s\S]*?<\/svg>/i) && { body: text.match(/<svg[\s\S]*?<\/svg>/i)[0] });
  if (svg) return { kind: 'svg', svg: svg.body.trim() };
  return null;
}

function chatMessages(c, paperText, model) {
  const msgs = [];
  if (paperText) {
    const anthropic = /^anthropic\//.test(model);
    const t = `Attached file: ${c.paper}\n\n${paperText}`;
    msgs.push({ role: 'system', content: anthropic ? [{ type: 'text', text: t, cache_control: { type: 'ephemeral' } }] : t });
  }
  for (const m of c.messages) if (m.content) msgs.push({ role: m.role, content: m.content });
  return msgs;
}

