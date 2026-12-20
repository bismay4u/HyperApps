// One misbehaving plugin must not take the server down.
//
// Covers errors thrown from timers, events and promises, and user plugins that
// call process.exit(). It cannot cover an endless loop or running out of memory:
// plugins share this process. runner.js (or PM2) restarts the server after those.
let started = false;

// The plugin whose code appears in a stack trace, if any
function pluginIn(stack) {
    const bases = [_CONFIG.PLUGIN_PATH, _CONFIG.PLUGIN_CORE_PATH].map(p => path.resolve(p) + path.sep);
    for (const line of String(stack || '').split('\n')) {
        const base = bases.find(b => line.includes(b));
        if (base) return { name: line.split(base)[1].split(path.sep)[0], user: base === bases[0] };
    }
    return null;
}

function contain(kind, error) {
    const plugin = pluginIn(error?.stack);
    console.error(`${kind}${plugin ? ` in plugin "${plugin.name}"` : ''} :`, error);
    // A failure of the platform itself while starting leaves nothing usable
    if (!plugin && !started) process.exit(1);
}

process.on('uncaughtException', error => contain('Uncaught exception', error));
process.on('unhandledRejection', error => contain('Unhandled rejection', error));

// User plugins may not stop the server. Core plugins restart it on purpose.
const exit = process.exit.bind(process);
process.exit = code => {
    const caller = pluginIn(new Error().stack);
    if (caller?.user) {
        console.error(`Plugin "${caller.name}" tried to stop the server (process.exit). Ignored.`);
        return;
    }
    exit(code);
};

global.Guard = { pluginIn, started: () => { started = true; } };
