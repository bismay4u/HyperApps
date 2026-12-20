// Settings and usage reports of AICore. The plugin is hidden, so the loader
// allows administrators only.
const DAY = /^\d{4}-\d{2}-\d{2}$/;

module.exports = function(basePath, app) {

    const handle = fn => async (req, res) => {
        try { res.json(await fn(req) || { ok: true }); }
        catch (e) { res.status(e.status || 400).json({ error: e.message }); }
    };
    const settings = AICore.settings;

    app.get(basePath + '/config', handle(() => {
        const config = settings.get();
        const loaded = getPluginList();
        const installed = Object.keys(loaded).filter(folder => loaded[folder].service);
        const core = Object.keys(loaded).filter(folder => loaded[folder].core);
        const plugins = [...new Set([...installed, ...Object.keys(config.profiles)])].sort();
        // A profile may outlive its plugin, so "kinds" also tells which are not loaded
        const kinds = Object.fromEntries(plugins.map(folder =>
            [folder, core.includes(folder) ? 'core' : loaded[folder] ? 'plugin' : 'missing']));
        return { ...config, plugins, kinds };
    }));

    app.post(basePath + '/providers', handle(req => settings.saveProvider(req.body || {})));
    app.delete(basePath + '/providers/:id', handle(req => settings.removeProvider(req.params.id)));
    // Models installed on an Ollama server, and adding some of them
    app.get(basePath + '/providers/:id/ollama-models', handle(req => settings.ollamaModels(req.params.id)));
    app.post(basePath + '/providers/:id/ollama-models', handle(async req => ({ added: await settings.addOllamaModels(req.params.id, req.body?.names) })));
    app.post(basePath + '/models', handle(req => settings.saveModel(req.body || {})));
    // Model ids may contain "/", so they travel in the query
    app.delete(basePath + '/models', handle(req => settings.removeModel(String(req.query.id || ''))));
    app.put(basePath + '/profiles/:plugin', handle(req => settings.saveProfile(req.params.plugin, req.body || {})));
    app.delete(basePath + '/profiles/:plugin', handle(req => settings.removeProfile(req.params.plugin)));

    // One short call with a plugin's profile, to check the key and model work
    app.post(basePath + '/test', handle(async req => {
        const { plugin, model } = req.body || {};
        const result = await AICore.generate({ plugin, model, user: req.user.username, task: 'test',
            prompt: 'Reply with the single word: ready', maxTokens: 2000 });
        return { text: result.text, model: result.model, cost: result.cost };
    }));

    app.get(basePath + '/usage', handle(req => {
        const from = String(req.query.from || ''), to = String(req.query.to || '');
        if (!DAY.test(from) || !DAY.test(to) || from > to || moment(to).diff(from, 'days') > 400) {
            throw new Error('Choose a date range of at most 400 days');
        }
        return AICore.usage(from, to);
    }));
};
