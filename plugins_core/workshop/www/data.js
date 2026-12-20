// What the server knows, and how the page asks for it. Loaded before the screens.
const api = (method, url, body) => request(method, '/api/workshop' + url, body);

let ME = { admin: false }, ENGINES = [], PRESETS = [], DOC_TYPES = [], ROLES = [], TAKEN = [], MODELS = [], RULES = [], PROBLEM = '', SAMPLES = { ideas: [], templates: [] }, LOG = [];
const APPS = [];

async function boot() {
    const data = await api('GET', '/boot');
    ME = { user: data.user, admin: data.admin };
    ({ engines: ENGINES, presets: PRESETS, docTypes: DOC_TYPES, roles: ROLES, taken: TAKEN, problem: PROBLEM, samples: SAMPLES } = data);
    MODELS = data.models || [];
    RULES = data.access || [];
    const known = new Map(APPS.map(a => [a.id, a]));
    APPS.splice(0, APPS.length, ...data.apps.map(a => Object.assign(known.get(a.id) || {}, a)));
}

// Typing is saved a moment after it stops, and always before the next action
const pending = new Map();
function later(key, action) {
    clearTimeout(pending.get(key)?.timer);
    pending.set(key, { action, timer: setTimeout(() => flush(key), 700) });
}
async function flush(only) {
    for (const key of only ? [only] : [...pending.keys()]) {
        const task = pending.get(key);
        if (!task) continue;
        pending.delete(key);
        clearTimeout(task.timer);
        try { await task.action(); } catch (e) { toast(e.message, true); }
    }
}

// Takes the server's copy of an app, keeping anything typed but not yet saved
function use(app, data) {
    const brief = pending.has('brief' + app.id) && app.brief;
    const typed = Object.entries(app.docs || {}).filter(([id]) => pending.has(`doc${app.id}${id}`));
    Object.assign(app, data, { loaded: true });
    if (brief) app.brief = brief;
    typed.forEach(([id, doc]) => { if (app.docs[id]) app.docs[id].text = doc.text; });
    return app;
}

const working = app => app.busy || app.writing?.length;

// Follows a running AI job until it finishes
function follow(app) {
    if (!working(app)) return Promise.resolve();
    return app.following ||= (async () => {
        while (working(app) && APPS.includes(app)) {
            await new Promise(resolve => setTimeout(resolve, 1200));
            try { use(app, await api('GET', '/apps/' + app.id)); render(); }
            catch (e) { console.warn('Workshop: could not refresh', e.message); }
        }
        app.following = null;
        if (app.docError) toast(app.docError, true);
    })();
}

async function loadApp(id) {
    const data = await api('GET', '/apps/' + id);
    let app = APPS.find(a => a.id === id);
    if (!app) APPS.unshift(app = { id });
    use(app, data);
    follow(app);
    return app;
}

// One change to an app: send it, show the answer, then follow any AI work
async function act(app, method, url, body) {
    try {
        await flush();
        const data = await api(method, `/apps/${app.id}${url}`, body);
        use(app, data);
        render();
        follow(app);
        return data;
    } catch (e) {
        toast(e.message, true);
    }
}

// ── Preview ───────────────────────────────────────────────────────────────────
// The sandbox has no storage of its own, so the preview gets one in memory
const STORAGE_SHIM = `<script>for (const n of ['localStorage', 'sessionStorage']) { try { window[n].length; } catch (e) { const m = new Map(); Object.defineProperty(window, n, { value: {
    getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear(), key: i => [...m.keys()][i] ?? null, get length() { return m.size; } } }); } }<\/script>`;

// The sandbox cannot reach the server itself: calls to the app's own service
// are handed to this page, which runs them against the draft
const FETCH_SHIM = origin => `<script>(() => { const real = window.fetch.bind(window), waiting = new Map(); let count = 0;
window.addEventListener('message', e => { const m = e.data; if (e.source !== parent || !m || !waiting.has(m.workshopReply)) return;
    waiting.get(m.workshopReply)(new Response([204, 304].includes(m.status) ? null : m.body, { status: m.status, headers: { 'content-type': m.type } })); waiting.delete(m.workshopReply); });
window.fetch = (input, init = {}) => { let url = String(input && input.url || input); if (url.startsWith('${origin}/')) url = url.slice(${origin.length});
    if (!/^\\/?api\\//.test(url)) return real(input, init);
    return new Promise(done => { const id = ++count; waiting.set(id, done);
        parent.postMessage({ workshopFetch: id, url, method: init.method || input.method || 'GET', body: typeof init.body === 'string' ? init.body : undefined,
            type: new Headers(init.headers || {}).get('content-type') }, '*'); }); }; })();<\/script>`;

window.addEventListener('message', async e => {
    const message = e.data, frame = document.querySelector('.frame iframe');
    if (!message?.workshopFetch || !frame || e.source !== frame.contentWindow) return;
    const app = APPS.find(a => a.id === location.hash.split('/')[1]);
    const reply = (status, body, type = 'application/json') => e.source.postMessage({ workshopReply: message.workshopFetch, status, body, type }, '*');
    const refuse = (status, error) => reply(status, JSON.stringify({ error }));
    if (!app?.plugin) return refuse(409, 'Choose a plugin name first');
    // Only the app's own addresses: the preview never gets to call the rest of the platform
    const url = new URL(String(message.url).replace(/^\/?api\/(undefined|null|srcdoc)?\//, `/api/${app.plugin}/`), location.origin + '/');
    if (url.origin !== location.origin || !url.pathname.startsWith(`/api/${app.plugin}/`)) return refuse(403, 'The preview can only call its own service');
    const base = `/api/workshop/apps/${app.id}/run`;
    const target = new URL(base + url.pathname + url.search, location.origin);
    if (!target.pathname.startsWith(base + '/')) return refuse(403, 'Not allowed');
    try {
        const method = String(message.method).toUpperCase();
        const response = await fetch(target, { method, body: ['GET', 'HEAD'].includes(method) ? undefined : message.body,
            headers: { Authorization: 'Bearer ' + TOKEN, ...(message.type && { 'Content-Type': message.type }) } });
        const body = await response.text();
        if (!response.ok) {
            let why = body;
            try { why = JSON.parse(body).error || body; } catch (e) {}
            report(app, `${method} ${url.pathname} answered ${response.status}: ${String(why).slice(0, 150)}`);
        }
        reply(response.status, body, response.headers.get('content-type') || 'text/plain');
    } catch (error) { refuse(502, error.message); }
});

// Errors inside the preview are reported to the page, which lists them
const REPORT_SHIM = `<script>(() => { const tell = text => parent.postMessage({ workshopError: String(text).slice(0, 300) }, '*');
window.addEventListener('error', e => { if (e.target !== window) return tell('A file or picture could not be loaded: ' + String(e.target.src || e.target.href || '').slice(0, 100));
    tell(e.message + (e.lineno ? ' (line ' + e.lineno + ')' : '')); }, true);
window.addEventListener('unhandledrejection', e => tell((e.reason && e.reason.message) || e.reason));
const log = console.error.bind(console); console.error = (...args) => { tell(args.map(a => (a && a.message) || a).join(' ')); log(...args); }; })();<\/script>`;

function report(app, text) {
    app.problems ||= [];
    if (app.problems.includes(text) || app.problems.length >= 8) return;
    app.problems.push(text);
    showProblems(app);
}

window.addEventListener('message', e => {
    const frame = document.querySelector('.frame iframe');
    if (!e.data?.workshopError || !frame || e.source !== frame.contentWindow) return;
    const app = APPS.find(a => a.id === location.hash.split('/')[1]);
    if (app) report(app, String(e.data.workshopError).slice(0, 300));
});

function previewOf(app) {
    const local = ref => app.files['www/' + ref.replace(/^\.\//, '').split(/[?#]/)[0]];
    let html = app.files['www/index.html'] || '';
    html = html.replace(/<link\b[^>]*?href=["']([^"']+)["'][^>]*>/gi, (tag, href) =>
        /stylesheet/i.test(tag) && local(href) !== undefined ? `<style>${local(href)}</style>` : tag);
    html = html.replace(/(<script\b[^>]*?\ssrc=["'])([^"']+)(["'])/gi, (tag, start, src, end) =>
        local(src) !== undefined ? start + 'data:text/javascript;charset=utf-8,' + encodeURIComponent(local(src)) + end : tag);
    const shims = REPORT_SHIM + STORAGE_SHIM + FETCH_SHIM(location.origin);
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, head => head + shims) : shims + html;
}

// ── Fixed wording of the screens ──
const BRIEF = [
    ['goal', 'Goal', 'What should it help with?'], ['approach', 'Approach', 'How should it work?'], ['users', 'Who uses it', 'People and situation'],
    ['data', 'Data and services', 'What is saved, what it connects to'], ['success', 'How you will know it works', 'What should be better'],
    ['tech', 'Technical details', 'Pages or services, libraries'], ['notes', 'Notes', 'Anything else worth keeping']
];

const BRIEF_FORM = [
    ['goal', 'Goal', 'What should improve, and why now?'], ['users', 'Who uses it', 'For example: 6 researchers, daily'],
    ['approach', 'Must have', 'What it cannot launch without'], ['data', 'Data and services', 'What is saved, what it connects to'],
    ['success', 'How you will know it works', 'For example: every run is recorded the same day']
];
const presetOf = id => PRESETS.find(p => p.id === id);
const latest = id => presetOf(id)?.versions?.at(-1).version || 1;
