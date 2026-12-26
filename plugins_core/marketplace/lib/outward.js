// The API other installations call. It is outside /api/marketplace, which needs
// an administrator's sign-in: here an API key is the only way in.
const keys = require('./keys');
const { describe } = require('./catalog');
const { fail, pack } = PluginPackages;

const BASE = '/marketplace-api/v1';

module.exports = function(app) {

    const handle = fn => (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        try {
            const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
            const key = keys.verify(req.headers['x-api-key'] || bearer);
            if (!key) return res.status(401).json({ error: 'Missing, wrong, expired or disabled API key' });
            const result = fn(req, res, key);
            if (!res.headersSent) res.json(result);
        } catch (e) {
            if (!e.status) console.error('Marketplace request failed :', e);
            res.status(e.status || 500).json({ error: e.status ? e.message : 'The request failed' });
        }
    };

    // A plugin outside the key's list looks the same as one that does not exist
    const shared = (req, key) => {
        if (!keys.allowed(key).includes(req.params.folder)) throw fail('Plugin not found', 404);
        return req.params.folder;
    };

    app.get(BASE + '/info', handle((req, res, key) => ({ api: 'hyperapps-marketplace/1', key: key.name, plugins: keys.allowed(key).length })));
    app.get(BASE + '/plugins', handle((req, res, key) => keys.allowed(key).map(describe).filter(Boolean)));
    app.get(BASE + '/plugins/:folder', handle((req, res, key) => {
        const plugin = describe(shared(req, key));
        if (!plugin) throw fail('This plugin is too large to share', 413);
        return plugin;
    }));
    app.get(BASE + '/plugins/:folder/download', handle((req, res, key) => {
        const folder = shared(req, key);
        const bundle = pack(folder);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${folder}.hyperplugin"`);
        res.send(bundle);
        console.log(`[marketplace] "${folder}" downloaded with key "${key.name}"`);
    }));
};
