// Extraction Lab — simple chat page. Model picker + chat + figure panel.
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = { chat: null, models: [], busy: null, figIdx: -1, sel: null };

// ---------- key + model ----------
async function refreshKey() {
  const c = await api('config');
  const a = $('#keyArea');
  if (c.hasKey) { a.innerHTML = `<button class="link" id="keyChange" title="key 只存在这个浏览器里">🔑 ${esc(c.keyHint)}</button>`; $('#keyChange').onclick = () => { if (confirm('更换 OpenRouter API key？')) { localStorage.removeItem('xlab.key'); refreshKey(); } }; return; }
  a.innerHTML = `<input type="password" id="keyIn" placeholder="粘贴 OpenRouter API key"><button id="keySave">保存</button>`;
  $('#keySave').onclick = async () => {
    try { await api('key', { method: 'POST', body: { key: $('#keyIn').value } }); refreshKey(); } catch (e) { alert(e.message); }
  };
}
async function loadModels() {
  try {
    S.models = await api('models');
    $('#modelList').innerHTML = S.models.map(m => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join('');
  } catch {}
}
$('#model').value = localStorage.getItem('xlab.model') || '';
$('#model').onchange = () => localStorage.setItem('xlab.model', $('#model').value.trim());

// ---------- chats ----------
async function newChat() {
  S.chat = await api('chats', { method: 'POST', body: { paper: '' } });
  localStorage.setItem('xlab.chat', S.chat.id);
  S.figIdx = -1; render(); showFigure();
  $('#input').focus();
}
$('#newChat').onclick = () => { if (!S.busy) newChat(); };
async function openChat(id) {
  try { S.chat = await api('chats/' + id); } catch { return newChat(); }
  S.figIdx = figures().length - 1; render(); showFigure();
}

// ---------- paper ----------
async function paperChip() {
  const papers = await api('papers').catch(() => []);
  const cur = S.chat?.paper || '';
  $('#paperSel').innerHTML = `<option value="">不附文件</option>` + papers.map(p => `<option value="${esc(p.name)}">${esc(p.name.replace(/\.txt$/, ''))}</option>`).join('') + `<option value="__upload">上传 PDF / TXT…</option>`;
  $('#paperSel').value = cur;
}
$('#paperSel').onchange = async () => {
  const v = $('#paperSel').value;
  if (v === '__upload') { $('#paperSel').value = S.chat?.paper || ''; $('#paperFile').click(); return; }
  S.chat = await api(`chats/${S.chat.id}/paper`, { method: 'POST', body: { paper: v } });
  paperChip();
};
$('#paperFile').onchange = async e => {
  const f = e.target.files[0]; if (!f) return;
  $('#paperSel').disabled = true;
  try { const p = await addPaper(f); S.chat = await api(`chats/${S.chat.id}/paper`, { method: 'POST', body: { paper: p.name } }); }
  catch (err) { alert(err.message); }
  $('#paperSel').disabled = false; paperChip(); e.target.value = '';
};

// ---------- messages ----------
function md(src) {
  const lines = String(src).split('\n'); let out = '', list = null, code = null, table = [];
  const inline = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const fl = () => { if (list) { out += `</${list}>`; list = null; } };
  const ft = () => { if (!table.length) return; const rows = table.filter(r => !/^\s*\|?\s*:?-{2,}/.test(r)).map(r => r.replace(/^\s*\||\|\s*$/g, '').split('|')); out += '<table>' + rows.map((c, i) => '<tr>' + c.map(x => `<${i ? 'td' : 'th'}>${inline(x.trim())}</${i ? 'td' : 'th'}>`).join('') + '</tr>').join('') + '</table>'; table = []; };
  for (const l of lines) {
    if (/^```/.test(l)) { if (code) { out += `<pre>${esc(code.join('\n'))}</pre>`; code = null; } else { fl(); ft(); code = []; } continue; }
    if (code) { code.push(l); continue; }
    if (/^\s*\|.*\|\s*$/.test(l)) { fl(); table.push(l); continue; } else ft();
    let m;
    if ((m = l.match(/^#{1,4}\s+(.*)/))) { fl(); out += `<h3>${inline(m[1])}</h3>`; }
    else if ((m = l.match(/^\s*[-*]\s+(.*)/))) { if (list !== 'ul') { fl(); out += '<ul>'; list = 'ul'; } out += `<li>${inline(m[1])}</li>`; }
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== 'ol') { fl(); out += '<ol>'; list = 'ol'; } out += `<li>${inline(m[1])}</li>`; }
    else if (!l.trim()) fl();
    else { fl(); out += `<p>${inline(l)}</p>`; }
  }
  if (code) out += `<pre>${esc(code.join('\n'))}</pre>`;
  fl(); ft(); return out;
}
// Replace figure blocks with a chip so the chat stays readable.
function bodyHTML(text, figN, streaming) {
  let t = String(text || '');
  const re = figN != null || streaming ? /```(?:mermaid|\w*\s*[\[{<])[\s\S]*?(```|$)/ : /$^/;
  const m = t.match(re);
  if (m) {
    const done = m[1] === '```';
    const chip = done && figN != null ? `\n\n@@FIG@@\n\n` : `\n\n@@GEN@@\n\n`;
    t = t.replace(re, chip);
  }
  let h = md(t);
  h = h.replace(/<p>@@FIG@@<\/p>/, `<span class="figchip" data-fig="${figN}">🗺 图 ${figN + 1} · 点击在右边查看</span>`)
       .replace(/<p>@@GEN@@<\/p>/, `<span class="figchip">⏳ 正在生成图…</span>`);
  return h;
}
function figures() {
  const msgs = S.chat?.messages || [];
  // Older replies saved before Mermaid support: detect their figure now.
  for (const m of msgs) if (!m.figure && m.role === 'assistant' && /```mermaid/i.test(m.content || '')) { const f = figureFrom(m.content); if (f) m.figure = f; }
  return msgs.filter(m => m.figure).map(m => m.figure);
}
function render() {
  paperChip();
  const box = $('#msgs');
  const msgs = S.chat?.messages || [];
  if (!msgs.length && !S.busy) {
    box.innerHTML = '';
    return;
  }
  figures();
  let fi = 0;
  box.innerHTML = msgs.map(m => {
    if (m.role === 'user') return `<div class="msg user"><div class="bubble ${m.content.length > 600 ? 'long' : ''}">${esc(m.content)}</div></div>`;
    const n = m.figure ? fi++ : null;
    const cost = m.usage?.cost != null ? ` · $${Number(m.usage.cost).toFixed(4)}` : '';
    return `<div class="msg assistant"><div class="bubble">${bodyHTML(m.content, n)}
      ${m.figure?.kind === 'map' && m.figure.check?.quotes ? `<div class="meta">引用核对：${m.figure.check.verified}/${m.figure.check.quotes} 条在原文里找到${m.figure.check.unverified ? `，${m.figure.check.unverified} 条找不到（图里虚线框）` : ''}</div>` : ''}
      ${m.figure?.kind === 'error' ? `<div class="err">${esc(m.figure.error)}</div>` : ''}
      ${m.warning ? `<div class="err">${esc(m.warning)}</div>` : ''}
      ${m.error ? `<div class="err">${esc(m.error)}</div>` : ''}</div>
      <div class="meta">${esc(m.model || '')}${cost}</div></div>`;
  }).join('') + (S.busy ? `<div class="msg assistant"><div class="bubble typing" id="live">${bodyHTML(S.busy.text, null, true)}</div></div>` : '');
  $$('.figchip[data-fig]').forEach(c => { c.classList.toggle('on', Number(c.dataset.fig) === S.figIdx); c.onclick = () => { S.figIdx = Number(c.dataset.fig); showFigure(); render(); }; });
  box.scrollTop = box.scrollHeight;
}

// ---------- send ----------
$('#input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); } });
$('#input').addEventListener('input', () => { const t = $('#input'); t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, innerHeight * 0.4) + 'px'; });
$('#composer').onsubmit = async e => {
  e.preventDefault();
  if (S.busy) { S.busy.ctl.abort(); return; }
  const text = $('#input').value.trim();
  const model = $('#model').value.trim();
  if (!text) return;
  if (!model) { alert('先在右上角选一个模型。'); $('#model').focus(); return; }
  localStorage.setItem('xlab.model', model);
  const ctl = new AbortController();
  S.busy = { text: '', ctl };
  S.chat.messages.push({ role: 'user', content: text });
  $('#input').value = ''; $('#input').style.height = 'auto';
  $('#sendBtn').textContent = '停止'; $('#sendBtn').classList.add('stop');
  render();
  try {
    let last = 0;
    await sendLocal(S.chat.id, model, text, ctl.signal, d => {
      S.busy.text += d;
      if (Date.now() - last > 120) { last = Date.now(); const live = $('#live'); if (live) { live.innerHTML = bodyHTML(S.busy.text, null, true); $('#msgs').scrollTop = $('#msgs').scrollHeight; } }
    });
  } catch (err) {
    if (!ctl.signal.aborted) alert(err.message);
  }
  S.busy = null;
  $('#sendBtn').textContent = '发送'; $('#sendBtn').classList.remove('stop');
  const before = figures().length;
  S.chat = await api('chats/' + S.chat.id);
  if (figures().length > before) S.figIdx = figures().length - 1;
  render(); showFigure();
};

// ---------- figure panel ----------
function showFigure() {
  const figs = figures(), body = $('#figBody');
  $('#detail').hidden = true; S.sel = null;
  if (S.figIdx < 0 || S.figIdx >= figs.length) S.figIdx = figs.length - 1;
  $('#figCount').textContent = figs.length ? `${S.figIdx + 1} / ${figs.length}` : '';
  $('#figPrev').disabled = S.figIdx <= 0; $('#figNext').disabled = S.figIdx >= figs.length - 1;
  $('#figDownload').style.visibility = $('#figPng').style.visibility = figs.length ? '' : 'hidden';
  const f = figs[S.figIdx];
  body.className = 'figbody';
  if (!f) { $('#figTitle').textContent = '图'; body.innerHTML = `<div class="placeholder">模型回复里的图会显示在这里。</div>`; return; }
  if (f.kind === 'error') { $('#figTitle').textContent = '图'; body.innerHTML = `<div class="figerr">${esc(f.error)}</div>`; return; }
  if (f.kind === 'svg') {
    $('#figTitle').textContent = '图 ' + (S.figIdx + 1);
    body.className = 'figbody scroll';
    body.innerHTML = cleanSVG(f.svg);
    return;
  }
  if (f.kind === 'mermaid') {
    $('#figTitle').textContent = '图 ' + (S.figIdx + 1);
    body.className = 'figbody scroll';
    body.innerHTML = `<div class="placeholder">正在画图…</div>`;
    const idx = S.figIdx;
    renderMermaid(f.code).then(svg => { if (S.figIdx === idx) body.innerHTML = svg; })
      .catch(e => { if (S.figIdx === idx) body.innerHTML = `<div class="figerr">这段 Mermaid 画不出来：${esc(String(e?.message || e).slice(0, 300))}</div><pre class="mcode">${esc(f.code)}</pre>`; });
    return;
  }
  $('#figTitle').textContent = f.map.title || `Knowledge map · ${f.map.nodes.length} 个节点 · ${f.map.edges.length} 条连线`;
  body.innerHTML = '<svg id="map"></svg>';
  drawMap(f.map);
}
let MERMAID = null, merN = 0;
function renderMermaid(code) {
  MERMAID ||= new Promise((ok, no) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.min.js';
    sc.onload = () => { window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'neutral', htmlLabels: false, flowchart: { htmlLabels: false } }); ok(window.mermaid); };
    sc.onerror = () => { MERMAID = null; no(new Error('Mermaid 库加载失败，检查网络')); };
    document.head.appendChild(sc);
  });
  return MERMAID.then(mm => mm.render('mer' + (++merN), code)).then(r => r.svg);
}
$('#figPrev').onclick = () => { S.figIdx--; showFigure(); render(); };
$('#figNext').onclick = () => { S.figIdx++; showFigure(); render(); };
function cleanSVG(src) {
  const doc = new DOMParser().parseFromString(src, 'image/svg+xml');
  const svg = doc.querySelector('svg');
  if (!svg || doc.querySelector('parsererror')) return `<div class="figerr">这个 SVG 画不出来，可以让模型重新生成。</div>`;
  svg.querySelectorAll('script, foreignObject').forEach(n => n.remove());
  svg.querySelectorAll('*').forEach(n => [...n.attributes].forEach(a => { if (/^on/i.test(a.name) || /javascript:/i.test(a.value)) n.removeAttribute(a.name); }));
  if (!svg.getAttribute('viewBox') && svg.getAttribute('width') && svg.getAttribute('height')) svg.setAttribute('viewBox', `0 0 ${parseFloat(svg.getAttribute('width'))} ${parseFloat(svg.getAttribute('height'))}`);
  return svg.outerHTML;
}
// The current figure as a standalone SVG string with explicit pixel size.
function figSVG() {
  const f = figures()[S.figIdx]; if (!f) return null;
  const svgEl = $('#figBody svg'); if (!svgEl) return null;
  const c = svgEl.cloneNode(true);
  c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  let w, h;
  if (f.kind === 'map') {
    const css = [...document.styleSheets].flatMap(s => { try { return [...s.cssRules].map(r => r.cssText).filter(t => t.startsWith('#map')); } catch { return []; } }).join('\n');
    w = LAYOUT.width + 20; h = LAYOUT.height + 12;
    c.setAttribute('viewBox', `-10 -6 ${w} ${h}`);
    c.insertAdjacentHTML('afterbegin', `<style>${css}\ntext{font-family:-apple-system,Helvetica,sans-serif}</style>`);
    c.querySelectorAll('.dim').forEach(n => n.classList.remove('dim'));
  } else {
    const vb = (c.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
    if (vb.length === 4 && vb[2] > 0) { w = vb[2]; h = vb[3]; }
    else { const r = svgEl.getBoundingClientRect(); w = r.width; h = r.height; }
    c.style.maxWidth = '';
  }
  c.setAttribute('width', w); c.setAttribute('height', h);
  return { f, text: c.outerHTML, w, h };
}
$('#figDownload').onclick = () => {
  const g = figSVG(); if (!g) return;
  if (g.f.kind === 'map') dl(`knowledge-map-${S.figIdx + 1}.json`, JSON.stringify(g.f.map, null, 2), 'application/json');
  dl(`figure-${S.figIdx + 1}.svg`, g.text, 'image/svg+xml');
};
$('#figPng').onclick = () => {
  const g = figSVG(); if (!g) return;
  const scale = Math.min(3, Math.max(1, 4000 / Math.max(g.w, g.h)) ) ;
  const img = new Image();
  img.onload = () => {
    const cv = document.createElement('canvas');
    cv.width = Math.round(g.w * scale); cv.height = Math.round(g.h * scale);
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.drawImage(img, 0, 0, cv.width, cv.height);
    cv.toBlob(b => { const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `figure-${S.figIdx + 1}.png`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }, 'image/png');
  };
  img.onerror = () => alert('这张图转 PNG 失败，可以先下载 SVG。');
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(g.text);
};
function dl(name, text, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }

// ---------- map drawing ----------
const REL = { causes: '#b3412e', enables: '#2f7d4f', triggers: '#c47a00', precedes: '#6b6a65', inhibits: '#7b3fa0', 'co-occurs': '#2c5d8f' };
const EXTRA = ['#a05a2c', '#3c8d93', '#8c6d1f', '#5b6abf', '#9c4f7a'];
const relColor = (r, all) => REL[r] || EXTRA[Math.max(0, all.indexOf(r)) % EXTRA.length];
const valClass = v => v === '+' || /benef|pos/i.test(v) ? 'v-plus' : v === '-' || /detri|neg/i.test(v) ? 'v-minus' : v === '0' || /neut/i.test(v) ? 'v-zero' : '';
const CW = 186, CH = 48, GAP = 8, LANEW = 170, HEADH = 34, PAD = 10;
let LAYOUT = null, VB = null, MAP = null;
function wrap(label, max = 31) {
  const words = String(label).split(/\s+/), lines = [''];
  for (const w of words) { if ((lines.at(-1) + ' ' + w).trim().length > max && lines.at(-1)) { if (lines.length === 2) { lines[1] += '…'; break; } lines.push(w); } else lines[lines.length - 1] = (lines.at(-1) + ' ' + w).trim(); }
  return lines.map(l => l.length > max + 1 ? l.slice(0, max) + '…' : l);
}
function layout(m) {
  const laneIds = m.lanes.map(l => l.id);
  m.nodes.forEach(n => { const k = String(n.lane ?? '—'); if (!laneIds.includes(k)) laneIds.push(k); });
  const lanes = laneIds.map(id => m.lanes.find(l => l.id === id) || { id, label: id });
  const key = m.phases.length || m.nodes.some(n => n.phase) ? 'phase' : 'type';
  const phaseIds = m.phases.map(p => p.id);
  m.nodes.forEach(n => { const k = String(n[key] ?? '—'); if (!phaseIds.includes(k)) phaseIds.push(k); });
  const phases = phaseIds.map(id => m.phases.find(p => p.id === id) || { id, label: id });
  const cell = {};
  m.nodes.forEach(n => (cell[`${n.lane ?? '—'}|${n[key] ?? '—'}`] ||= []).push(n));
  const per = phases.map(p => { const mx = Math.max(1, ...lanes.map(l => (cell[`${l.id}|${p.id}`] || []).length)); return mx > 14 ? 3 : mx > 3 ? 2 : 1; });
  const colX = []; let x = LANEW;
  phases.forEach((p, i) => { colX.push(x); x += per[i] * (CW + GAP) + PAD * 2; });
  const pos = {}, rows = []; let y = HEADH;
  lanes.forEach(l => {
    let r = 1; phases.forEach((p, i) => r = Math.max(r, Math.ceil((cell[`${l.id}|${p.id}`] || []).length / per[i])));
    const h = r * (CH + GAP) + PAD * 2; rows.push({ l, y, h });
    phases.forEach((p, i) => (cell[`${l.id}|${p.id}`] || []).forEach((n, j) => pos[n.id] = { x: colX[i] + PAD + (j % per[i]) * (CW + GAP), y: y + PAD + Math.floor(j / per[i]) * (CH + GAP) }));
    y += h;
  });
  return { phases, colX, rows, pos, width: x, height: y };
}
function drawMap(m) {
  MAP = m; const L = LAYOUT = layout(m); const svg = $('#map');
  const rels = [...new Set(m.edges.map(e => e.relation || '—'))];
  let h = `<defs>${rels.map((r, i) => `<marker id="ar${i}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" fill="${relColor(r, rels)}"/></marker>`).join('')}</defs>`;
  L.rows.forEach(({ l, y, h: hh }, i) => {
    h += `<rect class="lane-bg ${i % 2 ? 'alt' : ''}" x="0" y="${y}" width="${L.width}" height="${hh}"/>`;
    const lab = wrap(l.label || l.id, 20);
    h += `<text class="lane-label" x="12" y="${y + 22}">${lab.map((t, k) => `<tspan x="12" dy="${k ? 15 : 0}">${esc(t)}</tspan>`).join('')}</text>`;
    if (l.group) h += `<text class="lane-sub" x="12" y="${y + 22 + lab.length * 15}">${esc(l.group)}</text>`;
  });
  L.phases.forEach((p, i) => { h += `<line class="colline" x1="${L.colX[i]}" y1="0" x2="${L.colX[i]}" y2="${L.height}"/><text class="phase-label" x="${L.colX[i] + PAD}" y="22">${esc(p.label && p.label !== p.id ? `${p.id} · ${p.label}` : p.id)}</text>`; });
  m.edges.forEach((e, i) => {
    const a = L.pos[e.source], b = L.pos[e.target]; if (!a || !b) return;
    let x1 = a.x + CW, y1 = a.y + CH / 2, x2 = b.x, y2 = b.y + CH / 2;
    const same = Math.abs(a.x - b.x) < CW;
    if (!same && b.x < a.x) { x1 = a.x; x2 = b.x + CW; } else if (same) { x2 = b.x + CW; }
    const dx = Math.max(40, Math.abs(x2 - x1) / 2), c1 = same ? x1 + 50 : x1 + (x2 > x1 ? dx : -dx), c2 = same ? x2 + 50 : x2 - (x2 > x1 ? dx : -dx);
    const r = e.relation || '—';
    h += `<path class="edge ${e.inferred ? 'inf' : ''}" data-i="${i}" d="M${x1},${y1} C${c1},${y1} ${c2},${y2} ${x2},${y2}" stroke="${relColor(r, rels)}" marker-end="url(#ar${rels.indexOf(r)})"><title>${esc(`${e.source} —${r}→ ${e.target}`)}</title></path>`;
  });
  m.nodes.forEach(n => {
    const p = L.pos[n.id]; if (!p) return;
    const bad = !n.evidence.length || n.evidence.some(e => e.verified === false);
    h += `<g class="node ${valClass(n.valence)} ${bad ? 'unver' : ''}" data-id="${esc(n.id)}" transform="translate(${p.x},${p.y})"><rect width="${CW}" height="${CH}" rx="6"/>
      <text class="tag" x="7" y="13">${esc(n.id)}${n.type ? ' · ' + esc(n.type) : ''}</text>${wrap(n.label).map((t, k) => `<text x="7" y="${27 + k * 13}">${esc(t)}</text>`).join('')}<title>${esc(n.label)}</title></g>`;
  });
  svg.innerHTML = h;
  $$('#map .node').forEach(g => g.onclick = ev => { ev.stopPropagation(); select(g.dataset.id); });
  svg.onclick = () => { if (!S.dragged) select(null); };
  const r = svg.getBoundingClientRect();
  const W = Math.max(r.width, 300), z = Math.min(Math.max((L.width + 20) / W, 1), 1.6);
  VB = { x: -10, y: -6, w: W * z, h: Math.max(r.height, 200) * z }; setVB();
  const leg = document.createElement('div'); leg.className = 'legend';
  leg.innerHTML = rels.map(x => `<span><b style="color:${relColor(x, rels)}">━</b> ${esc(x)}</span>`).join('') + '<span>绿框 有益 · 红框 有害 · 虚线框 引用找不到</span><span>拖动平移 · 双指/⌘+滚轮缩放</span>';
  $('#figBody').appendChild(leg);
}
function setVB() { $('#map')?.setAttribute('viewBox', `${VB.x} ${VB.y} ${VB.w} ${VB.h}`); }
function select(id) {
  S.sel = id; const m = MAP, d = $('#detail');
  const nb = new Set(); if (id) m.edges.forEach(e => { if (e.source === id) nb.add(e.target); if (e.target === id) nb.add(e.source); });
  $$('#map .node').forEach(g => { g.classList.toggle('dim', !!id && g.dataset.id !== id && !nb.has(g.dataset.id)); g.classList.toggle('sel', g.dataset.id === id); });
  $$('#map .edge').forEach(p => { const e = m.edges[p.dataset.i], t = id && (e.source === id || e.target === id); p.classList.toggle('dim', !!id && !t); p.classList.toggle('hi', !!t); });
  const n = id && m.nodes.find(x => x.id === id);
  if (!n) { d.hidden = true; return; }
  const lab = x => m.nodes.find(k => k.id === x)?.label || x;
  const skip = new Set(['id', 'label', 'lane', 'phase', 'phases', 'type', 'valence', 'evidence', 'description']);
  const extra = Object.entries(n).filter(([k, v]) => !skip.has(k) && v != null && v !== '' && !(Array.isArray(v) && !v.length));
  const ev = n.evidence.map(e => `<div class="ev ${e.verified ? 'ok' : e.verified === false ? 'bad' : ''}">“${esc(e.quote)}”<div class="src">${e.verified ? '✓ 原文找到' : e.verified === false ? '✗ 原文里找不到' : ''}${e.page != null ? ' · p.' + esc(e.page) : ''}${e.who ? ' · ' + esc([].concat(e.who).join(', ')) : ''}</div></div>`).join('') || '<div class="kv">没有引用</div>';
  const links = m.edges.filter(e => e.source === id || e.target === id).map(e => { const out = e.source === id, o = out ? e.target : e.source; return `<div class="lk" data-go="${esc(o)}">${out ? '→' : '←'} <b>${esc(e.relation || '')}</b>${e.lag ? ' · ' + esc(e.lag) : ''}${e.inferred ? ' · 推断' : ''} · ${esc(lab(o))}</div>`; }).join('') || '<div class="kv">无</div>';
  d.innerHTML = `<button class="link x">✕</button><h3>${esc(n.label)}</h3><div class="kv">${esc([n.id, n.lane, n.phase, n.type, n.valence].filter(Boolean).join(' · '))}</div>
    ${n.description ? `<p>${esc(n.description)}</p>` : ''}${extra.map(([k, v]) => `<div class="kv"><b>${esc(k)}</b>: ${esc(typeof v === 'object' ? JSON.stringify(v) : v)}</div>`).join('')}
    <h4>引用</h4>${ev}<h4>连线</h4>${links}`;
  d.hidden = false;
  d.querySelector('.x').onclick = () => select(null);
  d.querySelectorAll('[data-go]').forEach(x => x.onclick = () => { select(x.dataset.go); const p = LAYOUT.pos[x.dataset.go]; if (p) { VB = { ...VB, x: p.x - VB.w / 3, y: p.y - VB.h / 3 }; setVB(); } });
}
(() => {
  let st = null;
  document.addEventListener('wheel', e => {
    const svg = e.target.closest?.('#map'); if (!svg || !VB) return; e.preventDefault();
    const r = svg.getBoundingClientRect(), sc = Math.max(VB.w / r.width, VB.h / r.height);
    if (!e.ctrlKey && !e.metaKey) { VB = { ...VB, x: VB.x + e.deltaX * sc, y: VB.y + e.deltaY * sc }; return setVB(); }
    const k = Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    const mx = VB.x + (e.clientX - r.left) * sc, my = VB.y + (e.clientY - r.top) * sc;
    VB = { x: mx - (mx - VB.x) * k, y: my - (my - VB.y) * k, w: VB.w * k, h: VB.h * k }; setVB();
  }, { passive: false });
  document.addEventListener('mousedown', e => { const svg = e.target.closest?.('#map'); if (!svg || !VB) return; st = { x: e.clientX, y: e.clientY, vb: { ...VB } }; S.dragged = false; svg.classList.add('drag'); });
  addEventListener('mousemove', e => { if (!st) return; const r = $('#map').getBoundingClientRect(), sc = Math.max(VB.w / r.width, VB.h / r.height); const dx = e.clientX - st.x, dy = e.clientY - st.y; if (Math.abs(dx) + Math.abs(dy) > 3) S.dragged = true; VB = { ...st.vb, x: st.vb.x - dx * sc, y: st.vb.y - dy * sc }; setVB(); });
  addEventListener('mouseup', () => { st = null; $('#map')?.classList.remove('drag'); setTimeout(() => S.dragged = false, 0); });
})();

// ---------- init ----------
(async () => {
  await refreshKey();
  loadModels();
  const last = localStorage.getItem('xlab.chat');
  if (last) await openChat(last); else await newChat();
})();
