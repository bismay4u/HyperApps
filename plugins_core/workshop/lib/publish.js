// Publishing writes an app's draft as an ordinary plugin in plugins/. Only a
// folder that Workshop created for this app is ever written to.
const git = require('../../devide/lib/git');
const { fail, hash } = require('./store');
const preview = require('./preview');

const NAME = /^[a-zA-Z][a-zA-Z0-9]{1,29}$/;
const COLORS = { form: 'cyan', calc: 'purple', list: 'teal', dash: 'orange', free: 'indigo' };
// Addresses the platform itself answers
const RESERVED = ['assets', 'api', 'auth', 'users', 'addons', 'getapps', 'download', 'plugin-access', 'marketplace-api'];

// service.js is always this: the app's own routes, behind the same access rule as its pages
const SERVICE = `// Written by Workshop. The app's own code is in routes.js.
const config = require('./plugin.json');

module.exports = function(basePath, router, tools) {
    router.use(basePath, (req, res, next) => {
        const roles = getEffectiveRoles(config.folder, config.roles);
        if (!roles || !roles.length) return next();
        authMiddleware.required(req, res, () => hasRoleOverlap(req.user.roles, roles) ? next() : res.status(403).json({ error: 'Forbidden' }));
    });
    // Whatever goes wrong in the app's code stays with this app
    let hooks;
    try {
        hooks = require('./routes')(basePath, router, tools);
    } catch (e) {
        console.error('Service could not start :', config.folder, e);
        router.use(basePath, (req, res) => res.status(503).json({ error: "This app's service could not start" }));
    }
    router.use(basePath, (error, req, res, next) => {
        console.error('Error in app service :', config.folder, error);
        res.status(500).json({ error: 'Something went wrong in this app' });
    });
    return hooks;
};
`;

// Added to published pages: a failure shows a message instead of a silent, broken screen
const NOTICE = `<script>(() => { const show = () => { if (document.getElementById('app-problem')) return; const bar = document.createElement('div'); bar.id = 'app-problem';
bar.textContent = 'Something went wrong in this app. Reload the page to try again.';
bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;padding:12px 16px;border-radius:10px;background:#7f1d1d;color:#fff;font:14px system-ui;text-align:center;z-index:2147483647';
bar.onclick = () => bar.remove(); (document.body || document.documentElement).append(bar); };
window.addEventListener('error', show, true); window.addEventListener('unhandledrejection', show); })();</script>`;
const guarded = (file, content) => !file.endsWith('.html') ? content
    : /<head[^>]*>/i.test(content) ? content.replace(/<head[^>]*>/i, head => head + NOTICE) : content.replace(/^(\s*<!doctype[^>]*>)?/i, doctype => doctype + NOTICE);

const listed = root => fs.existsSync(root) ? fs.readdirSync(root) : [];
// "data" too: an app keeps its records in data/<name>, which must not be someone else's
const takenNames = () => [...new Set([...listed(_CONFIG.PLUGIN_PATH), ...listed(_CONFIG.PLUGIN_CORE_PATH),
    ...['public', 'data'].flatMap(d => listed(path.join(_CONFIG.ROOT_PATH, d))), ...RESERVED])].filter(n => !n.startsWith('.'));

const target = name => path.join(_CONFIG.PLUGIN_PATH, name);
function ownedBy(name, app) {
    try { return JSON.parse(fs.readFileSync(path.join(target(name), 'plugin.json'), 'utf8')).workshop === app.id; }
    catch (e) { return false; }
}

// Reserved when building starts; the folder appears at the first publish
function newName(name) {
    if (!NAME.test(name)) throw fail('The plugin name needs 2 to 30 letters and numbers, starting with a letter');
    if (takenNames().some(n => n.toLowerCase() === name.toLowerCase())) throw fail('That plugin name is already used', 409);
}

function checkName(app, name) {
    if (app.plugin && name !== app.plugin) throw fail('The plugin name is already set for this app');
    if (!app.release) return newName(name);
    if (fs.existsSync(target(name)) && !ownedBy(name, app)) throw fail(`plugins/${name} is no longer this app's folder`, 409);
}

function write(dir, file, content) {
    const abs = path.resolve(dir, file);
    if (!abs.startsWith(path.resolve(dir) + path.sep)) throw fail('Invalid file name');
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
}

async function publish(app, { title, plugin, access, roles, description, icon }, user) {
    const name = String(plugin || '');
    checkName(app, name);
    if (!['admin', 'roles', 'public'].includes(access)) throw fail('Choose who can open it');
    const chosen = [...new Set((Array.isArray(roles) ? roles : []).map(String).filter(r => /^[a-zA-Z0-9_-]{1,40}$/.test(r)))];
    if (access === 'roles' && !chosen.length) throw fail('Tick at least one role');
    const display = String(title || '').trim().slice(0, 60);
    if (!display) throw fail('A display name is required');
    if (!app.files['www/index.html']) throw fail('There is no page to publish yet');
    // Tried in a separate thread first, so a broken service never reaches the server
    if (app.files['routes.js']) await preview.check({ ...app, plugin: name });

    const dir = target(name);
    const existed = fs.existsSync(dir);
    const release = (app.release || 0) + 1;
    const config = {
        name: display, description: String(description || '').slice(0, 200), icon: icon || '🧩', color: COLORS[app.preset] || 'indigo',
        group: 'Workshop', author: app.owner, aiagent: app.agent || 'Claude',
        ...(access !== 'public' && { roles: access === 'admin' ? ['admin'] : [...new Set(['admin', ...chosen])] }),
        folder: name, workshop: app.id, release
    };
    const files = { ...app.files, 'plugin.json': JSON.stringify(config, null, 4) + '\n', ...(app.files['routes.js'] && { 'service.js': SERVICE }) };
    const previous = app.publishedFiles || [];
    const before = Object.fromEntries([...new Set([...previous, ...Object.keys(files)])]
        .map(f => [f, fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f)) : null]));
    const warnings = [];
    const safely = async action => { try { await action(); } catch (e) { warnings.push('Version history: ' + e.message); } };
    // Anything changed outside Workshop stays recoverable
    if (existed) await safely(() => git.snapshot(name, 'Before Workshop publish', user));
    else movePluginAccess(name, null); // no leftover access rule from an earlier plugin of this name

    try {
        previous.filter(f => !files[f]).forEach(f => fs.rmSync(path.join(dir, f), { force: true }));
        Object.entries(files).forEach(([file, content]) => write(dir, file, guarded(file, content)));
        reloadPlugin(name);
    } catch (e) {
        if (!existed) fs.rmSync(dir, { recursive: true, force: true });
        else Object.entries(before).forEach(([f, content]) => content === null ? fs.rmSync(path.join(dir, f), { force: true }) : write(dir, f, content));
        throw fail('Publishing failed, nothing was changed: ' + e.message);
    }
    await safely(() => git.snapshot(name, `Workshop version ${release}`, user));

    Object.assign(app, { plugin: name, name: display, access, roles: chosen, release, publishedFiles: Object.keys(files), publishedHash: hash(app.files) });
    const effective = getEffectiveRoles(name, config.roles);
    if (hash([...effective].sort()) !== hash([...(config.roles || [])].sort())) warnings.push('Access Manager has its own rule for this app, which takes priority.');
    return warnings;
}

module.exports = { publish, takenNames, newName };
