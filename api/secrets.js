// Encrypted storage for passwords and API keys (data/secrets.json).
//
// The master key comes from HYPERAPPS_SECRET_KEY in .env or, when that is not
// set, from Redis (REDIS_URL), where one is generated on first use. It is never
// written next to the data. If the key is lost or changed, only the secrets
// have to be entered again: settings and profiles are stored elsewhere.
const crypto = require('crypto');

const FILE = path.join(_CONFIG.ROOT_PATH, 'data/secrets.json');
const REDIS_KEY = 'hyperapps:secret-key';
const MIN_LENGTH = 32;
const HOW = 'Set HYPERAPPS_SECRET_KEY (32 characters or more) in .env, or REDIS_URL, and restart. '
    + 'A key can be made with: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"';

let master = null;
let problem = HOW;

const stored = () => {
    try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); }
    catch (e) {
        if (e.code === 'ENOENT') return {};
        throw e;
    }
};

function write(data) {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(FILE + '.tmp', FILE);
}

function use(value) {
    if (String(value || '').length < MIN_LENGTH) {
        problem = `The secret key is shorter than ${MIN_LENGTH} characters. ${HOW}`;
        return;
    }
    master = crypto.createHash('sha256').update(String(value)).digest();
    problem = null;
}

async function fromRedis(url) {
    const Redis = require('ioredis');
    const redis = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: 5000, retryStrategy: () => null });
    redis.on('error', () => {});
    try {
        await redis.connect();
        let value = await redis.get(REDIS_KEY);
        // Never replace a lost key silently while secrets exist that need the old one
        if (!value && !Object.keys(stored()).length) {
            await redis.set(REDIS_KEY, crypto.randomBytes(32).toString('hex'), 'NX');
            value = await redis.get(REDIS_KEY);
        }
        if (value) use(value);
        else problem = 'The secret key is no longer in Redis. Enter the keys again after setting one.';
    } finally {
        redis.disconnect();
    }
}

const fromEnv = process.env.HYPERAPPS_SECRET_KEY;
delete process.env.HYPERAPPS_SECRET_KEY; // plugins and child processes have no use for it
if (fromEnv) use(fromEnv);

const ready = (!fromEnv && process.env.REDIS_URL
    ? fromRedis(process.env.REDIS_URL).catch(e => { problem = `Redis could not be reached: ${e.message}`; })
    : Promise.resolve())
    .then(() => { if (problem && Object.keys(stored()).length) console.warn('Stored secrets cannot be read :', problem); });

function set(name, value) {
    if (!master) throw Object.assign(new Error(`The key cannot be stored encrypted. ${problem}`), { status: 400 });
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', master, iv);
    cipher.setAAD(Buffer.from(name));
    const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
    write({ ...stored(), [name]: ['v1', iv, cipher.getAuthTag(), data].map(p => p.toString('base64')).join(':') });
}

// '' when there is none, or it was written with another key
function get(name) {
    const entry = stored()[name];
    if (!entry || !master) return '';
    try {
        const [, iv, tag, data] = entry.split(':').map(p => Buffer.from(p, 'base64'));
        const decipher = crypto.createDecipheriv('aes-256-gcm', master, iv);
        decipher.setAAD(Buffer.from(name));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch (e) {
        return '';
    }
}

function remove(name) {
    const data = stored();
    if (!(name in data)) return;
    delete data[name];
    write(data);
}

global.Secrets = { ready, set, get, remove, has: name => name in stored(), available: () => Boolean(master), problem: () => problem };
