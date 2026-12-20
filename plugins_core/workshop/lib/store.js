// Workshop's own data, all under data/workshop: apps (with their drafts and
// chats), the build log, and the settings an administrator edits.
const crypto = require('crypto');

const DIR = path.join(_CONFIG.ROOT_PATH, 'data/workshop');
const APPS = path.join(DIR, 'apps');
const LOG_FILE = path.join(DIR, 'log.json');
const SETTINGS_FILE = path.join(DIR, 'settings.json');
const LOG_DAYS = parseInt(process.env.WORKSHOP_LOG_DAYS) || 90;
const ID = /^[a-z0-9]{8,40}$/;

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const newId = () => Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
const hash = value => crypto.createHash('sha1').update(JSON.stringify(value)).digest('hex');

function readJSON(file, fallback) {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function writeJSON(file, data) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`; // several instances may be writing
    fs.writeFileSync(temp, JSON.stringify(data, null, 1));
    fs.renameSync(temp, file);
}

// ── Settings ──────────────────────────────────────────────────────────────────
const COMMON = 'You build small web apps for people who do not code. Keep the screen simple, label everything in plain words, and make it look modern and work on phones.';
const preset = (id, name, hint, extra) => ({ id, name, hint, versions: [{ version: 1, date: '2026-12-20', note: 'First version', prompt: (COMMON + ' ' + extra).trim() }] });
const docType = (id, name, hint, needs, instructions) => ({ id, name, hint, needs, instructions, required: false });

// Sample ideas and templates offered on the start screen, each under a preset
const idea = (preset, text) => ({ preset, text });
const template = (preset, name, hint, goal, approach, data) => ({ preset, name, hint, goal, approach, data });
const samples = () => ({
    ideas: [
        idea('list', 'Track experiment results'), idea('list', 'Daily shift handover notes'),
        idea('dash', 'Summarise a CSV export'), idea('calc', 'Split a bill between friends'),
        idea('form', 'Collect visitor details at reception'), idea('free', 'A team page with our projects and contacts')
    ],
    templates: [
        template('list', 'Experiment log', 'Record runs and compare them', 'Record each experiment run and compare results', 'Add a run, filter, compare two side by side', 'Saved runs'),
        template('dash', 'Operations dashboard', 'Key numbers at a glance', 'See the daily operating numbers on one screen', 'Headline numbers and a trend chart', 'Numbers from a file or an API'),
        template('form', 'Request and approval', 'Ask, approve, keep a trail', 'Staff request something and a manager approves it', 'Request form, approve or reject, history', 'Saved requests, email notice'),
        template('dash', 'CSV report', 'Turn a file into a summary', 'Upload a CSV and get a clear summary', 'Upload, totals, chart, download', 'Nothing kept after closing'),
        template('list', 'Daily checklist', 'Steps that must not be missed', 'Run a daily checklist and see what was skipped', 'Tick items, note exceptions, reset daily', 'Saved history'),
        template('calc', 'Calculator', 'Work out a figure the same way', 'Calculate a figure consistently', 'Clear inputs and a large result', 'Nothing to save')
    ]
});

const defaults = () => ({
    samples: samples(),
    presets: [
        preset('form', 'Form & entry', 'Collect details from people', 'Focus on clear forms, validation and a confirmation message.'),
        preset('calc', 'Calculator', 'Work something out', 'Show inputs first and the result large. Recalculate as the user types.'),
        preset('list', 'Checklist & tracker', 'Keep track of items', 'Make adding, ticking off and removing items one step each.'),
        preset('dash', 'Dashboard', 'See numbers at a glance', 'Lead with the few numbers that matter, then a simple chart or table.'),
        preset('free', 'Freeform', 'Anything else', '')
    ],
    docTypes: [
        docType('brd', 'BRD', 'Business requirements', [], 'Write a business requirements document: objective, users, scope, success measures, risks.'),
        docType('srs', 'SRS', 'Software requirements', ['brd'], 'Write a software requirements specification: functional and non-functional requirements, data, interfaces. Number every requirement.'),
        docType('tests', 'Test cases', 'What to check, and how', ['srs'], 'Write test cases for every requirement: steps, input and expected result.')
    ],
    // Which AI models each role may use; the first matching rule gives the default
    access: []
});

const settings = () => ({ ...defaults(), ...readJSON(SETTINGS_FILE, {}) });
const saveSettings = data => writeJSON(SETTINGS_FILE, data);

// ── Apps ──────────────────────────────────────────────────────────────────────
const appFile = id => {
    if (!ID.test(String(id))) throw fail('App not found', 404);
    return path.join(APPS, id + '.json');
};
function getApp(id) {
    const app = readJSON(appFile(id), null);
    if (!app) throw fail('App not found', 404);
    return app;
}
function saveApp(app) {
    app.updated = new Date().toISOString();
    writeJSON(appFile(app.id), app);
    return app;
}
const listApps = () => fs.existsSync(APPS)
    ? fs.readdirSync(APPS).filter(f => f.endsWith('.json')).map(f => readJSON(path.join(APPS, f), null)).filter(Boolean)
    : [];
const deleteApp = id => fs.rmSync(appFile(id), { force: true });

// ── Build log ─────────────────────────────────────────────────────────────────
// Shared by all instances: read again when another has written it, and changed
// only while holding a lock file
let cache = null, seen = '';
function log() {
    let stamp = '';
    try { const s = fs.statSync(LOG_FILE); stamp = `${s.ino}:${s.mtimeMs}:${s.size}`; } catch (e) {}
    if (!cache || stamp !== seen) [cache, seen] = [readJSON(LOG_FILE, { next: 1, entries: [] }), stamp];
    return cache;
}
const pause = new Int32Array(new SharedArrayBuffer(4));
function holdingLog(change) {
    const lock = LOG_FILE + '.lock';
    fs.mkdirSync(DIR, { recursive: true });
    for (;;) {
        try { fs.closeSync(fs.openSync(lock, 'wx')); break; }
        catch (e) {
            if (e.code !== 'EEXIST') throw e;
            // Left behind by an instance that died
            try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmSync(lock, { force: true }); } catch (gone) {}
            Atomics.wait(pause, 0, 0, 5);
        }
    }
    try { return change(); } finally { fs.rmSync(lock, { force: true }); }
}
function persistLog() {
    const oldest = new Date(Date.now() - LOG_DAYS * 86400000).toISOString();
    log().entries = log().entries.filter(e => e.ts >= oldest);
    writeJSON(LOG_FILE, log());
}
const addLog = entry => holdingLog(() => {
    const data = log();
    const full = { id: data.next++, ts: new Date().toISOString(), ...entry };
    data.entries.push(full);
    persistLog();
    return full;
});
const getLog = id => log().entries.find(e => e.id === id);
const updateLog = (id, changes) => holdingLog(() => {
    const entry = getLog(id);
    if (!entry) return;
    Object.assign(entry, changes);
    persistLog();
});

module.exports = { fail, newId, hash, settings, saveSettings, COMMON, getApp, saveApp, listApps, deleteApp, addLog, getLog, updateLog, logEntries: () => log().entries };
