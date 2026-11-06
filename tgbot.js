// Telegram CONTROL for the same bot that already sends the notifications.
// Env: TELEGRAM_BOT_TOKEN   (same bot as the alerts)
//      TELEGRAM_ADMIN_IDS   "111111111,222222222"  -> the 2 Telegram user IDs allowed to control (send /id to the bot to see yours)
//      TELEGRAM_WEBHOOK_SECRET  random string (A-Z a-z 0-9 _ -)  -> Telegram sends it back in a header, so nobody else can call this URL
//      TELEGRAM_CHAT_ID     (already set) -> destructive actions are also reported here
// Webhook: https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<ADMIN-DOMAIN>/api/tgbot&secret_token=<SECRET>&allowed_updates=["message","callback_query"]
import { dbGet, dbSet, dbPatch, dbPush, dbDel, safeEq, send, readJson } from './_lib/core.js';
import Quiz from './_lib/quiz.cjs';

const TOKEN = () => String(process.env.TELEGRAM_BOT_TOKEN || '');
const admins = () => String(process.env.TELEGRAM_ADMIN_IDS || '').split(',').map((s) => s.trim()).filter((s) => /^\d{3,20}$/.test(s));
const IST = () => new Date(Date.now() + 5.5 * 3600e3).toISOString();
const istDay = (iso) => (iso ? new Date(Date.parse(iso) + 5.5 * 3600e3).toISOString().slice(0, 10) : '');
const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const ID_RE = /^[-\w]{1,80}$/;
const TEST_SERIES_URL = () => String(process.env.TEST_SERIES_URL || process.env.WEBSITE_URL || process.env.APP_URL || '').trim();
const DEFAULTS = {
  '10': { label: 'Class 10th', subjects: { science: 'Science', sst: 'Social Science', hindi: 'Hindi', sanskrit: 'Sanskrit', math: 'Math' } },
  '12': { label: 'Class 12th', subjects: { hindi: 'Hindi', english: 'English', math: 'Math', physics: 'Physics', chemistry: 'Chemistry', biology: 'Biology' } }
};

/* ---------------- Telegram API ---------------- */
async function api(method, body) {
  try {
    const r = await fetch('https://api.telegram.org/bot' + TOKEN() + '/' + method, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return await r.json();
  } catch (e) { return { ok: false }; }
}
async function say(chat, text, kb) {
  let t = String(text || '…'); const parts = [];
  while (t.length > 3800) { let i = t.lastIndexOf('\n', 3800); if (i < 500) i = 3800; parts.push(t.slice(0, i)); t = t.slice(i); }
  parts.push(t);
  for (let i = 0; i < parts.length; i++) {
    const b = { chat_id: chat, text: parts[i], disable_web_page_preview: true };
    if (kb && i === parts.length - 1) b.reply_markup = { inline_keyboard: kb };
    await api('sendMessage', b);
  }
}
async function sendJsonDocument(chat, filename, data, caption) {
  const token = TOKEN();
  if (!token) throw new Error('bot token missing');
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const form = new FormData();
  form.append('chat_id', String(chat));
  form.append('document', blob, filename);
  if (caption) form.append('caption', clip(caption, 900));
  const r = await fetch('https://api.telegram.org/bot' + token + '/sendDocument', { method: 'POST', body: form });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.description || 'Telegram document upload failed');
  return j;
}
const testOpenUrl = (id) => {
  const base = TEST_SERIES_URL();
  if (!/^https:\/\//i.test(base)) return '';
  try { const u = new URL(base); u.searchParams.set('test', id); return u.toString(); }
  catch (e) { return ''; }
};
const btn = (text, data) => ({ text, callback_data: String(data).slice(0, 64) });

/* ---------------- audit: both admins see what the other one did ---------------- */
async function audit(from, chat, text) {
  const who = clip(((from.first_name || '') + ' ' + (from.last_name || '')).trim() || from.username || from.id, 40);
  try { await dbPush('tgbot_log', { by: String(from.id), name: who, text: clip(text, 300), at: new Date().toISOString() }); } catch (e) {}
  const to = new Set(admins().concat(String(process.env.TELEGRAM_CHAT_ID || '').trim() ? [String(process.env.TELEGRAM_CHAT_ID).trim()] : []));
  to.delete(String(chat));
  for (const c of to) await api('sendMessage', { chat_id: c, text: '🔔 ' + who + ' (Telegram control)\n' + clip(text, 400) });
}

/* ---------------- series / subjects (built-in 10 & 12 + admin created) ---------------- */
async function seriesMap() {
  const m = {};
  Object.keys(DEFAULTS).forEach((k) => { m[k] = { label: DEFAULTS[k].label, subjects: Object.assign({}, DEFAULTS[k].subjects), subs: {} }; });
  const raw = (await dbGet('testSeries')) || {};
  Object.keys(raw).forEach((k) => {
    const s = raw[k]; if (!s || typeof s !== 'object') return;
    if (s.deleted) { delete m[k]; return; }
    const base = m[k] || { label: k, subjects: {}, subs: {} };
    let list = s.subjects; if (list && !Array.isArray(list)) list = Object.values(list);
    const out = { label: s.label || base.label, subjects: base.subjects, subs: base.subs };
    if (Array.isArray(list)) {
      out.subjects = {}; out.subs = {};
      list.forEach((x) => {
        if (!x || !x.key || !x.name) return;
        out.subjects[String(x.key)] = String(x.name);
        let sb = x.subs; if (sb && !Array.isArray(sb)) sb = Object.values(sb);
        out.subs[String(x.key)] = Array.isArray(sb) ? sb.filter((y) => y && y.key).map((y) => String(y.key)) : [];
      });
    }
    m[k] = out;
  });
  return m;
}
const fixSubject = (cls, sub) => (String(cls) === '10' && /^(physics|chemistry|biology)$/.test(sub) ? 'science' : sub);

/* ---------------- user helpers ---------------- */
async function usersRecent(n) {
  try { const r = await dbGet('users', 'orderBy=%22lastSeen%22&limitToLast=' + n); return Object.entries(r || {}).sort((a, b) => String(b[1].lastSeen || '').localeCompare(String(a[1].lastSeen || ''))); }
  catch (e) { const r = (await dbGet('users')) || {}; return Object.entries(r).sort((a, b) => String(b[1].lastSeen || '').localeCompare(String(a[1].lastSeen || ''))).slice(0, n); }
}
const uLine = (uid, u) => '• ' + clip(u.name || u.loginId || 'User', 30) + (u.loginId ? ' — ' + clip(u.loginId, 40) : '') + (u.blocked ? ' — 🚫 BLOCKED' : '') + '\n  🆔 ' + uid + ' · ' + (u.lastSeen ? istDay(u.lastSeen) : '-');
const uKb = (uid, u) => [btn(u.blocked ? '✅ Unblock ' + clip(u.name || 'user', 14) : '🚫 Block ' + clip(u.name || 'user', 14), 'ub:' + (u.blocked ? 'u' : 'b') + ':' + uid)];

async function chatSay(uid, text) {
  const ts = new Date().toISOString();
  await dbPush('chats/' + uid + '/messages', { sender: 'admin', text: String(text).slice(0, 4000), timestamp: ts, admin_read: false });
  await dbPatch('chats/' + uid, { last_message: String(text).slice(0, 4000), last_sender: 'admin', last_timestamp: ts, admin_typing: null });
}

/* ---------------- commands ---------------- */
const HELP = [
  '🛠 HIM APP — control (OWNER👑)',
  '',
  '/stats — users, today, tests, open reports',
  '/users — latest users (Block / Unblock buttons)   /find <text>',
  '/chats — unread chats. REPLY to a chat message = answer sent to the user',
  '/say <uid> <text> — message a user',
  '/maint — status | /maint on <reason> | /maint off',
  '/apks [text] — list (hide / pin / delete buttons)',
  '/addapk Name | link | icon link | about | size',
  '',
  '🧪 Test Series',
  '/series — classes + subject keys',
  '/tests [class] [subject] — list (on/off, leaderboard, delete)',
  '/addtest <class> <subject> [category] | Chapter name | minutes',
  '   send it as the CAPTION of a .json/.txt/.csv/.html file, or write it in the first line and paste the questions below it',
  '/dur <testId> <minutes>',
  '/board <testId> — top 10',
  '/reports — open question reports (Resolve button)',
  '/id — your Telegram ID'
] .join('\n');

async function welcomeMenu(chat) {
  const text = [
    '<b>⚡ SK EDUCATION</b>',
    '<i>ADMIN CONTROL CENTER</i>',
    '',
    '👋 <b>Welcome, Admin!</b>',
    'Your control panel is ready. Choose a section below to manage the platform.',
    '',
    '📊 <b>Dashboard</b>  · Users, tests & reports',
    '👥 <b>User Manager</b>  · Find, block & unblock',
    '💬 <b>Chat Center</b>  · Read and reply to users',
    '🧪 <b>Test Manager</b>  · Tests & leaderboard',
    '📱 <b>APK Manager</b>  · Add, hide, pin & delete',
    '⚠️ <b>Reports</b>  · Review question reports',
    '',
    '💡 <i>Use /help to view all commands.</i>',
    '',
    '<b>⚡ POWERED BY HIMANSHU × SK</b>'
  ].join('\n');
  const keyboard = [
    [btn('📊 Dashboard', 'm:stats'), btn('👥 Users', 'm:users')],
    [btn('💬 Chats', 'm:chats'), btn('🧪 Test Series', 'm:tests')],
    [btn('📱 APK Manager', 'm:apks'), btn('⚠️ Reports', 'm:reports')]
  ];
  await api('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: { inline_keyboard: keyboard } });
}

async function cmdStats(chat) {
  const [users, meta, rep, maint] = await Promise.all([dbGet('users'), dbGet('testMeta'), dbGet('testReports'), dbGet('settings/maintenance')]);
  const today = istDay(new Date().toISOString()); const all = Object.values(users || {});
  const came = all.filter((u) => u && u.days && u.days[today]).length, fresh = all.filter((u) => u && istDay(u.firstSeen) === today).length;
  const blocked = all.filter((u) => u && u.blocked).length;
  const tests = Object.values(meta || {}).filter((x) => x && x.cls);
  let open = 0; Object.values(rep || {}).forEach((g) => Object.values(g || {}).forEach((r) => { if (r && !r.resolved) open++; }));
  await say(chat, ['📊 HIM APP', '👥 Users: ' + all.length + '  (🚫 ' + blocked + ' blocked)', '📅 Visited today: ' + came, '🆕 New today: ' + fresh, '🧪 Tests: ' + tests.length + ' (' + tests.filter((x) => x.active !== false).length + ' live)', '⚠️ Open reports: ' + open, '🛠 Maintenance: ' + (maint && maint.enabled ? 'ON' : 'off')].join('\n'));
}
async function cmdUsers(chat, q) {
  let rows;
  if (q) { const all = (await dbGet('users')) || {}; q = q.toLowerCase(); rows = Object.entries(all).filter(([id, u]) => u && ((u.name || '') + ' ' + (u.loginId || '') + ' ' + id).toLowerCase().includes(q)).slice(0, 8); }
  else rows = await usersRecent(8);
  if (!rows.length) return say(chat, 'No users found.');
  for (const [uid, u] of rows) await say(chat, uLine(uid, u), [uKb(uid, u)]);
}
async function cmdChats(chat) {
  let r;
  try { r = await dbGet('chats', 'orderBy=%22last_timestamp%22&limitToLast=12'); } catch (e) { r = await dbGet('chats'); }
  const rows = Object.entries(r || {}).filter(([, c]) => c && c.last_sender === 'user' && c.last_timestamp && (!c.admin_read_until || c.last_timestamp > c.admin_read_until))
    .sort((a, b) => String(b[1].last_timestamp).localeCompare(String(a[1].last_timestamp))).slice(0, 8);
  if (!rows.length) return say(chat, '✅ No unread chats.');
  for (const [uid, c] of rows) await say(chat, '💬 ' + clip(c.user_name || 'User', 30) + '\n🆔 ' + uid + '\n\n' + clip(c.last_message, 600) + '\n\n↩️ Reply to this message to answer.');
}
async function cmdMaint(chat, from, arg) {
  const cur = (await dbGet('settings/maintenance')) || {};
  const m = /^(on|off)\b\s*(.*)$/i.exec(arg || '');
  if (!m) return say(chat, '🛠 Maintenance: ' + (cur.enabled ? 'ON' : 'off') + (cur.reason ? '\nReason: ' + cur.reason : '') + '\n\n/maint on <reason>  |  /maint off');
  const on = m[1].toLowerCase() === 'on', reason = clip(on ? m[2] || cur.reason || '' : cur.reason || '', 300);
  await dbSet('settings/maintenance', { enabled: on, reason });
  await say(chat, on ? '⛔ Website is now OFF (maintenance).' : '✅ Website is back ON.');
  await audit(from, chat, on ? 'Maintenance ON — ' + reason : 'Maintenance OFF');
}
async function listApks(chat, q) {
  const all = (await dbGet('apks')) || {}; q = String(q || '').toLowerCase();
  const rows = Object.entries(all).filter(([, x]) => x && x.name && (!q || (x.name + ' ' + (x.about || '')).toLowerCase().includes(q)))
    .sort((a, b) => (b[1].pin ? 1 : 0) - (a[1].pin ? 1 : 0) || String(b[1].createdAt || '').localeCompare(String(a[1].createdAt || ''))).slice(0, 8);
  if (!rows.length) return say(chat, 'No APKs found.');
  for (const [id, x] of rows) await say(chat, (x.pin ? '★ ' : '') + clip(x.name, 50) + (x.active === false ? ' — 🙈 hidden' : '') + '\n' + clip(x.size || '', 20) + ' ' + clip(x.url, 80), [[btn(x.active === false ? '👁 Show' : '🙈 Hide', 'ak:t:' + id), btn(x.pin ? '📌 Unpin' : '📌 Pin', 'ak:p:' + id), btn('🗑 Delete', 'ak:d:' + id)]]);
}
function safeHttps(u) { try { const x = new URL(String(u || '').trim()); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : ''; } catch (e) { return ''; } }
async function cmdAddApk(chat, from, arg) {
  const p = String(arg || '').split('|').map((s) => s.trim());
  if (p.length < 2 || !p[0]) return say(chat, 'Format:\n/addapk Name | https://link | icon link (optional) | about (optional) | size (optional)');
  const url = safeHttps(p[1]), icon = p[2] ? safeHttps(p[2]) : '';
  if (!url) return say(chat, '❌ The link must start with https://');
  if (p[2] && !icon) return say(chat, '❌ The icon link is invalid');
  const o = { name: p[0].slice(0, 80), url, icon, about: (p[3] || '').slice(0, 600), size: (p[4] || '').slice(0, 20), pin: false, active: true, createdAt: new Date().toISOString() };
  await dbPush('apks', o);
  await say(chat, '✅ Added: ' + o.name);
  await audit(from, chat, 'APK added: ' + o.name);
}

/* ---- Test Series ---- */
async function cmdSeries(chat) {
  const m = await seriesMap();
  await say(chat, '📚 Series (class key → subjects)\n\n' + Object.keys(m).map((k) => '▪ ' + k + ' = ' + m[k].label + '\n   ' + Object.keys(m[k].subjects).map((s) => s + (m[k].subs[s] && m[k].subs[s].length ? '(' + m[k].subs[s].join(',') + ')' : '')).join(', ')).join('\n\n') + '\n\nCommands:\n/tests [class] [subject] — list tests\n/open <testId> — open on website\n/download <testId> — download questions JSON\n/addtest <class> <subject> [category] | Test name | minutes');
}
async function listTests(chat, cls, subject) {
  const meta = (await dbGet('testMeta')) || {};
  const rows = Object.entries(meta).filter(([, t]) => t && t.cls && (!cls || String(t.cls) === cls) && (!subject || fixSubject(t.cls, t.subject) === fixSubject(cls, subject)))
    .sort((a, b) => String(b[1].createdAt || '').localeCompare(String(a[1].createdAt || ''))).slice(0, 10);
  if (!rows.length) return say(chat, 'No tests found. Use /series to see classes and subjects.');
  for (const [id, t] of rows) {
    const open = testOpenUrl(id);
    const kb = [[btn('📥 Download JSON', 'td:' + id), btn(t.active === false ? '👁 Show' : '⏸ Hide', 'tm:t:' + id)], [btn('🏆 Board', 'tm:b:' + id), btn('🗑 Delete', 'tm:d:' + id)]];
    if (open) kb.unshift([{ text: '▶️ Open test', url: open }]);
    await say(chat, '🧪 ' + clip(t.chapter, 60) + (t.active === false ? ' — ⏸ hidden' : ' — ✅ live') + '\n' + t.cls + ' / ' + t.subject + (t.sub ? ' / ' + t.sub : '') + ' · ' + (t.count || '?') + ' Q' + (t.duration ? ' · ' + t.duration + ' min' : '') + '\n🆔 ' + id, kb);
  }
}
async function downloadTest(chat, id) {
  if (!ID_RE.test(id || '')) return say(chat, 'Usage: /download <testId>');
  const [meta, qs] = await Promise.all([dbGet('testMeta/' + id), dbGet('testQs/' + id)]);
  if (!meta || !Array.isArray(qs)) return say(chat, '❌ Test not found or questions are unavailable.');
  const safeName = String(meta.chapter || 'test').replace(/[^a-z0-9_-]+/gi, '_').slice(0, 55) || 'test';
  await sendJsonDocument(chat, safeName + '.json', { id, ...meta, questions: qs }, '🧪 ' + clip(meta.chapter || 'Test', 80) + ' · ' + qs.length + ' questions');
}
async function openTest(chat, id) {
  if (!ID_RE.test(id || '')) return say(chat, 'Usage: /open <testId>');
  const meta = await dbGet('testMeta/' + id);
  if (!meta) return say(chat, '❌ Test not found.');
  const url = testOpenUrl(id);
  if (!url) return say(chat, 'Open link not configured. Set TEST_SERIES_URL in Vercel to the student test page URL.\n🆔 ' + id);
  return say(chat, '▶️ Open: ' + clip(meta.chapter || 'Test', 80), [[{ text: 'Open test', url }], [btn('📥 Download JSON', 'td:' + id)]]);
}

async function board(chat, id) {
  if (!ID_RE.test(id || '')) return say(chat, 'Usage: /board <testId>');
  const [meta, b] = await Promise.all([dbGet('testMeta/' + id), dbGet('testBoard/' + id)]);
  const rows = Object.values(b || {}).filter((x) => x && x.score != null).sort((x, y) => y.score - x.score || (x.time || 0) - (y.time || 0)).slice(0, 10);
  if (!rows.length) return say(chat, '🏆 ' + clip(meta && meta.chapter, 50) + '\nNo scores yet.');
  const md = ['🥇', '🥈', '🥉'];
  await say(chat, '🏆 ' + clip(meta && meta.chapter, 50) + '\n\n' + rows.map((r, i) => (md[i] || (i + 1) + '.') + ' ' + clip(r.name, 24) + ' — ' + r.score + '/' + r.total + ' · ' + Math.floor((r.time || 0) / 60) + ':' + String((r.time || 0) % 60).padStart(2, '0')).join('\n'));
}
async function cmdDur(chat, from, arg) {
  const m = /^([-\w]+)\s+(\d{1,3})$/.exec(String(arg || '').trim());
  if (!m || +m[2] < 1 || +m[2] > 600) return say(chat, 'Usage: /dur <testId> <minutes 1-600>');
  if (!(await dbGet('testMeta/' + m[1] + '/cls'))) return say(chat, '❌ Test not found');
  await dbPatch('testMeta/' + m[1], { duration: +m[2] });
  await say(chat, '✅ Time set to ' + m[2] + ' min');
  await audit(from, chat, 'Test ' + m[1] + ' time = ' + m[2] + ' min');
}
async function delTest(id) {
  await Promise.all(['testMeta/', 'testQs/', 'testBoard/', 'testReports/'].map((p) => dbDel(p + id)));
}
async function cmdReports(chat) {
  const [rep, meta] = await Promise.all([dbGet('testReports'), dbGet('testMeta')]);
  const rows = [];
  Object.entries(rep || {}).forEach(([tid, g]) => Object.entries(g || {}).forEach(([rid, r]) => { if (r && !r.resolved) rows.push([tid, rid, r]); }));
  rows.sort((a, b) => (b[2].at || 0) - (a[2].at || 0));
  if (!rows.length) return say(chat, '✅ No open reports.');
  for (const [tid, rid, r] of rows.slice(0, 8)) {
    const letters = 'ABCDEF';
    await say(chat, '⚠️ ' + clip(r.type, 20) + ' — ' + clip((meta && meta[tid] && meta[tid].chapter) || r.test, 50) + '\nQ' + ((+r.qi || 0) + 1) + ': ' + clip(r.q, 220) + '\n' + (r.opts || []).map((o, i) => letters[i] + ') ' + clip(o, 60) + (i === r.a ? ' ✔' : '')).join('\n') + (r.note ? '\n📝 ' + clip(r.note, 200) : '') + '\n👤 ' + clip(r.name, 30),
      [[btn('✅ Resolve', 'rr:' + tid + ':' + rid)]]);
  }
}

/* ---- add a test from a file / pasted text (preview first, then Save) ---- */
function parseHeader(h) {
  const p = String(h || '').replace(/^\/addtest(@\w+)?/i, '').split('|').map((s) => s.trim());
  const w = (p[0] || '').split(/\s+/).filter(Boolean);
  return { cls: w[0] || '', subject: (w[1] || '').toLowerCase(), sub: w[2] || '', chapter: p[1] || '', minutes: p[2] ? +p[2] : 0 };
}
async function stageTest(chat, from, header, text, fname) {
  const h = parseHeader(header);
  if (!h.cls || !h.subject || !h.chapter) return say(chat, 'Format (caption of the file, or first line before pasted questions):\n/addtest <class> <subject> [category] | Chapter name | minutes\n\nExample: /addtest 10 science | Light | 20\nSee /series for keys.');
  const m = await seriesMap(), s = m[h.cls];
  if (!s) return say(chat, '❌ Class "' + h.cls + '" not found. Keys: ' + Object.keys(m).join(', '));
  h.subject = fixSubject(h.cls, h.subject);
  if (!s.subjects[h.subject]) return say(chat, '❌ Subject "' + h.subject + '" not in class ' + h.cls + '. Keys: ' + Object.keys(s.subjects).join(', '));
  const subs = s.subs[h.subject] || [];
  if (h.sub && !subs.includes(h.sub)) return say(chat, '❌ Category "' + h.sub + '" not found. ' + (subs.length ? 'Keys: ' + subs.join(', ') : 'This subject has no categories.'));
  if (!h.sub && subs.length) return say(chat, '❌ This subject has categories — add one: ' + subs.join(', '));
  if (h.minutes && (h.minutes < 1 || h.minutes > 600)) return say(chat, '❌ Minutes must be 1-600');
  let r;
  try { r = Quiz.parseQuizFile(text, fname || 'paste.txt'); } catch (e) { return say(chat, '❌ ' + clip(e.message, 500)); }
  await dbSet('tgbot/pending/' + from.id, { cls: h.cls, subject: h.subject, sub: h.sub, chapter: h.chapter.slice(0, 90), minutes: h.minutes || 0, qs: r.questions, at: Date.now() });
  const L = 'ABCDEF';
  const prev = r.questions.slice(0, 3).map((q, i) => 'Q' + (i + 1) + '. ' + clip(q.q, 140) + '\n   ✔ ' + L[q.a] + ') ' + clip(q.o[q.a], 80)).join('\n');
  await say(chat, '🧪 Preview — ' + h.chapter + '\n' + h.cls + ' / ' + h.subject + (h.sub ? ' / ' + h.sub : '') + ' · ' + r.questions.length + ' questions' + (h.minutes ? ' · ' + h.minutes + ' min' : ' · default time') + '\n' + (r.note ? 'ℹ️ ' + clip(r.note, 150) + '\n' : '') + (r.warnings.length ? '⚠️ ' + r.warnings.length + ' skipped: ' + clip(r.warnings.slice(0, 3).join(' | '), 400) + '\n' : '') + '\nCheck the ✔ answers:\n' + prev,
    [[btn('✅ Save test', 'ts:y'), btn('✖ Cancel', 'ts:n')]]);
}
async function saveStaged(chat, from) {
  const p = await dbGet('tgbot/pending/' + from.id);
  if (!p || !Array.isArray(p.qs)) return say(chat, 'Nothing to save (preview expired). Send the file again.');
  const meta = { cls: p.cls, subject: p.subject, chapter: p.chapter, count: p.qs.length, active: true, createdAt: new Date().toISOString(), by: 'telegram' };
  if (p.sub) meta.sub = p.sub; if (p.minutes) meta.duration = p.minutes;
  const r = await dbPush('testMeta', meta), id = r && r.name;
  if (!id) throw new Error('could not create test');
  try { await dbSet('testQs/' + id, p.qs); } catch (e) { await dbDel('testMeta/' + id).catch(() => {}); throw e; }
  await dbDel('tgbot/pending/' + from.id).catch(() => {});
  await say(chat, '✅ Test saved: ' + p.chapter + ' (' + p.qs.length + ' Q)\n🆔 ' + id);
  await audit(from, chat, 'Test added: ' + p.chapter + ' (' + p.cls + '/' + p.subject + ', ' + p.qs.length + ' Q)');
}
async function handleFile(msg, from) {
  const chat = msg.chat.id, d = msg.document, cap = msg.caption || '';
  if (!/^\/addtest/i.test(cap)) return say(chat, 'Add a caption to the file:\n/addtest <class> <subject> [category] | Chapter name | minutes');
  if (d.file_size > 2 * 1024 * 1024) return say(chat, '❌ File is bigger than 2 MB');
  const f = await api('getFile', { file_id: d.file_id });
  if (!f.ok || !f.result || !f.result.file_path) return say(chat, '❌ Could not download the file');
  const r = await fetch('https://api.telegram.org/file/bot' + TOKEN() + '/' + f.result.file_path);
  if (!r.ok) return say(chat, '❌ Could not download the file');
  return stageTest(chat, from, cap, await r.text(), d.file_name || 'file.txt');
}

/* ---------------- routing ---------------- */
async function onCommand(msg, from) {
  const chat = msg.chat.id, text = String(msg.text || '');
  const m = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/.exec(text);
  if (!m) return;
  const cmd = m[1].toLowerCase(), arg = (m[2] || '').trim();
  switch (cmd) {
    case 'start': case 'menu':
      await api('setMyCommands', { commands: [['start', 'Open admin control panel'], ['stats', 'Users & tests summary'], ['users', 'Latest users'], ['find', 'Search users'], ['chats', 'Unread chats'], ['say', 'Message a user'], ['maint', 'Maintenance on/off'], ['apks', 'Manage APKs'], ['addapk', 'Add an APK'], ['series', 'Test series keys'], ['tests', 'Tests list'], ['open', 'Open a test'], ['download', 'Download a test'], ['addtest', 'Add a test'], ['dur', 'Change test duration'], ['board', 'Test leaderboard'], ['reports', 'Open question reports'], ['id', 'Show your Telegram ID'], ['help', 'All commands']].map((c) => ({ command: c[0], description: c[1] })) });
      return welcomeMenu(chat);
    case 'help': return say(chat, HELP);
    case 'id': return say(chat, 'Your Telegram ID: ' + from.id);
    case 'stats': return cmdStats(chat);
    case 'users': return cmdUsers(chat, '');
    case 'find': return arg ? cmdUsers(chat, arg) : say(chat, 'Usage: /find <name or gmail>');
    case 'chats': return cmdChats(chat);
    case 'say': {
      const s = /^([-\w]{6,64})\s+([\s\S]+)$/.exec(arg);
      if (!s) return say(chat, 'Usage: /say <uid> <text>');
      if (!(await dbGet('users/' + s[1] + '/loginId')) && !(await dbGet('chats/' + s[1] + '/user_name'))) return say(chat, '❌ Unknown user ID');
      await chatSay(s[1], s[2]); return say(chat, '✅ Sent');
    }
    case 'maint': return cmdMaint(chat, from, arg);
    case 'apks': return listApks(chat, arg);
    case 'addapk': return cmdAddApk(chat, from, arg);
    case 'series': return cmdSeries(chat);
    case 'tests': { const w = arg.split(/\s+/).filter(Boolean); return listTests(chat, w[0] || '', (w[1] || '').toLowerCase()); }
    case 'open': return openTest(chat, arg);
    case 'download': return downloadTest(chat, arg);
    case 'dur': return cmdDur(chat, from, arg);
    case 'board': return board(chat, arg);
    case 'reports': return cmdReports(chat);
    case 'addtest': {
      const nl = text.indexOf('\n');
      if (nl < 0) return say(chat, 'Send a file with this caption, or write this line and paste the questions on the next lines:\n/addtest <class> <subject> [category] | Chapter name | minutes');
      return stageTest(chat, from, text.slice(0, nl), text.slice(nl + 1), 'paste.txt');
    }
    default: return say(chat, 'Unknown command. /help');
  }
}

async function onCallback(cb, from) {
  const chat = cb.message && cb.message.chat && cb.message.chat.id; if (!chat) return;
  const p = String(cb.data || '').split(':'), k = p[0], a = p[1], id = p.slice(2).join(':');
  if (k === 'm') { return ({ stats: () => cmdStats(chat), users: () => cmdUsers(chat, ''), chats: () => cmdChats(chat), tests: () => listTests(chat, '', ''), reports: () => cmdReports(chat), apks: () => listApks(chat, '') })[a]?.(); }
  if (k === 'ub' && ID_RE.test(id)) {
    const u = await dbGet('users/' + id); if (!u) return say(chat, '❌ User not found');
    if (a === 'b') { await dbSet('users/' + id + '/blocked', true); await dbSet('blocked_users/' + id, true); }
    else { await dbSet('users/' + id + '/blocked', false); await dbDel('blocked_users/' + id); }
    await say(chat, (a === 'b' ? '🚫 Blocked: ' : '✅ Unblocked: ') + clip(u.name || u.loginId, 40));
    return audit(from, chat, (a === 'b' ? 'Blocked ' : 'Unblocked ') + clip(u.name || u.loginId, 40) + ' (' + id + ')');
  }
  if (k === 'ak' && ID_RE.test(id)) {
    const x = await dbGet('apks/' + id); if (!x) return say(chat, '❌ Not found (already deleted?)');
    if (a === 't') { await dbPatch('apks/' + id, { active: x.active === false }); return say(chat, (x.active === false ? '👁 Shown: ' : '🙈 Hidden: ') + clip(x.name, 40)); }
    if (a === 'p') { await dbPatch('apks/' + id, { pin: !x.pin }); return say(chat, (x.pin ? '📌 Unpinned: ' : '📌 Pinned: ') + clip(x.name, 40)); }
    if (a === 'd') return say(chat, '🗑 Delete "' + clip(x.name, 40) + '" ?', [[btn('Yes, delete', 'ak:D:' + id), btn('Cancel', 'x:x:0')]]);
    if (a === 'D') { await dbDel('apks/' + id); await say(chat, '🗑 Deleted: ' + clip(x.name, 40)); return audit(from, chat, 'APK deleted: ' + clip(x.name, 40)); }
  }
  if (k === 'td' && ID_RE.test(a)) return downloadTest(chat, a);
  if (k === 'tm' && ID_RE.test(id)) {
    if (a === 'b') return board(chat, id);
    const t = await dbGet('testMeta/' + id); if (!t) return say(chat, '❌ Test not found (already deleted?)');
    if (a === 't') { await dbPatch('testMeta/' + id, { active: t.active === false }); return say(chat, (t.active === false ? '✅ Live: ' : '⏸ Hidden: ') + clip(t.chapter, 50)); }
    if (a === 'd') return say(chat, '🗑 Delete test "' + clip(t.chapter, 50) + '" with its questions, leaderboard and reports?', [[btn('Yes, delete', 'tm:D:' + id), btn('Cancel', 'x:x:0')]]);
    if (a === 'D') { await delTest(id); await say(chat, '🗑 Test deleted: ' + clip(t.chapter, 50)); return audit(from, chat, 'Test deleted: ' + clip(t.chapter, 50) + ' (' + t.cls + '/' + t.subject + ')'); }
  }
  if (k === 'rr') {
    const tid = p[1], rid = p.slice(2).join(':');
    if (!ID_RE.test(tid) || !ID_RE.test(rid)) return;
    const r = await dbGet('testReports/' + tid + '/' + rid); if (!r) return say(chat, '❌ Report not found');
    await dbPatch('testReports/' + tid + '/' + rid, { resolved: true, resolvedAt: Date.now(), resolvedBy: 'tg:' + from.id });
    await say(chat, '✅ Resolved: Q' + ((+r.qi || 0) + 1) + ' — ' + clip(r.test, 40));
    return audit(from, chat, 'Report resolved: ' + clip(r.test, 40) + ' Q' + ((+r.qi || 0) + 1));
  }
  if (k === 'ts') {
    if (a === 'y') return saveStaged(chat, from);
    if (a === 'n') { await dbDel('tgbot/pending/' + from.id).catch(() => {}); return say(chat, '✖ Cancelled'); }
  }
}

async function handle(u) {
  const cb = u.callback_query, msg = u.message;
  if (!cb && !msg) return;
  const from = (cb || msg).from || {}, chat = cb ? cb.message && cb.message.chat : msg.chat;
  if (!chat) return;
  if (!admins().includes(String(from.id))) {
    if (cb) return api('answerCallbackQuery', { callback_query_id: cb.id, text: 'Not allowed', show_alert: true });
    if (chat.type === 'private') await say(chat.id, '⛔ Not authorised.\nYour Telegram ID: ' + from.id + '\n(The owner must add it in TELEGRAM_ADMIN_IDS)');
    return;
  }
  const ctx = { chat: chat.id };
  try {
    if (cb) { await api('answerCallbackQuery', { callback_query_id: cb.id }); return await onCallback(cb, from); }
    if (msg.document) return await handleFile(msg, from);
    const text = String(msg.text || '');
    if (msg.reply_to_message && text && text[0] !== '/') {
      const m = /🆔\s*([-\w]{6,64})/.exec(String(msg.reply_to_message.text || ''));
      if (m) { await chatSay(m[1], text); return await say(ctx.chat, '✅ Sent to the user'); }
    }
    if (text[0] === '/') return await onCommand(msg, from);
  } catch (e) {
    console.error('tgbot', e && e.message);
    await say(ctx.chat, '⚠️ Error: ' + clip(e && e.message, 200));
  }
}

export default async function handler(req, res) {
  // Telegram sends webhook updates only as POST requests.
  if (req.method !== 'POST') {
    return send(res, 405, { ok: false, error: 'method_not_allowed' });
  }

  // Never print or return secret values. Return only the names of missing settings.
  const secret = String(process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const token = TOKEN().trim();
  const adminIds = admins();
  const missing = [];
  if (!token) missing.push('TELEGRAM_BOT_TOKEN');
  if (!secret) missing.push('TELEGRAM_WEBHOOK_SECRET');
  if (!adminIds.length) missing.push('TELEGRAM_ADMIN_IDS');

  // A 503 here means Vercel Production Environment Variables are incomplete.
  if (missing.length) {
    console.error('tgbot configuration missing:', missing.join(', '));
    return send(res, 503, { ok: false, error: 'env_missing', missing });
  }

  const suppliedSecret = String(
    (req.headers || {})['x-telegram-bot-api-secret-token'] || ''
  );
  if (!safeEq(suppliedSecret, secret)) {
    return send(res, 403, { ok: false, error: 'invalid_webhook_secret' });
  }

  try {
    const u = await readJson(req);
    if (!u || typeof u !== 'object' || !Number.isFinite(Number(u.update_id))) {
      return send(res, 400, { ok: false, error: 'invalid_update' });
    }

    const uid = Number(u.update_id);

    // Ignore already processed updates. Save the ID only AFTER handling succeeds;
    // otherwise a temporary DB/API failure could permanently discard the update.
    const last = Number(await dbGet('tgbot/last')) || 0;
    if (uid <= last) {
      return send(res, 200, { ok: true, duplicate: true });
    }

    await handle(u);
    await dbSet('tgbot/last', uid);

    return send(res, 200, { ok: true });
  } catch (e) {
    // A non-2xx response tells Telegram to retry the update after a temporary failure.
    console.error('tgbot fatal:', e && e.message ? e.message : 'unknown_error');
    return send(res, 500, { ok: false, error: 'webhook_processing_failed' });
  }
}
