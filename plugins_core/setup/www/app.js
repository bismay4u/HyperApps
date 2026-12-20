// The frame of all Setup screens: every hidden app is a section
const root = document.getElementById('root');
const nav = h('nav'), main = h('main');
const frames = {};
let sections = [], user;

const grouped = () => Object.entries(sections.reduce((groups, s) => {
    (groups[s.group || 'General'] = groups[s.group || 'General'] || []).push(s);
    return groups;
}, {})).sort(([a], [b]) => a.localeCompare(b));

function home() {
    return h('div', { class: 'home' }, h('div', null,
        h('div', { class: 'page-head' }, h('div', null, h('h1', null, `Welcome, ${user.username}`), h('p', null, 'Manage people, plugins and the platform.'))),
        grouped().map(([group, list]) => [h('h3', null, group), h('div', { class: 'cards' }, list.map(s =>
            h('div', { class: 'card clickable', tabIndex: 0, onclick: () => go(s.folder), onkeydown: e => { if (e.key === 'Enter') go(s.folder); } },
                identity(s.icon || '📦', s.name), h('p', { class: 'muted' }, s.description || ''))))])));
}

const go = folder => { location.hash = folder; };

// Frames are kept, so a section stays as you left it
function show() {
    const folder = location.hash.slice(1);
    const section = sections.find(s => s.folder === folder);
    nav.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.folder === (section?.folder || '')));
    main.querySelector('.home')?.remove();
    Object.values(frames).forEach(f => { f.hidden = true; });
    if (!section) return main.append(home());
    if (!frames[folder]) main.append(frames[folder] = h('iframe', { title: section.name, src: `${section.url}/?token=${encodeURIComponent(TOKEN)}` }));
    frames[folder].hidden = false;
}

const item = (folder, glyph, name) => h('button', { type: 'button', title: name, 'data-folder': folder, onclick: () => go(folder) },
    h('span', { class: 'glyph' }, glyph), h('span', null, name));

attempt(async () => {
    if (!TOKEN) return void (location.href = '/?error=unauthorized');
    user = await request('GET', '/auth/me');
    if (!user.roles.includes('admin')) return void (location.href = '/?error=forbidden');
    sections = (await request('GET', '/getapps')).filter(a => a.hidden && a.folder !== 'setup').sort((a, b) => a.name.localeCompare(b.name));

    nav.append(h('div', { class: 'brand' }, h('span', { class: 'tile' }, icon('sliders')), h('span', null, 'Setup')),
        item('', icon('grid-1x2'), 'Overview'),
        ...grouped().flatMap(([group, list]) => [h('h3', null, group), ...list.map(s => item(s.folder, s.icon || '📦', s.name))]),
        h('footer', null, h('div', null, `Signed in as ${user.username}`), h('a', { href: '/' }, '← Back to Apphub')));
    root.append(nav, main);
    addEventListener('hashchange', show);
    show();
});
