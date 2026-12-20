// Read-only access to the in-memory log buffer and the daily log files written by api/commons.js
const LEVELS = ['log', 'info', 'warn', 'error'];
const MAX_READ_BYTES = 5 * 1024 * 1024;

const logFile = date => path.join(global._LOG_PATH, `hyperapps-${date}.jsonl`);
const isDate = date => /^\d{4}-\d{2}-\d{2}$/.test(date);

// Reads at most the last MAX_READ_BYTES so a very large day cannot exhaust memory
function readDay(date) {
    const file = logFile(date);
    if (!fs.existsSync(file)) return { entries: [], truncated: false };
    const size = fs.statSync(file).size;
    const length = Math.min(size, MAX_READ_BYTES);
    const buf = Buffer.alloc(length);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, length, size - length); }
    finally { fs.closeSync(fd); }

    const lines = buf.toString('utf8').split('\n');
    if (size > length) lines.shift(); // first line is partial
    const entries = [];
    for (const line of lines) {
        try { if (line) entries.push(JSON.parse(line)); } catch(e) {}
    }
    return { entries, truncated: size > length };
}

function adminOnly(req, res, next) {
    if (!req.user.roles.includes('admin')) return res.status(403).json({ error: 'Admin access required' });
    next();
}

module.exports = function(basePath, app) {
    const guard = [authMiddleware.required, adminOnly];

    // ?date=YYYY-MM-DD reads a log file; without it, returns the live buffer (use ?after=seq to poll)
    app.get(basePath + '/entries', guard, (req, res) => {
        const date = String(req.query.date || '');
        if (date && !isDate(date)) return res.status(400).json({ error: 'Invalid date' });

        const level = String(req.query.level || '');
        const query = String(req.query.q || '').toLowerCase();
        const after = parseInt(req.query.after) || 0;
        const limit = Math.min(Math.max(parseInt(req.query.limit) || 500, 1), 2000);

        const source = date ? readDay(date) : { entries: global._LOG_BUFFER, truncated: false };
        const lastSeq = source.entries.length ? source.entries[source.entries.length - 1].seq : 0;
        const entries = source.entries.filter(e =>
            (date || e.seq > after) &&
            (!LEVELS.includes(level) || e.level === level) &&
            (!query || e.line.toLowerCase().includes(query)));

        res.json({
            bootId: global._LOG_BOOT_ID,
            lastSeq,
            truncated: source.truncated || entries.length > limit,
            entries: entries.slice(-limit)
        });
    });

    app.get(basePath + '/files', guard, (req, res) => {
        if (!fs.existsSync(global._LOG_PATH)) return res.json([]);
        const files = fs.readdirSync(global._LOG_PATH)
            .map(name => name.match(/^hyperapps-(\d{4}-\d{2}-\d{2})\.jsonl$/))
            .filter(Boolean)
            .map(([name, date]) => ({ date, size: fs.statSync(path.join(global._LOG_PATH, name)).size }))
            .sort((a, b) => b.date.localeCompare(a.date));
        res.json(files);
    });

    app.get(basePath + '/download', guard, (req, res) => {
        const date = String(req.query.date || '');
        if (!isDate(date) || !fs.existsSync(logFile(date))) return res.status(404).json({ error: 'Log file not found' });
        res.download(logFile(date));
    });
};
