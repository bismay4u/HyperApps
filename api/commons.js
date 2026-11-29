//All common and global utilities and functions can be defined here

// Logging — captured before anything else loads.
// Recent lines stay in memory; every line is also appended to logs/ so history survives restarts.
const _util = require('util');
const _LOG_MAX = 500;
const _LOG_RETENTION_DAYS = parseInt(process.env.LOG_RETENTION_DAYS) || 14;
global._LOG_BUFFER = [];
global._LOG_PATH = path.join(_CONFIG.ROOT_PATH, 'logs');
global._LOG_BOOT_ID = Date.now().toString(36); // changes on every restart; "seq" restarts with it
let _logSeq = 0;

const _pad = n => String(n).padStart(2, '0');
const _logDay = d => `${d.getFullYear()}-${_pad(d.getMonth() + 1)}-${_pad(d.getDate())}`;

function _pruneLogs() {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - _LOG_RETENTION_DAYS);
    const oldest = `hyperapps-${_logDay(cutoff)}.jsonl`;
    fs.readdirSync(global._LOG_PATH)
        .filter(f => /^hyperapps-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f < oldest)
        .forEach(f => fs.unlinkSync(path.join(global._LOG_PATH, f)));
}

let _currentLogDay = null;
function _writeLog(level, line) {
    const now = new Date();
    const entry = { seq: ++_logSeq, ts: now.toISOString(), level, line };
    global._LOG_BUFFER.push(entry);
    if (global._LOG_BUFFER.length > _LOG_MAX) global._LOG_BUFFER.shift();

    // A logging failure must never take the server down
    try {
        const day = _logDay(now);
        if (day !== _currentLogDay) {
            fs.mkdirSync(global._LOG_PATH, { recursive: true });
            _pruneLogs();
            _currentLogDay = day;
        }
        fs.appendFileSync(path.join(global._LOG_PATH, `hyperapps-${day}.jsonl`), JSON.stringify(entry) + '\n');
    } catch(e) {}
}

const _origConsole = {};
['log', 'warn', 'error', 'info'].forEach(level => {
    _origConsole[level] = console[level].bind(console);
    console[level] = (...args) => {
        _origConsole[level](...args);
        _writeLog(level, _util.format(...args).replace(/\x1b\[[0-9;]*m/g, ''));
    };
});

// Crashes bypass console.*, so record them before the process dies
process.on('uncaughtExceptionMonitor', err => _writeLog('error', 'Uncaught exception: ' + _util.inspect(err)));

const NodeCache = require("node-cache");
const myCache = new NodeCache({ stdTTL: process.env.CACHE_TTL || 300 });

module.exports = function(app) {

}

global._CACHE = {
    set: function(key, value, ttl) {
        myCache.set(key,value,ttl);
    },

    get: function(key) {
        return myCache.get(key);
    },

    has: function(key) {
        const result =  myCache.has(key);
        return result;
    }
}