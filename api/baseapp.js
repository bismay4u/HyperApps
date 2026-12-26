//Baseapp Controller for handling base application routes
//
// Every plugin gets its own router, so one plugin can be loaded, replaced or
// removed while the server keeps running.
//
// Plugins come from two folders: plugins_core/ (system plugins, committed to the
// repo) and plugins/ (everything else). A core name cannot be overridden.
const Module = require('module');

const FOLDER_PLUGINS = _CONFIG.PLUGIN_PATH;
const FOLDER_CORE = _CONFIG.PLUGIN_CORE_PATH;
const PLUGIN_REPO = {};
const LOADED = new Map();     // folder -> { router, hooks, signature }
const SKIPPED_DIRS = ['www', 'node_modules'];
// Files anyone may load from a restricted plugin; everything else needs a role
const PUBLIC_ASSET = /\.(js|mjs|css|map|json|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot)$/i;
const RELOAD_DELAY = 500;
const BUSY_RETRY_DELAY = 5000;
const HOME_BUTTON = '<script src="/assets/home-button.js" defer></script>';

const isValidName = folder => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(folder);

// Plugins an administrator switched off in Plugin Manager. Core plugins cannot be.
const STATE_FILE = path.join(_CONFIG.ROOT_PATH, 'data/pluginState.json');
function disabledList() {
    try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')).disabled || []; } catch(e) { return []; }
}
function setSwitchedOff(folder, off) {
    const disabled = disabledList().filter(name => name !== folder);
    if(off) disabled.push(folder);
    fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify({ disabled }, null, 2));
}

const listFolder = root => fs.existsSync(root) ? fs.readdirSync(root) : [];

// Name of the core plugin that owns "folder". Case-insensitive, because routes are.
const coreName = folder => listFolder(FOLDER_CORE).find(name => name.toLowerCase() === folder.toLowerCase());

const pluginPath = folder => path.join(coreName(folder) === folder ? FOLDER_CORE : FOLDER_PLUGINS, folder);

const hasConfig = folder => fs.existsSync(path.join(pluginPath(folder), "plugin.json"));

function isDisabled(folder) {
    const core = coreName(folder);
    if(core && core !== folder) return true; //A differently cased copy of a core plugin
    if(!core && disabledList().includes(folder)) return true;
    if(process.env.NODE_ENV === "production" && folder.endsWith("_dev")) return true; //Skip dev plugins in production
    if(process.env.NODE_ENV === "development" && folder.endsWith("_prod")) return true; //Skip production plugins in development
    return process.env.NODE_ENV === "production" && folder === "demo"; //Skip demo plugin in production
}

// Fingerprint of the files that need a reload when they change: plugin.json and
// server side .js. www/ is served from disk, and data files are left alone.
function codeSignature(folder) {
    const parts = [];
    const walk = (dir, depth) => {
        for(const item of fs.readdirSync(dir, { withFileTypes: true })) {
            const abs = path.join(dir, item.name);
            if(item.isDirectory()) {
                if(/^[._]/.test(item.name) || SKIPPED_DIRS.includes(item.name)) continue;
                walk(abs, depth + 1);
            } else if(item.name.endsWith('.js') || (depth === 0 && item.name === 'plugin.json')) {
                const stat = fs.statSync(abs);
                parts.push(`${abs}:${stat.mtimeMs}:${stat.size}`);
            }
        }
    };
    try { walk(pluginPath(folder), 0); } catch(e) { return ''; }
    return parts.sort().join('|');
}

// Forget a plugin's modules so the next require() reads them from disk again.
// Returns what was removed, so a failed reload can put it back.
function purgeModules(folder) {
    // Both locations, so nothing stays cached when a plugin changes folders
    const roots = [FOLDER_CORE, FOLDER_PLUGINS].flatMap(base => {
        try { return [fs.realpathSync(path.join(base, folder)) + path.sep]; } catch(e) { return []; }
    });
    const removed = {};
    Object.keys(require.cache)
        .filter(file => roots.some(root => file.startsWith(root)) && !file.includes(`${path.sep}node_modules${path.sep}`))
        .forEach(file => {
            removed[file] = require.cache[file];
            delete require.cache[file];
        });
    // Node also keeps every child module referenced from here
    module.children = module.children.filter(child => !removed[child.filename]);
    return removed;
}

// Serves a plugin's HTML pages with the Home button added; all else is left to express.static
function pagesWithHome(wwwPath) {
    return (req, res, next) => {
        if(!['GET', 'HEAD'].includes(req.method)) return next();
        // Without the trailing slash, express.static redirects first
        if(req.path === '/' && !req.originalUrl.split('?')[0].endsWith('/')) return next();

        let file;
        try { file = decodeURIComponent(req.path); } catch(e) { return next(); }
        if(file.endsWith('/')) file += 'index.html';
        if(!/\.html?$/i.test(file) || file.includes('\0') || file.split(/[/\\]/).some(part => part.startsWith('.'))) return next();

        fs.readFile(path.join(wwwPath, file), 'utf8', (err, html) => {
            if(err) return next();
            const end = html.toLowerCase().lastIndexOf('</body>');
            const at = end < 0 ? html.length : end;
            res.type('html').send(html.slice(0, at) + HOME_BUTTON + html.slice(at));
        });
    };
}

function buildPlugin(folder) {
    const pluginDir = pluginPath(folder);
    const servicePath = path.join(pluginDir, "service.js");
    const wwwPath = path.join(pluginDir, "www") + path.sep;
    const config = JSON.parse(fs.readFileSync(path.join(pluginDir, "plugin.json"), 'utf8'));
    const router = express.Router();
    let hooks = {};

    // Setup plugins: the whole API is admin only, whatever the service itself checks
    if(config.hidden) {
        router.use('/api/'+folder, authMiddleware.required, (req, res, next) => {
            if(!req.user.roles.includes('admin')) return res.status(403).json({ error: 'Admin access required' });
            next();
        });
    }
    // For plugins and AICore: the HyperApps account behind a request, if signed in
    router.use('/api/'+folder, (req, res, next) => {
        req.hyperUser = req.user?.username || signedInUser(req);
        next();
    });
    // Usage counting for Setup > Reports: pages opened and API calls made
    const track = type => (req, res, next) => {
        if(type === 'view' && !(req.path === '/' || /\.html?$/i.test(req.path))) return next();
        res.on('finish', () => {
            if(res.statusCode >= 300 && res.statusCode !== 304) return; // not refused or redirected
            Activity.record(folder, req.user?.username || signedInUser(req), type);
        });
        next();
    };
    router.use('/api/'+folder, track('api'));
    router.use('/'+folder, track('view'));

    if(fs.existsSync(servicePath)) {
        // A service may return { dispose, busy } to take part in reloads
        const returned = require(servicePath)('/api/'+folder, router, { ai: AICore.for(folder), mail: Mailer.for(folder), jobs: Jobs.for(folder), cache: Cache.for(folder) });
        if(returned && typeof returned.then === 'function') {
            returned.catch(err => console.error("ERROR IN PLUGIN SERVICE : ", folder, err));
        } else if(returned) {
            hooks = returned;
        }
    }
    if(fs.existsSync(wwwPath)) {
        // Protect HTML entry points — access is resolved at request time via
        // getEffectiveRoles() so admin overrides apply without a restart, even
        // for plugins that ship with no "roles" in plugin.json.
        router.use('/'+folder, (req, res, next) => {
            // An allow list, so spellings like index.HTML or index%2Ehtml stay protected
            if(PUBLIC_ASSET.test(req.path)) return next();

            const effectiveRoles = getEffectiveRoles(folder, config.roles);
            if(!effectiveRoles || effectiveRoles.length === 0) return next();

            const authHeader = req.headers.authorization;
            const token = (authHeader && authHeader.startsWith('Bearer '))
                ? authHeader.slice(7)
                : req.query.token;

            if(!token) return res.redirect('/?error=unauthorized');

            const user = resolveUser(token);
            if(!user) return res.redirect('/?error=unauthorized');
            if(!hasRoleOverlap(user.roles, effectiveRoles)) return res.redirect('/?error=forbidden');
            next();
        });
        router.use('/'+folder, pagesWithHome(wwwPath), express.static(wwwPath));
    }

    const info = {
        ...config,
        url: '/'+folder,
        core: coreName(folder) === folder,
        www: fs.existsSync(wwwPath) ? wwwPath : null,
        service: fs.existsSync(servicePath) ? servicePath : null,
    };
    return { router, hooks, info };
}

function disposePlugin(folder, plugin) {
    try { plugin?.hooks.dispose?.(); }
    catch(err) { console.error("ERROR IN PLUGIN CLEANUP : ", folder, err); }
}

// Loads, replaces or removes one plugin. Returns "loaded", "reloaded" or "removed".
// Throws if the new code fails, in which case the running version stays in place.
function reloadPlugin(folder) {
    if(!isValidName(folder)) throw new Error('Invalid plugin name');
    const current = LOADED.get(folder);

    if(current?.hooks.busy?.()) {
        const err = new Error(`"${folder}" is running a background job. Try again when it finishes.`);
        err.code = 'PLUGIN_BUSY';
        throw err;
    }

    if(isDisabled(folder) || !hasConfig(folder)) {
        if(!current) throw new Error(`Plugin "${folder}" cannot be loaded: no plugin.json, or disabled in this environment`);
        disposePlugin(folder, current);
        Jobs.for(folder).stop();
        purgeModules(folder);
        LOADED.delete(folder);
        delete PLUGIN_REPO[folder];
        return 'removed';
    }

    const signature = codeSignature(folder);
    const previousModules = purgeModules(folder);
    let next;
    try {
        next = buildPlugin(folder);
    } catch(err) {
        purgeModules(folder);
        Object.assign(require.cache, previousModules);
        if(current) current.signature = signature; // wait for the next change before retrying
        throw err;
    }

    const prefixes = [`/${folder}`, `/api/${folder}`].map(p => p.toLowerCase());
    const owns = url => prefixes.some(p => url.toLowerCase() === p || url.toLowerCase().startsWith(p + '/'));
    LOADED.set(folder, { folder, owns, router: next.router, hooks: next.hooks, signature });
    PLUGIN_REPO[folder] = next.info;
    disposePlugin(folder, current);
    return current ? 'reloaded' : 'loaded';
}

// Reload plugins automatically when their code changes on disk
function watchPlugins() {
    const timers = new Map();

    function schedule(folder, delay) {
        clearTimeout(timers.get(folder));
        timers.set(folder, setTimeout(() => {
            timers.delete(folder);
            const signature = codeSignature(folder);
            const current = LOADED.get(folder);
            if(current ? current.signature === signature : (!hasConfig(folder) || isDisabled(folder))) return;

            try {
                console.log(`Plugin "${folder}" ${reloadPlugin(folder)}`);
            } catch(err) {
                if(err.code === 'PLUGIN_BUSY') return schedule(folder, BUSY_RETRY_DELAY);
                console.error("ERROR IN RELOADING PLUGIN : ", folder, err);
            }
        }, delay));
    }

    try {
        [FOLDER_CORE, FOLDER_PLUGINS].filter(root => fs.existsSync(root)).forEach(root => {
            fs.watch(root, { recursive: true }, (event, filename) => {
                if(!filename) return;
                const folder = filename.split(path.sep)[0];
                if(folder.startsWith('.') || !isValidName(folder)) return;
                schedule(folder, RELOAD_DELAY);
            }).on('error', err => console.error("Plugin watcher stopped : ", err.message));
        });
        console.log("Watching plugins for changes");
    } catch(err) {
        console.error("Plugin auto reload is unavailable : ", err.message);
    }
}

// With several instances, a reload asked for in one (publishing, Setup, DevIDE)
// is announced to the others through Redis. File watching cannot be relied on
// for that: it is off in production.
const INSTANCE = require('crypto').randomUUID();
const RELOADS = () => require('./redis').prefix + 'reload';

function announce(folder) {
    const client = require('./redis')();
    client.publish(RELOADS(), JSON.stringify({ from: INSTANCE, folder }))
        .catch(err => console.warn(`Other instances were not told to reload "${folder}" :`, err.message));
}

function reloadEverywhere(folder) {
    const status = reloadPlugin(folder);
    announce(folder);
    return status;
}

function followReloads() {
    const client = require('./redis')();
    const listener = client.duplicate({ maxRetriesPerRequest: null, commandTimeout: undefined });
    listener.on('error', () => {}); // reported by the shared connection
    const apply = folder => {
        try {
            // Removed there, and never loaded here
            if(!LOADED.has(folder) && (!hasConfig(folder) || isDisabled(folder))) return;
            console.log(`Plugin "${folder}" ${reloadPlugin(folder)}`);
        } catch(err) {
            if(err.code === 'PLUGIN_BUSY') return setTimeout(() => apply(folder), BUSY_RETRY_DELAY);
            console.error("ERROR IN RELOADING PLUGIN : ", folder, err);
        }
    };
    listener.on('message', (channel, text) => {
        const { from, folder } = JSON.parse(text);
        if(from !== INSTANCE && isValidName(folder)) apply(folder);
    });
    listener.subscribe(RELOADS()).catch(err => console.warn('Reloads of other instances are not followed :', err.message));
}

module.exports = function(app) {

    // Core first, so their routes are matched first
    const core = listFolder(FOLDER_CORE);
    listFolder(FOLDER_PLUGINS).forEach(folder => {
        if(coreName(folder) && fs.existsSync(path.join(FOLDER_PLUGINS, folder, "plugin.json"))) {
            console.warn(`Ignoring plugins/${folder}: "${coreName(folder)}" is a core plugin`);
        }
    });

    [...core, ...listFolder(FOLDER_PLUGINS).filter(folder => !coreName(folder))].forEach(folder => {
        if(folder.substring(0,1) === ".") return; //Skip hidden files/folders
        if(isDisabled(folder)) return;

        if(!hasConfig(folder)) {
            console.error("ERROR IN LOADING PLUGIN CONFIG (Not Found) : ", folder);
            return;
        }
        try {
            reloadPlugin(folder);
        } catch(err) {
            console.error("ERROR IN LOADING PLUGIN CONFIG : ", folder, err);
        }
    });

    // One entry point for all plugins: it always uses each plugin's latest router
    app.use((req, res, next) => {
        const plugins = [...LOADED.values()];
        let index = 0;
        const run = err => {
            if(err) return next(err);
            const plugin = plugins[index++];
            if(!plugin) return next();
            plugin.router(req, res, failure => {
                // A plugin's catch-all middleware must not fail requests meant for others
                if(failure && failure !== 'router' && !plugin.owns(req.path)) {
                    console.error(`Error in plugin "${plugin.folder}" on ${req.path} :`, failure);
                    return run();
                }
                run(failure);
            });
        };
        run();
    });

    // On by default outside production; PLUGIN_AUTO_RELOAD=true|false overrides
    const setting = process.env.PLUGIN_AUTO_RELOAD;
    if(setting ? setting === "true" : process.env.NODE_ENV !== "production") watchPlugins();
    followReloads();

    console.log("\x1b[34m%s\x1b[0m",`\nApplication/Plugin Initialization Completed with `+Object.keys(PLUGIN_REPO).length+` plugins loaded\n`);
}

global.reloadPlugin = reloadEverywhere;
global.getCorePluginName = coreName;
global.PluginState = { disabled: disabledList, set: setSwitchedOff };

global.getPluginList = function() {
    return PLUGIN_REPO;
}
