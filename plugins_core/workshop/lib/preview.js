// Lets a draft's routes.js answer its preview before publishing, in a thread of
// its own and with its own test data.
const crypto = require('crypto');
const { Worker } = require('worker_threads');
const { fail, hash } = require('./store');

const DIR = path.join(_CONFIG.ROOT_PATH, 'data/workshop/preview');
const START_TIMEOUT = 5000;
const CALL_TIMEOUT = 10000;
const IDLE = 5 * 60 * 1000;
const running = new Map();   // app id -> { key, worker, ready, timer }

function start(code, plugin, folder, name) {
    const secret = crypto.randomBytes(16).toString('hex');
    const worker = new Worker(path.join(__dirname, 'previewWorker.js'), {
        env: {},   // no keys or settings of the server
        resourceLimits: { maxOldGenerationSizeMb: 128 },
        workerData: { root: _CONFIG.ROOT_PATH, platformConfig: { ..._CONFIG }, code, base: '/api/' + plugin, config: { name, folder }, secret }
    });
    worker.unref();
    const ready = new Promise((resolve, reject) => {
        const stop = message => { worker.terminate(); reject(fail(message, 500)); };
        const timer = setTimeout(() => stop('The service did not start in 5 seconds'), START_TIMEOUT);
        worker.once('message', m => { clearTimeout(timer); m.error ? stop('The service could not start: ' + m.error) : resolve({ port: m.port, secret }); });
        worker.once('error', e => { clearTimeout(timer); reject(fail('The service crashed: ' + e.message, 500)); });
        worker.once('exit', () => { clearTimeout(timer); reject(fail('The service stopped while starting', 500)); });
    });
    ready.catch(() => {});
    worker.on('error', e => console.warn(`[workshop] preview of "${plugin}" crashed :`, e.message));
    return { worker, ready };
}

function stop(id) {
    const entry = running.get(id);
    if (!entry) return;
    running.delete(id);
    clearTimeout(entry.timer);
    entry.worker.terminate();
}

function get(app) {
    const key = hash([app.files['routes.js'], app.plugin]);
    let entry = running.get(app.id);
    if (entry?.key !== key) {
        stop(app.id);
        entry = { key, ...start(app.files['routes.js'], app.plugin, `workshop/preview/${app.id}`, app.name) };
        running.set(app.id, entry);
        const mine = entry;
        const forget = () => { if (running.get(app.id) === mine) running.delete(app.id); };
        entry.worker.once('exit', forget);
        entry.ready.catch(forget);
    }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => stop(app.id), IDLE);
    entry.timer.unref();
    return entry;
}

// Passes one request from the preview to the draft service
async function call(app, req, res) {
    const { port, secret } = await get(app).ready;
    const sends = !['GET', 'HEAD'].includes(req.method) && req.body !== undefined;
    let answer;
    try {
        answer = await axios({
            method: req.method, url: `http://127.0.0.1:${port}${req.url}`, data: sends ? JSON.stringify(req.body) : undefined,
            headers: { 'x-preview': secret, 'x-user': encodeURIComponent(JSON.stringify(req.user)), ...(sends && { 'content-type': 'application/json' }) },
            timeout: CALL_TIMEOUT, responseType: 'arraybuffer', validateStatus: () => true, proxy: false, maxRedirects: 0, maxContentLength: 5 * 1024 * 1024
        });
    } catch (e) {
        stop(app.id);
        throw fail(e.code === 'ECONNABORTED' ? 'The service did not answer in 10 seconds and was stopped' : 'The service stopped while answering', 504);
    }
    res.status(answer.status).set('Content-Type', answer.headers['content-type'] || 'text/plain').set('X-Content-Type-Options', 'nosniff').send(Buffer.from(answer.data));
}

// Before publishing: does the service start at all?
async function check(app) {
    const trial = start(app.files['routes.js'], app.plugin, `workshop/preview/${app.id}`, app.name);
    try { await trial.ready; }
    finally { trial.worker.terminate(); }
}

function remove(app) {
    stop(app.id);
    fs.rmSync(path.join(DIR, app.id), { recursive: true, force: true });
}

const stopAll = () => [...running.keys()].forEach(stop);

module.exports = { call, check, remove, stopAll };
