// Shared helpers of the Setup screens. Content is always added as text nodes, never as HTML.
const TOKEN = new URLSearchParams(location.search).get('token') || localStorage.getItem('auth_token');

async function request(method, url, body) {
    const headers = { Authorization: 'Bearer ' + TOKEN };
    const raw = body instanceof Blob;
    if (body !== undefined) headers['Content-Type'] = raw ? 'application/octet-stream' : 'application/json';
    const res = await fetch(url, { method, headers, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    if (res.status === 401) location.href = '/?error=unauthorized';
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
    return (res.headers.get('content-type') || '').includes('json') ? res.json() : res.blob();
}

function h(tag, props, ...children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([key, value]) => {
        if (value === undefined || value === null || value === false) return;
        if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
        else if (key === 'class') node.className = value;
        else if (key !== 'list' && key in node) node[key] = value;
        else node.setAttribute(key, value);
    });
    node.append(...children.flat(Infinity).filter(c => c !== null && c !== undefined && c !== false));
    return node;
}

function toast(message, isError) {
    const box = document.getElementById('toast') || document.body.appendChild(h('div', { id: 'toast' }));
    box.textContent = message;
    box.className = isError ? 'error' : '';
    box.style.display = 'block';
    clearTimeout(box.timer);
    box.timer = setTimeout(() => { box.style.display = 'none'; }, isError ? 8000 : 3000);
}

// Runs an action and reports its error instead of losing it
const attempt = async (action, done) => {
    try { await action(); if (done) toast(done); }
    catch (e) { toast(e.message, true); }
};

const field = (label, input) => h('label', null, label, input);
const input = (value, props) => h('input', { value: value ?? '', ...props });
const select = (options, value, props) => {
    const node = h('select', props, options.map(o => {
        const [id, text] = Array.isArray(o) ? o : [o, o];
        return h('option', { value: id }, text);
    }));
    if (value !== undefined) node.value = value;
    return node;
};
const button = (text, onclick, cls = '') => h('button', { type: 'button', class: 'btn ' + cls, onclick }, text);

function download(name, blob) {
    const link = h('a', { href: URL.createObjectURL(blob), download: name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// A leading quote stops spreadsheets from running a cell as a formula
const csvCell = v => `"${String(v ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
const downloadCsv = (name, rows) => rows.length && download(name, new Blob(
    [[Object.keys(rows[0]), ...rows.map(Object.values)].map(r => r.map(csvCell).join(',')).join('\n')], { type: 'text/csv' }));

const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = n => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const fmt = n => Number(n || 0).toLocaleString();
const usd = n => '$' + Number(n || 0).toFixed(n && n < 1 ? 4 : 2);

function tabs(root, pages) {
    const bar = h('div', { class: 'tabs', role: 'tablist' }), view = h('div');
    const show = name => {
        [...bar.children].forEach(b => b.classList.toggle('on', b.textContent === name));
        view.replaceChildren();
        attempt(() => pages[name](view));
    };
    bar.append(...Object.keys(pages).map(name => h('button', { type: 'button', onclick: () => show(name) }, name)));
    root.append(bar, view);
    show(Object.keys(pages)[0]);
}

// ── Page furniture ────────────────────────────────────────────────────────────
document.head.append(h('link', { rel: 'stylesheet', href: 'https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.2/font/bootstrap-icons.css' }));

const icon = name => h('i', { class: 'bi bi-' + name });
const badge = (text, kind = '') => h('span', { class: 'badge ' + kind }, text);
const identity = (tile, title, sub, round) => h('div', { class: 'identity' },
    h('span', { class: 'tile' + (round ? ' round' : '') }, tile),
    h('div', null, h('strong', null, title), sub ? h('small', { title: typeof sub === 'string' ? sub : '' }, sub) : null));
const empty = (text, glyph = 'inbox') => h('div', { class: 'empty' }, icon(glyph), text);

function pageHead(title, subtitle, ...actions) {
    return h('div', { class: 'page-head' }, h('div', null, h('h1', null, title), h('p', null, subtitle)),
        h('div', { class: 'actions' }, actions,
            window === window.top ? h('a', { class: 'btn', href: '/' }, icon('arrow-left'), 'Home') : null));
}

// Table inside a card, with a search box. columns: [{ label, value, num, end, filter }]
// "filter: true" adds a dropdown of the values found in that column.
const tableFilters = {}; // kept per table, so a redraw after an edit does not reset them
function dataTable(columns, rows, emptyText, onRow) {
    if (!rows.length) return h('div', { class: 'card' }, empty(emptyText || 'Nothing to show yet'));
    const cls = c => c.num ? 'num' : c.end ? 'end' : '';
    const state = tableFilters[columns.map(c => c.label).join('|')] ||= { search: '', picked: {} };
    const lines = rows.map(row => {
        const cells = columns.map(c => h('td', { class: cls(c) }, c.value(row)));
        const node = h('tr', {
            class: onRow ? 'clickable' : '',
            onclick: onRow ? e => { if (!e.target.closest('button, a, input')) onRow(row); } : null
        }, cells);
        // A cell with several badges (roles, say) holds several values
        const values = cells.map(td => {
            const badges = [...td.querySelectorAll('.badge')];
            return (badges.length ? badges : [td]).map(n => n.textContent.trim());
        });
        // Columns without a label hold buttons, which are not searched
        const text = values.filter((v, i) => columns[i].label).flat().join(' ').toLowerCase();
        return { node, values, text };
    });
    const body = h('tbody'), none = empty('No matching rows', 'search'), count = h('span', { class: 'muted' });
    const picks = columns.map((c, i) => {
        if (!c.filter) return null;
        const options = [...new Set(lines.flatMap(l => l.values[i]))].filter(v => v && v !== '—').sort();
        if (!options.includes(state.picked[c.label])) delete state.picked[c.label];
        return select([['', `${c.label}: all`], ...options], state.picked[c.label] || '', {
            'aria-label': 'Filter by ' + c.label,
            onchange: e => { state.picked[c.label] = e.target.value; apply(); }
        });
    });
    const apply = () => {
        const term = state.search.trim().toLowerCase();
        const shown = lines.filter(l => l.text.includes(term) &&
            columns.every((c, i) => !state.picked[c.label] || l.values[i].includes(state.picked[c.label])));
        body.replaceChildren(...shown.map(l => l.node));
        none.hidden = shown.length > 0;
        count.textContent = shown.length === lines.length ? `${lines.length} rows` : `${shown.length} of ${lines.length} rows`;
    };
    const search = input(state.search, { type: 'search', class: 'grow', placeholder: 'Search', 'aria-label': 'Search this table',
        oninput: e => { state.search = e.target.value; apply(); } });
    apply();
    return h('div', { class: 'card flush' }, h('div', { class: 'table-filters' }, search, picks, count),
        h('div', { class: 'table-wrap' }, h('table', null,
            h('thead', null, h('tr', null, columns.map(c => h('th', { class: cls(c) }, c.label)))), body)),
        none);
}

const stats = list => h('div', { class: 'stats' }, list.map(([label, value, note]) =>
    h('div', { class: 'stat' }, label, h('b', null, value), note ? h('small', null, note) : null)));

// ── Drawer and dialog ─────────────────────────────────────────────────────────
// actions: [{ text, run, kind, left }]. The drawer closes unless run() returns false;
// an error is shown and the drawer stays open.
function drawer({ title, subtitle, content, actions = [], onClose }) {
    const opener = document.activeElement;
    const error = h('div', { class: 'notice bad', hidden: true });
    const body = h('div', { class: 'body' }, error, content);
    const close = () => { overlay.remove(); document.removeEventListener('keydown', onKey); opener?.focus?.(); onClose?.(); };
    const onKey = e => { if (e.key === 'Escape' && !document.querySelector('.dialog')) close(); };
    const act = a => button(a.text, async event => {
        const node = event.currentTarget;
        node.disabled = true;
        error.hidden = true;
        try { if (await a.run() !== false) close(); }
        catch (e) { error.textContent = e.message; error.hidden = false; body.scrollTop = 0; }
        finally { node.disabled = false; }
    }, `${a.kind || ''}${a.left ? ' left' : ''}`);
    const panel = h('aside', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabIndex: -1 },
        h('header', null, h('div', null, h('h2', null, title), subtitle ? h('div', { class: 'muted' }, subtitle) : null),
            h('button', { class: 'close', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('x-lg'))),
        body,
        actions.length ? h('footer', null, actions.map(act)) : null);
    const overlay = h('div', { class: 'overlay', onmousedown: e => { if (e.target === overlay) close(); } }, panel);
    document.body.append(overlay);
    document.addEventListener('keydown', onKey);
    panel.focus();
    return { close, body };
}

function ask(title, message, confirmText = 'Confirm', danger = false) {
    return new Promise(resolve => {
        const done = answer => { overlay.remove(); resolve(answer); };
        const overlay = h('div', { class: 'overlay', onkeydown: e => { if (e.key === 'Escape') done(false); } },
            h('div', { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true' }, h('h2', null, title), h('p', { class: 'muted' }, message),
                h('div', { class: 'row' }, button('Cancel', () => done(false)),
                    button(confirmText, () => done(true), danger ? 'danger solid' : 'primary'))));
        document.body.append(overlay);
        overlay.querySelector('button').focus();
    });
}

// ── Roles ─────────────────────────────────────────────────────────────────────
const BUILTIN_ROLES = ['user', 'developer', 'admin'];
const roleName = role => role.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
const roleBadges = (roles, none = 'Everyone') => roles?.length
    ? roles.map(r => badge(roleName(r), r === 'admin' ? 'brand' : r === 'developer' ? 'ok' : ''))
    : h('span', { class: 'muted' }, none);

// Chips to pick roles, with a box to add a custom one
function rolePicker(selected = [], known = []) {
    const chosen = new Set(selected);
    const all = [...new Set([...BUILTIN_ROLES, ...known, ...selected])];
    const chips = h('div', { class: 'chips' });
    const draw = () => chips.replaceChildren(...all.map(role => h('button', {
        type: 'button', class: 'chip' + (chosen.has(role) ? ' on' : ''), 'aria-pressed': String(chosen.has(role)),
        onclick: () => { chosen.has(role) ? chosen.delete(role) : chosen.add(role); draw(); }
    }, roleName(role))));
    const custom = input('', { placeholder: 'Add a custom role and press Enter', onkeydown: e => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const role = e.target.value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
        if (!role) return;
        if (!all.includes(role)) all.push(role);
        chosen.add(role);
        e.target.value = '';
        draw();
    } });
    draw();
    return { node: h('div', null, chips, custom), get: () => [...chosen] };
}

// ── Charts ────────────────────────────────────────────────────────────────────
function tooltip(node, text) {
    let tip;
    node.addEventListener('mousemove', e => {
        tip = tip || document.body.appendChild(h('div', { class: 'tip' }, text));
        tip.style.left = Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8) + 'px';
        tip.style.top = (e.clientY - 34) + 'px';
    });
    node.addEventListener('mouseleave', () => { tip?.remove(); tip = null; });
    return node;
}

// points: [{ label, value }]
function columnChart(points, format = fmt) {
    const max = Math.max(...points.map(p => p.value), 0) || 1;
    return h('div', null,
        h('div', { class: 'muted' }, 'Peak ' + format(Math.max(...points.map(p => p.value), 0))),
        h('div', { class: 'columns', role: 'img', 'aria-label': 'Daily values' }, points.map(p => tooltip(h('div', null,
            h('span', { style: `height:${p.value ? Math.max(2, p.value / max * 100) : 0}%` })), `${p.label}: ${format(p.value)}`))),
        h('div', { class: 'axis' }, h('span', null, points[0]?.label), h('span', null, points.at(-1)?.label)));
}

function barList(points, format = fmt) {
    if (!points.length) return empty('No data in this period', 'bar-chart');
    const max = Math.max(...points.map(p => p.value), 0) || 1;
    return h('div', null, points.map(p => tooltip(h('div', { class: 'hbar' }, h('span', null, p.label),
        h('span', null, h('i', { style: `width:${p.value / max * 100}%` })), h('span', null, format(p.value))),
        `${p.label}: ${format(p.value)}`)));
}

// Every day from "from" to "to", zero where there is nothing
function dailySeries(from, to, totals) {
    const out = [];
    for (let t = Date.parse(from); t <= Date.parse(to); t += 864e5) {
        const day = new Date(t).toISOString().slice(0, 10);
        out.push({ label: day, value: totals[day] || 0 });
    }
    return out;
}
