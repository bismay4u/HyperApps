const root = document.getElementById('root');
const from = input(daysAgo(29), { type: 'date' }), to = input(today(), { type: 'date' });
const body = h('div');
let data, tab = 'Overview';

const list = values => values.length ? values.map(v => badge(v)) : h('span', { class: 'muted' }, '—');
const count = (label, key) => ({ label, num: true, value: r => fmt(r[key]) });
const total = p => p.views + p.calls;
// Lists become text in the export
const flat = rows => rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Array.isArray(v) ? v.join('; ') : v])));
const exportButton = key => h('div', { class: 'toolbar' }, button('Export CSV', () => downloadCsv(`${key}-${from.value}-${to.value}.csv`, flat(data[key]))));

const card = (title, ...content) => h('div', { class: 'card' }, h('h2', null, title), content);

const pages = {
    'Overview': view => view.append(
        card('Activity per day (pages opened and API calls)', columnChart(dailySeries(from.value, to.value, data.daily))),
        h('div', { class: 'cards wide' },
            card('Most used plugins', barList(data.plugins.filter(total).slice(0, 8).map(p => ({ label: p.name, value: total(p) })))),
            card('Most active users', barList(data.users.filter(total).slice(0, 8).map(u => ({ label: u.user, value: total(u) })))))),
    'Plugins': view => view.append(exportButton('plugins'), dataTable([
        { label: 'Plugin', value: p => identity(p.name.charAt(0).toUpperCase(), p.name, p.creator ? 'by ' + p.creator : '') },
        { filter: true, label: 'Type', value: p => badge(p.type, p.type === 'user' ? 'brand' : '') },
        { label: 'Users', value: p => list(p.users) },
        count('Pages', 'views'), count('API calls', 'calls'),
        { label: 'Edited by', value: p => list(p.editors) },
        { label: 'Last used', value: p => p.lastUsed || h('span', { class: 'muted' }, 'Not used') }
    ], data.plugins, 'No activity in this period')),
    'Users': view => view.append(exportButton('users'), dataTable([
        { label: 'User', value: u => identity(u.user.charAt(0).toUpperCase(), u.user, u.lastSeen ? 'Last seen ' + u.lastSeen : '', true) },
        { label: 'Plugins used', value: u => list(u.plugins) },
        count('Pages', 'views'), count('API calls', 'calls'),
        { label: 'Created', value: u => list(u.created) },
        count('Edits', 'edits')
    ], data.users, 'No activity in this period'))
};

function draw() {
    const used = data.plugins.filter(total);
    const view = h('div');
    body.replaceChildren(stats([
        ['Plugins used', fmt(used.length), `of ${data.plugins.length}`],
        ['Active users', fmt(data.users.filter(u => u.plugins.length && u.user !== 'anonymous').length)],
        ['Pages opened', fmt(data.plugins.reduce((n, p) => n + p.views, 0))],
        ['API calls', fmt(data.plugins.reduce((n, p) => n + p.calls, 0))]
    ]), h('div', { class: 'tabs', role: 'tablist' }, Object.keys(pages).map(name =>
        h('button', { type: 'button', class: tab === name ? 'on' : '', onclick: () => { tab = name; draw(); } }, name))), view);
    pages[tab](view);
}

const load = () => attempt(async () => {
    data = await request('GET', `/api/reports/summary?from=${from.value}&to=${to.value}`);
    data.plugins.sort((a, b) => total(b) - total(a));
    data.users.sort((a, b) => total(b) - total(a));
    draw();
});

const range = days => { from.value = daysAgo(days - 1); to.value = today(); load(); };
from.onchange = to.onchange = load;
root.append(pageHead('Reports', 'Who uses which plugin, and who builds them.'),
    h('div', { class: 'toolbar' }, field('From', from), field('To', to),
        button('7 days', () => range(7)), button('30 days', () => range(30)), button('90 days', () => range(90))),
    body);
load();
