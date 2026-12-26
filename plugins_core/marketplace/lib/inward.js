// Inward: other installations added here, and installing their plugins.
// Their keys are stored encrypted (api/secrets.js).
const shared = require('../../../api/filestate');
const { fail, listFolders, fingerprint, digest, unpack, install } = PluginPackages;

const FILE = path.join(_CONFIG.ROOT_PATH, 'data/marketplace/connections.json');
const TIMEOUT = 20000;
const MAX_DOWNLOAD = 35 * 1024 * 1024;
const FOLDER = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,63}$/;

const empty = () => ({ connections: [], installed: {} }); // installed: local folder -> where it came from
const read = () => shared.read(FILE, empty());
const change = fn => shared.update(FILE, empty(), fn);
const secretName = id => `market:${id}`;

const find = id => {
    const connection = read().connections.find(c => c.id === id);
    if (!connection) throw fail('Marketplace not found', 404);
    return connection;
};

// The address of the other installation; a pasted API address works too
function address(value) {
    let url;
    try { url = new URL(String(value || '').trim()); }
    catch (e) { throw fail('Enter the address, such as https://apps.example.com'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw fail('Use an http or https address without a user name');
    return url.origin + url.pathname.replace(/\/marketplace-api(\/.*)?$/, '').replace(/\/+$/, '');
}

// Redirects are not followed: they would hand the key to another server
async function call(url, key, route, options = {}) {
    try {
        const res = await axios.get(`${url}/marketplace-api/v1${route}`, {
            headers: { 'X-API-Key': key }, timeout: TIMEOUT, maxRedirects: 0, maxContentLength: MAX_DOWNLOAD, ...options
        });
        return res.data;
    } catch (e) {
        const status = e.response?.status;
        throw fail(status === 401 ? 'The API key was refused'
            : status === 404 ? 'Not found there. Check the address, and that the plugin is still shared'
            : status ? `The marketplace answered with status ${status}`
            : `The marketplace could not be reached: ${e.message}`, 502);
    }
}

async function check(url, key) {
    const info = await call(url, key, '/info');
    if (info?.api !== 'hyperapps-marketplace/1') throw fail('That address is not a HyperApps marketplace', 502);
    return info;
}

async function saveConnection(input, id) {
    const previous = id ? find(id) : null;
    const url = address(input.url ?? previous?.url);
    const name = String(input.name ?? previous?.name ?? '').trim().slice(0, 100) || new URL(url).host;
    const typed = String(input.key || '').trim();
    // The stored key is only ever sent to the address it was given for
    if (!typed && previous && url !== previous.url) throw fail('Enter the API key again for the new address');
    const key = typed || (previous && Secrets.get(secretName(id)));
    if (!key) throw fail('Enter the API key');
    await check(url, key);

    const record = { id: id || uuidv4(), name, url, createdAt: previous?.createdAt || new Date().toISOString() };
    if (typed) Secrets.set(secretName(record.id), typed);
    change(data => { data.connections = [...data.connections.filter(c => c.id !== record.id), record]; });
    return record;
}

function removeConnection(id) {
    find(id);
    change(data => { data.connections = data.connections.filter(c => c.id !== id); });
    Secrets.remove(secretName(id));
}

const keyOf = connection => {
    const key = Secrets.get(secretName(connection.id));
    if (!key) throw fail('Its API key cannot be read. Edit the marketplace and enter it again');
    return key;
};

const test = async id => { const c = find(id); return check(c.url, keyOf(c)); };

// How a plugin offered there compares with what is here
function compare(remote, connectionId, installed, local, hashOf) {
    const [folder, record] = Object.entries(installed).find(([name, r]) =>
        r.connectionId === connectionId && r.remoteFolder === remote.folder && local.includes(name)) || [];
    const target = folder || (local.includes(remote.folder) ? remote.folder : null);
    if (!target) return { status: getCorePluginName(remote.folder) ? 'name taken' : 'not installed', localFolder: null };
    const hash = hashOf(target);
    if (hash === remote.hash) return { status: 'installed', localFolder: target };
    if (!record) return { status: 'different copy', localFolder: target };
    const here = hash !== record.hash, there = remote.hash !== record.hash;
    return { status: here && there ? 'changed on both' : there ? 'update available' : 'changed here', localFolder: target };
}

// Every connected marketplace and its plugins. One that fails does not hide the others
async function browse() {
    const { connections, installed } = read();
    const local = listFolders();
    const hashes = new Map();
    const hashOf = folder => {
        if (!hashes.has(folder)) hashes.set(folder, fingerprint(folder));
        return hashes.get(folder);
    };
    return Promise.all(connections.map(async c => {
        try {
            const list = await call(c.url, keyOf(c), '/plugins');
            if (!Array.isArray(list)) throw fail('Unexpected answer from the marketplace', 502);
            // Only the fields used here, as text: the other side is not trusted
            const plugins = list.filter(p => FOLDER.test(p?.folder)).map(p => {
                const remote = {
                    folder: p.folder, name: String(p.name || p.folder), description: String(p.description || ''),
                    icon: String(p.icon || '📦').slice(0, 8), version: String(p.version || ''), creator: String(p.creator || ''),
                    service: Boolean(p.service), size: Number(p.size) || 0, hash: String(p.hash || '')
                };
                return { ...remote, ...compare(remote, c.id, installed, local, hashOf) };
            });
            return { ...c, plugins };
        } catch (e) {
            return { ...c, plugins: [], error: e.message };
        }
    }));
}

// Like an imported package, the plugin arrives switched off
async function installFrom(id, remoteFolder, wanted, replace) {
    const connection = find(id);
    if (!FOLDER.test(remoteFolder)) throw fail('Plugin not found', 404);
    const bundle = await call(connection.url, keyOf(connection), `/plugins/${encodeURIComponent(remoteFolder)}/download`, { responseType: 'arraybuffer' });
    const data = unpack(Buffer.from(bundle));
    const result = install(data, wanted || remoteFolder, replace);
    const hash = digest(data.files.map(f => ({ path: f.path, data: Buffer.from(f.data, 'base64') })));
    change(store => {
        store.installed[result.folder] = { connectionId: id, remoteFolder, hash, installedAt: new Date().toISOString() };
    });
    return result;
}

module.exports = { connections: () => read().connections, saveConnection, removeConnection, test, browse, installFrom };
