// Cache for plugins: Cache.for('name'), also given to a service as `cache`.
// Kept in Redis when REDIS_URL is set, otherwise in the server's memory.
// A cache that cannot be reached counts as empty: nothing fails because of it.
const redis = require('./redis');

const MAX_ENTRIES = 1000; // memory only, oldest dropped first
const DEFAULT_TTL = 300;  // seconds
const memory = new Map(); // full key -> { value, until }
const loading = new Map(); // full key -> promise, so one slow read runs once

const changes = new Map(); // plugin -> times cleared or deleted from (without Redis)

function open(plugin) {
    const prefix = `${redis.prefix}cache:${plugin}:`;
    const full = key => prefix + key;
    // Counted in Redis so that a delete on one instance is seen by the others
    const counter = `${redis.prefix}cachever:${plugin}`;
    const changed = async () => {
        changes.set(plugin, (changes.get(plugin) || 0) + 1);
        try { await redis()?.incr(counter); } catch (e) {}
    };
    const version = async () => {
        if (!redis()) return changes.get(plugin) || 0;
        try { return await redis().get(counter); } catch (e) { return NaN; }
    };

    async function read(key) {
        const client = redis();
        if (client) {
            try { return await client.get(full(key)); }
            catch (e) { return null; }
        }
        const entry = memory.get(full(key));
        if (!entry) return null;
        if (entry.until <= Date.now()) { memory.delete(full(key)); return null; }
        return entry.value;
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
        const client = redis();
        if (client) {
            try { await client.set(full(key), text, 'EX', Math.ceil(ttl)); } catch (e) {}
            return;
        }
        memory.delete(full(key));
        memory.set(full(key), { value: text, until: Date.now() + ttl * 1000 });
        if (memory.size > MAX_ENTRIES) memory.delete(memory.keys().next().value);
    }
    async function del(key) {
        await changed();
        memory.delete(full(key));
        loading.delete(full(key));
        try { await redis()?.del(full(key)); } catch (e) { console.warn(`Cache entry of "${plugin}" not removed :`, e.message); }
    }
    async function clear() {
        await changed();
        for (const map of [memory, loading]) [...map.keys()].filter(k => k.startsWith(prefix)).forEach(k => map.delete(k));
        const client = redis();
        if (!client) return;
        try {
            let cursor = '0';
            do {
                const [next, keys] = await client.scan(cursor, 'MATCH', prefix + '*', 'COUNT', 200);
                if (keys.length) await client.del(...keys);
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
