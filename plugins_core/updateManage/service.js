// Git based updates for the platform and for any plugin that is its own git repository
const { execFile } = require('child_process');

const PLATFORM_ID = '_platform';
let busy = false;

function run(cmd, args, cwd, timeout = 60000) {
    return new Promise((resolve, reject) => {
        const env = {
            ...process.env,
            // Fail instead of hanging on a password or passphrase prompt
            GIT_TERMINAL_PROMPT: '0',
            GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes'
        };
        execFile(cmd, args, { cwd, env, timeout, maxBuffer: 5 * 1024 * 1024 }, (err, stdout, stderr) => {
            if (!err) return resolve(stdout.trimEnd());
            const detail = err.killed ? `${cmd} timed out` : (stderr || err.message).trim();
            reject(new Error(detail));
        });
    });
}

const git = (cwd, ...args) => run('git', args, cwd);

// Only these directories can ever be operated on; request input just picks one by id
function listRepos() {
    const repos = [];
    if (fs.existsSync(path.join(_CONFIG.ROOT_PATH, '.git'))) {
        repos.push({ id: PLATFORM_ID, name: 'HyperApps Platform', dir: _CONFIG.ROOT_PATH });
    }
    fs.readdirSync(_CONFIG.PLUGIN_PATH).forEach(folder => {
        const dir = path.join(_CONFIG.PLUGIN_PATH, folder);
        if (folder.startsWith('.') || !fs.existsSync(path.join(dir, '.git'))) return;
        repos.push({ id: folder, name: getPluginList()[folder]?.name || folder, dir });
    });
    return repos;
}

async function describeRepo({ id, name, dir }) {
    const info = { id, name };
    try {
        info.branch = await git(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
        const [hash, date, subject] = (await git(dir, 'log', '-1', '--format=%h%x00%cI%x00%s')).split('\0');
        info.commit = { hash, date, subject };
        // Tracked files only: untracked files (data, plugins) do not block an update
        info.changes = (await git(dir, 'status', '--porcelain', '--untracked-files=no')).split('\n').filter(Boolean);
        info.upstream = await git(dir, 'rev-parse', '--abbrev-ref', '@{u}').catch(() => null);
        if (info.upstream) {
            const remote = info.upstream.split('/')[0];
            const url = await git(dir, 'remote', 'get-url', remote).catch(() => '');
            info.remoteUrl = url.replace(/\/\/[^@/]+@/, '//'); // never expose embedded credentials
            const counts = await git(dir, 'rev-list', '--left-right', '--count', 'HEAD...@{u}');
            [info.ahead, info.behind] = counts.split(/\s+/).map(Number);
            const log = await git(dir, 'log', '--max-count=30', '--format=%h %s', 'HEAD..@{u}');
            info.incoming = log.split('\n').filter(Boolean);
        }
    } catch(e) {
        info.error = e.message;
    }
    return info;
}

async function updateRepo(repo) {
    const info = await describeRepo(repo);
    if (info.error) throw new Error(info.error);
    if (!info.upstream) throw new Error(`Branch "${info.branch}" has no upstream to update from`);
    if (info.changes.length) throw new Error('Local changes to tracked files. Commit, stash or discard them first.');

    const { dir } = repo;
    await git(dir, 'fetch', '--prune');
    const from = await git(dir, 'rev-parse', 'HEAD');
    // Fast-forward only: never creates merge commits or leaves conflicts behind
    await git(dir, 'merge', '--ff-only', '@{u}');
    const to = await git(dir, 'rev-parse', 'HEAD');
    if (from === to) return { updated: false, files: [], restartRequired: false };

    const files = (await git(dir, 'diff', '--name-only', from, to)).split('\n').filter(Boolean);
    // Static assets are served straight from disk; anything else needs a restart
    const restartRequired = files.some(f => !/(^|\/)(www|public|docs)\//.test(f) && !f.endsWith('.md'));
    // Global so that reloading this plugin does not forget it
    if (restartRequired) global._RESTART_PENDING = true;

    const result = { updated: true, from: from.slice(0, 7), to: to.slice(0, 7), files, restartRequired };

    if (files.some(f => f === 'package.json' || f === 'package-lock.json')) {
        try {
            await run('npm', ['install', '--no-save', '--no-audit', '--no-fund'], dir, 300000);
            result.dependencies = 'installed';
        } catch(e) {
            // The code is already updated, so report this instead of failing the whole request
            result.dependencies = 'failed';
            result.dependencyError = e.message;
            console.error('Dependency install failed:', e.message);
        }
    }
    return result;
}

const isSupervised = () => process.env.pm_id !== undefined || process.env.HYPERAPPS_SUPERVISED === '1';

function adminOnly(req, res, next) {
    if (!req.user.roles.includes('admin')) return res.status(403).json({ error: 'Admin access required' });
    next();
}

module.exports = function(basePath, app) {
    const guard = [authMiddleware.required, adminOnly];

    app.get(basePath + '/status', guard, (req, res) => {
        res.json({
            bootId: global._LOG_BOOT_ID,
            startedAt: _CONFIG.START_TIME,
            supervised: isSupervised(),
            restartPending: Boolean(global._RESTART_PENDING),
            busy
        });
    });

    app.get(basePath + '/repos', guard, async (req, res) => {
        res.json(await Promise.all(listRepos().map(describeRepo)));
    });

    // Runs one git operation at a time against a known repository
    function repoAction(label, action) {
        return async (req, res) => {
            const repo = listRepos().find(r => r.id === req.params.id);
            if (!repo) return res.status(404).json({ error: 'Repository not found' });
            if (busy) return res.status(409).json({ error: 'Another operation is already running' });
            busy = true;
            try {
                const result = await action(repo);
                console.log(`[updates] ${label} "${repo.id}" by ${req.user.username}: ${JSON.stringify({ from: result.from, to: result.to })}`);
                res.json({ ...result, repo: await describeRepo(repo) });
            } catch(e) {
                console.error(`[updates] ${label} "${repo.id}" failed:`, e.message);
                res.status(400).json({ error: e.message });
            } finally {
                busy = false;
            }
        };
    }

    app.post(basePath + '/repos/:id/fetch', guard, repoAction('fetch', async repo => {
        await git(repo.dir, 'fetch', '--prune');
        return {};
    }));

    app.post(basePath + '/repos/:id/update', guard, repoAction('update', updateRepo));

    app.post(basePath + '/restart', guard, (req, res) => {
        if (busy) return res.status(409).json({ error: 'Wait for the running operation to finish' });
        if (!isSupervised()) {
            return res.status(409).json({ error: 'Nothing would start the server again. Run it with "npm start" or PM2.' });
        }
        console.log(`[updates] Restart requested by ${req.user.username}`);
        res.json({ message: 'Server is restarting' });
        setTimeout(() => process.exit(0), 300);
    });

    return { busy: () => busy };
};
