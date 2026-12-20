const API = '/api/pluginManage';
const root = document.getElementById('root');
const listing = h('div');
let plugins = [], search = '';

const url = (folder, action = '') => `${API}/plugins/${encodeURIComponent(folder)}${action}`;
const size = bytes => fmt(Math.ceil(bytes / 1024)) + ' KB';
const state = p => badge(p.state, p.state === 'enabled' ? 'ok' : p.state === 'disabled' ? '' : 'warn');
const exportPlugin = p => attempt(async () => download(p.folder + '.hyperplugin', await request('GET', url(p.folder, '/export'))));

async function load() {
    plugins = await request('GET', API + '/plugins');
    draw();
}

const toggle = p => attempt(async () => {
    await request('POST', url(p.folder, p.state === 'disabled' ? '/enable' : '/disable'));
    await load();
}, p.state === 'disabled' ? 'Enabled' : 'Disabled');

function view(p) {
    const name = input(p.name), folder = input(p.folder);
    const panel = drawer({
        title: `${p.icon} ${p.name}`,
        subtitle: `/${p.folder}/`,
        content: h('div', null,
            h('p', null, p.description || h('span', { class: 'muted' }, 'No description')),
            h('p', null, state(p), badge(p.service ? 'Has a server part' : 'Pages only'), p.git ? badge('Git') : null, badge(size(p.size))),
            h('p', { class: 'muted' }, `Creator: ${p.creator || '—'} · Roles: ${p.roles.join(', ') || 'public'}`),
            p.ownAI ? h('div', { class: 'notice' }, 'Its server code reads AI keys or calls a provider itself, so AI Manager cannot limit or report that use.') : null,
            h('h3', null, 'Rename'),
            h('div', { class: 'fields' }, field('Display name', name), field('Folder (address)', folder)),
            h('p', { class: 'muted' }, `Renaming the folder changes the address. Code that writes its own name (such as /api/${p.folder}) must be updated by hand.`),
            h('h3', null, `Files (${p.files.length})`), h('pre', null, p.files.join('\n'))),
        actions: [
            { text: 'Delete', kind: 'danger', left: true, run: async () => {
                if (!await ask(`Delete ${p.name}?`, 'It moves to the trash and can be restored from DevIDE.', 'Move to trash', true)) return false;
                await request('DELETE', url(p.folder));
                await load();
            } },
            { text: 'Export', run: () => { exportPlugin(p); return false; } },
            { text: 'Save', kind: 'primary', run: async () => {
                const result = await request('POST', url(p.folder, '/rename'), { name: name.value.trim(), newFolder: folder.value.trim() });
                await load();
                if (result.loadError) { panel.close(); throw new Error('Renamed, but it failed to load: ' + result.loadError); }
                toast('Saved');
            } }
        ]
    });
}

function importPlugin() {
    const file = input('', { type: 'file', accept: '.hyperplugin' });
    const as = input('', { placeholder: 'Keep the original' });
    const replace = h('input', { type: 'checkbox' });
    drawer({
        title: 'Import a plugin',
        subtitle: 'From a .hyperplugin package of another installation',
        content: h('div', null,
            h('div', { class: 'notice' }, 'A plugin runs code on this server, so import only packages you trust. It arrives disabled.'),
            h('div', { class: 'fields' }, h('div', { class: 'wide' }, field('Package file', file)), h('div', { class: 'wide' }, field('Folder name', as))),
            h('label', { class: 'check' }, replace, 'Replace a plugin of the same name (the old one goes to the trash)')),
        actions: [{ text: 'Import', kind: 'primary', run: async () => {
            if (!file.files[0]) throw new Error('Choose a package file');
            const r = await request('POST', `${API}/import?name=${encodeURIComponent(as.value.trim())}&replace=${replace.checked}`, file.files[0]);
            await load();
            toast(`Imported "${r.folder}" (disabled). ${r.aiNote}`);
        } }]
    });
}

function draw() {
    const shown = plugins.filter(p => `${p.name} ${p.folder} ${p.creator}`.toLowerCase().includes(search.toLowerCase()));
    if (!shown.length) return listing.replaceChildren(h('div', { class: 'card' }, empty(plugins.length ? 'No matching plugins' : 'No plugins in plugins/ yet', 'box-seam')));
    listing.replaceChildren(h('div', { class: 'cards' }, shown.map(p => h('div', { class: 'card clickable', tabIndex: 0,
        onclick: e => { if (!e.target.closest('button')) view(p); }, onkeydown: e => { if (e.key === 'Enter') view(p); } },
        identity(p.icon, p.name, `/${p.folder}/`),
        h('p', { class: 'muted' }, p.description || 'No description'),
        h('div', null, state(p), p.ownAI ? badge('Uses AI outside AICore', 'warn') : null, badge(size(p.size)), p.creator ? badge(p.creator) : null),
        h('div', { class: 'foot row' }, button('View', () => view(p), 'small'),
            button(p.state === 'disabled' ? 'Enable' : 'Disable', () => toggle(p), 'small'),
            button('Export', () => exportPlugin(p), 'small'))))));
}

root.append(pageHead('Plugin Manager', 'Plugins you built or installed, from the plugins/ folder.',
    button('Import plugin', importPlugin, 'primary')),
    h('div', { class: 'toolbar' }, h('div', { class: 'grow' },
        input('', { type: 'search', placeholder: 'Search plugins', oninput: e => { search = e.target.value; draw(); } }))),
    listing);
attempt(load);
