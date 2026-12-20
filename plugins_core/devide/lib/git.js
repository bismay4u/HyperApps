// Git versioning for plugins.
//
// Two kinds of history are kept in each plugin's own repository:
//   commits - made by the developer from the Git panel, on the current branch
//   backups - automatic snapshots on refs/devide/snapshots. They are built with a
//             separate index, so they never touch HEAD, branches or staged files.
const { execFile } = require('child_process');
const paths = require('./paths');
const shared = require('../../../api/filestate');

const BACKUP_REF = 'refs/devide/snapshots';
const EXCLUDES = ['node_modules/', '.env', '.env.*', '.DS_Store', '*.log',
    '*.sqlite', '*.sqlite3', '*.sqlite-*', '*.sqlite3-*', '*.db', '*.db-*'];
const LOCK_MAX_AGE = 5 * 60 * 1000;

// Shared across reloads of this plugin. A lock file does the same between server
// instances, so git is never run on one repo twice at once.
const QUEUES = global._DEVIDE_GIT_QUEUES = global._DEVIDE_GIT_QUEUES || new Map();

function queued(name, task) {
    const previous = QUEUES.get(name) || Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
        const lock = path.join(_CONFIG.ROOT_PATH, 'data/locks', `git-${encodeURIComponent(name)}.lock`);
        const release = await shared.acquire(lock, LOCK_MAX_AGE);
        try { return await task(); } finally { release(); }
    });
    QUEUES.set(name, next);
    return next;
}

const identity = user => {
    const name = String(user || 'DevIDE').replace(/[<>\n]/g, '') || 'DevIDE';
    const email = `${name.replace(/[^a-zA-Z0-9._-]/g, '_')}@devide.local`;
    return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
};

// Always names the repository explicitly: without this, git run in a folder with a
// missing or broken .git would silently operate on a parent repository.
function git(dir, args, { env = {}, config = [], binary = false } = {}) {
    const clean = { ...process.env };
    ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_COMMON_DIR'].forEach(k => delete clean[k]);
    const full = [
        `--git-dir=${path.join(dir, '.git')}`, `--work-tree=${dir}`, '--literal-pathspecs',
        ...['core.hooksPath=/dev/null', 'commit.gpgsign=false', 'core.quotePath=false', 'core.autocrlf=false', ...config]
            .flatMap(c => ['-c', c]),
        ...args
    ];
    return new Promise((resolve, reject) => {
        execFile('git', full, {
            cwd: dir,
            env: { ...clean, GIT_TERMINAL_PROMPT: '0', ...env },
            timeout: 60000,
            maxBuffer: 50 * 1024 * 1024,
            encoding: binary ? 'buffer' : 'utf8'
        }, (err, stdout, stderr) => {
            if (!err) return resolve(stdout);
            reject(new Error(String(stderr || err.message).trim()));
        });
    });
}

const text = async (...args) => (await git(...args)).trim();
const resolveRev = (dir, rev) => text(dir, ['rev-parse', '--verify', '-q', `${rev}^{commit}`]).catch(() => null);

function checkRev(rev) {
    if (typeof rev !== 'string' || !/^[0-9a-f]{4,64}$/.test(rev)) throw new Error('Invalid revision');
    return rev;
}

// Path relative to the plugin root, validated, with forward slashes for git
function relPath(name, file) {
    return path.relative(paths.pluginDir(name), paths.filePath(name, file)).split(path.sep).join('/');
}

// ── Internal steps (callers must already hold the repo queue) ─────────────────
async function ensure(name) {
    const dir = paths.pluginDir(name);
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    await new Promise((resolve, reject) => execFile('git', ['init', '-q', dir], { timeout: 60000 },
        (err, out, stderr) => err ? reject(new Error(stderr || err.message)) : resolve()));
    await git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.git', 'info', 'exclude'), EXCLUDES.join('\n') + '\n');
    await git(dir, ['config', 'devide.managed', 'true']);
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-q', '--allow-empty', '-m', 'Initial version'], { env: identity() });
    console.log(`[devide] Git repository created for plugin "${name}"`);
    return dir;
}

// Records the current files on the backup ref. Returns the new hash, or null if nothing changed.
async function backup(name, message, user) {
    const dir = await ensure(name);
    const gitDir = await text(dir, ['rev-parse', '--absolute-git-dir']);
    const index = path.join(gitDir, 'devide-index');
    const excludes = path.join(gitDir, 'devide-exclude');
    fs.writeFileSync(excludes, EXCLUDES.join('\n') + '\n');
    try {
        if (Date.now() - fs.statSync(index + '.lock').mtimeMs > LOCK_MAX_AGE) fs.unlinkSync(index + '.lock');
    } catch (e) {}

    const options = { env: { GIT_INDEX_FILE: index, ...identity(user) }, config: [`core.excludesFile=${excludes}`] };
    await git(dir, ['add', '-A'], options);
    const tree = await text(dir, ['write-tree'], options);
    const last = await resolveRev(dir, BACKUP_REF);
    if (last && await text(dir, ['rev-parse', `${last}^{tree}`]) === tree) return null;
    const commit = await text(dir, ['commit-tree', tree, ...(last ? ['-p', last] : []), '-m', message], options);
    await git(dir, ['update-ref', BACKUP_REF, commit]);
    return commit;
}

async function changes(dir) {
    const out = await git(dir, ['status', '--porcelain=v1', '-z', '--no-renames', '-uall']);
    return out.split('\0').filter(Boolean).map(entry => {
        const code = entry.slice(0, 2);
        const file = entry.slice(3);
        const status = code === '??' ? 'U'
            : /U|AA|DD/.test(code) ? 'C'
            : code.includes('D') ? 'D'
            : code.includes('A') ? 'A' : 'M';
        return { file, status };
    });
}

const blob = (dir, rev, file) => git(dir, ['cat-file', 'blob', `${rev}:${file}`], { binary: true }).catch(() => null);

function asText(buffer) {
    if (!buffer) return { content: '', binary: false };
    if (buffer.includes(0)) return { content: '', binary: true };
    return { content: buffer.toString('utf8'), binary: false };
}

// ── Public operations ─────────────────────────────────────────────────────────
const snapshot = (name, message, user) => queued(name, () => backup(name, message, user));

const status = name => queued(name, async () => {
    await backup(name, 'Auto backup');
    const dir = paths.pluginDir(name);
    const branch = await text(dir, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => 'detached HEAD');
    const lastBackup = await text(dir, ['log', '-1', '--format=%cI', BACKUP_REF]).catch(() => null);
    return { branch, lastBackup, changes: await changes(dir) };
});

const history = (name, { source, file, limit = 50 }) => queued(name, async () => {
    const dir = await ensure(name);
    const ref = source === 'backups' ? BACKUP_REF : 'HEAD';
    if (!await resolveRev(dir, ref)) return [];
    const args = ['log', `--max-count=${Math.min(limit, 200)}`, '--format=%H%x00%h%x00%cI%x00%an%x00%s%x01', ref];
    if (file) args.push('--', relPath(name, file));
    return (await git(dir, args)).split('\x01').map(r => r.trim()).filter(Boolean).map(record => {
        const [hash, short, date, author, subject] = record.split('\0');
        return { hash, short, date, author, subject };
    });
});

const commitFiles = (name, rev) => queued(name, async () => {
    const dir = await ensure(name);
    const hash = await resolveRev(dir, checkRev(rev));
    if (!hash) throw new Error('Revision not found');
    const parent = await resolveRev(dir, `${hash}^`);
    const range = parent ? [parent, hash] : ['--root', hash];
    const out = await git(dir, ['diff-tree', '-r', '--no-commit-id', '--no-renames', '--name-status', '-z', ...range]);
    const parts = out.split('\0').filter(Boolean);
    const files = [];
    for (let i = 0; i + 1 < parts.length; i += 2) files.push({ status: parts[i], file: parts[i + 1] });
    return files;
});

// Without rev: last commit vs the file on disk. With rev: what that revision changed.
const diff = (name, file, rev) => queued(name, async () => {
    const dir = await ensure(name);
    const rel = relPath(name, file);
    let before, after;
    if (rev) {
        checkRev(rev);
        before = await blob(dir, `${rev}^`, rel);
        after = await blob(dir, rev, rel);
    } else {
        before = await blob(dir, 'HEAD', rel);
        const abs = paths.filePath(name, file);
        after = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
    }
    const original = asText(before), modified = asText(after);
    return {
        file: rel, original: original.content, modified: modified.content,
        binary: original.binary || modified.binary, deleted: !after
    };
});

// Files that existed in history but are missing now, with the revision that still has them
const deletedFiles = name => queued(name, async () => {
    await backup(name, 'Auto backup');
    const dir = paths.pluginDir(name);
    const out = await git(dir, ['log', '--max-count=500', '--diff-filter=D', '--no-renames', '--name-only',
        '--format=%x01%H%x00%cI', BACKUP_REF, 'HEAD']);
    const found = new Map();
    for (const record of out.split('\x01').filter(Boolean)) {
        const [head, ...files] = record.split('\n').filter(Boolean);
        const [hash, date] = head.split('\0');
        for (const file of files) {
            if (found.has(file) || fs.existsSync(path.join(dir, file))) continue;
            const parent = await resolveRev(dir, `${hash}^`);
            if (parent) found.set(file, { file, rev: parent, date });
        }
    }
    return [...found.values()].slice(0, 100);
});

// Writes the file as it was in a revision. If that revision removed it, the
// version just before is restored.
const restore = (name, file, rev, user) => queued(name, async () => {
    const dir = await ensure(name);
    const rel = relPath(name, file);
    checkRev(rev);
    const content = await blob(dir, rev, rel) || await blob(dir, `${rev}^`, rel);
    if (!content) throw new Error(`"${rel}" does not exist in that revision`);
    await backup(name, `Before restoring ${rel}`, user);
    const abs = paths.filePath(name, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
    await backup(name, `Restored ${rel} from ${rev.slice(0, 7)}`, user);
});

function selectedFiles(name, files) {
    if (!Array.isArray(files) || !files.length) throw new Error('Select at least one file');
    return files.map(f => relPath(name, f));
}

const commit = (name, files, message, user) => queued(name, async () => {
    const dir = await ensure(name);
    const selected = selectedFiles(name, files);
    if (!String(message || '').trim()) throw new Error('Commit message required');
    const present = selected.filter(rel => fs.existsSync(path.join(dir, rel)));
    const missing = selected.filter(rel => !present.includes(rel));
    if (present.length) await git(dir, ['add', '-A', '--', ...present]);
    if (missing.length) await git(dir, ['rm', '--cached', '--ignore-unmatch', '-q', '--', ...missing]);
    await git(dir, ['commit', '-q', '-m', String(message).trim(), '--', ...selected], { env: identity(user) });
    return text(dir, ['rev-parse', '--short', 'HEAD']);
});

// Returns files to the last commit. The discarded content stays in the backups.
const discard = (name, files, user) => queued(name, async () => {
    const dir = await ensure(name);
    const selected = selectedFiles(name, files);
    await backup(name, `Before discarding ${selected.join(', ')}`, user);
    for (const rel of selected) {
        if (await blob(dir, 'HEAD', rel)) {
            await git(dir, ['checkout', '-q', 'HEAD', '--', rel]);
        } else {
            await git(dir, ['rm', '--cached', '--force', '--ignore-unmatch', '-q', '--', rel]);
            fs.rmSync(paths.filePath(name, rel), { force: true });
        }
    }
    await backup(name, `Discarded ${selected.join(', ')}`, user);
});

module.exports = { queued, backup, snapshot, status, history, commitFiles, diff, deletedFiles, restore, commit, discard };
