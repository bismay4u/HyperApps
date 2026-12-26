const API = '/api/marketplace';
const root = document.getElementById('root');
const PUBLIC_API = location.origin + '/marketplace-api/v1';

const size = bytes => fmt(Math.ceil(bytes / 1024)) + ' KB';
const when = value => value ? new Date(value).toLocaleString() : 'Never';
const statusBadge = s => badge(s, s === 'installed' ? 'ok' : s === 'not installed' ? '' : 'warn');
const check = (text, box) => h('label', { class: 'check' }, box, text);
const checkbox = checked => h('input', { type: 'checkbox', checked });

// ── Browse ────────────────────────────────────────────────────────────────────
async function browse(view) {
    let search = '';
    const listing = h('div', null, h('div', { class: 'card' }, empty('Asking the connected marketplaces…', 'hourglass-split')));
    let markets = [];

    const load = async () => { markets = await request('GET', API + '/remote'); draw(); };

    function installDrawer(market, p) {
        const update = Boolean(p.localFolder);
        const name = input(p.localFolder || p.folder);
        const replace = checkbox(false);
        drawer({
            title: `${p.icon} ${p.name}`,
            subtitle: `From ${market.name}`,
            content: h('div', null,
                h('p', null, p.description || h('span', { class: 'muted' }, 'No description')),
                h('p', null, statusBadge(p.status), badge(p.service ? 'Has a server part' : 'Pages only'), badge(size(p.size)), p.version ? badge('v' + p.version) : null),
                h('p', { class: 'muted' }, `Creator: ${p.creator || '—'}`),
                h('div', { class: 'notice' }, 'A plugin runs code on this server, so install only from marketplaces you trust. It arrives disabled: review it in Plugin Manager, then enable it. Installed npm modules and databases are not included.'),
                h('div', { class: 'fields' }, h('div', { class: 'wide' }, field('Folder name (address)', name))),
                update ? check(`Replace the "${p.localFolder}" here (it goes to the trash, with any data inside its folder)`, replace) : null),
            actions: [{ text: update ? 'Install' : 'Install plugin', kind: 'primary', run: async () => {
                const result = await request('POST', `${API}/remote/${market.id}/${encodeURIComponent(p.folder)}/install`,
                    { name: name.value.trim(), replace: replace.checked });
                toast(`Installed "${result.folder}" (disabled). ${result.aiNote}`);
                await load();
            } }]
        });
    }

    const actionText = s => s === 'not installed' ? 'Install' : s === 'update available' ? 'Update' : s === 'installed' ? 'Reinstall' : 'Review';

    function draw() {
        if (!markets.length) return listing.replaceChildren(h('div', { class: 'card' }, empty('No marketplace is connected yet. Add one in the Connected tab.', 'shop')));
        const problems = markets.filter(m => m.error).map(m => h('div', { class: 'notice bad' }, `${m.name}: ${m.error}`));
        const rows = markets.flatMap(m => m.plugins.map(p => ({ m, p })))
            .filter(({ m, p }) => `${p.name} ${p.folder} ${p.creator} ${m.name} ${p.status}`.toLowerCase().includes(search.toLowerCase()));
        listing.replaceChildren(...problems, rows.length ? h('div', { class: 'cards' }, rows.map(({ m, p }) => h('div', { class: 'card' },
            identity(p.icon, p.name, `/${p.folder}/`),
            h('p', { class: 'muted' }, p.description || 'No description'),
            h('div', null, statusBadge(p.status), badge(m.name, 'brand'), badge(size(p.size))),
            h('div', { class: 'foot row' }, p.status === 'name taken'
                ? h('span', { class: 'muted' }, 'A core plugin has this name')
                : button(actionText(p.status), () => installDrawer(m, p), 'small')))))
            : h('div', { class: 'card' }, empty('No plugins to show', 'box-seam')));
    }

    view.append(h('div', { class: 'toolbar' }, h('div', { class: 'grow' },
        input('', { type: 'search', placeholder: 'Search by name, marketplace or status', oninput: e => { search = e.target.value; draw(); } })),
        button('Refresh', () => attempt(load))), listing);
    await load();
}

// ── Inward ────────────────────────────────────────────────────────────────────
async function connected(view) {
    const list = h('div');
    const load = async () => {
        const rows = await request('GET', API + '/connections');
        list.replaceChildren(dataTable([
            { label: 'Name', value: c => c.name },
            { label: 'Address', value: c => c.url },
            { label: '', end: true, value: c => h('span', { class: 'row' },
                button('Test', () => attempt(async () => {
                    const info = await request('POST', `${API}/connections/${c.id}/test`);
                    toast(`Connected. ${info.plugins} plugins shared.`);
                }), 'small'),
                button('Edit', () => edit(c), 'small')) }
        ], rows, 'No marketplace is connected yet'));
    };

    function edit(c) {
        const name = input(c?.name, { placeholder: 'The host name if empty' });
        const url = input(c?.url, { type: 'url', placeholder: 'https://apps.example.com' });
        const key = input('', { type: 'password', autocomplete: 'off', placeholder: c ? 'Keep the stored key' : 'hak_…' });
        const insecure = h('div', { class: 'notice' }, 'Over http, the key and the plugin code can be read or changed on the way. Use https outside a trusted network.');
        const warn = () => { insecure.hidden = !/^http:\/\/(?!localhost|127\.)/i.test(url.value.trim()); };
        url.addEventListener('input', warn);
        warn();
        drawer({
            title: c ? 'Edit marketplace' : 'Connect a marketplace',
            subtitle: 'Another HyperApps installation, with a key it made for you',
            content: h('div', null, insecure, h('div', { class: 'fields' },
                h('div', { class: 'wide' }, field('Address', url)), h('div', { class: 'wide' }, field('API key', key)), h('div', { class: 'wide' }, field('Name', name)))),
            actions: [
                ...(c ? [{ text: 'Remove', kind: 'danger', left: true, run: async () => {
                    if (!await ask(`Remove ${c.name}?`, 'Plugins already installed from it stay.', 'Remove', true)) return false;
                    await request('DELETE', `${API}/connections/${c.id}`);
                    await load();
                } }] : []),
                { text: c ? 'Save' : 'Connect', kind: 'primary', run: async () => {
                    await request(c ? 'PUT' : 'POST', API + '/connections' + (c ? '/' + c.id : ''),
                        { name: name.value.trim(), url: url.value.trim(), key: key.value.trim() });
                    await load();
                    toast('Connected');
                } }
            ]
        });
    }

    view.append(h('div', { class: 'toolbar' }, button('Connect marketplace', () => edit(), 'primary')), list);
    await load();
}

// ── Outward ───────────────────────────────────────────────────────────────────
function samples(key) {
    const auth = `-H "X-API-Key: ${key}"`;
    return [
        `# Check the key`, `curl ${auth} ${PUBLIC_API}/info`, '',
        `# List the shared plugins`, `curl ${auth} ${PUBLIC_API}/plugins`, '',
        `# One plugin`, `curl ${auth} ${PUBLIC_API}/plugins/FOLDER`, '',
        `# Download it`, `curl ${auth} -o FOLDER.hyperplugin ${PUBLIC_API}/plugins/FOLDER/download`
    ].join('\n');
}

function howTo(key) {
    const text = samples(key || 'YOUR_KEY');
    return h('div', null,
        h('h3', null, 'In another HyperApps'),
        h('p', { class: 'muted' }, `Setup > Marketplace > Connected > Connect marketplace, with the address ${location.origin} and the key.`),
        h('h3', null, 'Endpoints'), h('pre', null, text),
        button('Copy endpoints', () => attempt(() => navigator.clipboard.writeText(text), 'Copied'), 'small'));
}

async function keysTab(view) {
    const list = h('div');
    let shareable = [];
    const load = async () => {
        let keys;
        [keys, shareable] = await Promise.all([request('GET', API + '/keys'), request('GET', API + '/shareable')]);
        const state = k => k.disabled ? 'disabled' : k.expiresAt && k.expiresAt < today() ? 'expired' : 'active';
        list.replaceChildren(dataTable([
            { label: 'Name', value: k => k.name },
            { label: 'Key', value: k => h('code', null, k.hint) },
            { label: 'Shares', value: k => k.plugins === null ? 'All plugins' : k.plugins.join(', ') },
            { label: 'Status', value: k => badge(state(k), state(k) === 'active' ? 'ok' : 'warn') },
            { label: 'Expires', value: k => k.expiresAt || '—' },
            { label: 'Last used', value: k => when(k.lastUsedAt) }
        ], keys, 'No keys yet: nothing is shared', edit));
    };

    function showKey(created) {
        const box = input(created.key, { readOnly: true });
        drawer({
            title: 'Key created',
            subtitle: created.name,
            content: h('div', null,
                h('div', { class: 'notice' }, 'Copy the key now. It is not stored and cannot be shown again.'),
                field('API key', box),
                button('Copy key', () => attempt(() => navigator.clipboard.writeText(created.key), 'Copied'), 'small'),
                howTo(created.key))
        });
    }

    function edit(k) {
        const name = input(k?.name, { placeholder: 'Who is this key for?' });
        const expires = input(k?.expiresAt, { type: 'date' });
        const all = checkbox(k ? k.plugins === null : false);
        const off = checkbox(k?.disabled);
        const picks = shareable.map(p => ({ folder: p.folder, box: checkbox(Boolean(k?.plugins?.includes(p.folder))), text: `${p.icon} ${p.name} (${p.folder})` }));
        const choices = h('div', null, picks.length ? picks.map(p => check(p.text, p.box))
            : h('p', { class: 'muted' }, 'No enabled plugins in plugins/ yet'));
        const sync = () => { choices.hidden = all.checked; };
        all.addEventListener('change', sync);
        sync();
        drawer({
            title: k ? 'Edit key' : 'New key',
            subtitle: 'Lets another installation list and download plugins',
            content: h('div', null,
                h('div', { class: 'notice' }, 'The holder gets the plugin\'s files, including data files kept in its folder. .env files, databases and logs are left out; keys written into code are not.'),
                h('div', { class: 'fields' }, field('Name', name), field('Expires (optional)', expires)),
                k ? check('Disabled', off) : null,
                h('h3', null, 'Plugins shared'),
                check('All plugins, including ones added later', all), choices,
                k ? howTo() : null),
            actions: [
                ...(k ? [{ text: 'Revoke', kind: 'danger', left: true, run: async () => {
                    if (!await ask(`Revoke ${k.name}?`, 'Installations using this key lose access at once.', 'Revoke', true)) return false;
                    await request('DELETE', `${API}/keys/${k.id}`);
                    await load();
                } }] : []),
                { text: k ? 'Save' : 'Create key', kind: 'primary', run: async () => {
                    const body = {
                        name: name.value.trim(), expiresAt: expires.value || null, disabled: off.checked,
                        plugins: all.checked ? null : picks.filter(p => p.box.checked).map(p => p.folder)
                    };
                    const saved = await request(k ? 'PUT' : 'POST', API + '/keys' + (k ? '/' + k.id : ''), body);
                    await load();
                    if (!k) showKey(saved);
                } }
            ]
        });
    }

    view.append(h('div', { class: 'toolbar' }, button('New key', () => edit(), 'primary')), list);
    await load();
}

root.append(pageHead('Marketplace', 'Install plugins from other installations, and share yours with them.'));
tabs(root, { Browse: browse, Connected: connected, 'Shared from here': keysTab });
