// The one Redis connection the framework services share: REDIS_URL, or the
// Redis on this server.
let client = null;
let warned = false;

function redis() {
    if (!client) {
        const Redis = require('ioredis');
        client = new Redis(process.env.REDIS_URL || 'redis://127.0.0.1:6379', { maxRetriesPerRequest: 1, connectTimeout: 5000, commandTimeout: 3000 });
        client.on('error', e => {
            if (!warned) console.warn('Redis is not reachable :', e.message);
            warned = true;
        });
        client.on('ready', () => { warned = false; });
    }
    return client;
}

// Keys of this installation, so that two sharing one Redis stay apart. All
// instances of one server run from the same folder and so share them.
redis.prefix = 'hyperapps:' + require('crypto').createHash('sha1').update(_CONFIG.ROOT_PATH).digest('hex').slice(0, 8) + ':';

module.exports = redis;
