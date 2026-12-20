// Usage of plugins: who opens them and who builds them. Administrators only.
const DAY = /^\d{4}-\d{2}-\d{2}$/;

module.exports = function(basePath, app) {

    app.get(basePath + '/summary', (req, res) => {
        const from = String(req.query.from || ''), to = String(req.query.to || '');
        if (!DAY.test(from) || !DAY.test(to) || from > to || moment(to).diff(from, 'days') > 400) {
            return res.status(400).json({ error: 'Choose a date range of at most 400 days' });
        }
        const rows = Activity.query(from, to);
        const loaded = getPluginList();
        const names = [...new Set([...Object.keys(loaded), ...rows.map(r => r.plugin)])];
        const total = (list, type) => _.sumBy(list.filter(r => r.type === type), 'count');
        const used = list => list.filter(r => r.type === 'view' || r.type === 'api');
        const usersOf = list => _.uniq(list.map(r => r.user));

        const plugins = names.map(folder => {
            const mine = rows.filter(r => r.plugin === folder);
            const config = loaded[folder];
            return {
                plugin: folder,
                name: config?.name || folder,
                type: !config ? 'removed or disabled' : config.core ? 'core' : 'user',
                creator: config?.createdBy || config?.author || '',
                users: usersOf(used(mine)),
                views: total(mine, 'view'),
                calls: total(mine, 'api'),
                editors: usersOf(mine.filter(r => ['create', 'edit', 'import'].includes(r.type))),
                lastUsed: _.max(used(mine).map(r => r.day)) || ''
            };
        });

        const users = Object.entries(_.groupBy(rows, 'user')).map(([user, mine]) => ({
            user,
            plugins: _.uniq(used(mine).map(r => r.plugin)),
            views: total(mine, 'view'),
            calls: total(mine, 'api'),
            created: _.uniq([
                ...mine.filter(r => r.type === 'create' || r.type === 'import').map(r => r.plugin),
                ...Object.keys(loaded).filter(folder => loaded[folder].createdBy === user)
            ]),
            edits: total(mine, 'edit'),
            lastSeen: _.max(mine.map(r => r.day))
        }));

        const daily = _.mapValues(_.groupBy(used(rows), 'day'), list => _.sumBy(list, 'count'));
        res.json({ plugins, users, daily });
    });
};
