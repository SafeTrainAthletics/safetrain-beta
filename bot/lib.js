'use strict';
// Shared helpers for the SafeTrain beta bot. No dependencies: Node 20+ (global fetch).
const fs = require('fs');
const path = require('path');

const MODEL = process.env.BOT_MODEL || 'openai/gpt-4.1-mini';
const MODELS_URL = 'https://models.github.ai/inference/chat/completions';
const API = process.env.GITHUB_API_URL || 'https://api.github.com';
const BOT_LOGIN = 'github-actions[bot]';
const MAX_BOT_REPLIES = 5;

/* Issue forms render as "### Label\n\nvalue". Returns { label: value }. "_No response_" becomes "". */
function parseForm(body) {
  const out = {};
  const parts = String(body || '').split(/^### /m).slice(1);
  for (const p of parts) {
    const nl = p.indexOf('\n');
    const label = (nl < 0 ? p : p.slice(0, nl)).trim();
    let val = nl < 0 ? '' : p.slice(nl + 1).trim();
    if (val === '_No response_') val = '';
    out[label] = val;
  }
  return out;
}

/* Knowledge: every "## " section of every knowledge/*.md file. */
function loadKnowledge(dir) {
  dir = dir || path.join(__dirname, '..', 'knowledge');
  const secs = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
    const txt = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const chunk of txt.split(/^## /m).slice(1)) {
      const nl = chunk.indexOf('\n');
      secs.push({ file: f, title: chunk.slice(0, nl).trim(), text: chunk.slice(nl + 1).trim() });
    }
  }
  return secs;
}

const STOP = new Set('a an and are as at be but by can do does for from how i if in is it its me my of on or so that the this to was what when where which who why will with you your'.split(' '));
function words(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9+ ]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/(ing|es|s)$/, '')); }

/* Simple keyword retrieval: scores each section by shared words (title words count double). */
function retrieve(query, secs, k, budgetWords) {
  const q = new Set(words(query));
  const scored = secs.map((s) => {
    const tw = words(s.title), bw = words(s.text);
    let sc = 0; for (const w of tw) if (q.has(w)) sc += 2; for (const w of new Set(bw)) if (q.has(w)) sc += 1;
    return { s, sc };
  }).filter((x) => x.sc > 0).sort((a, b) => b.sc - a.sc);
  const out = []; let used = 0; const budget = budgetWords || 1400;
  for (const x of scored.slice(0, k || 5)) { const n = x.s.text.split(/\s+/).length; if (used + n > budget && out.length) break; out.push(x.s); used += n; }
  return out;
}

/* Personal details that should not sit on a public page. */
function privacyCheck(text) {
  const t = String(text || ''), hits = [];
  if (/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(t)) hits.push('an email address');
  if (/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/.test(t)) hits.push('a phone number');
  if (/\b(i'?m|i am|she'?s|he'?s|they'?re|is)\s+(1[0-7]|[5-9])\b(?!\s*(lb|lbs|kg|reps|sets|min|%))/i.test(t) || /\b(1[0-7]|[5-9])[\s-]?(years?|yrs?)[\s-]?old\b/i.test(t)) hits.push('an age');
  if (/\b(tore|torn|sprain(ed)?|strain(ed)?|fractur(e|ed)|broke|concussion|surgery|diagnos(ed|is)|tendinitis|tendonitis)\b/i.test(t)) hits.push('injury or health details');
  return hits;
}

async function callModel(messages, opts) {
  opts = opts || {};
  const token = process.env.GITHUB_TOKEN;
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(MODELS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ model: MODEL, messages, temperature: 0.2, max_tokens: opts.maxTokens || 700, response_format: opts.json ? { type: 'json_object' } : undefined })
    });
    if (res.status === 429) { const e = new Error('rate_limited'); e.code = 'rate_limited'; if (attempt === 2) throw e; await new Promise((r) => setTimeout(r, 4000 * (attempt + 1))); continue; }
    if (!res.ok) { const e = new Error('model_error ' + res.status + ' ' + (await res.text()).slice(0, 200)); e.code = 'model_error'; throw e; }
    const raw = await res.text();
    let j; try { j = JSON.parse(raw); } catch (_) { const e = new Error('model_bad_reply ' + res.status + ' ' + raw.slice(0, 120)); e.code = 'model_error'; throw e; }
    return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
  }
}

function parseJSON(s) {
  try { return JSON.parse(s); } catch (e) {}
  const m = String(s || '').match(/\{[\s\S]*\}/); if (m) { try { return JSON.parse(m[0]); } catch (e) {} }
  return null;
}

async function gh(method, url, body) {
  const res = await fetch(url.startsWith('http') ? url : API + url, {
    method,
    headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + process.env.GITHUB_TOKEN, 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) throw new Error('github ' + method + ' ' + url + ' ' + res.status + ' ' + (await res.text()).slice(0, 200));
  return res.status === 204 ? null : res.json();
}

module.exports = { MODEL, BOT_LOGIN, MAX_BOT_REPLIES, parseForm, loadKnowledge, retrieve, privacyCheck, callModel, parseJSON, gh, words };
