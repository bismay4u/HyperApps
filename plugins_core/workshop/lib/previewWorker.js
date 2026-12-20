// Runs one draft's routes.js in its own thread. A crash, an endless loop or
// process.exit here ends this thread only, never the server.
const { workerData, parentPort } = require('worker_threads');
const { createRequire } = require('module');
const vm = require('vm');

const { root, code, base, config, secret } = workerData;
const platform = createRequire(root + '/index.js');
// The same globals a plugin finds on the server
global.fs = platform('fs');
global.path = platform('path');
global.express = platform('express');
global._ = platform('lodash');
global.moment = platform('moment');
global.axios = platform('axios');
global._CONFIG = workerData.platformConfig;

const load = name => {
    if (name === './plugin.json') return config;
    if (name.startsWith('.')) throw new Error(`routes.js cannot load "${name}"`);
    return platform(name);
};

try {
    const module = { exports: {} };
    vm.runInThisContext(`(function (module, exports, require) {${code}\n})`, { filename: 'routes.js' })(module, module.exports, load);
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        if (req.headers['x-preview'] !== secret) return res.status(403).end();
        req.user = JSON.parse(decodeURIComponent(req.headers['x-user'] || 'null'));
        next();
    });
    const router = express.Router();
    module.exports(base, router, {});
    app.use(router);
    app.use((req, res) => res.status(404).json({ error: 'The app has no such address' }));
    app.use((error, req, res, next) => res.status(500).json({ error: String(error && error.message || error) }));
    const server = app.listen(0, '127.0.0.1', () => parentPort.postMessage({ port: server.address().port }));
} catch (error) {
    parentPort.postMessage({ error: String(error && error.message || error) });
}
