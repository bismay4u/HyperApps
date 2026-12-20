// Manages the plugins in plugins/ (never core ones). Administrators only.
//
// A package (.hyperplugin) is gzipped JSON, so no archive library is needed.
// Secrets, git history, installed modules and databases are left out.
const zlib = require('zlib');

const FORMAT = 'hyperapps-plugin/1';
const MAX_UPLOAD = '30mb';
const MAX_UNPACKED = 100 * 1024 * 1024;
const MAX_FILES = 3000;
const SKIP = /^(\.git|node_modules|\.DS_Store|\.env(\..*)?)$|\.(sqlite3?|db)(-\w+)?$|\.log$/i;
const RESERVED = ['api', 'assets', 'auth', 'users', 'addons', 'plugin-access', 'getapps', 'download'];
const TRASH_DIR = path.join(_CONFIG.ROOT_PATH, 'data/devide/trash');
const DEVIDE_CHATS = path.join(_CONFIG.ROOT_PATH, 'data/devide/chats');

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const root = () => path.resolve(_CONFIG.PLUGIN_PATH);

const listFolders = () => fs.readdirSync(root(), { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith('.') && !getCorePluginName(d.name)
        && fs.existsSync(path.join(root(), d.name, 'plugin.json')))
    .map(d => d.name);

// An existing user plugin; the name must match a listed folder exactly
function folderPath(folder) {
    if (!listFolders().includes(folder)) throw fail('Plugin not found', 404);
    return path.join(root(), folder);
}

function newName(name) {
    if (typeof name !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,63}$/.test(name) || /\.$/.test(name)) {
        throw fail('Use letters, digits, "_", "-" or "." for the folder name');
    }
    if (getCorePluginName(name) || RESERVED.includes(name.toLowerCase())) throw fail(`"${name}" is a reserved name`, 409);
    if (fs.readdirSync(root()).some(n => n.toLowerCase() === name.toLowerCase())) throw fail(`"${name}" already exists`, 409);
    return name;
}

const readConfig = dir => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'plugin.json'), 'utf8')); }
    catch (e) { return {}; }
};

// Regular files only: links could point outside the plugin
function files(dir, prefix = '') {
    return fs.readdirSync(path.join(dir, prefix), { withFileTypes: true }).flatMap(item => {
        if (SKIP.test(item.name)) return [];
        const rel = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.isDirectory()) return files(dir, rel);
        return item.isFile() ? [{ path: rel, size: fs.statSync(path.join(dir, rel)).size }] : [];
    });
}

// Server code that reads AI keys or calls a provider itself, going around AICore
const DIRECT_AI = /process\.env\.(ANTHROPIC|OPENAI|GEMINI|OPENROUTER|LOGIKSAI)_|api\.anthropic\.com|api\.openai\.com|generativelanguage\.googleapis|sk-ant-[A-Za-z0-9_-]{20}/;
const usesOwnAI = (dir, list) => list.some(f => /\.[cm]?js$/.test(f.path) && !f.path.startsWith('www/') && !f.path.startsWith('_')
    && f.size < 1024 * 1024 && DIRECT_AI.test(fs.readFileSync(path.join(dir, f.path), 'utf8')));

function ensureIdle(folder) {
    // Reloading is refused while a plugin runs a background job; find out before changing anything
    if (!getPluginList()[folder]) return;
    try { reloadPlugin(folder); }
    catch (e) { if (e.code === 'PLUGIN_BUSY') throw e; } // broken code must not block a rename or delete
}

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

function moveToTrash(folder) {
    const dir = folderPath(folder);
    ensureIdle(folder);
    fs.mkdirSync(TRASH_DIR, { recursive: true });
    fs.renameSync(dir, path.join(TRASH_DIR, `${Date.now()}__${folder}`));
    if (getPluginList()[folder]) reloadPlugin(folder);
    PluginState.set(folder, false);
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

function pack(folder) {
    const dir = folderPath(folder);
    const list = files(dir);
    if (list.length > MAX_FILES || list.reduce((n, f) => n + f.size, 0) > MAX_UNPACKED / 2) {
        throw fail('This plugin is too large to export. Move large data files out of its folder.');
    }
    const profile = AICore.settings.profile(folder);
    return zlib.gzipSync(JSON.stringify({
        format: FORMAT, folder, exportedAt: new Date().toISOString(),
        aiProfile: profile, // models, tasks, prompts and limits; never keys
        files: list.map(f => ({ path: f.path, data: fs.readFileSync(path.join(dir, f.path)).toString('base64') }))
    }));
}

const safeFile = p => typeof p === 'string' && p.length < 300 && !p.includes('\0') && !p.includes('\\')
    && p.split('/').every(part => part && part !== '.' && part !== '..' && !SKIP.test(part) && !/[. ]$/.test(part) && !part.includes(':'));

function unpack(body) {
    let data;
    try { data = JSON.parse(zlib.gunzipSync(body, { maxOutputLength: MAX_UNPACKED * 1.5 }).toString('utf8')); }
    catch (e) { throw fail('This is not a plugin package, or it is too large'); }
    if (data?.format !== FORMAT || !Array.isArray(data.files) || data.files.length > MAX_FILES) throw fail('Unsupported plugin package');
    if (!data.files.every(f => safeFile(f?.path) && typeof f.data === 'string')) throw fail('The package contains a file name that is not allowed');
    if (!data.files.some(f => f.path === 'plugin.json')) throw fail('The package has no plugin.json');
    return data;
}

// Imported plugins start switched off: their code runs inside the server, so
// an administrator looks first and then enables them.
function install(data, wanted, replace) {
    const name = wanted || data.folder;
    const exists = listFolders().includes(name);
    if (exists && !replace) throw fail(`"${name}" already exists. Choose another name, or tick "Replace".`, 409);
    if (!exists) newName(name);

    const staging = path.join(root(), `.import-${Date.now()}`);
    try {
        for (const f of data.files) {
            const target = path.join(staging, ...f.path.split('/'));
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, Buffer.from(f.data, 'base64'), { flag: 'wx' });
        }
        JSON.parse(fs.readFileSync(path.join(staging, 'plugin.json'), 'utf8'));
        if (exists) moveToTrash(name);
        PluginState.set(name, true);
        fs.renameSync(staging, path.join(root(), name));
    } finally {
        fs.rmSync(staging, { recursive: true, force: true });
    }

    const profile = data.aiProfile;
    let aiNote = '';
    if (profile && !AICore.settings.profile(name)) {
        try { AICore.settings.saveProfile(name, { ...profile, enabled: false }); aiNote = 'Its AI profile was added, switched off.'; }
        catch (e) { aiNote = 'Its AI profile uses models not set up here; add one in AI Manager.'; }
    }
    return { folder: name, aiNote };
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
