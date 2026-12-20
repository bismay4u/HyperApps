// Admin screens: the build log, and the presets whose prompts it helps improve.
const outcomeOf = r => r.failed ? ['Failed', 'bad'] : r.wrong ? ['Marked wrong', 'bad'] : r.undone ? ['Undone', 'warn'] : r.edited ? ['Edited by hand', 'warn'] : r.published ? ['Published', 'ok'] : ['Open', ''];
const corrected = r => r.failed || r.wrong || r.undone || r.edited;
const share = (rows, test) => rows.length ? Math.round(rows.filter(test).length * 100 / rows.length) + '%' : '–';
const stat = (value, label) => h('div', { class: 'card' }, h('b', null, value), h('span', { class: 'muted' }, label));
const filters = { preset: '', engine: '', only: false };

const presetName = r => presetOf(r.preset)?.name || r.preset;
const when = r => new Date(r.ts).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

function detail(r) {
    const version = presetOf(r.preset)?.versions.find(v => v.version === r.version);
    const rows = [['When', when(r)], ['Stage', r.stage || 'Build'], ['User', r.user], ['App', r.app], ['AI', r.engine], ['Preset', `${presetName(r)}, prompt v${r.version}`], r.cost && ['Cost', usd(r.cost)], r.tokens && ['Tokens', `${r.tokens.in.toLocaleString()} in (${r.tokens.cached.toLocaleString()} from cache, ${r.tokens.written.toLocaleString()} saved to it), ${r.tokens.out.toLocaleString()} out`],
        ['Asked', r.asked], ['Reply', r.reply || '…'], ['Outcome', outcomeOf(r)[0]], r.wrong && ['Feedback', [r.wrong.reason, r.wrong.note].filter(Boolean).join(': ')],
        r.correctionOf && ['Corrects', '#' + r.correctionOf], version && ['Prompt', version.prompt]].filter(Boolean);
    modal(h('h2', null, 'Turn #' + r.id), h('dl', null, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)])),
        h('div', { class: 'row end' }, button('Close', () => dialog.close())));
}

function buildLog() {
    const rows = LOG.filter(r => (!filters.preset || r.preset === filters.preset) && (!filters.engine || r.engine === filters.engine) && (!filters.only || corrected(r))).reverse();
    const choose = (key, label, options) => {
        const node = h('select', { 'aria-label': label, onchange: e => { filters[key] = e.target.value; render(); } }, options.map(([id, text]) => h('option', { value: id }, text)));
        node.value = filters[key];
        return node;
    };
    return [nav('log'), h('main', { class: 'page wide' },
        h('div', { class: 'head' }, h('div', null, h('h1', null, 'Build log'), h('p', { class: 'muted' }, 'Every message, what the AI did, and where people had to correct it.')),
            button('Export JSON', () => download('workshop-log.json', new Blob([JSON.stringify({ turns: rows, presets: PRESETS }, null, 2)], { type: 'application/json' })))),
        h('div', { class: 'stats' }, stat(rows.length, 'turns'), stat(share(rows, corrected), 'needed correcting'), stat(share(rows, r => r.published), 'published'), stat(rows.filter(r => r.correctionOf).length, 'follow-up corrections')),
        h('div', { class: 'row', style: 'margin-bottom:12px' },
            choose('preset', 'Preset', [['', 'All presets'], ...PRESETS.map(p => [p.id, p.name])]),
            choose('engine', 'AI', [['', 'All AI'], ...[...new Set(LOG.map(r => r.engine))].map(e => [e, e])]),
            h('label', { class: 'chip' }, h('input', { type: 'checkbox', checked: filters.only, onchange: e => { filters.only = e.target.checked; render(); } }), ' Only corrections')),
        h('div', { class: 'card table' }, h('table', null,
            h('thead', null, h('tr', null, ['#', 'When', 'User · app', 'Stage', 'Asked', 'Preset', 'AI', 'Tokens in / out', 'Outcome'].map(t => h('th', null, t)))),
            h('tbody', null, rows.map(r => h('tr', { tabIndex: 0, onclick: () => detail(r), onkeydown: e => { if (e.key === 'Enter') detail(r); } },
                h('td', null, r.id), h('td', { class: 'muted' }, when(r)), h('td', null, r.user, h('div', { class: 'muted' }, r.app)),
                h('td', null, r.stage || 'Build'),
                h('td', { class: 'said' }, r.asked, r.correctionOf && h('div', { class: 'muted' }, 'corrects #' + r.correctionOf)),
                h('td', null, `${presetName(r)} v${r.version}`), h('td', null, r.engine), h('td', { class: 'muted' }, r.tokens ? `${r.tokens.in.toLocaleString()} / ${r.tokens.out.toLocaleString()}` : '–'), h('td', null, pill(...outcomeOf(r)))))))))];
}

function presetsPage() {
    const current = presetOf(state.editing) || PRESETS[0];
    const last = current.versions.at(-1);
    const name = h('input', { value: current.name });
    const prompt = h('textarea', { rows: 10, value: last.prompt });
    const note = h('input', { placeholder: 'Why are you changing it?' });
    const store = async body => {
        try {
            const done = await api('POST', '/presets', body);
            PRESETS = done.presets;
            state.editing = done.id;
            render();
            toast('Saved');
        } catch (e) { toast(e.message, true); }
    };
    const save = () => store({ id: current.id, name: name.value, hint: current.hint, prompt: prompt.value, note: note.value });
    return [nav('presets'), h('main', { class: 'page wide' },
        setupTabs('presets'),
        h('div', { class: 'head' }, h('div', null, h('h1', null, 'Presets'), h('p', { class: 'muted' }, 'The preset a user picks decides the system prompt. Each change is kept as a new version.')),
            button('New preset', () => store({ name: 'New preset', prompt: 'You build small web apps for people who do not code.' }))),
        h('div', { class: 'two' },
            h('div', { class: 'list' }, PRESETS.map(p => h('button', { type: 'button', class: p === current ? 'on' : '', style: tint(p.id), onclick: () => { state.editing = p.id; render(); } },
                h('strong', null, p.name), h('small', null, `v${latest(p.id)} · ${share(LOG.filter(r => r.preset === p.id), corrected)} corrected`)))),
            h('div', { class: 'card editor' },
                h('label', { class: 'stack' }, 'Name', name), h('label', { class: 'stack' }, 'System prompt', prompt), h('label', { class: 'stack' }, 'Change note', note),
                h('div', { class: 'row' }, button('Save new version', save, 'primary'), button('See its corrections', () => { Object.assign(filters, { preset: current.id, engine: '', only: true }); location.hash = 'log'; })),
                referencesSection(current.id),
                h('table', null, h('thead', null, h('tr', null, ['Version', 'Change', 'Turns', 'Corrected'].map(t => h('th', null, t)))),
                    h('tbody', null, [...current.versions].reverse().map(v => {
                        const used = LOG.filter(r => r.preset === current.id && r.version === v.version);
                        return h('tr', { onclick: () => { prompt.value = v.prompt; toast(`Showing the prompt of v${v.version}`); } },
                            h('td', null, 'v' + v.version), h('td', null, v.note || '–'), h('td', null, used.length), h('td', null, share(used, corrected)));
                    }))))))];
}

// Which AI each role may use. The server enforces it.
function accessPage() {
    const rule = role => RULES.find(r => r.role === role) || { role, models: [] };
    const rows = [...new Set([...ROLES, ...RULES.map(r => r.role)])].map(role => {
        const boxes = MODELS.map(m => [m, h('input', { type: 'checkbox', checked: rule(role).models.includes(m.id) })]);
        const first = h('select', { 'aria-label': 'Default for ' + role }, MODELS.map(m => h('option', { value: m.id }, m.label)));
        first.value = rule(role).models[0] || MODELS[0]?.id;
        const models = () => boxes.filter(([, box]) => box.checked).map(([m]) => m.id).sort((a, b) => (b === first.value) - (a === first.value));
        return { role, models, node: h('tr', null, h('td', null, role), h('td', null, h('div', { class: 'row' }, boxes.map(([m, box]) => h('label', { class: 'chip' }, box, ' ' + m.label)))), h('td', null, first)) };
    });
    const extra = h('input', { placeholder: 'For example developer2', 'aria-label': 'New role' });
    const save = async () => {
        try {
            RULES = (await api('PUT', '/access', { rules: rows.map(r => ({ role: r.role, models: r.models() })) })).access;
            await boot();
            render();
            toast('Saved');
        } catch (e) { toast(e.message, true); }
    };
    return [nav('access'), h('main', { class: 'page wide' },
        h('div', { class: 'head' }, h('div', null, h('h1', null, 'AI access'), h('p', { class: 'muted' }, 'Who may use which AI. The picker appears only for someone with more than one. A role with nothing ticked gets the default model; administrators get every model.'))),
        MODELS.length ? h('div', { class: 'card table' },
            h('table', null, h('thead', null, h('tr', null, ['Role', 'May use', 'Default'].map(t => h('th', null, t)))), h('tbody', null, rows.map(r => r.node))),
            h('div', { class: 'row' }, extra, button('Add role', () => { const role = extra.value.trim(); if (/^[a-zA-Z0-9_-]+$/.test(role)) { ROLES.push(role); render(); } }), button('Save', save, 'primary')))
            : h('div', { class: 'problem' }, 'Add a profile for "workshop" in Setup > AI Manager first, with the models people may use.'))];
}

// What the start screen offers, each under a preset. Both pages edit one copy, saved together.
function setupPage(active, title, hint, body) {
    const draft = state.samples ||= structuredClone(SAMPLES);
    const text = (item, key, props) => h('input', { value: item[key] || '', oninput: e => { item[key] = e.target.value; }, ...props });
    const under = item => {
        const node = h('select', { 'aria-label': 'Preset', onchange: e => { item.preset = e.target.value; } }, PRESETS.map(p => h('option', { value: p.id }, p.name)));
        node.value = item.preset;
        return node;
    };
    const save = async () => {
        try {
            SAMPLES = (await api('PUT', '/samples', draft)).samples;
            state.samples = null;
            render();
            toast('Saved');
        } catch (e) { toast(e.message, true); }
    };
    return [nav(active), h('main', { class: 'page wide' },
        setupTabs(active),
        h('div', { class: 'head' }, h('div', null, h('h1', null, title), h('p', { class: 'muted' }, hint + ' Nothing changes for people until you save.')),
            button('Save', save, 'primary')),
        h('div', { class: 'card editor' }, body(draft, text, under)))];
}

const samplesPage = () => setupPage('samples', 'Samples', 'Short ideas under the description box. People see the ideas of the preset they chose.', (draft, text, under) => [
    draft.ideas.map(item => h('div', { class: 'sample' }, text(item, 'text', { 'aria-label': 'Idea', placeholder: 'For example: track experiment results', maxLength: 120 }), under(item),
        iconButton('trash', 'Remove idea', () => { draft.ideas.splice(draft.ideas.indexOf(item), 1); render(); }, 'small'))),
    h('div', null, button('Add idea', () => { draft.ideas.push({ preset: PRESETS[0]?.id, text: '' }); render(); }, 'small'))]);

const templatesPage = () => setupPage('templates', 'Templates', 'A template fills in the brief.', (draft, text, under) => [
    draft.templates.map(item => h('details', { class: 'template', open: !!item.open, ontoggle: e => { item.open = e.target.open; } },
        h('summary', null, item.name || 'New template'),
        h('div', { class: 'editor' },
            [['name', 'Name'], ['hint', 'Short description'], ['goal', 'Goal'], ['approach', 'Must have'], ['data', 'Data and services']].map(([key, label]) => h('label', { class: 'stack' }, label, text(item, key))),
            h('label', { class: 'stack' }, 'Preset', under(item)),
            h('div', null, button('Remove template', () => { draft.templates.splice(draft.templates.indexOf(item), 1); render(); }, 'small'))))),
    h('div', null, button('Add template', () => { draft.templates.push({ preset: PRESETS[0]?.id, name: '', goal: '', open: true }); render(); }, 'small'))]);

// Files and web pages the AI reads with a preset. Redrawn alone, so unsaved
// changes to the prompt above are not lost.
function referencesSection(presetId) {
    const box = h('div', { class: 'editor references' });
    let busy = false;
    const url = h('input', { type: 'url', placeholder: 'https://…', 'aria-label': 'Link to fetch', onkeydown: e => { if (e.key === 'Enter') addLink(); } });
    const run = async (method, path, body, done) => {
        if (busy) return false;
        busy = true;
        draw();
        let ok = false;
        try {
            PRESETS = (await api(method, `/presets/${presetId}${path}`, body)).presets;
            ok = true;
            if (done) toast(done);
        } catch (e) { toast(e.message, true); }
        busy = false;
        draw();
        return ok;
    };
    const addLink = async () => {
        const address = url.value.trim();
        if (address && await run('POST', '/links', { url: address }, 'Fetched and saved')) url.value = '';
    };
    const picker = filePicker('.txt,.md,.markdown', async found => {
        for (const file of found) await run('POST', '/files?name=' + encodeURIComponent(file.name), new Blob([file], { type: 'application/octet-stream' }), file.name + ' added');
    });
    const view = async item => {
        try {
            const { text } = await api('GET', `/presets/${presetId}/references/${item.id}`);
            modal(h('h2', null, item.name), h('textarea', { rows: 18, readOnly: true, value: text, 'aria-label': 'Stored text' }),
                h('div', { class: 'row end' }, button('Close', () => dialog.close(), 'primary')));
        } catch (e) { toast(e.message, true); }
    };
    function draw() {
        const items = presetOf(presetId)?.references || [];
        const total = items.reduce((sum, r) => sum + r.chars, 0);
        box.replaceChildren(
            h('h2', null, 'Reference material'),
            h('p', { class: 'muted' }, 'Text the AI reads with every request under this preset: standards, wording, facts. A link is fetched once and kept; use Fetch again when the page changes.'),
            ...items.map(item => h('div', { class: 'reference' },
                h('div', null, h('strong', null, item.url || item.name),
                    h('small', { class: 'muted' }, `${item.kind === 'link' ? 'Link' : 'File'} · ${item.chars.toLocaleString()} characters · ${new Date(item.added).toLocaleDateString()}`)),
                h('div', { class: 'row' }, button('View', () => view(item), 'small'),
                    item.kind === 'link' && button('Fetch again', () => run('POST', `/references/${item.id}/refresh`, undefined, 'Updated'), 'small'),
                    iconButton('trash', 'Remove ' + item.name, () => run('DELETE', '/references/' + item.id), 'small')))),
            total > 60000 && h('p', { class: 'problem' }, `Only the first 60,000 characters reach the AI; there are ${total.toLocaleString()}.`),
            h('div', { class: 'row' }, button('Add .txt or .md file', () => picker.click(), 'small'), picker),
            h('div', { class: 'link-add' }, url, button(busy ? 'Working…' : 'Fetch link', addLink, 'small')));
    }
    draw();
    return box;
}
