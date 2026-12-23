// Stand-in for the local server's /api, running entirely in the browser.
const OR = localStorage.getItem('xlab.base') || 'https://openrouter.ai/api/v1'; // xlab.base: testing only
const LS = {
  get: (k, d = null) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { alert('浏览器存储空间满了，可以删掉一些旧对话或上传的论文。'); throw e; } },
};
const newId = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };

// ---- papers: bundled ones (papers/index.json) + ones you upload (kept in this browser) ----
let bundled = null;
async function listPapers() {
  if (!bundled) bundled = await fetch('papers/index.json').then(r => r.json()).catch(() => []);
  const mine = Object.keys(LS.get('xlab.papers', {}));
  return [...new Set([...bundled, ...mine])].map(name => ({ name }));
}
async function paperText(name) {
  if (!name) return '';
  const mine = LS.get('xlab.papers', {});
  if (mine[name]) return mine[name];
  const r = await fetch('papers/' + encodeURIComponent(name));
  return r.ok ? r.text() : '';
}
async function pdfToText(file) {
  const pdfjs = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  let out = '';
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    let line = '';
    out += `\n===== PAGE ${i} =====\n`;
    for (const it of tc.items) { line += it.str; if (it.hasEOL) { out += line + '\n'; line = ''; } }
    out += line + '\n';
  }
  return out;
}
async function addPaper(file) {
  const text = /\.pdf$/i.test(file.name) ? await pdfToText(file) : await file.text();
  if (text.trim().length < 200) throw new Error('这个文件读不出文字（可能是扫描版 PDF）。');
  const name = file.name.replace(/\.(pdf|txt)$/i, '').replace(/[^\w.\- ]+/g, '_').slice(0, 100) + '.txt';
  const mine = LS.get('xlab.papers', {}); mine[name] = text; LS.set('xlab.papers', mine);
  return { name };
}

// ---- chats ----
const loadChat = id => LS.get('xlab.c.' + id);
const saveChat = c => { c.updated = new Date().toISOString(); LS.set('xlab.c.' + c.id, c); };

// ---- the /api router chat.js calls ----
async function api(url, opts = {}) {
  const seg = url.split('/'), M = opts.method || 'GET', b = opts.body || {};
  if (seg[0] === 'config') { const k = localStorage.getItem('xlab.key') || ''; return { hasKey: !!k, keyHint: k ? '…' + k.slice(-4) : '' }; }
  if (seg[0] === 'key') { if (!b.key || b.key.trim().length < 10) throw new Error('这看起来不像 API key。'); localStorage.setItem('xlab.key', b.key.trim()); return { ok: true }; }
  if (seg[0] === 'models') { const d = await fetch(OR + '/models').then(r => r.json()); return (d.data || []).map(m => ({ id: m.id, name: m.name })); }
  if (seg[0] === 'papers') return listPapers();
  if (seg[0] === 'chats') {
    if (!seg[1] && M === 'POST') { const c = { id: newId(), created: new Date().toISOString(), paper: b.paper || '', messages: [] }; while (loadChat(c.id)) c.id += 'b'; saveChat(c); return c; }
    const c = loadChat(seg[1]); if (!c) throw new Error('No such chat');
    if (!seg[2]) return c;
    if (seg[2] === 'paper') { c.paper = b.paper || ''; saveChat(c); return c; }
  }
  throw new Error('Unknown ' + url);
}

// ---- send one message, streaming from OpenRouter ----
async function sendLocal(chatId, model, text, signal, onDelta) {
  const key = localStorage.getItem('xlab.key');
  if (!key) throw new Error('还没有 OpenRouter API key。');
  const c = loadChat(chatId);
  const pt = await paperText(c.paper);
  c.messages.push({ role: 'user', content: text, at: new Date().toISOString() });
  saveChat(c);
  let full = '', usage = null, gotModel = null, provider = null, finish = null;
  const t0 = Date.now();
  try {
    const r = await fetch(OR + '/chat/completions', {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'Extraction Lab' },
      body: JSON.stringify({ model, messages: chatMessages(c, pt, model), stream: true, usage: { include: true } }),
    });
    if (!r.ok) { const t = await r.text(); let m = t; try { m = JSON.parse(t).error?.message || t; } catch {} throw new Error(`OpenRouter ${r.status}: ${String(m).slice(0, 400)}`); }
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await rd.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim(); if (data === '[DONE]') continue;
        let j; try { j = JSON.parse(data); } catch { continue; }
        if (j.error) throw new Error(j.error.message || 'OpenRouter error');
        const d = j.choices?.[0]?.delta?.content;
        if (d) { full += d; onDelta(d); }
        if (j.choices?.[0]?.finish_reason) finish = j.choices[0].finish_reason;
        if (j.usage) usage = j.usage; if (j.model) gotModel = j.model; if (j.provider) provider = j.provider;
      }
    }
    const msg = { role: 'assistant', content: full, model: gotModel || model, provider, usage, ms: Date.now() - t0, at: new Date().toISOString() };
    if (finish === 'length') msg.warning = '回答太长被截断了。';
    const fig = figureFrom(full, pt); if (fig) msg.figure = fig;
    c.messages.push(msg); saveChat(c);
  } catch (e) {
    const msg = { role: 'assistant', content: full, error: signal.aborted ? '已停止' : e.message, model, at: new Date().toISOString() };
    if (full) { const fig = figureFrom(full, pt); if (fig) msg.figure = fig; }
    c.messages.push(msg); saveChat(c);
  }
}
