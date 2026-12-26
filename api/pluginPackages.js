// Plugins in plugins/ (never core ones) as folders and as .hyperplugin packages.
// Used by Plugin Manager and Marketplace.
//
// A package is gzipped JSON, so no archive library is needed.
// Secrets, git history, installed modules and databases are left out.
const crypto = require('crypto');
const zlib = require('zlib');

const FORMAT = 'hyperapps-plugin/1';
const MAX_UNPACKED = 100 * 1024 * 1024;
const MAX_FILES = 3000;
const SKIP = /^(\.git|node_modules|\.DS_Store|\.env(\..*)?)$|\.(sqlite3?|db)(-\w+)?$|\.log$/i;
const RESERVED = ['api', 'assets', 'auth', 'users', 'addons', 'plugin-access', 'getapps', 'download', 'marketplace-api'];
const TRASH_DIR = path.join(_CONFIG.ROOT_PATH, 'data/devide/trash');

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

function ensureIdle(folder) {
    // Reloading is refused while a plugin runs a background job; find out before changing anything
    if (!getPluginList()[folder]) return;
    try { reloadPlugin(folder); }
    catch (e) { if (e.code === 'PLUGIN_BUSY') throw e; } // broken code must not block a rename or delete
}

function moveToTrash(folder) {
    const dir = folderPath(folder);
    ensureIdle(folder);
    fs.mkdirSync(TRASH_DIR, { recursive: true });
    fs.renameSync(dir, path.join(TRASH_DIR, `${Date.now()}__${folder}`));
    if (getPluginList()[folder]) reloadPlugin(folder);
    PluginState.set(folder, false);
}

// The same value for the same files, wherever they are: tells installations apart
const digest = list => {
    const sha = data => crypto.createHash('sha256').update(data).digest('hex');
    return sha(list.map(f => `${f.path}\0${sha(f.data)}`).sort().join('\n'));
};

const tooLarge = list => list.length > MAX_FILES || list.reduce((n, f) => n + f.size, 0) > MAX_UNPACKED / 2;

// null when the plugin is too large to be packed
function fingerprint(folder) {
    const dir = folderPath(folder);
    const list = files(dir);
    return tooLarge(list) ? null : digest(list.map(f => ({ path: f.path, data: fs.readFileSync(path.join(dir, f.path)) })));
}

function pack(folder) {
    const dir = folderPath(folder);
    const list = files(dir);
    if (tooLarge(list)) {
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

global.PluginPackages = {
    fail, root, listFolders, folderPath, newName, readConfig, files,
    ensureIdle, moveToTrash, fingerprint, digest, pack, unpack, install
};
