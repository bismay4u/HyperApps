// Who uses which plugin, counted per day for Setup > Reports.
// Types: view (a page was opened), api (a call), create, edit, import.
const DIR = path.join(_CONFIG.ROOT_PATH, 'data/activity');
const FLUSH_DELAY = 10000;

const months = new Map();   // month -> { "day|plugin|user|type": count }
const dirty = new Set();
let timer = null;

const file = month => path.join(DIR, `${month}.json`);

function counts(month) {
    if (!months.has(month)) {
        let data = {};
        try { data = JSON.parse(fs.readFileSync(file(month), 'utf8')); } catch (e) {}
        months.set(month, data);
    }
    return months.get(month);
}

function flush() {
    clearTimeout(timer);
    timer = null;
    try {
        if (dirty.size) fs.mkdirSync(DIR, { recursive: true });
        dirty.forEach(month => fs.writeFileSync(file(month), JSON.stringify(months.get(month))));
        dirty.clear();
    } catch (e) {
        console.error('Activity could not be saved :', e.message);
    }
}

function record(plugin, user, type) {
    const day = new Date().toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const data = counts(month);
    const key = [day, plugin, user || 'anonymous', type].join('|');
    data[key] = (data[key] || 0) + 1;
    dirty.add(month);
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
