# Background jobs and cache

Two services for plugins. A service gets them as `jobs` and `cache`, next to `ai` and `mail`:

```js
module.exports = function(basePath, router, { jobs, cache }) { /* ... */ };
```

Elsewhere use `Jobs.for('<plugin>')` and `Cache.for('<plugin>')`.

## Where the data lives

| | `REDIS_URL` set | not set |
|---|---|---|
| Cache | Redis | server memory, 1,000 entries |
| Job records | Redis | `data/jobs/<plugin>.json` |

## Several instances (PM2 cluster mode)

**Set `REDIS_URL`.** The instances then share the jobs and the cache: each job is run by one instance, `jobs.limit` and schedules count across all of them, and a job of an instance that died is picked up after about 30 seconds (`HYPERAPPS_JOB_LEASE_MS`). Without Redis, run one instance only.

Publishing, Setup and DevIDE reloads of a plugin are announced to all instances through Redis. Keys are prefixed per installation folder, so two installations can share one Redis.

Code that uses jobs must allow for this: keep shared state on disk, in the database or in Redis, not in variables, and use `jobs.lock` for work that must not overlap.

## Jobs

```js
jobs.limit(3);                               // running at once for this plugin (default 2)
jobs.define('report', async (data, job) => {
    job.progress({ step: 'Collecting' });
}, { attempts: 1, failed: (data, error) => {} });

await jobs.add('report', { id: 7 }, { key: 'report-7' });  // 409 while report-7 is unfinished
await jobs.get('report-7');   // { state: 'queued' | 'running' | 'done' | 'failed', progress, error }
await jobs.active('report-7');
const release = await jobs.lock('export');          // null while another holds it
await release?.();
jobs.every('report', '0 2 * * *', { id: 7 });        // cron schedule
```

- `data` is saved as JSON: pass ids and names, not objects with functions.
- Define handlers each time the service loads. Waiting jobs start once their handler exists.
- A job cut short by a restart runs again only if it has `attempts` left, otherwise `failed` is called. Leave `attempts` at 1 for anything that costs money or must not happen twice.
- Return `busy: () => jobs.busy()` from the service, so a reload waits for running jobs.
- Finished records are kept for a day.

## Cache

```js
const rows = await cache.remember('rows', 60, () => loadRows());  // 60 seconds
await cache.set('a', value, 300);
await cache.get('a');    // undefined when there is nothing
await cache.del('a');    // after changing the data behind it
await cache.clear();
```

Values are stored as JSON. If Redis cannot be reached the cache acts as empty. Include in the key whatever changes the answer, such as the user or role, so that one person never gets another's data.
