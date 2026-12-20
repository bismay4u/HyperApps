// service.js
// DevIDE backend — file ops, git versioning, AI assistant, log viewer
const paths = require('./lib/paths');
const git = require('./lib/git');
const ai = require('./lib/ai');
const chats = require('./lib/chats');

const GUIDE_PATH = path.join(__dirname, 'PLUGIN_DEV_GUIDE.md');
const TRASH_DIR = path.join(_CONFIG.ROOT_PATH, 'data', 'devide', 'trash');
const BACKUP_INTERVAL = 2 * 60 * 1000;
const BODY_TYPE = 'application/vnd.devide+json';
// The platform's JSON parser stops at 100 KB, too small for large source files.
// The UI sends this content type so only these routes accept large bodies.
const largeJson = express.json({ type: BODY_TYPE, limit: '25mb' });

// ── Admin guard middleware ────────────────────────────────────────────────────
function adminOnly(req, res, next) {
    if (!req.user || !req.user.roles.some(r => r === 'admin' || r === 'developer')) {
        return res.status(403).json({ error: 'Developer or admin access required' });
    }
    next();
}

// ── SSE-safe admin guard (also accepts ?token= query param for EventSource) ──
function sseAdminOnly(req, res, next) {
    // If no Authorization header, try injecting from query param (needed for EventSource)
    if (!req.headers['authorization'] && req.query.token) {
        req.headers['authorization'] = 'Bearer ' + req.query.token;
    }
    authMiddleware.required(req, res, () => {
        adminOnly(req, res, next);
    });
}

// ── File tree builder ─────────────────────────────────────────────────────────
function buildFileTree(dir, baseDir) {
    const entries = [];
    const items = fs.readdirSync(dir, { withFileTypes: true });
    for (const item of items) {
        // Dot files are listed so the UI can show them on request; git data never is
        if (item.name.toLowerCase() === '.git' || item.name === 'node_modules') continue;
        const abs = path.join(dir, item.name);
        const rel = path.relative(baseDir, abs);
        if (item.isDirectory()) {
            entries.push({ name: item.name, type: 'dir', path: rel, children: buildFileTree(abs, baseDir) });
        } else {
            entries.push({ name: item.name, type: 'file', path: rel });
        }
    }
    return entries;
}

function flatFileList(nodes) {
    return nodes.flatMap(n => n.type === 'dir' ? flatFileList(n.children) : [n.path]);
}

function pluginFolders() {
    return fs.readdirSync(_CONFIG.PLUGIN_PATH, { withFileTypes: true })
        .filter(d => d.isDirectory() && !d.name.startsWith('.') && !getCorePluginName(d.name)
            && fs.existsSync(path.join(_CONFIG.PLUGIN_PATH, d.name, 'plugin.json')))
        .map(d => d.name);
}

const isSelf = dir => fs.realpathSync(dir) === fs.realpathSync(__dirname);

// A failed backup is reported but never blocks the developer's own action
async function safeSnapshot(plugin, message, user) {
    try { await git.snapshot(plugin, message, user); return null; }
    catch (e) {
        console.warn(`[devide] Backup of "${plugin}" failed:`, e.message);
        return `Backup failed: ${e.message}`;
    }
}

// ── Trash for deleted plugins ─────────────────────────────────────────────────
function moveDir(from, to) {
    try { fs.renameSync(from, to); }
    catch (e) {
        if (e.code !== 'EXDEV') throw e;
        fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
        fs.rmSync(from, { recursive: true, force: true });
    }
}

function listTrash() {
    if (!fs.existsSync(TRASH_DIR)) return [];
    return fs.readdirSync(TRASH_DIR)
        .map(id => {
            const match = id.match(/^(\d+)__(.+)$/);
            return match && { id, plugin: match[2], deletedAt: new Date(Number(match[1])).toISOString() };
        })
        .filter(Boolean)
        .sort((a, b) => b.id.localeCompare(a.id));
}

// ── System prompt for the AI ──────────────────────────────────────────────────
function systemPrompt(currentPlugin, currentFile, drafts) {
    let prompt = fs.existsSync(GUIDE_PATH) ? fs.readFileSync(GUIDE_PATH, 'utf8') : '';
    prompt += '\n\n## Active Session\n';
    if (currentPlugin) {
        prompt += `- Current plugin: **${currentPlugin}**\n`;
        const dir = paths.pluginDir(currentPlugin);
        // Dot files (.env and the like) are not advertised to the AI
        const files = flatFileList(buildFileTree(dir, dir)).filter(f => !f.split(path.sep).some(p => p.startsWith('.')));
        prompt += `\n## Plugin file list (${currentPlugin})\n${files.map(f => `- ${f}`).join('\n')}\n`;
    }
    if (currentFile) prompt += `\nFile currently open in the editor: **${currentFile}**\n`;
    if (drafts.length) {
        prompt += `\nProposed files from earlier turns that are not applied yet (read_file returns these drafts):\n`
            + drafts.map(d => `- ${d.path}${d.complete === false ? ' (incomplete, finish it with append_file)' : ''}`).join('\n') + '\n';
    }

    prompt += `
## How to work

- Read the files you need with read_file before answering. Never ask the developer to paste code.
- For runtime problems (a button does nothing, a 500 error) check read_logs.
- You can only access files inside the current plugin folder (${currentPlugin || 'none'}).
- Make every file change with write_file, append_file or edit_file. These create proposals that the developer reviews and applies. Do not paste whole files into your reply.
- Change existing files with edit_file. Use write_file for new files or complete rewrites.
- Write long files in parts: write_file with more=true, then append_file until the last part with more=false. Finish every file you start.
- Never leave placeholders such as "rest stays the same".
- End with a short summary of what you changed.
`;
    return prompt;
}

module.exports = function(basePath, app, context) {

    const guard = [authMiddleware.required, adminOnly];
    const guardBody = [authMiddleware.required, adminOnly, largeJson];
    const streams = new Set();

    // Wraps a handler so any error becomes a JSON response
    const handle = fn => async (req, res) => {
        try { await fn(req, res, req.body || {}); }
        catch (e) {
            if (!res.headersSent) res.status(e.status || 400).json({ error: e.message });
        }
    };
    const fail = (message, status) => Object.assign(new Error(message), { status });

    // List all plugins with their file trees
    app.get(basePath + '/plugins', guard, handle((req, res) => {
        const plugins = pluginFolders().map(folder => {
            const pluginDir = path.join(_CONFIG.PLUGIN_PATH, folder);
            let config = {};
            try { config = JSON.parse(fs.readFileSync(path.join(pluginDir, 'plugin.json'), 'utf8')); } catch(e) {}
            return {
                id: folder,
                name: config.name || folder,
                icon: config.icon || '📦',
                color: config.color || 'gray',
                roles: config.roles || [],
                files: buildFileTree(pluginDir, pluginDir)
            };
        });
        res.json(plugins);
    }));

    // Read a file
    app.get(basePath + '/file', guard, handle((req, res) => {
        const { plugin, file } = req.query;
        const abs = paths.filePath(plugin, file);
        if (!fs.existsSync(abs)) throw fail('File not found', 404);
        if (fs.statSync(abs).isDirectory()) throw fail('Path is a directory');
        res.json({ content: fs.readFileSync(abs, 'utf8'), path: file, plugin });
    }));

    // Save (create or overwrite) a file
    app.post(basePath + '/file', guardBody, handle(async (req, res, body) => {
        const { plugin, file, content } = body;
        if (typeof content !== 'string') throw fail('content required');
        const abs = paths.filePath(plugin, file);
        const user = req.user.username;
        await safeSnapshot(plugin, `Before saving ${file}`, user);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
        const warning = await safeSnapshot(plugin, `Saved ${file}`, user);
        Activity.record(plugin, user, 'edit');
        res.json({ saved: true, path: file, plugin, warning });
    }));

    // Delete a file or folder inside a plugin
    app.delete(basePath + '/file', guardBody, handle(async (req, res, body) => {
        const { plugin, file } = body;
        const abs = paths.filePath(plugin, file);
        if (!fs.existsSync(abs)) throw fail('File not found', 404);
        // No backup means no recovery, so a failure here stops the delete
        await git.snapshot(plugin, `Before deleting ${file}`, req.user.username);
        fs.rmSync(abs, { recursive: true });
        await safeSnapshot(plugin, `Deleted ${file}`, req.user.username);
        res.json({ deleted: true, path: file, plugin });
    }));

    // Reload one plugin into memory without restarting the server
    app.post(basePath + '/reload', guardBody, (req, res) => {
        const { plugin } = req.body || {};
        if (!plugin) return res.status(400).json({ error: 'plugin required' });
        try {
            const status = reloadPlugin(plugin);
            console.log(`Plugin "${plugin}" ${status} by ${req.user.username}`);
            res.json({ plugin, status });
        } catch(e) {
            console.error('ERROR IN RELOADING PLUGIN : ', plugin, e);
            res.status(e.code === 'PLUGIN_BUSY' ? 409 : 400).json({ error: e.message });
        }
    });

    // Scaffold a new plugin
    app.post(basePath + '/plugin/new', guardBody, handle(async (req, res, body) => {
        const { name, description, icon, color, roles, hasService, hasWww } = body;
        if (!name) throw fail('name required');

        // Derive folder name: lowercase, no spaces
        const folder = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_');
        if (!/[a-z0-9]/.test(folder)) throw fail('Name needs at least one letter or digit');
        const pluginDir = path.join(_CONFIG.PLUGIN_PATH, paths.checkNotCore(paths.checkName(folder)));

        if (fs.existsSync(pluginDir)) throw fail(`Plugin folder "${folder}" already exists`, 409);

        fs.mkdirSync(pluginDir, { recursive: true });

        const config = { name, description: description || '', icon: icon || '🔌', color: color || 'blue', author: 'DevIDE', createdBy: req.user.username };
        if (roles && roles.length) config.roles = roles;
        fs.writeFileSync(path.join(pluginDir, 'plugin.json'), JSON.stringify(config, null, 4));

        if (hasService) {
            const svc = `module.exports = function(basePath, app) {\n\n    app.get(basePath + '/hello', (req, res) => {\n        res.json({ message: ${JSON.stringify(`Hello from ${name}!`)} });\n    });\n\n};\n`;
            fs.writeFileSync(path.join(pluginDir, 'service.js'), svc);
        }

        if (hasWww) {
            fs.mkdirSync(path.join(pluginDir, 'www'), { recursive: true });
            const title = _.escape(name);
            const html = `<!DOCTYPE html>\n<html lang="en">\n<head>\n    <meta charset="UTF-8">\n    <meta name="viewport" content="width=device-width, initial-scale=1.0">\n    <title>${title}</title>\n    <script src="/assets/script.js"></script>\n    <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css" rel="stylesheet">\n</head>\n<body class="p-4">\n    <h1>${title}</h1>\n    <p class="text-muted">${_.escape(description || '')}</p>\n</body>\n</html>\n`;
            fs.writeFileSync(path.join(pluginDir, 'www', 'index.html'), html);
        }

        Activity.record(folder, req.user.username, 'create');
        const warning = await safeSnapshot(folder, 'Plugin created', req.user.username);
        let loadError = null;
        try { reloadPlugin(folder); } catch(e) { loadError = e.message; }

        res.json({ created: true, folder, loadError, warning, files: buildFileTree(pluginDir, pluginDir) });
    }));

    // Delete a plugin: it is moved to the trash, together with its git history
    app.delete(basePath + '/plugin', guardBody, handle(async (req, res, body) => {
        const { plugin } = body;
        const pluginDir = paths.pluginDir(plugin);
        if (isSelf(pluginDir)) throw fail('Cannot delete DevIDE itself');

        const trashId = `${Date.now()}__${plugin}`;
        await git.queued(plugin, async () => {
            try { await git.backup(plugin, 'Before deleting plugin', req.user.username); }
            catch (e) { console.warn(`[devide] Backup of "${plugin}" failed:`, e.message); }
            fs.mkdirSync(TRASH_DIR, { recursive: true });
            moveDir(pluginDir, path.join(TRASH_DIR, trashId));
        });
        console.log(`Plugin "${plugin}" moved to trash by ${req.user.username}`);
        // The watcher retries if the plugin is busy or was never loaded
        try { reloadPlugin(plugin); } catch(e) { console.warn('Plugin unload deferred:', e.message); }
        res.json({ deleted: true, plugin, trashId });
    }));

    app.get(basePath + '/trash', guard, handle((req, res) => res.json(listTrash())));

    app.post(basePath + '/trash/restore', guardBody, handle((req, res, body) => {
        const entry = listTrash().find(t => t.id === body.id);
        if (!entry) throw fail('Not found in trash', 404);
        const target = path.join(_CONFIG.PLUGIN_PATH, paths.checkNotCore(paths.checkName(entry.plugin)));
        if (fs.existsSync(target)) throw fail(`A plugin folder "${entry.plugin}" already exists`, 409);
        moveDir(path.join(TRASH_DIR, entry.id), target);
        let loadError = null;
        try { reloadPlugin(entry.plugin); } catch(e) { loadError = e.message; }
        console.log(`Plugin "${entry.plugin}" restored by ${req.user.username}`);
        res.json({ restored: true, plugin: entry.plugin, loadError });
    }));

    // ── Git ───────────────────────────────────────────────────────────────────
    app.get(basePath + '/git/status', guard, handle(async (req, res) => {
        res.json(await git.status(req.query.plugin));
    }));

    app.get(basePath + '/git/log', guard, handle(async (req, res) => {
        const { plugin, source, file } = req.query;
        res.json(await git.history(plugin, { source, file }));
    }));

    app.get(basePath + '/git/commit', guard, handle(async (req, res) => {
        res.json(await git.commitFiles(req.query.plugin, req.query.rev));
    }));

    app.get(basePath + '/git/diff', guard, handle(async (req, res) => {
        const { plugin, file, rev } = req.query;
        res.json(await git.diff(plugin, file, rev));
    }));

    app.get(basePath + '/git/deleted', guard, handle(async (req, res) => {
        res.json(await git.deletedFiles(req.query.plugin));
    }));

    app.post(basePath + '/git/commit', guardBody, handle(async (req, res, body) => {
        const hash = await git.commit(body.plugin, body.files, body.message, req.user.username);
        res.json({ hash });
    }));

    app.post(basePath + '/git/discard', guardBody, handle(async (req, res, body) => {
        await git.discard(body.plugin, body.files, req.user.username);
        res.json({ discarded: true });
    }));

    app.post(basePath + '/git/restore', guardBody, handle(async (req, res, body) => {
        await git.restore(body.plugin, body.file, body.rev, req.user.username);
        res.json({ restored: true });
    }));

    // ── Logs ──────────────────────────────────────────────────────────────────
    app.get(basePath + '/logs', guard, (req, res) => {
        const tail = parseInt(req.query.tail) || 200;
        const level = req.query.level || null;
        let logs = global._LOG_BUFFER || [];
        if (level) logs = logs.filter(l => l.level === level);
        res.json(logs.slice(-tail));
    });

    // SSE: stream new log lines in real-time
    // Uses sseAdminOnly so EventSource (which can't set headers) can pass ?token= in the URL
    app.get(basePath + '/logs/stream', sseAdminOnly, (req, res) => {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders();

        // Position is tracked by sequence number: the buffer is capped, so indexes shift.
        // Event ids include the boot id because numbering restarts with the server.
        const [boot, seq] = String(req.headers['last-event-id'] || '').split(':');
        const buffer = global._LOG_BUFFER || [];
        let lastSeq = boot === global._LOG_BOOT_ID ? Number(seq) || 0
            : (buffer.length ? buffer[buffer.length - 1].seq : 0);

        const iv = setInterval(() => {
            for (const entry of (global._LOG_BUFFER || []).filter(e => e.seq > lastSeq)) {
                res.write(`id: ${global._LOG_BOOT_ID}:${entry.seq}\ndata: ${JSON.stringify(entry)}\n\n`);
                lastSeq = entry.seq;
            }
        }, 500);

        const stream = { res, iv };
        streams.add(stream);
        res.on('close', () => { clearInterval(iv); streams.delete(stream); });
    });

    // ── AI chat history ───────────────────────────────────────────────────────
    app.get(basePath + '/chats', guard, handle((req, res) => res.json(chats.list(req.query.plugin))));

    app.get(basePath + '/chats/item', guard, handle((req, res) => res.json(chats.get(req.query.plugin, req.query.id))));

    app.post(basePath + '/chats', guardBody, handle((req, res, body) => {
        res.json(chats.save(body.plugin, body.chat, req.user.username));
    }));

    app.delete(basePath + '/chats', guardBody, handle((req, res, body) => {
        chats.remove(body.plugin, body.id);
        res.json({ deleted: true });
    }));

    // ── AI ────────────────────────────────────────────────────────────────────
    // Responds with one JSON event per line: step, text, progress, result, status, ping, then done
    app.post(basePath + '/ai/chat', guardBody, handle(async (req, res, body) => {
        const { messages, currentPlugin, currentFile } = body;
        if (!Array.isArray(messages) || !messages.length) throw fail('messages required');
        const drafts = Array.isArray(body.drafts) ? body.drafts : [];
        // Fails with a readable message when there is no profile, key or budget left
        const session = context.ai.open({ user: req.user.username, task: 'chat' });
        if (session.provider !== 'anthropic') throw fail('DevIDE needs a Claude model. Change its profile in AI Manager.', 503);
        const system = systemPrompt(currentPlugin, currentFile, drafts) + (session.system ? '\n\n' + session.system : '');
        const workspace = ai.createWorkspace(currentPlugin, drafts);

        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.flushHeaders();
        const emit = event => { if (!res.writableEnded && !res.destroyed) res.write(JSON.stringify(event) + '\n'); };
        const heartbeat = setInterval(() => emit({ type: 'ping' }), 5000);
        const controller = new AbortController();
        res.on('close', () => controller.abort());

        let notice = null, error = null;
        try {
            notice = await ai.runChat({ session, system, messages, workspace, signal: controller.signal, emit });
        } catch(e) {
            if (!controller.signal.aborted) console.error('[devide] AI chat failed:', e.message);
            error = e.message;
        } finally {
            clearInterval(heartbeat);
        }
        // Files finished before a failure are still returned
        emit({ type: 'done', notice, error, files: workspace.proposals() });
        res.end();
    }));

    // Restart server
    app.post(basePath + '/restart', guard, (req, res) => {
        if (!req.user.roles.includes('admin')) return res.status(403).json({ error: 'Only an administrator can restart the server' });
        res.json({ message: 'Server is restarting…' });
        setTimeout(() => process.exit(0), 300);
    });

    // ── Automatic backups, including edits made outside DevIDE ────────────────
    let sweeping = false;
    async function backupAll() {
        if (sweeping) return;
        sweeping = true;
        try {
            for (const folder of pluginFolders()) await safeSnapshot(folder, 'Auto backup');
        } catch (e) {
            console.warn('[devide] Auto backup failed:', e.message);
        } finally {
            sweeping = false;
        }
    }
    const firstSweep = setTimeout(backupAll, 1000);
    const sweepTimer = setInterval(backupAll, BACKUP_INTERVAL);

    return {
        dispose() {
            clearTimeout(firstSweep);
            clearInterval(sweepTimer);
            // Log streams reconnect to the new version by themselves
            streams.forEach(s => { clearInterval(s.iv); s.res.end(); });
            streams.clear();
        }
    };
};
