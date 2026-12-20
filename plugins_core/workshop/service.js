// Workshop: describe a small app, build it with AI, publish it as a plugin.
const store = require('./lib/store');
const builder = require('./lib/builder');
const uploads = require('./lib/uploads');
const { publish, takenNames, newName } = require('./lib/publish');
const preview = require('./lib/preview');
const references = require('./lib/references');
const config = require('./plugin.json');

const { fail, hash } = store;
const KEEP_UNDO = 15;
const ICONS = { form: '📝', calc: '🧮', list: '✅', dash: '📊', free: '✨' };
const clip = (text, max) => String(text || '').trim().slice(0, max);

module.exports = function(basePath, app, { ai, jobs }) {
    // One background job for each app at a time. Publishing is done while the
    // person waits, so it holds a lock instead. Both count across instances.
    const publishing = new Set(); // in this instance, for reloads
    jobs.limit(3); // AI requests running at once; the rest wait their turn
    const jobOf = async id => {
        if (await jobs.locked(`publish:${id}`)) return { step: 'Publishing' };
        const job = await jobs.get(id);
        if (!job || job.state === 'done' || job.state === 'failed') return null;
        // A job that can start does so at once, so only say "waiting" after a moment
        return job.state === 'queued' && Date.now() - job.at > 1000 ? { ...job.progress, step: 'Waiting for its turn' } : job.progress || {};
    };

    const allowed = user => {
        const roles = getEffectiveRoles('workshop', config.roles);
        return !roles.length || hasRoleOverlap(user.roles, roles);
    };
    const isAdmin = user => user.roles.includes('admin');
    const handle = (fn, adminOnly) => [authMiddleware.required, async (req, res) => {
        try {
            if (!allowed(req.user) || (adminOnly && !isAdmin(req.user))) throw fail('Your role may not do this', 403);
            res.json(await fn(req) || { ok: true });
        } catch (e) {
            if (!e.status) console.error('[workshop]', e);
            res.status(e.status || 500).json({ error: e.message });
        }
    }];

    // ── Which AI a person may use ─────────────────────────────────────────────
    function engines(user) {
        const data = AICore.settings.get();
        const profile = data.profiles.workshop;
        if (!profile || !profile.enabled) return { list: [], problem: 'AI is not set up for Workshop. An administrator adds a profile for "workshop" in Setup > AI Manager.' };
        const rules = store.settings().access.filter(r => user.roles.includes(r.role));
        let ids = [...new Set(rules.flatMap(r => r.models))].filter(id => profile.models.includes(id));
        if (!ids.length) ids = isAdmin(user) ? [profile.defaultModel, ...profile.models.filter(id => id !== profile.defaultModel)] : [profile.defaultModel];
        const list = ids.map(id => {
            const model = data.models.find(m => m.id === id);
            const provider = data.providers.find(p => p.id === model?.provider);
            if (!model || !provider) return null;
            const engine = provider.type === 'logiksai' ? 'LogiksAI' : provider.type === 'anthropic' ? 'Claude' : provider.name;
            return { id, engine, label: model.label.replace(/^Claude /, ''), ready: provider.ready };
        }).filter(Boolean);
        const status = ai.status({ user: user.username });
        return { list, problem: status.ready ? '' : status.problem };
    }
    // Chosen on the server, so the rules cannot be sidestepped from the page
    function engineFor(user, wanted) {
        const { list, problem } = engines(user);
        if (!list.length) throw fail(problem || 'No AI is available to you', 503);
        if (wanted && !list.some(e => e.id === wanted)) throw fail('Your role may not use that AI', 403);
        const found = list.find(e => e.id === wanted) || list[0];
        return { id: found.id, name: `${found.engine} · ${found.label}`, engine: found.engine };
    }

    // ── Apps as each person sees them ─────────────────────────────────────────
    const canSee = (a, user) => a.owner === user.username || (a.release && (isAdmin(user) || a.access === 'public'
        || hasRoleOverlap(user.roles, a.access === 'roles' ? a.roles : ['admin'])));
    function ownApp(req) {
        const a = store.getApp(req.params.id);
        if (a.owner !== req.user.username) throw fail('Only the person who made this app can change it', 403);
        return a;
    }
    // Runs a change to an app that must not overlap with another, or with the AI
    async function alone(req, change) {
        const release = await jobs.lock(`app:${ownApp(req).id}`);
        if (!release) throw fail('Wait for the AI to finish', 409);
        try {
            const a = ownApp(req); // as it is now that nobody else is changing it
            if (await jobs.active(a.id)) throw fail('Wait for the AI to finish', 409);
            return await change(a);
        } finally {
            await release();
        }
    }
    const summary = (a, user) => ({
        id: a.id, name: a.name, description: a.description, icon: a.icon, preset: a.preset, phase: a.phase, plugin: a.plugin || '',
        mine: a.owner === user.username, owner: a.owner, empty: !a.files['www/index.html'],
        published: Boolean(a.release), changed: !a.release || a.publishedHash !== hash(a.files)
    });
    const basis = (a, type) => hash([a.brief, a.files, type.needs.map(id => a.docs?.[id]?.version)]);
    async function view({ id }, user) {
        // The job is asked first: once it is finished, the app has its answer
        const job = await jobOf(id);
        const a = store.getApp(id);
        // A pending message left without a job will never be answered. A new one
        // is given time, since its job is added just after the message is saved
        if (!job && a.messages.some(m => m.pending && !(Date.now() - m.at < 30000))) {
            a.messages = a.messages.map(m => m.pending ? { who: 'error', text: 'This was interrupted. Please try again.', logId: m.logId } : m);
            store.saveApp(a);
        }
        const types = store.settings().docTypes;
        return {
            ...summary(a, user), brief: a.brief, files: a.files, release: a.release || 0, access: a.access || '', roles: a.roles || [],
            uploads: a.uploads || [], busy: Boolean(job), step: job?.step || '', writing: job?.doc ? [job.doc] : [], canUndo: a.history.length > 0,
            docs: Object.fromEntries(Object.entries(a.docs || {}).map(([id, d]) => {
                const type = types.find(t => t.id === id);
                return [id, { text: d.text, version: d.version, previous: Boolean(d.previous), edited: Boolean(store.getLog(d.logId)?.edited),
                    stale: type ? d.basis !== basis(a, type) : false }];
            })),
            docError: a.docError || '',
            messages: a.messages.map(m => {
                const r = m.logId && store.getLog(m.logId);
                return { ...m, record: r ? { id: r.id, engine: r.engine, seconds: r.seconds, undone: r.undone, wrong: r.wrong } : null };
            })
        };
    }

    // ── AI turns, run in the background and followed by polling ───────────────
    const preset = id => {
        const p = store.settings().presets.find(p => p.id === id);
        if (!p) throw fail('Choose a preset first');
        return { ...p, ...p.versions.at(-1) };
    };

    async function turn(a, user, engine, text) {
        const chosen = preset(a.preset);
        const exploring = a.phase === 'explore';
        const last = [...a.messages].reverse().find(m => m.logId);
        const previous = last && store.getLog(last.logId);
        const record = store.addLog({
            user: user.username, app: a.name, appId: a.id, preset: a.preset, version: chosen.version, engine: engine.name, model: engine.id,
            asked: text, reply: '', stage: exploring ? 'Explore' : 'Build',
            ...(previous && (previous.undone || previous.wrong || previous.failed) && { correctionOf: previous.id })
        });
        a.messages.forEach(m => { delete m.options; delete m.ready; });
        a.messages.push({ who: 'you', text }, { who: 'ai', logId: record.id, pending: true, at: Date.now() });
        a.agent = engine.engine;
        store.saveApp(a);
        await jobs.add('turn', { appId: a.id, username: user.username, engine, text, logId: record.id, exploring },
            { key: a.id, progress: { step: exploring ? 'Thinking it through' : a.files['www/index.html'] ? 'Changing your app' : 'Building your first version' } });
    }

    async function runTurn({ appId, username, engine, text, logId, exploring }, job) {
        let a;
        try { a = store.getApp(appId); } catch (e) { return; } // deleted meanwhile
        const user = { username }, record = { id: logId };
        const chosen = preset(a.preset);
        const started = Date.now();
        const input = { app: { ...a, messages: a.messages.slice(0, -1) }, text, preset: chosen, user: user.username, model: engine.id, types: store.settings().docTypes, vision: engine.engine === 'Claude' };
        let done, problem;
        const onPart = part => job.progress({ step: `A large change: writing part ${part}` });
        const only = builder.documentsAsked(text, input.types);
        try { done = only.length ? { documents: only, reply: '', changed: [], options: [], brief: {}, cost: 0 }
            : await (exploring ? builder.explore(ai, input) : builder.build(ai, { ...input, onPart })); }
        catch (e) { problem = e.message; }
        let fresh;
        try { fresh = store.getApp(appId); } catch (e) { return; } // deleted meanwhile
        const at = fresh.messages.findIndex(m => m.logId === record.id);
        const seconds = Math.round((Date.now() - started) / 1000);
        if (problem) {
            const reply = `${engine.engine} could not finish this: ${problem} Your app was not changed.`;
            fresh.messages[at] = { who: 'error', text: reply, logId: record.id, request: text, used: engine.id };
            store.updateLog(record.id, { failed: true, reply, seconds });
        } else {
            if (done.unseen?.length) done.reply += `\n\nNote: ${engine.engine} cannot see ${done.unseen.join(', ')}. Choose Claude to use ${done.unseen.length > 1 ? 'them' : 'it'}.`;
            // Asked for documents only: say what is happening instead of the AI's own words
            if (done.documents?.length && (exploring || !done.changed.length)) done.reply = 'Sure. I am writing the documents now.';
            const message = { who: 'ai', text: done.reply, logId: record.id };
            if (exploring) {
                Object.assign(fresh.brief, done.brief);
                if (done.options.length && !done.documents.length) message.options = [...done.options, 'Not sure, suggest something'];
                if (done.ready) message.ready = true;
                if (done.name && !fresh.named) fresh.name = done.name;
            } else if (done.changed.length) {
                fresh.history = [...fresh.history, { files: fresh.files, logId: record.id }].slice(-KEEP_UNDO);
                fresh.files = done.files;
                fresh.recent = done.recent;
            }
            fresh.messages[at] = message;
            store.updateLog(record.id, { reply: done.reply, seconds, cost: done.cost, tokens: done.tokens, app: fresh.name });
        }
        store.saveApp(fresh);
        if (done?.documents?.length) await writeDocuments(job, prepareDocuments(fresh, done.documents, true), user, engine, true);
    }

    // A document is written after the ones it is based on
    // "report" is given when the chat asked: the chat then shows progress and the outcome
    function prepareDocuments(a, typeIds, report) {
        const { docTypes } = store.settings();
        const order = [];
        const add = id => {
            const type = docTypes.find(t => t.id === id);
            if (!type || order.includes(type)) return;
            type.needs.filter(n => !a.docs?.[n]).forEach(add);
            order.push(type);
        };
        // What others are based on first
        [...typeIds].sort((x, y) => docTypes.findIndex(t => t.id === x) - docTypes.findIndex(t => t.id === y)).forEach(add);
        if (!order.length) throw fail('Unknown document type', 404);
        preset(a.preset);
        delete a.docError;
        if (report) a.messages.push({ who: 'ai', pending: true, at: Date.now() });
        store.saveApp(a);
        return { appId: a.id, order, progress: documentStep(order, 0, report) };
    }
    const documentStep = (order, at, report) => ({ step: report ? `Writing ${order[at].name} (${at + 1} of ${order.length})` : 'Writing', doc: order[at].id });

    async function writeDocuments(job, { appId, order }, user, engine, report) {
        let a;
        try { a = store.getApp(appId); } catch (e) { return; } // deleted meanwhile
        const { docTypes } = store.settings();
        const chosen = preset(a.preset);
        const written = [];
        let problem;
        for (const [at, type] of order.entries()) {
            job.progress(documentStep(order, at, report));
            const started = Date.now();
            const record = store.addLog({ user: user.username, app: a.name, appId: a.id, preset: a.preset, version: chosen.version,
                engine: engine.name, model: engine.id, asked: `Write the ${type.name}`, reply: '', stage: 'Document' });
            try {
                const result = await builder.document(ai, { app: store.getApp(a.id), type, types: docTypes, preset: chosen, user: user.username, model: engine.id, vision: engine.engine === 'Claude' });
                const fresh = store.getApp(a.id);
                const old = fresh.docs?.[type.id];
                (fresh.docs ||= {})[type.id] = { text: result.text, previous: old?.text, version: (old?.version || 0) + 1, logId: record.id };
                fresh.docs[type.id].basis = basis(fresh, type);
                store.saveApp(fresh);
                store.updateLog(record.id, { reply: `${type.name} written`, seconds: Math.round((Date.now() - started) / 1000), cost: result.cost, tokens: result.tokens });
                written.push(type);
            } catch (e) {
                store.updateLog(record.id, { failed: true, reply: e.message });
                problem = `${type.name} was not written: ${e.message}`;
                break;
            }
        }
        const fresh = store.getApp(a.id);
        if (report) {
            fresh.messages = fresh.messages.filter(m => !(m.pending && !m.logId));
            const done = written.map(t => t.name).join(', ');
            fresh.messages.push({ who: 'ai', text: [done && `Written: ${done}. You can read and edit them under Documents.`, problem].filter(Boolean).join(' '),
                ...(written.length && { docs: written.map(t => t.id) }),
                // Still exploring: keep the way to start building in reach
                ...(fresh.phase === 'explore' && fresh.brief.goal && { ready: true }) });
        } else if (problem) fresh.docError = problem;
        store.saveApp(fresh);
    }

    // A job that stopped half way leaves its mark in the chat
    function interrupted({ appId, logId }) {
        let a;
        try { a = store.getApp(appId); } catch (e) { return; }
        const why = 'This was interrupted. Please try again.';
        // The turn may have been answered already, with only its documents left
        if (a.messages.some(m => m.pending && m.logId === logId && logId)) store.updateLog(logId, { failed: true, reply: why });
        if (!logId) a.docError = why;
        a.messages = a.messages.filter(m => !(m.pending && !m.logId))
            .map(m => m.pending ? { who: 'error', text: why, logId: m.logId } : m);
        store.saveApp(a);
    }
    jobs.define('turn', runTurn, { failed: interrupted });
    jobs.define('documents', (data, job) => writeDocuments(job, data, { username: data.username }, data.engine, false), { failed: interrupted });

    // Names already promised to other apps count as used
    const usedNames = () => [...takenNames(), ...store.listApps().map(a => a.plugin).filter(Boolean)];
    function reserve(a, name) {
        // Fixed once chosen, unless something else took the folder before the first publish
        if (a.plugin && (a.release || !takenNames().some(n => n.toLowerCase() === a.plugin.toLowerCase()))) throw fail('The plugin name is already set for this app');
        newName(name);
        if (store.listApps().some(o => o.id !== a.id && o.plugin?.toLowerCase() === name.toLowerCase())) throw fail('That plugin name is already used', 409);
        a.plugin = name;
    }
    const needsName = a => { if (!a.plugin) throw fail('Choose a plugin name first'); };

    // ── Routes ────────────────────────────────────────────────────────────────
    app.get(basePath + '/boot', handle(req => {
        const settings = store.settings();
        const ais = engines(req.user);
        let roles = [];
        try { roles = JSON.parse(fs.readFileSync(path.join(_CONFIG.ROOT_PATH, 'data/users.json'), 'utf8')).users.flatMap(u => u.roles || []); } catch (e) {}
        roles = [...new Set([...roles, ...config.roles, ...settings.access.map(r => r.role)])];
        const admin = isAdmin(req.user);
        const data = admin ? AICore.settings.get() : null;
        const profile = data?.profiles.workshop;
        return {
            user: req.user.username, admin, engines: ais.list, problem: ais.problem, roles,
            presets: admin ? settings.presets : settings.presets.map(({ versions, references, ...p }) => p),
            docTypes: settings.docTypes, samples: settings.samples,
            apps: store.listApps().filter(a => canSee(a, req.user)).sort((a, b) => b.updated.localeCompare(a.updated)).map(a => summary(a, req.user)),
            taken: usedNames(),
            ...(admin && { access: settings.access, models: (profile?.models || []).map(id => ({ id, label: data.models.find(m => m.id === id)?.label || id })) })
        };
    }));

    app.get(basePath + '/apps/:id', handle(req => view(ownApp(req), req.user)));

    app.post(basePath + '/apps', handle(req => {
        const { brief = {}, preset: presetId, model } = req.body || {};
        const chosen = preset(presetId);
        engineFor(req.user, model); // fail early if this person has no AI
        const clean = {};
        builder.BRIEF_KEYS.forEach(k => { if (brief[k]) clean[k] = clip(brief[k], 3000); });
        if (!clean.goal) throw fail('Describe what you want to build first');
        const created = {
            id: store.newId(), owner: req.user.username, name: clean.goal.length > 34 ? clean.goal.slice(0, 34).trim() + '…' : clean.goal,
            description: clip(clean.goal, 200), icon: ICONS[chosen.id] || '🧩', preset: chosen.id, phase: 'explore', brief: clean,
            files: {}, history: [], messages: []
        };
        store.saveApp(created);
        // The first message follows, once any files have been uploaded
        return view(created, req.user);
    }));

    app.patch(basePath + '/apps/:id', handle(req => {
        const a = ownApp(req);
        const { name, brief, preset: presetId } = req.body || {};
        if (name !== undefined && clip(name, 60)) Object.assign(a, { name: clip(name, 60), named: true });
        if (presetId !== undefined) a.preset = preset(presetId).id;
        if (brief) builder.BRIEF_KEYS.forEach(k => { if (brief[k] !== undefined) a.brief[k] = clip(brief[k], 3000); });
        store.saveApp(a);
        return view(a, req.user);
    }));

    app.delete(basePath + '/apps/:id', handle(req => alone(req, a => {
        uploads.removeAll(a);
        preview.remove(a);
        store.deleteApp(a.id);
    })));

    app.post(basePath + '/apps/:id/copy', handle(req => {
        const a = store.getApp(req.params.id);
        if (!canSee(a, req.user)) throw fail('App not found', 404);
        const mine = a.owner === req.user.username;
        const copy = {
            id: store.newId(), owner: req.user.username, name: clip(a.name + ' copy', 60), named: true, description: a.description, icon: a.icon,
            preset: a.preset, phase: a.phase, brief: { ...a.brief }, attachments: mine ? a.attachments : [], files: { ...a.files }, history: [], messages: []
        };
        if (mine) uploads.copyAll(a, copy);
        store.saveApp(copy);
        return summary(copy, req.user);
    }));

    app.post(basePath + '/apps/:id/message', handle(req => alone(req, async a => {
        const text = clip(req.body?.text, 4000);
        if (!text) throw fail('Write a message first');
        if (a.phase === 'build') needsName(a);
        await turn(a, req.user, engineFor(req.user, req.body?.model), text);
        return view(a, req.user);
    })));

    app.post(basePath + '/apps/:id/build', handle(req => alone(req, async a => {
        const missing = store.settings().docTypes.filter(t => t.required && !a.docs?.[t.id]);
        if (missing.length) throw fail('Write first: ' + missing.map(t => t.name).join(', '));
        const engine = engineFor(req.user, req.body?.model);
        preset(a.preset);
        needsName(a);
        a.phase = 'build';
        await turn(a, req.user, engine, 'Start building from the brief.');
        return view(a, req.user);
    })));

    app.post(basePath + '/apps/:id/name', handle(req => alone(req, a => {
        reserve(a, String(req.body?.plugin || ''));
        store.saveApp(a);
        return view(a, req.user);
    })));

    // The preview's own calls, answered by the draft's routes.js. Owner only.
    app.use(basePath + '/apps/:id/run', authMiddleware.required, async (req, res) => {
        try {
            if (!allowed(req.user)) throw fail('Your role may not do this', 403);
            const a = ownApp(req);
            needsName(a);
            if (!a.files['routes.js']) throw fail('This app has no service', 404);
            await preview.call(a, req, res);
        } catch (e) {
            res.status(e.status || 500).json({ error: e.message });
        }
    });

    app.post(basePath + '/apps/:id/undo', handle(req => alone(req, a => {
        const last = a.history.pop();
        if (!last) throw fail('Nothing to undo');
        a.files = last.files;
        store.updateLog(last.logId, { undone: true });
        store.saveApp(a);
        return view(a, req.user);
    })));

    app.post(basePath + '/apps/:id/feedback', handle(req => {
        const a = ownApp(req);
        const id = Number(req.body?.logId);
        if (!a.messages.some(m => m.logId === id)) throw fail('Message not found', 404);
        store.updateLog(id, { wrong: { reason: clip(req.body.reason, 60), note: clip(req.body.note, 1000) } });
        return view(a, req.user);
    }));

    app.post(basePath + '/apps/:id/docs/:type', handle(req => alone(req, async a => {
        const engine = engineFor(req.user, req.body?.model);
        const plan = prepareDocuments(a, [req.params.type]);
        await jobs.add('documents', { ...plan, username: req.user.username, engine }, { key: a.id, progress: plan.progress });
        return view(a, req.user);
    })));

    app.put(basePath + '/apps/:id/docs/:type', handle(req => {
        const a = ownApp(req);
        const doc = a.docs?.[req.params.type];
        if (!doc) throw fail('Document not found', 404);
        doc.text = String(req.body?.text || '').slice(0, 80000);
        store.updateLog(doc.logId, { edited: true });
        store.saveApp(a);
        return view(a, req.user);
    }));

    app.post(basePath + '/apps/:id/docs/:type/restore', handle(req => {
        const a = ownApp(req);
        const doc = a.docs?.[req.params.type];
        if (!doc?.previous) throw fail('No earlier version');
        [doc.text, doc.previous] = [doc.previous, doc.text];
        store.saveApp(a);
        return view(a, req.user);
    }));

    // ── Uploads ───────────────────────────────────────────────────────────────
    const change = (req, edit) => {
        const a = ownApp(req);
        edit(a);
        store.saveApp(a);
        return view(a, req.user);
    };
    const [signedIn, receive] = handle(req => change(req, a => uploads.addFile(a, req.query.name, req.body)));
    app.post(basePath + '/apps/:id/uploads', signedIn, express.raw({ type: 'application/octet-stream', limit: '9mb' }), receive);
    app.post(basePath + '/apps/:id/links', handle(req => change(req, a => uploads.addLink(a, req.body?.url, req.body?.note))));
    app.patch(basePath + '/apps/:id/uploads/:upload', handle(req => change(req, a => { uploads.find(a, req.params.upload).note = clip(req.body?.note, 300); })));
    app.delete(basePath + '/apps/:id/uploads/:upload', handle(req => change(req, a => uploads.remove(a, req.params.upload))));
    // Sent as plain data: the page decides how to show it
    app.get(basePath + '/apps/:id/uploads/:upload', authMiddleware.required, (req, res) => {
        try {
            if (!allowed(req.user)) throw fail('Your role may not do this', 403);
            const a = ownApp(req);
            const item = uploads.find(a, req.params.upload);
            if (item.kind === 'link') throw fail('Upload not found', 404);
            const data = fs.readFileSync(uploads.fileOf(a, item));
            res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment', 'X-Content-Type-Options': 'nosniff' }).send(data);
        } catch (e) {
            res.status(e.status || 404).json({ error: e.status ? e.message : 'Upload not found' });
        }
    });

    app.post(basePath + '/apps/:id/publish', handle(req => alone(req, async a => {
        publishing.add(a.id);
        const unmark = await jobs.lock(`publish:${a.id}`);
        let warnings;
        try {
            warnings = await publish(a, { ...req.body, description: a.description, icon: a.icon }, req.user.username);
            a.history.forEach(step => store.updateLog(step.logId, { published: true }));
            store.saveApp(a);
        } finally {
            publishing.delete(a.id);
            await unmark?.();
        }
        return { ...await view(a, req.user), warnings };
    })));

    // ── Administration ────────────────────────────────────────────────────────
    app.get(basePath + '/log', handle(() => ({ entries: store.logEntries() }), true));

    app.post(basePath + '/presets', handle(req => {
        const { id, name, hint, prompt, note } = req.body || {};
        if (!clip(name, 60) || !clip(prompt, 8000)) throw fail('A preset needs a name and a prompt');
        const settings = store.settings();
        let p = settings.presets.find(p => p.id === id);
        if (!p) settings.presets.push(p = { id: 'p' + store.newId(), hint: '', versions: [] });
        Object.assign(p, { name: clip(name, 60), hint: clip(hint ?? p.hint, 120) });
        const last = p.versions.at(-1);
        if (last?.prompt !== clip(prompt, 8000)) p.versions.push({ version: (last?.version || 0) + 1, date: new Date().toISOString().slice(0, 10), note: clip(note, 200), prompt: clip(prompt, 8000) });
        store.saveSettings(settings);
        return { presets: settings.presets, id: p.id };
    }, true));

    app.put(basePath + '/samples', handle(req => {
        const settings = store.settings();
        const known = id => settings.presets.some(p => p.id === id) ? id : 'free';
        const rows = (list, max) => (Array.isArray(list) ? list : []).slice(0, max);
        const ideas = rows(req.body?.ideas, 60).map(i => ({ preset: known(i.preset), text: clip(i.text, 120) })).filter(i => i.text);
        const templates = rows(req.body?.templates, 30).map(t => ({
            preset: known(t.preset), name: clip(t.name, 60), hint: clip(t.hint, 100),
            goal: clip(t.goal, 500), approach: clip(t.approach, 500), data: clip(t.data, 500)
        }));
        if (templates.some(t => !t.name || !t.goal)) throw fail('Every template needs a name and a goal');
        settings.samples = { ideas, templates };
        store.saveSettings(settings);
        return { samples: settings.samples };
    }, true));

    // ── Reference material of a preset ────────────────────────────────────────
    // Settings are read again after any waiting, so nothing saved meanwhile is lost
    const presetById = (settings, id) => {
        const p = settings.presets.find(p => p.id === id);
        if (!p) throw fail('Preset not found', 404);
        return p;
    };
    const attach = async (id, edit) => {
        const made = { references: [...(presetById(store.settings(), id).references || [])].map(r => ({ ...r })) };
        const before = new Set(made.references.map(r => r.id));
        await edit(made);
        const settings = store.settings();
        const p = presetById(settings, id);
        const after = new Map(made.references.map(r => [r.id, r]));
        p.references = [...(p.references || []).filter(r => !before.has(r.id) || after.has(r.id)).map(r => after.get(r.id) || r),
            ...made.references.filter(r => !before.has(r.id))];
        store.saveSettings(settings);
        return { presets: settings.presets };
    };
    const [adminIn, receiveText] = handle(req => attach(req.params.id, p => references.addFile(p, req.query.name, req.body)), true);
    app.post(basePath + '/presets/:id/files', adminIn, express.raw({ type: 'application/octet-stream', limit: '300kb' }), receiveText);
    app.post(basePath + '/presets/:id/links', handle(req => attach(req.params.id, p => references.addLink(p, req.body?.url)), true));
    app.post(basePath + '/presets/:id/references/:ref/refresh', handle(req => attach(req.params.id, p => references.refresh(p, req.params.ref)), true));
    app.delete(basePath + '/presets/:id/references/:ref', handle(req => attach(req.params.id, p => references.remove(p, req.params.ref)), true));
    app.get(basePath + '/presets/:id/references/:ref', handle(req => ({ text: references.textOf(references.find(presetById(store.settings(), req.params.id), req.params.ref)) }), true));

    app.post(basePath + '/doctypes', handle(req => {
        const { id, name, hint, instructions, needs, required } = req.body || {};
        if (!clip(name, 60) || !clip(instructions, 8000)) throw fail('A document needs a name and instructions');
        const settings = store.settings();
        let type = settings.docTypes.find(t => t.id === id);
        if (!type) settings.docTypes.push(type = { id: 'd' + store.newId() });
        const chosen = (Array.isArray(needs) ? needs : []).filter(n => n !== type.id && settings.docTypes.some(t => t.id === n));
        const reaches = (from, seen = new Set()) => from === type.id || (!seen.has(from) && seen.add(from)
            && (settings.docTypes.find(t => t.id === from)?.needs || []).some(n => reaches(n, seen)));
        if (chosen.some(n => reaches(n))) throw fail('Two documents cannot be based on each other');
        Object.assign(type, { name: clip(name, 60), hint: clip(hint, 120), instructions: clip(instructions, 8000), needs: chosen, required: Boolean(required) });
        store.saveSettings(settings);
        return { docTypes: settings.docTypes, id: type.id };
    }, true));

    app.put(basePath + '/access', handle(req => {
        const settings = store.settings();
        settings.access = (Array.isArray(req.body?.rules) ? req.body.rules : [])
            .map(r => ({ role: clip(r.role, 40), models: (Array.isArray(r.models) ? r.models : []).map(String) }))
            .filter(r => /^[a-zA-Z0-9_-]+$/.test(r.role) && r.models.length);
        store.saveSettings(settings);
        return { access: settings.access };
    }, true));

    // A reload waits until no AI call is running
    return { busy: () => publishing.size > 0 || jobs.busy(), dispose: preview.stopAll };
};
