//Baseapp Controller for handling base application routes
//
// Every plugin gets its own router, so one plugin can be loaded, replaced or
// removed while the server keeps running.
const Module = require('module');

const FOLDER_PLUGINS = _CONFIG.PLUGIN_PATH;
const PLUGIN_REPO = {};
const LOADED = new Map();     // folder -> { router, hooks, signature }
const SKIPPED_DIRS = ['www', 'node_modules'];
// Files anyone may load from a restricted plugin; everything else needs a role
const PUBLIC_ASSET = /\.(js|mjs|css|map|json|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot)$/i;
const RELOAD_DELAY = 500;
const BUSY_RETRY_DELAY = 5000;

const isValidName = folder => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(folder);

function isDisabled(folder) {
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
    try { walk(path.join(FOLDER_PLUGINS, folder), 0); } catch(e) { return ''; }
    return parts.sort().join('|');
}

// Forget a plugin's modules so the next require() reads them from disk again.
// Returns what was removed, so a failed reload can put it back.
function purgeModules(folder) {
    let root;
    try { root = fs.realpathSync(path.join(FOLDER_PLUGINS, folder)) + path.sep; } catch(e) { return {}; }
    const removed = {};
    Object.keys(require.cache)
        .filter(file => file.startsWith(root) && !file.includes(`${path.sep}node_modules${path.sep}`))
        .forEach(file => {
            removed[file] = require.cache[file];
            delete require.cache[file];
        });
    // Node also keeps every child module referenced from here
    module.children = module.children.filter(child => !removed[child.filename]);
    return removed;
}

function buildPlugin(folder) {
    const pluginDir = path.join(FOLDER_PLUGINS, folder);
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
    if(fs.existsSync(servicePath)) {
        // A service may return { dispose, busy } to take part in reloads
        const returned = require(servicePath)('/api/'+folder, router);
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
        router.use('/'+folder, express.static(wwwPath));
    }

    const info = {
        ...config,
        url: '/'+folder,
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

    if(isDisabled(folder) || !fs.existsSync(path.join(FOLDER_PLUGINS, folder, "plugin.json"))) {
        if(!current) throw new Error(`Plugin "${folder}" cannot be loaded: no plugin.json, or disabled in this environment`);
        disposePlugin(folder, current);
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

    LOADED.set(folder, { router: next.router, hooks: next.hooks, signature });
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
            const hasConfig = fs.existsSync(path.join(FOLDER_PLUGINS, folder, "plugin.json"));
            if(current ? current.signature === signature : (!hasConfig || isDisabled(folder))) return;

            try {
                console.log(`Plugin "${folder}" ${reloadPlugin(folder)}`);
            } catch(err) {
                if(err.code === 'PLUGIN_BUSY') return schedule(folder, BUSY_RETRY_DELAY);
                console.error("ERROR IN RELOADING PLUGIN : ", folder, err);
            }
        }, delay));
    }

    try {
        fs.watch(FOLDER_PLUGINS, { recursive: true }, (event, filename) => {
            if(!filename) return;
            const folder = filename.split(path.sep)[0];
            if(folder.startsWith('.') || !isValidName(folder)) return;
            schedule(folder, RELOAD_DELAY);
        }).on('error', err => console.error("Plugin watcher stopped : ", err.message));
        console.log("Watching plugins for changes");
    } catch(err) {
        console.error("Plugin auto reload is unavailable : ", err.message);
    }
}

module.exports = function(app) {

    fs.readdirSync(FOLDER_PLUGINS).forEach(folder => {
        if(folder.substring(0,1) === ".") return; //Skip hidden files/folders
        if(isDisabled(folder)) return;

        if(!fs.existsSync(path.join(FOLDER_PLUGINS, folder, "plugin.json"))) {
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
            plugin.router(req, res, run);
        };
        run();
    });

    // On by default outside production; PLUGIN_AUTO_RELOAD=true|false overrides
    const setting = process.env.PLUGIN_AUTO_RELOAD;
    if(setting ? setting === "true" : process.env.NODE_ENV !== "production") watchPlugins();

    console.log("\x1b[34m%s\x1b[0m",`\nApplication/Plugin Initialization Completed with `+Object.keys(PLUGIN_REPO).length+` plugins loaded\n`);
}

global.reloadPlugin = reloadPlugin;

global.getPluginList = function() {
    return PLUGIN_REPO;
}
