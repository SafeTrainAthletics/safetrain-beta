'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../bot/lib');
const bot = require('../bot/bot');
const dg = require('../bot/digest');

const K = L.loadKnowledge();
const formBody = (o) => Object.keys(o).map((k) => '### ' + k + '\n\n' + o[k]).join('\n\n');

function mockFetch(handler) {
  const calls = [];
  global.fetch = async (url, init) => { calls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : null }); return handler(url, init, calls); };
  return calls;
}
const ok = (j, status) => ({ ok: (status || 200) < 400, status: status || 200, json: async () => j, text: async () => JSON.stringify(j) });

test('parses issue forms, blanks _No response_', () => {
  const f = L.parseForm(formBody({ 'Your question': 'How do I log a drop set?', 'I use SafeTrain as': 'Coach', 'Sport (optional)': '_No response_' }));
  assert.equal(f['Your question'], 'How do I log a drop set?'); assert.equal(f['I use SafeTrain as'], 'Coach'); assert.equal(f['Sport (optional)'], '');
});

test('retrieval finds the right sections', () => {
  const titles = (q) => L.retrieve(q, K, 3).map((s) => s.title);
  assert.ok(titles('How do I log a drop set?').includes('Adding exercises and sets'));
  assert.ok(titles('rest timer stopped when my phone locked').some((t) => /rest timer/i.test(t)));
  assert.ok(titles('should I go to failure on squats').some((t) => /failure/i.test(t)));
  assert.ok(titles('invite my team as a coach').some((t) => /join|team/i.test(t)));
});

test('privacy check flags emails, phones, minor ages and injuries but not weights', () => {
  assert.deepEqual(L.privacyCheck('I benched 225 for 5 reps'), []);
  assert.ok(L.privacyCheck('email me at kid@school.org').includes('an email address'));
  assert.ok(L.privacyCheck("I'm 15 and play soccer").includes('an age'));
  assert.ok(L.privacyCheck('I tore my ACL last year').includes('injury or health details'));
  assert.deepEqual(L.privacyCheck('my squat is 15 reps at 135'), []);
});

test('answers a new question, adds role label and footer', async () => {
  const calls = mockFetch((url) => url.includes('models.github.ai') ? ok({ choices: [{ message: { content: JSON.stringify({ reply: 'On the exercise card, tap Drop set.', labels: ['how-to', 'not-a-label'], needs_human: false }) } }] }) : ok({}));
  process.env.GITHUB_TOKEN = 't';
  const ev = { issue: { number: 7, title: 'Question: drop sets', body: formBody({ 'Your question': 'How do I log a drop set?', 'I use SafeTrain as': 'Coach' }), labels: [{ name: 'question' }, { name: 'bot' }], user: { login: 'amy' } } };
  const r = await bot.run(ev, { repo: 'noahkopp/safetrain-beta', knowledge: K, useModel: true });
  assert.ok(r.posted);
  const post = calls.find((c) => c.url.endsWith('/issues/7/comments')); assert.match(post.body.body, /Drop set/); assert.match(post.body.body, /Automatic reply/);
  const lab = calls.find((c) => c.url.endsWith('/issues/7/labels')); assert.deepEqual(lab.body.labels.sort(), ['how-to', 'role:coach']);
  const sys = calls.find((c) => c.url.includes('models')).body.messages[1].content; assert.match(sys, /Adding exercises and sets/);
});

test('flags personal details and still answers', async () => {
  const calls = mockFetch((url) => url.includes('models') ? ok({ choices: [{ message: { content: '{"reply":"Here is how.","labels":[],"needs_human":false}' } }] }) : ok({}));
  const ev = { issue: { number: 8, title: 'Question', body: formBody({ 'Your question': "I'm 15, can I go to failure?", 'I use SafeTrain as': 'Athlete on a team' }), labels: [{ name: 'bot' }, { name: 'question' }], user: { login: 'kid' } } };
  await bot.run(ev, { repo: 'r/r', knowledge: K, useModel: true });
  const post = calls.find((c) => c.url.endsWith('/comments')); assert.match(post.body.body, /This page is public/);
  assert.ok(calls.find((c) => c.url.endsWith('/labels')).body.labels.includes('privacy-check'));
});

test('falls back to the guide when the model fails', async () => {
  const calls = mockFetch((url) => url.includes('models') ? ok({ error: 'limit' }, 429) : ok({}));
  const real = global.setTimeout; global.setTimeout = (fn) => real(fn, 0);
  const ev = { issue: { number: 9, title: 'Problem: x', body: formBody({ 'Where in the app': 'Workout logging', 'What happened': 'nothing saved', 'Device': 'iPhone', 'I use SafeTrain as': 'Solo lifter' }), labels: [{ name: 'bot' }, { name: 'bug' }], user: { login: 'b' } } };
  const r = await bot.run(ev, { repo: 'r/r', knowledge: K, useModel: true }); global.setTimeout = real;
  assert.ok(r.posted);
  assert.match(calls.find((c) => c.url.endsWith('/comments')).body.body, /Automatic reply/);
  assert.ok(calls.find((c) => c.url.endsWith('/labels')).body.labels.includes('needs-human'));
});

test('ignores its own comments, other people and human-handled issues', async () => {
  mockFetch(() => ok([]));
  const issue = { number: 3, title: 't', body: '', labels: [{ name: 'bot' }], user: { login: 'amy' } };
  assert.equal((await bot.run({ issue, comment: { body: 'x', user: { login: 'github-actions[bot]', type: 'Bot' } } }, { repo: 'r/r', knowledge: K, useModel: true })).skipped, 'bot comment');
  assert.equal((await bot.run({ issue, comment: { body: 'x', user: { login: 'zed', type: 'User' } } }, { repo: 'r/r', knowledge: K, useModel: true })).skipped, 'not the author');
  assert.equal((await bot.run({ issue: Object.assign({}, issue, { labels: [{ name: 'bot' }, { name: 'human-handling' }] }) }, { repo: 'r/r', knowledge: K, useModel: true })).skipped, 'human is handling');
  assert.equal((await bot.run({ issue: Object.assign({}, issue, { labels: [] }) }, { repo: 'r/r', knowledge: K, useModel: true })).skipped, 'no bot label');
});

test('stops after 5 bot replies on one issue', async () => {
  mockFetch((url) => ok(Array.from({ length: 5 }, () => ({ user: { login: 'github-actions[bot]' }, body: 'hi' }))));
  const issue = { number: 4, title: 't', body: '', labels: [{ name: 'bot' }], user: { login: 'amy' } };
  assert.equal((await bot.run({ issue, comment: { body: 'more?', user: { login: 'amy', type: 'User' } } }, { repo: 'r/r', knowledge: K, useModel: true })).skipped, 'reply limit');
});

test('digest turns feedback forms into data', () => {
  const i = { number: 12, created_at: '2026-12-29T10:00:00Z', state: 'open', title: 'Feedback: good', labels: [{ name: 'feedback' }, { name: 'bot' }],
    body: formBody({ 'I use SafeTrain as': 'Coach', 'How easy is logging a workout?': '4', 'How useful is SafeTrain for your training?': '5 - Very useful', 'Would you keep using it after the beta?': 'Yes', 'Features you used': '- [x] Workout logging\n- [ ] Tests\n- [X] Warm-ups', 'What should change first?': 'Faster search, "smart" defaults' }) };
  const r = dg.rowOf(i); assert.equal(r.ease, 4); assert.equal(r.useful, 5); assert.equal(r.features_used, 'Workout logging; Warm-ups'); assert.equal(r.labels, 'feedback');
  const csv = dg.toCSV([r]); assert.match(csv.split('\n')[0], /^number,created,type/); assert.match(csv, /"Feedback: good"|Feedback: good/);
  const s = dg.summarize([r]); assert.equal(s.feedback.ease, 4); assert.equal(s.feedback.features['Warm-ups'], 1); assert.equal(s.byRole.Coach, 1);
});

test('answers from the guide with no AI', async () => {
  const calls = mockFetch(() => ok({}));
  const ev = { issue: { number: 9, title: 'Question: custom session type', body: formBody({ 'Your question': 'How do I make my own session type like Push + biceps?', 'I use SafeTrain as': 'Solo lifter' }), labels: [{ name: 'bot' }, { name: 'question' }], user: { login: 'sam' } } };
  const r = await bot.run(ev, { repo: 'r/r', knowledge: K });
  assert.ok(r.posted);
  const post = calls.find((c) => c.url.endsWith('/comments')); assert.match(post.body.body, /Custom session types/);
  assert.ok(!calls.some((c) => c.url.includes('models')));
});
