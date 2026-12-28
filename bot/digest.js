'use strict';
// Weekly beta digest: every issue becomes a row in data/feedback.csv; data/summary.json holds the totals;
// a "Beta digest" issue sums up the last 7 days. Run by .github/workflows/digest.yml.
const fs = require('fs');
const path = require('path');
const L = require('./lib');

const COLS = ['number', 'created', 'type', 'state', 'role', 'area', 'device', 'sport', 'ease', 'useful', 'keep_using', 'features_used', 'labels', 'title'];

function typeOf(labels) { return labels.includes('bug') ? 'bug' : labels.includes('feedback') ? 'feedback' : labels.includes('question') ? 'question' : 'other'; }
function num(s) { const m = String(s || '').match(/^\d/); return m ? +m[0] : ''; }
function checked(s) { return String(s || '').split('\n').filter((l) => /^- \[x\]/i.test(l.trim())).map((l) => l.replace(/^- \[x\]\s*/i, '').trim()); }

function rowOf(issue) {
  const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
  const f = L.parseForm(issue.body);
  return {
    number: issue.number, created: String(issue.created_at || '').slice(0, 10), type: typeOf(labels), state: issue.state,
    role: f['I use SafeTrain as'] || '', area: f['Where in the app'] || '', device: f['Device'] || '', sport: f['Sport (optional)'] || '',
    ease: num(f['How easy is logging a workout?']), useful: num(f['How useful is SafeTrain for your training?']), keep_using: f['Would you keep using it after the beta?'] || '',
    features_used: checked(f['Features you used']).join('; '), labels: labels.filter((l) => l !== 'bot').join('; '), title: issue.title || '',
    _text: [f['What should change first?'], f['What happened'], f['Your question'], f['What works best?']].filter(Boolean).join(' | ').slice(0, 400)
  };
}
function csvCell(v) { const s = String(v === undefined || v === null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function toCSV(rows) { return COLS.join(',') + '\n' + rows.map((r) => COLS.map((c) => csvCell(r[c])).join(',')).join('\n') + '\n'; }

function summarize(rows) {
  const by = (k) => rows.reduce((a, r) => { if (r[k]) a[r[k]] = (a[r[k]] || 0) + 1; return a; }, {});
  const fb = rows.filter((r) => r.type === 'feedback');
  const avg = (k) => { const v = fb.map((r) => r[k]).filter((x) => x !== ''); return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length * 10) / 10 : null; };
  const feats = {}; fb.forEach((r) => r.features_used.split('; ').filter(Boolean).forEach((x) => { feats[x] = (feats[x] || 0) + 1; }));
  return {
    total: rows.length, open: rows.filter((r) => r.state === 'open').length, byType: by('type'), byRole: by('role'), byArea: by('area'), byDevice: by('device'),
    feedback: { responses: fb.length, ease: avg('ease'), useful: avg('useful'), keepUsing: by.call(null, 'keep_using'), features: feats },
    needsHuman: rows.filter((r) => r.state === 'open' && r.labels.includes('needs-human')).map((r) => r.number)
  };
}
function fmtCounts(o) { const k = Object.keys(o || {}).sort((a, b) => o[b] - o[a]); return k.length ? k.map((x) => x + ' ' + o[x]).join(', ') : 'none'; }

async function main() {
  const repo = process.env.GITHUB_REPOSITORY, today = new Date().toISOString().slice(0, 10), weekAgo = new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  let all = [];
  for (let page = 1; page < 20; page++) { const b = await L.gh('GET', '/repos/' + repo + '/issues?state=all&per_page=100&page=' + page); const only = b.filter((i) => !i.pull_request); all = all.concat(only); if (b.length < 100) break; }
  const rows = all.filter((i) => (i.labels || []).some((l) => (l.name || l) === 'bot')).map(rowOf).sort((a, b) => a.number - b.number);
  const sum = summarize(rows), recent = rows.filter((r) => r.created >= weekAgo);
  fs.mkdirSync(path.join(__dirname, '..', 'data'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'feedback.csv'), toCSV(rows));
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'summary.json'), JSON.stringify(Object.assign({ updated: today }, sum), null, 2) + '\n');

  let themes = '';
  if (recent.length) {
    try {
      const txt = recent.map((r) => '#' + r.number + ' [' + r.type + (r.area ? ', ' + r.area : '') + '] ' + r.title + ': ' + r._text).join('\n').slice(0, 6000);
      themes = await L.callModel([{ role: 'system', content: 'Summarize beta feedback for the developer of SafeTrain, a training app. Plain bullets, at most 6, most important first, each naming the issue numbers it comes from. Only what the items say. No intro.' }, { role: 'user', content: txt }], { maxTokens: 500 });
    } catch (e) { themes = '_The free AI summary was not available this week (' + (e.code || 'error') + ')._'; }
  }
  const f = sum.feedback;
  const body = [
    '**Last 7 days:** ' + recent.length + ' new (' + fmtCounts(recent.reduce((a, r) => { a[r.type] = (a[r.type] || 0) + 1; return a; }, {})) + ').',
    '**All time:** ' + sum.total + ' issues, ' + sum.open + ' open. By type: ' + fmtCounts(sum.byType) + '.',
    sum.needsHuman.length ? '**Waiting on you:** ' + sum.needsHuman.map((n) => '#' + n).join(', ') + '.' : '**Waiting on you:** nothing.',
    '',
    '**Feedback** (' + f.responses + ' responses): ease of logging ' + (f.ease === null ? 'n/a' : f.ease + '/5') + ', usefulness ' + (f.useful === null ? 'n/a' : f.useful + '/5') + '. Would keep using: ' + fmtCounts(f.keepUsing) + '.',
    'Most used: ' + fmtCounts(f.features) + '.',
    'Problems by area: ' + fmtCounts(rows.filter((r) => r.type === 'bug').reduce((a, r) => { if (r.area) a[r.area] = (a[r.area] || 0) + 1; return a; }, {})) + '. Devices: ' + fmtCounts(sum.byDevice) + '. Roles: ' + fmtCounts(sum.byRole) + '.',
    '',
    themes ? '**Themes this week**\n\n' + themes : '',
    '',
    '<sub>Full data: data/feedback.csv and data/summary.json in this repository.</sub>'
  ].join('\n');
  if (process.env.DRY) { console.log(body); return; }
  await L.gh('POST', '/repos/' + repo + '/issues', { title: 'Beta digest: week of ' + weekAgo, body, labels: ['digest'] });
}

module.exports = { rowOf, toCSV, summarize };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
