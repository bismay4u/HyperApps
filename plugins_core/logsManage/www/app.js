const escHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const control = (id, node) => Object.assign(node, { id });
document.head.append(h('style', null, `
    #output { height: calc(100vh - 260px); min-height: 320px; overflow: auto; background: #0b1020; color: #cbd5e1;
        border-radius: var(--radius); padding: 14px 16px; font: 12.5px/1.6 ui-monospace, Menlo, monospace; box-shadow: var(--shadow); }
    .row-line { display: grid; grid-template-columns: 74px 46px 1fr; gap: 10px; white-space: pre-wrap; word-break: break-word; }
    .row-line:hover { background: rgba(255,255,255,.04); }
    .ts { color: #64748b; } .lv { text-transform: uppercase; font-size: 11px; color: #60a5fa; }
    .warn .lv, .warn .msg { color: #fbbf24; } .error .lv, .error .msg { color: #f87171; } .restart { color: #38bdf8; }`));
document.getElementById('root').append(
    pageHead('Logs', 'Live server output and the files of earlier days.'),
    h('div', { id: 'error', class: 'notice bad', hidden: true }),
    h('div', { class: 'toolbar' },
        field('Day', control('date', select([['', 'Live']]))),
        field('Level', control('level', select([['', 'All levels'], 'log', 'info', 'warn', 'error']))),
        h('div', { class: 'grow' }, field('Search', control('search', input('', { type: 'search', placeholder: 'Filter lines' })))),
        control('pause', button('Pause')), control('clear', button('Clear view')),
        control('download', h('button', { type: 'button', class: 'btn primary', disabled: true, title: 'Pick a day to download its file' }, 'Download'))),
    h('div', { id: 'summary', class: 'muted' }), h('div', { id: 'output' }));

const $ = id => document.getElementById(id);

function showError(msg) {
    $('error').textContent = msg || '';
    $('error').hidden = !msg;
}

const MAX_ROWS = 2000;
let after = 0;
let bootId = null;
let paused = false;
let generation = 0;   // bumps when filters change so stale responses are ignored
let loading = false;

function rowHtml(e) {
    const level = escHtml(e.level);
    return `<div class="row-line ${level}"><span class="ts">${escHtml(new Date(e.ts).toLocaleTimeString([], { hour12: false }))}</span>`
         + `<span class="lv">${level}</span><span class="msg">${escHtml(e.line)}</span></div>`;
}

async function fetchEntries() {
    const gen = generation;
    const date = $('date').value;
    const params = new URLSearchParams({ level: $('level').value, q: $('search').value, limit: MAX_ROWS });
    if (date) params.set('date', date); else params.set('after', after);

    let data = await request('GET', '/api/logsManage/entries?' + params);
    if (gen !== generation) return;

    const out = $('output');
    if (!date && bootId && data.bootId !== bootId) {
        // Server restarted: sequence numbers began again
        bootId = data.bootId;
        after = 0;
        out.insertAdjacentHTML('beforeend', '<div class="restart">— server restarted —</div>');
        return fetchEntries();
    }
    bootId = data.bootId;
    if (!date) after = data.lastSeq || after;

    const follow = out.scrollHeight - out.scrollTop - out.clientHeight < 40;
    out.insertAdjacentHTML('beforeend', data.entries.map(rowHtml).join(''));
    while (out.childElementCount > MAX_ROWS) out.firstElementChild.remove();
    if (follow) out.scrollTop = out.scrollHeight;
    $('summary').textContent = `${out.childElementCount} lines` + (date && data.truncated ? ' (older lines omitted, download for the full file)' : '');
}

async function refresh() {
    if (loading) return;
    loading = true;
    const gen = generation;
    try { await fetchEntries(); showError(); }
    catch(e) { showError(e.message); }
    finally {
        loading = false;
        if (gen !== generation) refresh();
    }
}

function reset() {
    generation++;
    after = 0;
    $('output').innerHTML = '';
    $('summary').textContent = '';
    const date = $('date').value;
    $('pause').disabled = !!date;
    $('download').disabled = !date;
    refresh();
}

async function loadFiles() {
    const files = await request('GET', '/api/logsManage/files');
    const selected = $('date').value;
    $('date').innerHTML = '<option value="">Live</option>' + files.map(f =>
        `<option value="${escHtml(f.date)}">${escHtml(f.date)} (${Math.ceil(f.size / 1024)} KB)</option>`).join('');
    $('date').value = selected;
}

let searchTimer;
$('search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(reset, 300); });
$('level').addEventListener('change', reset);
$('date').addEventListener('change', reset);
$('date').addEventListener('focus', () => loadFiles().catch(e => showError(e.message)));
$('clear').addEventListener('click', () => { $('output').innerHTML = ''; $('summary').textContent = ''; });
$('pause').addEventListener('click', () => {
    paused = !paused;
    $('pause').textContent = paused ? 'Resume' : 'Pause';
});
$('download').addEventListener('click', async () => {
    const date = $('date').value;
    try {
        download(`hyperapps-${date}.jsonl`, await request('GET', '/api/logsManage/download?date=' + encodeURIComponent(date)));
    } catch(e) { showError(e.message); }
});

setInterval(() => {
    if (!paused && !$('date').value && !document.hidden) refresh();
}, 2000);

loadFiles().catch(e => showError(e.message));
refresh();
