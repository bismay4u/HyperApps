// Manages the plugins in plugins/ (never core ones). Administrators only.
const MAX_UPLOAD = '30mb';
const DEVIDE_CHATS = path.join(_CONFIG.ROOT_PATH, 'data/devide/chats');

const { root, listFolders, folderPath, newName, readConfig, files, ensureIdle, moveToTrash, pack, unpack, install, fail } = PluginPackages;

// Server code that reads AI keys or calls a provider itself, going around AICore
const DIRECT_AI = /process\.env\.(ANTHROPIC|OPENAI|GEMINI|OPENROUTER|LOGIKSAI)_|api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis|sk-ant-[A-Za-z0-9_-]{20}/;
const usesOwnAI = (dir, list) => list.some(f => /\.[cm]?js$/.test(f.path) && !f.path.startsWith('www/') && !f.path.startsWith('_')
    && f.size < 1024 * 1024 && DIRECT_AI.test(fs.readFileSync(path.join(dir, f.path), 'utf8')));

function setEnabled(folder, enabled) {
    folderPath(folder);
    PluginState.set(folder, !enabled);
    try {
        if (enabled || getPluginList()[folder]) reloadPlugin(folder);
    } catch (e) {
        if (!enabled) PluginState.set(folder, false);
        throw e;
    }
}

function rename(folder, to) {
    const dir = folderPath(folder);
    newName(to);
    ensureIdle(folder);
    const off = PluginState.disabled().includes(folder);
    fs.renameSync(dir, path.join(root(), to));
    if (getPluginList()[folder]) reloadPlugin(folder);

    // Settings follow the plugin
    PluginState.set(folder, false);
    PluginState.set(to, off);
    movePluginAccess(folder, to);
    AICore.settings.renameProfile(folder, to);
    const chats = path.join(DEVIDE_CHATS, folder);
    if (fs.existsSync(chats) && !fs.existsSync(path.join(DEVIDE_CHATS, to))) fs.renameSync(chats, path.join(DEVIDE_CHATS, to));

    if (off) return null;
    try { reloadPlugin(to); return null; }
    catch (e) { return e.message; }
}

module.exports = function(basePath, app) {

    const handle = fn => async (req, res) => {
        try { const result = await fn(req, res); if (!res.headersSent) res.json(result || { ok: true }); }
        catch (e) { res.status(e.status || 400).json({ error: e.message }); }
    };

    app.get(basePath + '/plugins', handle(() => {
        const disabled = PluginState.disabled();
        return listFolders().map(folder => {
            const dir = path.join(root(), folder);
            const config = readConfig(dir);
            const list = files(dir);
            return {
                folder,
                name: config.name || folder,
                description: config.description || '',
                icon: config.icon || '📦',
                creator: config.createdBy || config.author || '',
                roles: config.roles || [],
                state: disabled.includes(folder) ? 'disabled' : getPluginList()[folder] ? 'enabled' : 'not loaded',
                service: fs.existsSync(path.join(dir, 'service.js')),
                git: fs.existsSync(path.join(dir, '.git')),
                ownAI: usesOwnAI(dir, list),
                files: list.map(f => f.path),
                size: list.reduce((n, f) => n + f.size, 0)
            };
        });
    }));

    app.post(basePath + '/plugins/:folder/enable', handle(req => setEnabled(req.params.folder, true)));
    app.post(basePath + '/plugins/:folder/disable', handle(req => setEnabled(req.params.folder, false)));

    // The display name is in plugin.json; the folder name is the address (/folder/)
    app.post(basePath + '/plugins/:folder/rename', handle(req => {
        const { folder } = req.params;
        const { name, newFolder } = req.body || {};
        const dir = folderPath(folder);
        if (name && name !== readConfig(dir).name) {
            const config = JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8'));
            config.name = String(name).slice(0, 100);
            fs.writeFileSync(path.join(dir, 'plugin.json'), JSON.stringify(config, null, 4));
            if (getPluginList()[folder] && (!newFolder || newFolder === folder)) reloadPlugin(folder);
        }
        const loadError = newFolder && newFolder !== folder ? rename(folder, newFolder) : null;
        console.log(`[plugins] "${folder}" renamed by ${req.user.username}`);
        return { folder: newFolder || folder, loadError };
    }));

    app.delete(basePath + '/plugins/:folder', handle(req => {
        moveToTrash(req.params.folder);
        console.log(`[plugins] "${req.params.folder}" moved to trash by ${req.user.username}`);
    }));

    app.get(basePath + '/plugins/:folder/export', handle((req, res) => {
        const bundle = pack(req.params.folder);
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${req.params.folder}.hyperplugin"`);
        res.send(bundle);
    }));

    app.post(basePath + '/import', express.raw({ type: 'application/octet-stream', limit: MAX_UPLOAD }), handle(req => {
        if (!Buffer.isBuffer(req.body) || !req.body.length) throw fail('Choose a .hyperplugin file');
        const result = install(unpack(req.body), String(req.query.name || '').trim(), req.query.replace === 'true');
        Activity.record(result.folder, req.user.username, 'import');
        console.log(`[plugins] "${result.folder}" imported by ${req.user.username}`);
        return result;
    }));
};
