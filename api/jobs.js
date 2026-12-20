// Background jobs for plugins: Jobs.for('name'), also given to a service as `jobs`.
//
//   jobs.define('report', async (data, job) => { job.progress({ step: 'Half way' }); }, { attempts: 1, failed });
//   await jobs.add('report', { id: 7 }, { key: 'report-7' });
//   await jobs.get('report-7')   // { state: 'queued' | 'running' | 'done' | 'failed', progress, error, ... }
//   jobs.every('report', '0 2 * * *', { id: 7 });
//
// With REDIS_URL set, any number of server instances share the jobs: each is run
// by one of them, and limits and schedules count across all. Without Redis the
// records are in data/jobs/, which is for a single instance only.
// An instance that dies loses its claim on a job after a short while. The job is
// then run again if it has attempts left, otherwise failed() is told.
const redis = require('./redis');

const KEEP_FINISHED = 24 * 3600; // seconds
const RETRY_DELAY = 5000;        // times the number of tries so far
const LEASE = parseInt(process.env.HYPERAPPS_JOB_LEASE_MS) || 30000;
const POLL = 1000;               // how soon work added by another instance is seen
const spaces = new Map();

if (Number(process.env.NODE_APP_INSTANCE) > 0 && !process.env.REDIS_URL) {
    console.warn('Several instances are running without REDIS_URL: background jobs and cache are not shared between them. Set REDIS_URL.');
}

const isActive = record => Boolean(record) && record.state !== 'done' && record.state !== 'failed';
const json = text => text ? JSON.parse(text) : undefined;

// ── Redis: every change that must not be split is a script ────────────────────
const ADD = `
local state = redis.call('hget', KEYS[1], 'state')
if state and state ~= 'done' and state ~= 'failed' then return 0 end
redis.call('del', KEYS[1])
redis.call('hset', KEYS[1], 'name', ARGV[2], 'data', ARGV[3], 'progress', ARGV[4], 'state', 'queued', 'tries', 0, 'at', ARGV[5])
redis.call('zadd', KEYS[2], ARGV[5], ARGV[1])
return 1`;
// Jobs of instances that stopped renewing go back in line, then one is taken
const CLAIM = `
local queue, running, prefix, now, lease, limit, owner = KEYS[1], KEYS[2], ARGV[1], tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4]), ARGV[5]
for _, key in ipairs(redis.call('zrangebyscore', running, '-inf', now)) do
    redis.call('zrem', running, key)
    redis.call('hset', prefix .. key, 'state', 'interrupted', 'owner', '')
    redis.call('zadd', queue, 0, key)
end
local mine = {}
for i = 6, #ARGV do mine[ARGV[i]] = true end
for _, key in ipairs(redis.call('zrangebyscore', queue, '-inf', now)) do
    local job = prefix .. key
    local name, state = unpack(redis.call('hmget', job, 'name', 'state'))
    if not name then
        redis.call('zrem', queue, key)
    elseif mine[name] and (state == 'interrupted' or redis.call('zcard', running) < limit) then
        redis.call('zrem', queue, key)
        redis.call('zadd', running, now + lease, key)
        redis.call('hset', job, 'state', 'running', 'owner', owner)
        return { key, state }
    end
end
return false`;
// Only the instance that holds a job may change it
const CHANGE = `
if redis.call('hget', KEYS[1], 'owner') ~= ARGV[1] then return 0 end
for i = 5, #ARGV, 2 do redis.call('hset', KEYS[1], ARGV[i], ARGV[i + 1]) end
if ARGV[3] == 'finish' then
    redis.call('zrem', KEYS[2], ARGV[2])
    redis.call('expire', KEYS[1], ARGV[4])
elseif ARGV[3] == 'retry' then
    redis.call('zrem', KEYS[2], ARGV[2])
    redis.call('zadd', KEYS[3], ARGV[4], ARGV[2])
else
    redis.call('zadd', KEYS[2], 'XX', ARGV[4], ARGV[2])
end
return 1`;
const RELEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;
const RENEW = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) end return 0`;

function redisStore(plugin) {
    const root = `${redis.prefix}jobs:${plugin}:`;
    const prefix = root + 'job:', queue = root + 'queue', running = root + 'running';
    const change = (key, owner, kind, value, fields) => redis().eval(CHANGE, 3, prefix + key, running, queue,
        owner, key, kind, value, ...Object.entries(fields).flat());

    async function get(key) {
        const h = await redis().hgetall(prefix + key);
        if (!h.name) return undefined;
        return { key, name: h.name, data: json(h.data), progress: json(h.progress), state: h.state, error: h.error,
            tries: Number(h.tries), at: Number(h.at), ended: h.ended ? Number(h.ended) : undefined };
    }
    return {
        get,
        add: async r => Boolean(await redis().eval(ADD, 2, prefix + r.key, queue, r.key, r.name, JSON.stringify(r.data), JSON.stringify(r.progress) || '', r.at)),
        async claim(names, limit, owner) {
            const found = await redis().eval(CLAIM, 2, queue, running, prefix, Date.now(), LEASE, limit, owner, ...names);
            return found ? { ...await get(found[0]), interrupted: found[1] === 'interrupted' } : null;
        },
        renew: (key, owner) => change(key, owner, 'renew', Date.now() + LEASE, {}),
        progress: (key, owner, info) => change(key, owner, 'renew', Date.now() + LEASE, { progress: JSON.stringify(info) || '' }),
        tries: (key, owner, tries) => change(key, owner, 'renew', Date.now() + LEASE, { tries }),
        finish: (key, owner, state, error = '') => change(key, owner, 'finish', KEEP_FINISHED, { state, error, ended: Date.now(), owner: '' }),
        retry: (key, owner, after) => change(key, owner, 'retry', after, { state: 'queued', owner: '' }),
        // True for the one instance that gets there first
        first: async (mark, seconds) => Boolean(await redis().set(root + 'once:' + mark, 1, 'EX', seconds, 'NX')),
        async lock(name, owner, ms) { return Boolean(await redis().set(root + 'lock:' + name, owner, 'PX', ms, 'NX')); },
        relock: (name, owner, ms) => redis().eval(RENEW, 1, root + 'lock:' + name, owner, ms),
        unlock: (name, owner) => redis().eval(RELEASE, 1, root + 'lock:' + name, owner),
        locked: async name => Boolean(await redis().exists(root + 'lock:' + name))
    };
}

// ── One instance, no Redis ────────────────────────────────────────────────────
function localStore(plugin) {
    const file = path.join(_CONFIG.ROOT_PATH, 'data/jobs', `${plugin}.json`);
    const records = new Map();
    const locks = new Map();
    try {
        for (const r of JSON.parse(fs.readFileSync(file, 'utf8'))) {
            if (r.state === 'running') Object.assign(r, { state: 'interrupted', owner: '' });
            records.set(r.key, r);
        }
    } catch (e) {
        if (e.code !== 'ENOENT') console.warn(`Jobs of "${plugin}" not read :`, e.message);
    }
    function save() {
        const old = Date.now() - KEEP_FINISHED * 1000;
        for (const [key, r] of records) if (!isActive(r) && r.ended < old) records.delete(key);
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file + '.tmp', JSON.stringify([...records.values()]), { mode: 0o600 });
            fs.renameSync(file + '.tmp', file);
        } catch (e) { console.warn(`Jobs of "${plugin}" not saved :`, e.message); }
    }
    const change = (key, owner, fields) => {
        const r = records.get(key);
        if (r?.owner !== owner) return;
        Object.assign(r, fields);
        save();
    };
    return {
        get: async key => records.has(key) ? structuredClone(records.get(key)) : undefined,
        async add(r) {
            if (isActive(records.get(r.key))) return false;
            records.delete(r.key); // to the end of the line
            records.set(r.key, { ...structuredClone(r), state: 'queued', tries: 0 });
            save();
            return true;
        },
        async claim(names, limit, owner) {
            const running = [...records.values()].filter(r => r.state === 'running').length;
            const r = [...records.values()].find(r => names.includes(r.name) && !(r.after > Date.now())
                && (r.state === 'interrupted' || (r.state === 'queued' && running < limit)));
            if (!r) return null;
            const interrupted = r.state === 'interrupted';
            Object.assign(r, { state: 'running', owner });
            save();
            return { ...structuredClone(r), interrupted };
        },
        renew: async () => {},
        progress: async (key, owner, progress) => change(key, owner, { progress }),
        tries: async (key, owner, tries) => change(key, owner, { tries }),
        finish: async (key, owner, state, error = '') => change(key, owner, { state, error, ended: Date.now(), owner: '' }),
        retry: async (key, owner, after) => change(key, owner, { state: 'queued', after, owner: '' }),
        first: async () => true,
        async lock(name, owner) { if (locks.has(name)) return false; locks.set(name, owner); return true; },
        relock: async () => {},
        unlock: async (name, owner) => { if (locks.get(name) === owner) locks.delete(name); },
        locked: async name => locks.has(name)
    };
}

// ── Running them ──────────────────────────────────────────────────────────────
const warn = (space, e) => {
    if (Date.now() - (space.warned || 0) > 60000) console.warn(`Jobs of "${space.plugin}" :`, e.message);
    space.warned = Date.now();
};

async function execute(space, record, owner) {
    const { store } = space;
    const handler = space.handlers.get(record.name);
    const { key } = record;
    space.mine.add(key);
    const beat = setInterval(() => store.renew(key, owner).catch(e => warn(space, e)), LEASE / 3);
    try {
        // Claimed again after its instance died
        if (record.interrupted && record.tries >= handler.attempts) throw Object.assign(new Error('The server stopped while this was running'), { final: true });
        record.tries++;
        await store.tries(key, owner, record.tries);
        await handler.run(record.data, { key, progress: info => store.progress(key, owner, info).catch(e => warn(space, e)) });
        await store.finish(key, owner, 'done');
    } catch (e) {
        console.error(`Job "${space.plugin}/${record.name}" failed :`, e.message);
        try {
            if (!e.final && record.tries < handler.attempts) await store.retry(key, owner, Date.now() + RETRY_DELAY * record.tries);
            else {
                // Told before the job is marked finished, so its effects are there by then
                try { await handler.failed?.(record.data, e); }
                catch (problem) { console.error(`Job "${space.plugin}/${record.name}" failure handler :`, problem); }
                await store.finish(key, owner, 'failed', e.message);
            }
        } catch (problem) { warn(space, problem); }
    } finally {
        clearInterval(beat);
        space.mine.delete(key);
        pump(space);
    }
}

// Starts what can start. Never inside the caller of add() or define().
function pump(space) {
    if (space.pumping) { space.again = true; return; }
    space.pumping = true;
    setImmediate(async () => {
        try {
            do {
                space.again = false;
                while (space.handlers.size) {
                    const owner = uuidv4();
                    const record = await space.store.claim([...space.handlers.keys()], space.concurrency, owner);
                    if (!record) break;
                    execute(space, record, owner);
                }
            } while (space.again);
        } catch (e) { warn(space, e); }
        space.pumping = false;
    });
}

function spaceOf(plugin) {
    let space = spaces.get(plugin);
    if (!space) {
        const store = process.env.REDIS_URL ? redisStore(plugin) : localStore(plugin);
        space = { plugin, store, handlers: new Map(), schedules: new Map(), mine: new Set(), concurrency: 2, pumping: false };
        spaces.set(plugin, space);
    }
    return space;
}

// Looked up on first use, so a plugin without jobs costs nothing
function open(plugin) {
    const space = () => spaceOf(plugin);

    function define(name, run, { attempts = 1, failed } = {}) {
        const s = space();
        s.handlers.set(name, { run, attempts, failed });
        s.timer ||= setInterval(() => pump(s), POLL);
        s.timer.unref?.();
        pump(s);
    }
    // One unfinished job per key
    async function add(name, data = {}, { key, progress } = {}) {
        const s = space();
        const record = { key: String(key ?? `${name}:${uuidv4()}`), name, data, progress, at: Date.now() };
        if (!await s.store.add(record)) throw Object.assign(new Error('This is already running'), { status: 409 });
        pump(s);
        return { ...record, state: 'queued', tries: 0 };
    }
    const get = key => space().store.get(String(key));

    // Across instances, one of them adds the job at each time
    function every(name, expression, data = {}) {
        const s = space();
        s.schedules.get(name)?.stop();
        s.schedules.set(name, require('node-cron').schedule(expression, async context => {
            try {
                // The planned time, so that every instance names this run the same
                if (!await s.store.first(`${name}:${Math.round(context.date.getTime() / 1000)}`, 120)) return;
                await add(name, data, { key: `every:${name}` });
            } catch (e) { if (e.status !== 409) warn(s, e); }
        }));
    }

    // For work done outside a job that only one instance may do at a time.
    // Returns the function that releases it, or null when it is taken.
    async function lock(name, ms = LEASE) {
        const { store } = space();
        const owner = uuidv4();
        if (!await store.lock(name, owner, ms)) return null;
        const beat = setInterval(() => store.relock(name, owner, ms).catch(() => {}), ms / 3);
        return async () => {
            clearInterval(beat);
            try { await store.unlock(name, owner); } catch (e) { warn(space(), e); }
        };
    }

    return {
        define, add, get, every, lock,
        locked: name => space().store.locked(name),
        active: async key => isActive(await get(key)),
        limit: concurrency => { space().concurrency = concurrency; pump(space()); },
        // Running in this instance: what a reload of the plugin has to wait for
        busy: () => space().mine.size > 0,
        // The plugin was removed: nothing more of it runs
        stop: () => {
            const s = spaces.get(plugin);
            if (!s) return;
            clearInterval(s.timer);
            s.timer = null;
            s.schedules.forEach(task => task.stop());
            s.schedules.clear();
            s.handlers.clear();
        }
    };
}

global.Jobs = { for: open };
