// Plugin sharing between installations. Outward: keys for others to use here.
// Inward: other installations this one installs from.
const keys = require('./lib/keys');
const inward = require('./lib/inward');
const outward = require('./lib/outward');
const { describe } = require('./lib/catalog');
const { listFolders } = PluginPackages;

module.exports = function(basePath, app) {

    outward(app); // API key access

    // Everything below is under basePath: the plugin is hidden, so administrators only
    const handle = fn => async (req, res) => {
        try { res.json(await fn(req) || { ok: true }); }
        catch (e) { res.status(e.status || 400).json({ error: e.message }); }
    };

    app.get(basePath + '/shareable', handle(() => {
        const off = PluginState.disabled();
        return listFolders().filter(f => !off.includes(f)).map(describe).filter(Boolean);
    }));
    app.get(basePath + '/keys', handle(() => keys.list()));
    app.post(basePath + '/keys', handle(req => {
        const created = keys.create(req.body || {}, req.user.username);
        console.log(`[marketplace] key "${created.name}" created by ${req.user.username}`);
        return created;
    }));
    app.put(basePath + '/keys/:id', handle(req => keys.save(req.params.id, req.body || {})));
    app.delete(basePath + '/keys/:id', handle(req => {
        keys.revoke(req.params.id);
        console.log(`[marketplace] a key was revoked by ${req.user.username}`);
    }));

    app.get(basePath + '/connections', handle(() => inward.connections()));
    app.post(basePath + '/connections', handle(req => inward.saveConnection(req.body || {})));
    app.put(basePath + '/connections/:id', handle(req => inward.saveConnection(req.body || {}, req.params.id)));
    app.delete(basePath + '/connections/:id', handle(req => inward.removeConnection(req.params.id)));
    app.post(basePath + '/connections/:id/test', handle(req => inward.test(req.params.id)));

    app.get(basePath + '/remote', handle(() => inward.browse()));
    app.post(basePath + '/remote/:id/:folder/install', handle(async req => {
        const { name, replace } = req.body || {};
        const result = await inward.installFrom(req.params.id, req.params.folder, String(name || '').trim(), replace === true);
        Activity.record(result.folder, req.user.username, 'import');
        console.log(`[marketplace] "${result.folder}" installed by ${req.user.username}`);
        return result;
    }));
};
