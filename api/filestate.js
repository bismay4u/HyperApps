// State that several instances on one server share through files: lock files,
// and small JSON documents changed one instance at a time.
const own = String(process.pid);
const pause = new Int32Array(new SharedArrayBuffer(4));

const alive = pid => {
    try { process.kill(pid, 0); return true; }
    catch (e) { return e.code === 'EPERM'; }
};

// Takes the lock file if it is free. One left by a process that ended, or older
// than maxAge, is removed for the next try.
function take(lock, maxAge) {
    try {
        fs.writeFileSync(lock, own, { flag: 'wx' });
        return true;
    } catch (e) {
        if (e.code === 'ENOENT') { fs.mkdirSync(path.dirname(lock), { recursive: true }); return false; }
        if (e.code !== 'EEXIST') throw e;
    }
    try {
        const pid = Number(fs.readFileSync(lock, 'utf8'));
        if ((pid && !alive(pid)) || Date.now() - fs.statSync(lock).mtimeMs > maxAge) fs.rmSync(lock, { force: true });
    } catch (gone) {}
    return false;
}

// Runs a short synchronous change while no other instance runs one on this file
function holding(file, change) {
    const lock = file + '.lock';
    while (!take(lock, 10000)) Atomics.wait(pause, 0, 0, 5);
    try { return change(); } finally { fs.rmSync(lock, { force: true }); }
}

// For longer work: waits without blocking, returns the function that releases
async function acquire(lock, maxAge) {
    while (!take(lock, maxAge)) await new Promise(done => setTimeout(done, 50));
    return () => fs.rmSync(lock, { force: true });
}

function read(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) {
        if (e.code !== 'ENOENT') console.warn(`${file} could not be read :`, e.message);
        return fallback;
    }
}

// change(data) edits the document in place; its return value is passed back
function update(file, fallback, change) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return holding(file, () => {
        const data = read(file, fallback);
        const result = change(data);
        const temp = `${file}.${own}.tmp`;
        fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600 });
        fs.renameSync(temp, file);
        return result;
    });
}

module.exports = { holding, acquire, read, update, alive };
