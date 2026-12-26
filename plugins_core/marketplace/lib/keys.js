// Outward: API keys that let other installations list and download plugins.
// Only a hash of each key is stored; the key is shown once, when it is made.
const crypto = require('crypto');
const shared = require('../../../api/filestate');
const { fail, listFolders } = PluginPackages;

const FILE = path.join(_CONFIG.ROOT_PATH, 'data/marketplace/keys.json');
const hashOf = key => crypto.createHash('sha256').update(key).digest('hex');
const read = () => shared.read(FILE, { keys: [] }).keys;
const change = fn => shared.update(FILE, { keys: [] }, fn);
const publicView = ({ hash, ...key }) => key;

// plugins: null for every plugin, or a list of folders
function settings(input, previous = {}) {
    const name = String(input.name ?? previous.name ?? '').trim().slice(0, 100);
    if (!name) throw fail('Give the key a name, such as who it is for');
    const plugins = input.plugins === undefined ? previous.plugins : input.plugins;
    if (plugins !== null && (!Array.isArray(plugins) || !plugins.length || !plugins.every(p => typeof p === 'string'))) {
        throw fail('Choose at least one plugin, or share all of them');
    }
    const expiresAt = input.expiresAt === undefined ? previous.expiresAt || null : input.expiresAt || null;
    if (expiresAt && !/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) throw fail('The expiry date is not valid');
    return { name, plugins, expiresAt, disabled: Boolean(input.disabled ?? previous.disabled) };
}

function create(input, username) {
    const key = 'hak_' + crypto.randomBytes(32).toString('base64url');
    const record = {
        id: uuidv4(), ...settings(input), hint: key.slice(0, 8) + '…' + key.slice(-4), hash: hashOf(key),
        createdAt: new Date().toISOString(), createdBy: username, lastUsedAt: null
    };
    change(data => { data.keys.push(record); });
    return { ...publicView(record), key };
}

const find = (data, id) => {
    const record = data.keys.find(k => k.id === id);
    if (!record) throw fail('Key not found', 404);
    return record;
};

const save = (id, input) => change(data => {
    const record = find(data, id);
    return publicView(Object.assign(record, settings(input, record)));
});

const revoke = id => change(data => { data.keys.splice(data.keys.indexOf(find(data, id)), 1); });

// The record of a valid key, or null
function verify(key) {
    if (typeof key !== 'string' || !key.startsWith('hak_')) return null;
    const hash = hashOf(key);
    const today = new Date().toISOString().slice(0, 10);
    const record = read().find(k => k.hash === hash);
    if (!record || record.disabled || (record.expiresAt && record.expiresAt < today)) return null;
    change(data => {
        const stored = data.keys.find(k => k.id === record.id);
        if (stored) stored.lastUsedAt = new Date().toISOString();
    });
    return record;
}

// Switched-off plugins are never shared: an import waiting for review is one
function allowed(record) {
    const off = PluginState.disabled();
    return listFolders().filter(f => !off.includes(f) && (record.plugins === null || record.plugins.includes(f)));
}

module.exports = { list: () => read().map(publicView), create, save, revoke, verify, allowed };
