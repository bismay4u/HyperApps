const root = document.getElementById('root');
const panel = h('div');
let users = [], apps = [], roles = [], tab = 'Users', search = '';

const ABOUT = {
    admin: 'Full control: Setup, users, plugins, AI, updates and every admin app.',
    developer: 'Builds plugins in DevIDE. DevIDE code runs on the server, so give this only to people you would trust as administrators.',
    user: 'Everyday access to the apps opened to users.'
};
const allRoles = () => [...new Set([...roles.map(r => r.name), ...apps.flatMap(a => a.roles)])];
const about = role => ABOUT[role] || roles.find(r => r.name === role)?.description || 'Custom role.';
const newest = iso => iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';

async function load() {
    [users, apps, roles] = await Promise.all([request('GET', '/users'), request('GET', '/plugin-access'), request('GET', '/roles')]);
    draw();
}

function edit(user) {
    const name = input(user?.username, { readOnly: Boolean(user), autocomplete: 'off' });
    const email = input(user?.email, { type: 'email', placeholder: 'Optional' });
    const password = input('', { type: 'password', autocomplete: 'new-password', placeholder: user ? 'Leave empty to keep' : '' });
    const picker = rolePicker(user ? user.roles : ['user'], allRoles());
    drawer({
        title: user ? user.username : 'New user',
        subtitle: user ? 'Edit account' : 'Create an account',
        content: h('div', null, h('div', { class: 'fields' }, field('Username', name), field('Email', email),
            h('div', { class: 'wide' }, field('Password', password))), h('h3', null, 'Roles'), picker.node),
        actions: [
            user && user.username !== 'admin' ? { text: 'Delete user', kind: 'danger', left: true, run: async () => {
                if (!await ask(`Delete ${user.username}?`, 'This cannot be undone.', 'Delete', true)) return false;
                await request('DELETE', `/users/${user.id}`);
                await load();
            } } : null,
            { text: user ? 'Save changes' : 'Create user', kind: 'primary', run: async () => {
                const body = { email: email.value.trim(), roles: picker.get() };
                if (password.value) body.password = password.value;
                if (user) await request('PUT', `/users/${user.id}`, body);
                else {
                    if (!name.value.trim() || !password.value) throw new Error('Username and password are required');
                    await request('POST', '/users', { ...body, username: name.value.trim() });
                }
                await load();
                toast('User saved');
            } }
        ].filter(Boolean)
    });
}

function members(role) {
    const boxes = users.map(u => ({ user: u, box: h('input', {
        type: 'checkbox', checked: u.roles.includes(role), disabled: role === 'admin' && u.username === 'admin'
    }) }));
    drawer({
        title: `${roleName(role)} members`,
        subtitle: about(role),
        content: h('div', null, boxes.map(b => h('label', { class: 'check' }, b.box, b.user.username,
            h('span', { class: 'muted' }, b.user.email ? ` · ${b.user.email}` : '')))),
        actions: [{ text: 'Save members', kind: 'primary', run: async () => {
            for (const { user, box } of boxes) {
                if (box.checked === user.roles.includes(role)) continue;
                const roles = box.checked ? [...user.roles, role] : user.roles.filter(r => r !== role);
                await request('PUT', `/users/${user.id}`, { roles });
            }
            await load();
            toast('Members updated');
        } }]
    });
}

function createRole() {
    const name = input('', { placeholder: 'e.g. accounts' });
    const description = h('textarea', { rows: 3, placeholder: 'What people with this role do' });
    drawer({
        title: 'New role', subtitle: 'Then give it members, and choose its apps in Access Manager',
        content: h('div', { class: 'fields' }, h('div', { class: 'wide' }, field('Name', name)), h('div', { class: 'wide' }, field('Description', description))),
        actions: [{ text: 'Create role', kind: 'primary', run: async () => {
            await request('POST', '/roles', { name: name.value, description: description.value });
            await load();
            toast('Role created');
        } }]
    });
}

const removeRole = role => attempt(async () => {
    if (!await ask(`Delete the role ${roleName(role)}?`, 'It is removed from every user who has it.', 'Delete', true)) return;
    await request('DELETE', `/roles/${encodeURIComponent(role)}`);
    await load();
    toast('Role deleted');
});

function userList(view) {
    const list = h('div');
    const box = input(search, { type: 'search', placeholder: 'Search by name, email or role', oninput: e => { search = e.target.value; fill(); } });
    const fill = () => list.replaceChildren(dataTable([
        { label: 'User', value: u => identity(u.username.charAt(0).toUpperCase(), u.username, u.email, true) },
        { label: 'Roles', value: u => roleBadges(u.roles, 'No role') },
        { label: 'Created', value: u => newest(u.createdAt) },
        { label: '', end: true, value: u => button('Edit', () => edit(u), 'small') }
    ], users.filter(u => `${u.username} ${u.email} ${u.roles.join(' ')}`.toLowerCase().includes(search.toLowerCase())), 'No matching users', edit));
    view.append(h('div', { class: 'toolbar' }, h('div', { class: 'grow' }, box)), list);
    fill();
}

function accessControl(view) {
    const open = apps.filter(a => !a.roles.length).length;
    view.append(h('div', { class: 'toolbar' }, button('Create role', createRole, 'primary')),
        h('p', { class: 'muted' }, `${open} app(s) are open to everyone. Which roles can open each app is set in Access Manager.`),
        h('div', { class: 'cards' }, allRoles().map(role => {
            const inRole = users.filter(u => u.roles.includes(role));
            const granted = apps.filter(a => a.roles.includes(role));
            return h('div', { class: 'card' },
                h('div', { class: 'row' }, h('h2', null, roleName(role)), badge(BUILTIN_ROLES.includes(role) ? 'Built-in' : 'Custom', BUILTIN_ROLES.includes(role) ? 'brand' : '')),
                h('p', { class: 'muted' }, about(role)),
                h('div', null, h('h3', null, `Members (${inRole.length})`), inRole.length ? inRole.map(u => badge(u.username)) : h('span', { class: 'muted' }, 'No one yet')),
                h('div', null, h('h3', null, `Restricted apps (${granted.length})`), granted.length ? granted.map(a => badge(`${a.icon || ''} ${a.name}`)) : h('span', { class: 'muted' }, 'None')),
                h('div', { class: 'foot row' }, button('Manage members', () => members(role), 'small'),
                    BUILTIN_ROLES.includes(role) ? null : button('Delete role', () => removeRole(role), 'small danger')));
        })));
}

function draw() {
    const pages = { 'Users': userList, 'Access Control': accessControl };
    const view = h('div');
    panel.replaceChildren(h('div', { class: 'tabs', role: 'tablist' }, Object.keys(pages).map(name =>
        h('button', { type: 'button', class: tab === name ? 'on' : '', onclick: () => { tab = name; draw(); } }, name))), view);
    pages[tab](view);
}

root.append(pageHead('User Management', 'Accounts, and what each role may do.',
    button('Add user', () => edit(null), 'primary')), panel);
attempt(load);
