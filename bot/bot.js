'use strict';
// Replies to new issues and to the author's follow-up comments in safetrain-beta.
const fs = require('fs');
const L = require('./lib');

const AREA_LABELS = { 'Signing in or access': 'area:access', Home: 'area:home', 'Workout logging': 'area:workout', 'Plans and goals': 'area:plans', Tests: 'area:tests', 'Muscle or recovery map': 'area:map', 'Something hurts': 'area:complaints', Messages: 'area:messages', 'Friends or leaderboards': 'area:social', 'Team tools (coach or athletic trainer)': 'area:staff', Settings: 'area:settings', Other: 'area:other' };
const ROLE_LABELS = { 'Athlete on a team': 'role:athlete', 'Solo lifter': 'role:solo', Coach: 'role:coach', 'Athletic trainer': 'role:at', Other: 'role:other' };
const ALLOWED_LABELS = new Set(['question', 'bug', 'feedback', 'training', 'how-to', 'needs-human', 'privacy-check', 'solved', 'feature-request', 'needs-faculty-review'].concat(Object.values(AREA_LABELS), Object.values(ROLE_LABELS)));

const SYSTEM = [
  'You are the SafeTrain beta helper on a public GitHub page. SafeTrain is a training and injury-prevention app for athletes, coaches, athletic trainers and solo lifters, in closed beta inside Claude.',
  'Answer ONLY from the KNOWLEDGE sections given. If they do not cover it, say you will pass it to Noah (the developer) and set needs_human true. Never invent features, settings or menu names.',
  'Style: plain, friendly, short (under 150 words). Use the app\'s own names for things. No basic explanations. Bullets only for steps.',
  'Training questions: give the general guidance and name the source from KNOWLEDGE. Do not give personal programs, and never diagnose. For pain or injury, point them to their athletic trainer and Something hurts in the app in one sentence; for an emergency, emergency services.',
  'Bugs: suggest the fixes from KNOWLEDGE that match, then ask whether that fixed it. Set needs_human true unless a listed fix clearly explains it.',
  'Feedback: thank them in one sentence, reflect the main point in a few words, and ask one short follow-up question only if their top change is unclear.',
  'Return JSON only: {"reply": string (markdown), "labels": string[] (from: how-to, training, feature-request, needs-human, solved, needs-faculty-review), "needs_human": boolean}. Use needs-faculty-review when you answered a training question.'
].join('\n');

/* Free answer with no AI: the best-matching sections of the knowledge base. */
function kbReply(query, K, kind) {
  const q = new Set(L.words(query));
  const scored = K.map((sec) => { let sc = 0; for (const w of L.words(sec.title)) if (q.has(w)) sc += 2; for (const w of new Set(L.words(sec.text))) if (q.has(w)) sc += 1; return { sec, sc }; }).filter((x) => x.sc >= 3).sort((a, b) => b.sc - a.sc);
  const trim = (t) => { const w = t.split(/\s+/); return w.length > 140 ? w.slice(0, 140).join(' ') + ' …' : t; };
  if (kind === 'feedback') return { reply: 'Thanks for the feedback! Noah reads every one of these, and it goes into the weekly beta summary.', labels: [], needs_human: false };
  const top = scored.slice(0, 2);
  if (!top.length) return { reply: "Thanks! I couldn't find this in SafeTrain's guide, so I've passed it to Noah.", labels: [], needs_human: true };
  const intro = kind === 'bug' ? "Sorry about that. These fixes from SafeTrain's guide might help:" : "Here's what SafeTrain's guide says:";
  const body = top.map((x) => '**' + x.sec.title + '**\n\n' + trim(x.sec.text)).join('\n\n');
  const ask = kind === 'bug' ? "\n\nDid that fix it? If not, reply here and Noah will take a look." : "\n\nDid that answer it? If not, reply here with more detail.";
  const labels = [kind === 'bug' ? 'needs-human' : 'how-to'];
  if (top.some((x) => x.sec.file === 'training.md')) labels.push('training', 'needs-faculty-review');
  return { reply: intro + '\n\n' + body + ask, labels, needs_human: kind === 'bug' };
}

function issueText(issue) { return (issue.title || '') + '\n\n' + (issue.body || ''); }

async function run(event, ctx) {
  const repo = ctx.repo; // "owner/name"
  const issue = event.issue;
  if (!issue || issue.pull_request) return { skipped: 'not an issue' };
  const labelsNow = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));
  if (!labelsNow.includes('bot')) return { skipped: 'no bot label' };
  if (labelsNow.includes('human-handling')) return { skipped: 'human is handling' };

  let thread = [];
  if (event.comment) {
    const c = event.comment;
    if (c.user && (c.user.type === 'Bot' || c.user.login === L.BOT_LOGIN)) return { skipped: 'bot comment' };
    if (!issue.user || c.user.login !== issue.user.login) return { skipped: 'not the author' };
    const comments = await L.gh('GET', '/repos/' + repo + '/issues/' + issue.number + '/comments?per_page=50');
    const mine = comments.filter((x) => x.user && x.user.login === L.BOT_LOGIN).length;
    if (mine >= L.MAX_BOT_REPLIES) return { skipped: 'reply limit' };
    thread = comments.slice(-6).map((x) => ({ role: x.user && x.user.login === L.BOT_LOGIN ? 'assistant' : 'user', content: String(x.body || '').slice(0, 1500) }));
  }

  const form = L.parseForm(issue.body);
  const kind = labelsNow.includes('bug') ? 'bug' : labelsNow.includes('feedback') ? 'feedback' : 'question';
  const add = new Set();
  if (form['Where in the app'] && AREA_LABELS[form['Where in the app']]) add.add(AREA_LABELS[form['Where in the app']]);
  if (form['I use SafeTrain as'] && ROLE_LABELS[form['I use SafeTrain as']]) add.add(ROLE_LABELS[form['I use SafeTrain as']]);

  const priv = L.privacyCheck(event.comment ? event.comment.body : issueText(issue));
  let privNote = '';
  if (priv.length) { add.add('privacy-check'); privNote = '\n\n> This page is public. Your post looks like it includes ' + priv.join(' and ') + '. Please edit it out (the ··· menu on your post, then Edit).'; }

  const query = (event.comment ? event.comment.body + '\n' : '') + issueText(issue);
  const secs = L.retrieve(query, ctx.knowledge || L.loadKnowledge(), 5, 1400);
  const kn = secs.map((s) => '## ' + s.title + '\n' + s.text).join('\n\n') || '(no matching sections)';
  const messages = [{ role: 'system', content: SYSTEM }, { role: 'user', content: 'KNOWLEDGE:\n' + kn + '\n\nTYPE: ' + kind + '\n\nISSUE:\n' + issueText(issue).slice(0, 3000) }].concat(thread);

  let out = null;
  const useModel = ctx.useModel || process.env.BOT_USE_MODEL === '1';
  if (useModel) {
    try { out = L.parseJSON(await L.callModel(messages, { json: true })); }
    catch (e) { console.error('model call failed:', e && e.message); out = null; }
  }
  if (!out) out = kbReply(query, ctx.knowledge || L.loadKnowledge(), kind);
  if (!out || typeof out.reply !== 'string' || !out.reply.trim()) { add.add('needs-human'); out = { reply: "Thanks! I've passed this to Noah.", labels: [] }; }
  for (const l of out.labels || []) if (ALLOWED_LABELS.has(l)) add.add(l);
  if (out.needs_human) add.add('needs-human');
  const footer = '\n\n<sub>Automatic reply from the SafeTrain beta bot, from SafeTrain\'s guide. Reply here to continue, or wait for Noah.</sub>';
  await post(repo, issue.number, out.reply.trim().slice(0, 3500) + privNote + footer, add, ctx);
  return { posted: true, labels: Array.from(add) };
}

async function post(repo, n, body, labels, ctx) {
  if (ctx.dry) { ctx.out = { body, labels: Array.from(labels) }; return; }
  await L.gh('POST', '/repos/' + repo + '/issues/' + n + '/comments', { body });
  if (labels.size) await L.gh('POST', '/repos/' + repo + '/issues/' + n + '/labels', { labels: Array.from(labels) });
}

module.exports = { run, SYSTEM, kbReply };

if (require.main === module) {
  const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  run(event, { repo: process.env.GITHUB_REPOSITORY }).then((r) => console.log(JSON.stringify(r))).catch((e) => { console.error(e); process.exit(1); });
}
