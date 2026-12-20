// Who uses which plugin, counted per day for Setup > Reports.
// Types: view (a page was opened), api (a call), create, edit, import.
const shared = require('./filestate');

const DIR = path.join(_CONFIG.ROOT_PATH, 'data/activity');
const FLUSH_DELAY = 10000;

// What this instance has counted and not yet added to the files
const pending = new Map();   // month -> { "day|plugin|user|type": count }
let timer = null;

const file = month => path.join(DIR, `${month}.json`);
const add = (data, more) => {
    for (const [key, count] of Object.entries(more || {})) data[key] = (data[key] || 0) + count;
    return data;
};
const counts = month => add(shared.read(file(month), {}), pending.get(month));

function flush() {
    clearTimeout(timer);
    timer = null;
    try {
        for (const [month, more] of pending) {
            shared.update(file(month), {}, data => { add(data, more); });
            pending.delete(month);
        }
    } catch (e) {
        console.error('Activity could not be saved :', e.message);
    }
}

function record(plugin, user, type) {
    const day = new Date().toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    if (!pending.has(month)) pending.set(month, {});
    add(pending.get(month), { [[day, plugin, user || 'anonymous', type].join('|')]: 1 });
    if (!timer) {
        timer = setTimeout(flush, FLUSH_DELAY);
        timer.unref();
    }
}

// Rows between two days (YYYY-MM-DD), both included
function query(from, to) {
    const rows = [];
    const cursor = moment.utc(from).startOf('month');
    const last = moment.utc(to);
    for (; !cursor.isAfter(last); cursor.add(1, 'month')) {
        for (const [key, count] of Object.entries(counts(cursor.format('YYYY-MM')))) {
            const [day, plugin, user, type] = key.split('|');
            if (day >= from && day <= to) rows.push({ day, plugin, user, type, count });
        }
    }
    return rows;
}

process.on('exit', flush);

global.Activity = { record, query, flush };
