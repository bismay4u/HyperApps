// Cache for plugins: Cache.for('name'), also given to a service as `cache`.
// Kept in Redis, so all server instances share it. When Redis cannot be reached
// it counts as empty: nothing fails because of it.
const redis = require('./redis');

const DEFAULT_TTL = 300;  // seconds
const loading = new Map(); // full key -> promise, so one slow read runs once


function open(plugin) {
    const prefix = `${redis.prefix}cache:${plugin}:`;
    const full = key => prefix + key;
    // Counted in Redis so that a delete on one instance is seen by the others
    const counter = `${redis.prefix}cachever:${plugin}`;
    const changed = async () => {
        try { await redis().incr(counter); } catch (e) {}
    };
    const version = async () => {
        try { return await redis().get(counter); } catch (e) { return NaN; }
    };

    async function read(key) {
        try { return await redis().get(full(key)); }
        catch (e) { return null; }
    }
    // undefined when there is nothing
    async function get(key) {
        const value = await read(key);
        return value === null ? undefined : JSON.parse(value);
    }
    // Values are stored as JSON, so what comes back is always a copy
    async function set(key, value, ttl = DEFAULT_TTL) {
        const text = JSON.stringify(value);
        if (text === undefined || !(ttl > 0)) return;
        try { await redis().set(full(key), text, 'EX', Math.ceil(ttl)); } catch (e) {}
    }
    async function del(key) {
        await changed();
        loading.delete(full(key));
        try { await redis().del(full(key)); } catch (e) { console.warn(`Cache entry of "${plugin}" not removed :`, e.message); }
    }
    async function clear() {
        await changed();
        [...loading.keys()].filter(k => k.startsWith(prefix)).forEach(k => loading.delete(k));
        try {
            let cursor = '0';
            do {
                const [next, keys] = await redis().scan(cursor, 'MATCH', prefix + '*', 'COUNT', 200);
                if (keys.length) await redis().del(...keys);
                cursor = next;
            } while (cursor !== '0');
        } catch (e) { console.warn(`Cache of "${plugin}" not cleared :`, e.message); }
    }
    // The cached value, or what load() returns, which is then cached
    async function remember(key, ttl, load) {
        const found = await get(key);
        if (found !== undefined) return found;
        const id = full(key);
        if (!loading.has(id)) {
            const task = (async () => {
                const before = await version();
                const value = await load();
                // Deleted while loading: what was read may be out of date
                if (before === await version()) await set(key, value, ttl);
                return value;
            })().finally(() => { if (loading.get(id) === task) loading.delete(id); });
            loading.set(id, task);
        }
        return loading.get(id);
    }

    return { get, set, del, clear, remember };
}

global.Cache = { for: open };
