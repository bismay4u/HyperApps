const root = document.getElementById('root');
const listing = h('div');
let apps = [], roles = [], tab = 'Plugins';

async function load() {
    const [access, known] = await Promise.all([request('GET', '/plugin-access'), request('GET', '/roles')]);
    apps = access.sort((a, b) => a.name.localeCompare(b.name));
    roles = [...new Set([...known.map(r => r.name), ...apps.flatMap(a => a.roles)])];
    draw();
}

function edit(app) {
    const picker = rolePicker(app.roles, roles);
    drawer({
        title: app.name,
        subtitle: 'Who can see and open this app',
        content: h('div', null, h('h3', null, 'Allowed roles'), picker.node,
            h('p', { class: 'muted' }, 'Choose no role to make it visible to everyone, including signed-out visitors.')),
        actions: [
            app.overridden ? { text: 'Reset to default', left: true, run: async () => {
                await request('DELETE', `/plugin-access/${encodeURIComponent(app.folder)}`);
                await load();
            } } : null,
            { text: 'Save', kind: 'primary', run: async () => {
                await request('PUT', `/plugin-access/${encodeURIComponent(app.folder)}`, { roles: picker.get() });
                await load();
                toast('Access updated');
            } }
        ].filter(Boolean)
    });
}

function draw() {
    const count = core => apps.filter(a => a.core === core).length;
    const tabBar = h('div', { class: 'tabs', role: 'tablist' }, [['Plugins', false], ['Core', true]].map(([name, core]) =>
        h('button', { type: 'button', class: tab === name ? 'on' : '', onclick: () => { tab = name; draw(); } }, `${name} (${count(core)})`)));
    listing.replaceChildren(tabBar, dataTable([
        { label: 'App', value: a => identity(a.icon || '📦', a.name, a.folder) },
        { filter: true, label: 'Group', value: a => a.group || 'General' },
        { filter: true, label: 'Visible to', value: a => roleBadges(a.roles) },
        { filter: true, label: 'Setting', value: a => a.locked ? badge('Locked to admin', 'warn') : a.overridden ? badge('Custom', 'brand') : h('span', { class: 'muted' }, 'Default') },
        { label: '', end: true, value: a => a.locked ? h('span', { class: 'muted' }, icon('lock-fill'))
            : button('Edit access', () => edit(a), 'small') }
    ], apps.filter(a => a.core === (tab === 'Core')),
    tab === 'Core' ? 'No core apps' : 'No plugins in plugins/ yet', a => { if (!a.locked) edit(a); }));
}

root.append(pageHead('Access Manager', 'Choose which roles can see and open each app. Changes apply at once.'), listing);
attempt(load);
