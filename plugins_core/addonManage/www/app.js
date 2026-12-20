const root = document.getElementById('root');
const listing = h('div');
const COLORS = ['blue', 'green', 'red', 'yellow', 'orange', 'pink', 'purple', 'indigo', 'teal', 'cyan', 'gray'];
let addons = [], roles = [], groups = [];

async function load() {
    const [all, known, apps] = await Promise.all([request('GET', '/addons/all'), request('GET', '/roles'), request('GET', '/getapps')]);
    addons = all;
    roles = [...new Set([...known.map(r => r.name), ...all.flatMap(a => a.roles || [])])];
    groups = [...new Set([...apps, ...all].map(a => a.group).filter(Boolean))].sort();
    draw();
}

function edit(addon) {
    const f = {
        name: input(addon?.name), url: input(addon?.url, { type: 'url', placeholder: 'https://…' }),
        description: input(addon?.description), icon: input(addon?.icon, { placeholder: '🔗' }),
        color: select(COLORS, addon?.color || 'blue'), group: input(addon?.group, { list: 'groups', placeholder: 'General' })
    };
    const picker = rolePicker(addon?.roles || [], roles);
    drawer({
        title: addon ? addon.name : 'New addon',
        subtitle: 'A link card on the Apphub',
        content: h('div', null, h('datalist', { id: 'groups' }, groups.map(g => h('option', { value: g }))),
            h('div', { class: 'fields' }, field('Name', f.name), field('Group', f.group), h('div', { class: 'wide' }, field('URL', f.url)),
                h('div', { class: 'wide' }, field('Description', f.description)), field('Icon (emoji)', f.icon), field('Color', f.color)),
            h('h3', null, 'Visible to'), picker.node, h('p', { class: 'muted' }, 'No role means everyone.')),
        actions: [
            addon ? { text: 'Delete', kind: 'danger', left: true, run: async () => {
                if (!await ask(`Delete ${addon.name}?`, 'The card is removed from the Apphub.', 'Delete', true)) return false;
                await request('DELETE', `/addons/${addon.id}`);
                await load();
            } } : null,
            { text: addon ? 'Save changes' : 'Add addon', kind: 'primary', run: async () => {
                const body = Object.fromEntries(Object.entries(f).map(([k, n]) => [k, n.value.trim()]));
                body.roles = picker.get();
                if (!body.name) throw new Error('Name is required');
                if (!/^https?:\/\/.+/i.test(body.url)) throw new Error('URL must start with http:// or https://');
                await request(addon ? 'PUT' : 'POST', addon ? `/addons/${addon.id}` : '/addons', body);
                await load();
                toast('Addon saved');
            } }
        ].filter(Boolean)
    });
}

function draw() {
    if (!addons.length) return listing.replaceChildren(h('div', { class: 'card' }, empty('No addons yet. Add a link to show it on the Apphub.', 'puzzle')));
    listing.replaceChildren(h('div', { class: 'cards' }, addons.map(a => h('div', { class: 'card clickable', tabIndex: 0,
        onclick: e => { if (!e.target.closest('a')) edit(a); }, onkeydown: e => { if (e.key === 'Enter') edit(a); } },
        identity(a.icon || '🔗', a.name, a.group || 'General'),
        a.description ? h('p', { class: 'muted' }, a.description) : null,
        /^https?:\/\//i.test(a.url) ? h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer' }, a.url) : h('span', null, a.url),
        h('div', { class: 'foot' }, roleBadges(a.roles))))));
}

root.append(pageHead('Addon Manager', 'External links shown as cards on the Apphub.', button('Add addon', () => edit(null), 'primary')), listing);
attempt(load);
