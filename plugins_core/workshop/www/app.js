// Gallery and builder. Uses h(), toast(), button() and request() from /assets/admin.js.
const root = document.getElementById('root');
const dialog = document.getElementById('dialog');

// Layout choices and the user's own selections are remembered in this browser
const layout = (() => { try { return JSON.parse(localStorage.getItem('workshop_layout')) || {}; } catch (e) { return {}; } })();
const saveLayout = () => { try { localStorage.setItem('workshop_layout', JSON.stringify(layout)); } catch (e) {} };
const remember = (key, value) => { layout[key] = value; saveLayout(); };
const state = { tab: layout.tab || 'mine', query: '', device: layout.device || 'desktop', way: layout.way, show: 'chat', view: 'preview', preset: layout.preset || '' };

// The server decides which AI a person may use; this only keeps their pick
const choice = () => ENGINES.some(e => e.id === layout.engine) ? layout.engine : ENGINES[0]?.id;
const nameOf = id => { const e = ENGINES.find(e => e.id === id); return e ? `${e.engine} · ${e.label}` : ''; };
const openApp = id => { location.hash = 'app/' + id; };
// Each preset has its own colours, used wherever its apps appear
const TINTS = { form: ['#06b6d4', '#3b82f6'], calc: ['#8b5cf6', '#ec4899'], list: ['#10b981', '#06b6d4'], dash: ['#f59e0b', '#ef4444'], free: ['#6366f1', '#a855f7'] };
const tint = id => { const [a, b] = TINTS[id] || TINTS.free; return `--c1:${a};--c2:${b}`; };
const route = () => location.hash.slice(1).split('/');

const PATHS = {
    back: 'M15 18l-6-6 6-6', undo: 'M9 14L4 9l5-5M4 9h11a5 5 0 010 10h-3', swap: 'M7 4L3 8l4 4M3 8h14M17 12l4 4-4 4M21 16H7',
    hide: 'M4 4h16v16H4zM9 4v16', chat: 'M4 5h16v11H9l-5 4z', send: 'M12 19V5M6 11l6-6 6 6', grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z', page: 'M6 3h9l4 4v14H6zM9 12h7M9 16h7',
    copy: 'M9 9h11v11H9zM5 15H4V4h11v1', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', reload: 'M20 11a8 8 0 10-2.3 5.7M20 5v6h-6', full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5'
};
function svg(name) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    node.setAttribute('viewBox', '0 0 24 24');
    node.setAttribute('aria-hidden', 'true');
    node.appendChild(document.createElementNS(node.namespaceURI, 'path')).setAttribute('d', PATHS[name]);
    return node;
}
const iconButton = (name, label, onclick, cls = '') => h('button', { type: 'button', class: 'btn square ' + cls, title: label, 'aria-label': label, onclick }, svg(name));
const segment = (value, options, onpick) => h('div', { class: 'seg' },
    options.map(([id, text]) => h('button', { type: 'button', class: value === id ? 'on' : '', onclick: () => onpick(id) }, text)));
const pill = (text, kind = '') => h('span', { class: 'pill ' + kind }, text);
const statusPill = app => app.phase === 'explore' ? pill('Exploring') : !app.published ? pill('Draft') : app.changed ? pill('Unpublished changes', 'warn') : pill('Published', 'ok');

function modal(...content) {
    dialog.replaceChildren(...content);
    if (!dialog.open) dialog.showModal();
}

// ── Search and duplicate check (stand-in for /prompt) ─────────────────────────
const words = text => text.toLowerCase().match(/[a-z0-9]{3,}/g)?.filter(w => !['the', 'and', 'for', 'app'].includes(w)) || [];
const similar = text => APPS.filter(a => { const have = words(a.name + ' ' + a.description); return words(text).filter(w => have.includes(w)).length >= 2; });

function startNew(input) {
    const written = typeof input === 'object';
    const brief = written ? input : { goal: input.trim() };
    if (!brief.goal) return toast(written ? 'Write the goal first' : 'Describe what you want to build first', true);
    if (!state.preset) { document.querySelector('select.preset')?.focus(); return toast('Choose a preset first', true); }
    const idea = brief.goal;
    const begin = () => createApp({ ...brief, ...extras() }, written);
    const matches = similar(idea);
    if (!matches.length) return begin();
    modal(h('h2', null, 'You may already have this'),
        h('p', { class: 'muted' }, 'These apps look close to what you described.'),
        ...matches.map(a => h('div', { class: 'match' }, h('div', null, h('strong', null, a.icon + '  ' + a.name), h('p', { class: 'muted' }, a.description)),
            button('Open', () => { dialog.close(); openApp(a.id); }, 'small'))),
        h('div', { class: 'row end' }, button('Cancel', () => dialog.close()), button('Build a new one', () => { dialog.close(); begin(); }, 'primary')));
}

async function createApp(brief, written) {
    if (state.creating) return;
    state.creating = true;
    try {
        const added = state.draft?.files || [];
        const data = await api('POST', '/apps', { brief, preset: state.preset, model: choice() });
        const app = use({ id: data.id }, data);
        APPS.unshift(app);
        remember('preset', app.preset);
        Object.assign(state, { idea: '', draft: null, way: layout.way });
        openApp(app.id);
        // Uploads go first, so the AI has them with the first message
        for (const item of added) {
            if (item.url) await act(app, 'POST', '/links', { url: item.url, note: item.note });
            else await uploadFiles(app, [item.file]);
        }
        await send(app, written ? 'Here is my brief: ' + brief.goal : brief.goal);
    } catch (e) {
        toast(e.message, true);
    } finally {
        state.creating = false;
    }
}

// ── Gallery ───────────────────────────────────────────────────────────────────
const SETUP = [['presets', 'Presets'], ['samples', 'Samples'], ['templates', 'Templates'], ['doctypes', 'Documents']];
function nav(active) {
    const setup = SETUP.some(([id]) => id === active);
    return h('div', { class: 'nav' }, h('span', { class: 'brand' }, h('i', null, '✦'), 'Workshop'),
        ME.admin && segment(setup ? 'presets' : active, [['', 'Apps'], ['log', 'Build log'], ['presets', 'Setup'], ['access', 'AI access']], hash => { location.hash = hash; }));
}
const setupTabs = active => h('div', { class: 'subtabs' }, segment(active, SETUP, hash => { location.hash = hash; }));

function gallery() {
    const list = h('div', { class: 'app-list' });
    function fill() {
        const found = APPS.filter(a => a.mine === (state.tab === 'mine'))
            .filter(a => (a.name + ' ' + a.description).toLowerCase().includes(state.query.toLowerCase()));
        list.replaceChildren(...found.map(a => h('article', { class: 'app', style: tint(a.preset) },
            h('button', { type: 'button', class: 'open', title: a.description, onclick: () => a.mine ? openApp(a.id) : visit(a) },
                h('span', { class: 'tile' }, a.icon),
                h('span', { class: 'body' }, h('strong', null, a.name), h('small', null, [!a.mine && a.owner, presetOf(a.preset)?.name].filter(Boolean).join(' · ')), statusPill(a))),
            h('div', { class: 'actions' },
                iconButton('copy', 'Make a copy of ' + a.name, () => duplicate(a), 'small'),
                a.mine && iconButton('trash', 'Delete ' + a.name, () => remove(a), 'small')))));
        if (!found.length) list.replaceChildren(h('div', { class: 'empty' }, state.query ? 'No app matches that search.' : 'Nothing here yet.'));
    }
    fill();
    return [nav(''), h('div', { class: 'home' },
        h('aside', { class: 'side', 'aria-label': 'Apps' },
            segment(state.tab, [['mine', 'My apps'], ['shared', 'Shared']], id => { state.tab = id; remember('tab', id); render(); }),
            h('input', { type: 'search', placeholder: 'Find an app…', value: state.query, 'aria-label': 'Find an app', oninput: e => { state.query = e.target.value; fill(); } }),
            list),
        h('main', { class: 'page' },
            h('div', { class: 'hero' },
                h('h1', null, 'What shall we build?'),
                h('p', null, 'You review a brief before anything is built, and nothing goes live until you publish.')),
            PROBLEM && h('div', { class: 'problem' }, PROBLEM),
            startPanel()))];
}

// Someone else's app is opened as it was published
const visit = a => window.open(`/${a.plugin}/?token=${encodeURIComponent(TOKEN)}`, '_blank', 'noopener');
async function duplicate(a) {
    try {
        await api('POST', `/apps/${a.id}/copy`);
        await boot();
        state.tab = 'mine';
        render();
        toast('Copied to My apps');
    } catch (e) { toast(e.message, true); }
}
function remove(a) {
    modal(h('h2', null, `Delete “${a.name}”?`), h('p', { class: 'muted' }, 'Its chat and draft are removed.' + (a.plugin ? ` The published app stays in plugins/${a.plugin}; remove it in Plugin Manager or DevIDE.` : '')),
        h('div', { class: 'row end' }, button('Cancel', () => dialog.close()), button('Delete', async () => {
            try {
                await api('DELETE', '/apps/' + a.id);
                APPS.splice(APPS.indexOf(a), 1);
                dialog.close();
                render();
                toast('Deleted');
            } catch (e) { toast(e.message, true); }
        }, 'primary')));
}
// Where the app is on its journey
function stepper(app) {
    const at = app.phase === 'explore' ? 0 : app.empty || app.changed ? 1 : 2;
    return h('div', { class: 'stepper' }, ['Explore', 'Build', 'Publish'].map((name, i) => [i > 0 && h('u'),
        h('span', { class: i === at && at < 2 ? 'on' : i <= at ? 'done' : '' }, h('b', null, i < at || at === 2 ? '✓' : i + 1), name)]).flat().filter(Boolean));
}

// ── Talking to the AI ─────────────────────────────────────────────────────────
async function send(app, text) {
    text = text.trim();
    if (!text || working(app)) return;
    if (app.phase === 'build' && !await ensureName(app)) return;
    return act(app, 'POST', '/message', { text, model: choice() });
}

async function startBuilding(app) {
    const missing = missingDocs(app);
    if (missing.length) {
        Object.assign(state, { view: 'docs', doc: missing[0].id, show: 'preview' });
        render();
        return toast('Write first: ' + missing.map(t => t.name).join(', '), true);
    }
    if (!await ensureName(app)) return;
    Object.assign(state, { view: 'preview', show: 'preview' });
    await act(app, 'POST', '/build', { model: choice() });
}

async function undo(app) {
    if (await act(app, 'POST', '/undo')) toast('Undone');
}

// The plugin name is fixed before building, so the app's own addresses are right from the start
function ensureName(app) {
    if (app.plugin) return Promise.resolve(true);
    return new Promise(resolve => {
        const name = h('input', { value: suggestNames(app).plugin, maxLength: 30, spellcheck: false, oninput: () => check() });
        const hint = h('small', { class: 'muted' });
        const confirm = button('Use this name', async () => {
            confirm.disabled = true;
            if (!await act(app, 'POST', '/name', { plugin: name.value })) return check();
            TAKEN.push(app.plugin);
            resolve(true);
            dialog.close();
        }, 'primary');
        function check() {
            const problem = nameProblem(app, name.value);
            hint.textContent = problem || `It will live at plugins/${name.value} and /${name.value}. It cannot be changed later.`;
            hint.classList.toggle('problem', !!problem);
            confirm.disabled = !!problem;
        }
        check();
        dialog.addEventListener('close', () => resolve(false), { once: true });
        modal(h('h2', null, 'Name your plugin'), h('label', { class: 'stack' }, 'Plugin name (suggested)', name, hint),
            h('div', { class: 'row end' }, button('Cancel', () => dialog.close()), confirm));
    });
}

// ── Publishing: the app becomes a plugin ──────────────────────────────────────
const nameProblem = (app, name) => {
    if (!/^[a-zA-Z][a-zA-Z0-9]{1,29}$/.test(name)) return 'Use 2 to 30 letters and numbers, starting with a letter.';
    const lower = name.toLowerCase();
    if (TAKEN.some(t => t.toLowerCase() === lower)) return 'That name is already used.';
    return '';
};
// A short name from what the app is for (stand-in for the AI's suggestion)
const FILLER = ['the', 'and', 'for', 'with', 'from', 'that', 'each', 'our', 'your', 'who', 'what', 'when', 'was', 'are', 'app', 'page', 'want', 'need', 'one', 'all', 'new', 'can', 'between', 'copy'];
function suggestNames(app) {
    const cut = app.name.endsWith('…');
    const source = cut ? app.brief?.goal || app.name : app.name;
    const found = (source.toLowerCase().match(/[a-z0-9]+/g) || []).filter(w => w.length > 2 && !FILLER.includes(w) && !/^\d/.test(w)).slice(0, cut ? 2 : 3);
    const parts = found.length ? found : ['my', 'tool'];
    const title = w => w[0].toUpperCase() + w.slice(1);
    const base = parts.map((w, i) => i ? title(w) : w).join('').slice(0, 27);
    let plugin = base;
    for (let n = 2; nameProblem(app, plugin); n++) plugin = base + n;
    return { plugin, title: cut ? parts.map(title).join(' ') : app.name };
}

const ACCESS_CHOICES = [['admin', 'Admins only'], ['roles', 'Chosen roles'], ['public', 'Public (no sign-in)']];
const ACCESS_HINTS = { admin: 'Only administrators can open it.', roles: 'Administrators and the roles you tick can open it.', public: 'Anyone with the link can open it, without signing in.' };

// Name and access are confirmed before anything goes live
function publish(app) {
    const first = !app.release;
    const named = Boolean(app.plugin);
    const suggested = named ? { plugin: app.plugin, title: app.name } : suggestNames(app);
    const roles = new Set(app.roles || []);
    let access = app.access || 'admin';
    const title = h('input', { value: suggested.title, maxLength: 60, oninput: () => check() });
    const plugin = h('input', { value: suggested.plugin, readOnly: named, maxLength: 30, spellcheck: false, oninput: () => check() });
    const hint = h('small', { class: 'muted' });
    const choice = h('select', { onchange: e => { access = e.target.value; check(); } }, ACCESS_CHOICES.map(([id, label]) => h('option', { value: id }, label)));
    choice.value = access;
    const ticks = h('div', { class: 'row' }, ROLES.filter(role => role !== 'admin').map(role => h('label', { class: 'tick' },
        h('input', { type: 'checkbox', checked: roles.has(role), onchange: e => { e.target.checked ? roles.add(role) : roles.delete(role); check(); } }), role)));
    const meaning = h('small', { class: 'muted' });
    const confirm = button('Publish', async () => {
        confirm.disabled = true;
        const done = await act(app, 'POST', '/publish', { title: title.value.trim(), plugin: plugin.value, access, roles: [...roles] });
        if (!done) return check();
        TAKEN.push(app.plugin);
        published(app, done.warnings);
    }, 'primary');
    function check() {
        const problem = named ? '' : nameProblem(app, plugin.value);
        hint.textContent = problem || `Folder plugins/${plugin.value}, address /${plugin.value}. ${named ? 'Set when building started.' : 'It cannot be changed later.'}`;
        hint.classList.toggle('problem', !!problem);
        ticks.hidden = access !== 'roles';
        meaning.textContent = ACCESS_HINTS[access];
        confirm.disabled = !!problem || !title.value.trim() || (access === 'roles' && !roles.size);
    }
    check();
    modal(h('h2', null, first ? 'Publish your app' : `Publish version ${app.release + 1}`),
        h('label', { class: 'stack' }, 'Display name', title),
        h('label', { class: 'stack' }, named ? 'Plugin name' : 'Plugin name (suggested)', plugin, hint),
        h('label', { class: 'stack' }, 'Who can open it', choice, meaning),
        ticks,
        h('div', { class: 'row end' }, button('Cancel', () => dialog.close()), confirm));
}
function published(app, warnings = []) {
    const link = `${location.origin}/${app.plugin}/`;
    modal(h('h2', null, `Version ${app.release} is live`),
        h('p', { class: 'muted' }, app.access === 'public' ? 'Anyone with this link can open it.' : 'People with access open it from the HyperApps home page. Further changes stay private until you publish again.'),
        h('label', { class: 'stack' }, 'Address', h('input', { readOnly: true, value: link, onfocus: e => e.target.select() })),
        warnings.map(w => h('p', { class: 'problem' }, w)),
        h('div', { class: 'row end' },
            button('Copy link', () => navigator.clipboard.writeText(link).then(() => toast('Link copied'), () => toast('Select the link and copy it', true))),
            button('Open it', () => visit(app)),
            button('Done', () => dialog.close(), 'primary')));
}

// The user says what was wrong: the most useful thing the log can hold
function correct(app, record) {
    let reason = 'Not what I asked';
    const reasons = ['Not what I asked', 'Broke something', 'Wrong result', 'Looks wrong'];
    const chips = h('div', { class: 'presets' });
    const fill = () => chips.replaceChildren(...reasons.map(r => h('button', { type: 'button', class: 'chip' + (r === reason ? ' on' : ''), onclick: () => { reason = r; fill(); } }, r)));
    const note = h('textarea', { rows: 3, placeholder: 'What did you expect instead? (optional)', 'aria-label': 'What did you expect instead?' });
    fill();
    modal(h('h2', null, 'What was wrong?'), chips, note,
        h('div', { class: 'row end' }, button('Cancel', () => dialog.close()), button('Save', async () => {
            dialog.close();
            app.input = note.value.trim();
            if (await act(app, 'POST', '/feedback', { logId: record.id, reason, note: note.value.trim() })) toast('Noted. Send a message to have it fixed.');
        }, 'primary')));
}

// ── Builder ───────────────────────────────────────────────────────────────────
function message(app, m) {
    if (m.who === 'you') return h('div', { class: 'msg you' }, m.text);
    if (m.pending) return h('div', { class: 'msg ai' }, h('ul', { class: 'steps' }, h('li', { class: 'now' }, app.step || 'Working on it')));
    const record = m.record;
    const latestTurn = app.messages[app.messages.length - 1] === m;
    if (m.who === 'error') {
        const used = ENGINES.find(e => e.id === m.used);
        const other = ENGINES.find(e => e.engine !== used?.engine);
        const retry = model => send(app, m.request === 'Start building from the brief.' ? 'Please try building the app again.' : m.request || 'Please try again.');
        return h('div', { class: 'msg error' }, m.text, latestTurn && h('div', { class: 'row' },
            button('Try again', () => retry(), 'small'),
            other && button('Try with ' + nameOf(other.id), () => { remember('engine', other.id); retry(); }, 'small')));
    }
    return h('div', { class: 'msg ai' + (record?.undone ? ' undone' : '') }, h('div', { class: 'text' }, m.text),
        latestTurn && m.options && h('div', { class: 'presets' }, m.options.map(o => h('button', { type: 'button', class: 'chip', onclick: () => send(app, o) }, o))),
        m.docs && h('div', { class: 'ready' }, button('Open Documents', () => { Object.assign(state, { view: 'docs', doc: m.docs[0], show: 'preview' }); render(); })),
        latestTurn && m.ready && app.phase === 'explore' && h('div', { class: 'ready' },
            h('button', { type: 'button', class: 'btn primary', disabled: app.busy || !app.brief.goal?.trim(), onclick: () => startBuilding(app) }, 'Build the app now'),
            button('Review brief', () => { state.view = 'brief'; state.show = 'preview'; render(); })),
        record && h('div', { class: 'meta' },
            // Which engine answered is shown only to people who can choose it
            h('span', null, [ENGINES.length > 1 && record.engine, record.seconds !== undefined && record.seconds + 's', record.undone && 'undone'].filter(Boolean).join(' · ')),
            record.wrong ? pill(record.wrong.reason, 'bad') : h('button', { type: 'button', class: 'link', onclick: () => correct(app, record) }, 'Not right?')));
}

const barField = (label, node, needed) => h('label', { class: 'field' + (needed ? ' needed' : '') }, label, node);

function presetPicker(app) {
    const node = h('select', { 'aria-label': 'Preset', disabled: app.busy, onchange: e => { remember('preset', e.target.value); act(app, 'PATCH', '', { preset: e.target.value }); } },
        !app.preset && h('option', { value: '' }, 'Choose…'), PRESETS.map(p => h('option', { value: p.id }, p.name)));
    node.value = app.preset || '';
    return barField('Preset', node, !app.preset);
}

function enginePicker(app) {
    if (ENGINES.length < 2) return null;
    const groups = [...new Set(ENGINES.map(e => e.engine))];
    const node = h('select', { 'aria-label': 'AI engine', disabled: app.busy, onchange: e => remember('engine', e.target.value) },
        groups.map(engine => h('optgroup', { label: engine }, ENGINES.filter(e => e.engine === engine).map(e => h('option', { value: e.id }, nameOf(e.id))))));
    node.value = choice();
    return barField('AI', node);
}

// The frame is created once per app and only its parts are redrawn, so what was typed in the preview survives
let shell = null;
function buildShell(app) {
    const attach = filePicker(ACCEPT.image + ',' + ACCEPT.document, found => uploadFiles(app, found));
    const node = h('div', { class: 'builder' },
        h('div', { class: 'bar' }), h('div', { class: 'switcher seg' }),
        h('div', { class: 'split' },
            h('aside', { class: 'chat' },
                h('div', { class: 'panel-head' }), h('div', { class: 'messages', 'aria-live': 'polite' }),
                h('div', { class: 'composer' },
                    h('textarea', { rows: 2, 'aria-label': 'Message', oninput: e => { app.input = e.target.value; },
                        onpaste: e => { const found = [...e.clipboardData.files]; if (found.length) { e.preventDefault(); uploadFiles(app, found); } },
                        onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(app); } } }),
                    h('div', { class: 'row' }, attach, h('button', { type: 'button', class: 'btn square attach', title: 'Add a screenshot or file', 'aria-label': 'Add a screenshot or file', onclick: () => attach.click() }, '＋'),
                        h('button', { type: 'button', class: 'btn primary square send', 'aria-label': 'Send', onclick: () => submit(app) }, svg('send')))),
                h('div', { class: 'note' }, 'Chats are saved to improve the assistant.')),
            h('section', { class: 'stage' }, h('div', { class: 'tools' }), h('div', { class: 'frame' }), h('div', { class: 'issues', role: 'status' }), h('div', { class: 'brief' }), h('div', { class: 'documents' }), h('div', { class: 'library' }),
                h('button', { type: 'button', class: 'btn reopen desk-only', onclick: () => arrange('collapsed', false) }, svg('chat'), 'Chat'))));
    root.replaceChildren(node);
    return { id: app.id, node };
}
async function submit(app) {
    const text = shell.node.querySelector('.composer textarea').value;
    if (!text.trim() || working(app)) return;
    app.input = '';
    if (!await send(app, text)) { app.input = text; render(); }
}
function arrange(key, value) { remember(key, value); render(); }

function briefCard(app) {
    const exploring = app.phase === 'explore';
    return h('div', { class: 'card' },
        h('h2', null, 'Brief'),
        h('p', { class: 'muted' }, exploring ? 'It fills in as you talk. Edit anything yourself.' : 'What this app was built from.'),
        BRIEF.map(([key, label, placeholder]) => h('label', { class: 'stack' }, label,
            h('textarea', { rows: key === 'notes' ? 3 : 2, value: app.brief?.[key] || '', placeholder, oninput: e => {
                app.brief[key] = e.target.value;
                later('brief' + app.id, async () => { await api('PATCH', '/apps/' + app.id, { brief: app.brief }); });
            } }))),
        exploring && h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', disabled: app.busy || !app.brief.goal?.trim(), onclick: () => startBuilding(app) }, 'Start building'),
            h('span', { class: 'muted' }, 'You can start at any point.')));
}

// What went wrong inside the preview, and a way to have it fixed
function showProblems(app) {
    const box = shell?.id === app.id && shell.node.querySelector('.issues');
    if (!box) return;
    const found = app.problems || [];
    box.hidden = state.view !== 'preview' || app.phase === 'explore' || !found.length;
    if (box.hidden) return;
    box.replaceChildren(
        h('div', { class: 'row between' }, h('strong', null, found.length === 1 ? '1 problem in the preview' : `${found.length} problems in the preview`),
            h('div', { class: 'row' },
                h('button', { type: 'button', class: 'btn primary small', disabled: Boolean(working(app)), onclick: () => send(app, 'The preview shows these errors. Please fix them:\n' + found.map(p => '- ' + p).join('\n')) }, 'Fix with AI'),
                button('Dismiss', () => { app.problems = []; showProblems(app); }, 'small'))),
        h('ul', null, found.map(p => h('li', null, p))));
}

// Shown until building starts: points to the chat, wherever it is
function welcome() {
    const where = layout.collapsed ? 'Open the chat' : `Chat on the ${layout.side === 'right' ? 'right' : 'left'}`;
    return h('div', { class: 'welcome' },
        h('div', { class: 'art', 'aria-hidden': 'true' },
            h('div', { class: 'art-window' }, h('i'), h('i'), h('i'), h('i')),
            h('span', { class: 'art-bubble' }, 'A page to track our runs…'),
            h('span', { class: 'art-spark' }, '✦')),
        h('h2', null, `${where} to shape your app`),
        h('p', { class: 'muted' }, 'Say who it is for and what it should do. The preview appears here once you start building.'));
}

function builder(app) {
    if (shell?.id !== app.id || !shell.node.isConnected) shell = buildShell(app);
    const $ = selector => shell.node.querySelector(selector);
    const exploring = app.phase === 'explore';
    const view = state.view;
    $('.bar').replaceChildren(...[
        iconButton('back', 'All apps', () => { location.hash = ''; }, 'ghost'),
        h('input', { class: 'name', value: app.name, 'aria-label': 'App name', onchange: e => act(app, 'PATCH', '', { name: e.target.value }) }),
        statusPill(app), h('span', { class: 'spacer' }),
        presetPicker(app), enginePicker(app), h('span', { class: 'divider desk-only' }),
        ...(exploring
            ? [h('button', { type: 'button', class: 'btn primary', disabled: app.busy, onclick: () => startBuilding(app) }, 'Start building')]
            : [h('button', { type: 'button', class: 'btn', disabled: app.busy || !app.canUndo, onclick: () => undo(app) }, svg('undo'), 'Undo'),
               h('button', { type: 'button', class: 'btn primary', disabled: app.busy || app.empty, onclick: () => publish(app) }, 'Publish')])
    ].filter(Boolean));
    $('.switcher').replaceChildren(...segment(state.show, [['chat', 'Chat'], ['preview', { docs: 'Documents', brief: 'Brief', uploads: 'Uploads' }[view] || 'Preview']], id => { state.show = id; render(); }).children);
    const split = $('.split');
    split.className = `split${layout.side === 'right' ? ' right' : ''}${layout.collapsed ? ' collapsed' : ''}`;
    split.dataset.show = state.show;
    $('.reopen').hidden = !layout.collapsed;
    $('.panel-head').replaceChildren(h('span', { class: 'label' }, 'Chat'), h('div', { class: 'row desk-only' },
        iconButton('swap', 'Move chat to the other side', () => arrange('side', layout.side === 'right' ? 'left' : 'right'), 'ghost small'),
        iconButton('hide', 'Hide chat', () => arrange('collapsed', true), 'ghost small')));
    const messages = $('.messages');
    messages.replaceChildren(...app.messages.map(m => message(app, m)));
    if (!app.messages.length) messages.replaceChildren(h('div', { class: 'empty' }, 'Tell me what you would like to change.'));
    messages.scrollTop = messages.scrollHeight;
    const box = $('.composer textarea');
    box.disabled = !!app.busy;
    box.placeholder = app.busy ? 'Working on it…' : exploring ? 'Answer, ask, or think out loud…' : 'Say what to change…';
    if (box.value !== (app.input || '')) box.value = app.input || '';
    $('.send').disabled = !!app.busy;
    $('.tools').replaceChildren(...[
        stepper(app),
        h('div', { class: 'row' },
            !exploring && !app.plugin && button('Name the plugin', () => ensureName(app), 'small primary'),
            view === 'preview' && !exploring && segment(state.device, [['desktop', 'Desktop'], ['phone', 'Phone']], id => { state.device = id; remember('device', id); render(); }),
            view === 'preview' && !exploring && !app.empty && iconButton('reload', 'Restart the preview', () => { const f = $('.frame iframe'); app.problems = []; showProblems(app); f.srcdoc = f.srcdoc; }),
            view === 'preview' && !exploring && !app.empty && iconButton('full', 'Full screen', () => $('.frame iframe').requestFullscreen()),
            segment(view, [['preview', 'Preview'], ['brief', 'Brief'], ['docs', 'Documents'], ['uploads', app.uploads?.length ? `Uploads (${app.uploads.length})` : 'Uploads']], id => { state.view = id; render(); }))
    ]);
    const brief = $('.brief');
    brief.hidden = view !== 'brief';
    // Not redrawn while someone is typing in it
    if (!brief.hidden && !(document.activeElement?.tagName === 'TEXTAREA' && brief.contains(document.activeElement))) brief.replaceChildren(briefCard(app));
    const documents = $('.documents');
    documents.hidden = view !== 'docs';
    // Not redrawn while someone is typing in it
    if (!documents.hidden && !(document.activeElement?.tagName === 'TEXTAREA' && documents.contains(document.activeElement))) documents.replaceChildren(docsPanel(app));
    const library = $('.library');
    library.hidden = view !== 'uploads';
    // Not redrawn while someone is typing a note
    if (!library.hidden && !(document.activeElement?.tagName === 'INPUT' && library.contains(document.activeElement))) library.replaceChildren(uploadsPanel(app));
    const frame = $('.frame');
    frame.className = 'frame ' + state.device;
    frame.hidden = view !== 'preview';
    showProblems(app);
    if (exploring) return frame.replaceChildren(welcome());
    if (app.empty) return frame.replaceChildren(h('div', { class: 'empty' }, app.busy ? 'Building your first version…' : 'Nothing to show yet.'));
    const html = previewOf(app);
    if (frame.firstElementChild?.srcdoc === html) return;
    app.problems = [];
    showProblems(app);
    frame.replaceChildren(h('iframe', { sandbox: 'allow-scripts allow-forms', srcdoc: html, title: 'Preview of ' + app.name }));
}
