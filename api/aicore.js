// AICore — the platform's single door to AI providers.
//
// Keys, models, per-plugin profiles (allowed models, tasks, prompts, limits) and
// the usage log all live here; they are managed from Setup > AI Manager.
// A plugin without an enabled profile cannot use AI.
//
// Plugins receive this as the third argument of their service:
//   module.exports = function(basePath, app, { ai }) {
//       const { text } = await ai.generate({ user: req.user.username, prompt });
//   }
// This governs spending and reporting. It is not a sandbox: plugin code runs
// inside the server process.
const { adapters, baseUrl } = require('./aiproviders');

const DIR = path.join(_CONFIG.ROOT_PATH, 'data/ai');
const CONFIG_FILE = path.join(DIR, 'config.json');
const PROVIDER_TYPES = Object.keys(adapters);
const NEEDS_KEY = ['anthropic', 'logiksai'];
const ID = /^[a-zA-Z0-9_.:\/-]{1,80}$/;
const DEFAULT_MAX_TOKENS = 16000;
const RESERVED = ['__proto__', 'constructor', 'prototype'];
const LIMITS = ['monthlyCostUsd', 'monthlyTokens', 'dailyRequests', 'userDailyRequests', 'maxOutputTokens'];

// AI activity is written to the console unless AICORE_SILENT=true
const silent = () => String(process.env.AICORE_SILENT).trim().toLowerCase() === 'true';
const trace = line => { if (!silent()) console.log('AICore: ' + line); };
const short = (text, max = 300) => {
    const flat = String(text).replace(/\s+/g, ' ').trim();
    return flat.length > max ? flat.slice(0, max) + '…' : flat;
};
// Models that think by default: asking for a summary changes only what is returned
const THINKS = /claude-(opus-5|sonnet-5|haiku-5|fable-5|mythos-5)/;
const thinkingFor = model => !silent() && THINKS.test(model) ? { type: 'adaptive', display: 'summarized' } : undefined;

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const shared = require('./filestate');
const own = (object, key) => Object.hasOwn(object, key) ? object[key] : undefined;

// ── Configuration ─────────────────────────────────────────────────────────────
// USD per million tokens. Editable in AI Manager, as prices change.
const claude = (model, label, input, output, cacheRead) =>
    ({ id: model, provider: 'anthropic', model, label, input, output, cacheRead, cacheWrite: input * 1.25 });

function seed() {
    const models = [
        claude('claude-opus-5-5', 'Claude Opus 5.5', 4, 20, 0.2),
        claude('claude-sonnet-5-5', 'Claude Sonnet 5.5', 2, 10, 0.1),
        claude('claude-haiku-5-5', 'Claude Haiku 5.5', 0.1, 0.5, 0.01)
    ];
    // DevIDE used AI before profiles existed, so it starts with one
    const preferred = process.env.DEVIDE_AI_MODEL || 'claude-sonnet-5-5';
    if (!models.some(m => m.id === preferred)) models.push(claude(preferred, preferred, 0, 0, 0));
    const providers = [{ id: 'anthropic', name: 'Anthropic', type: 'anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY' }];
    if (process.env.OLLAMA_URL) providers.push({ id: 'ollama', name: 'Ollama', type: 'ollama', baseUrl: process.env.OLLAMA_URL });
    return {
        providers,
        models,
        profiles: {
            devide: {
                enabled: true,
                models: models.map(m => m.id),
                defaultModel: preferred,
                tasks: {},
                limits: { maxOutputTokens: parseInt(process.env.DEVIDE_AI_MAX_TOKENS) || 64000 }
            }
        }
    };
}

function writeFile(file, data) {
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
}

function config() {
    if (!fs.existsSync(CONFIG_FILE)) writeFile(CONFIG_FILE, seed());
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
}

const save = data => writeFile(CONFIG_FILE, data);

// AI keys are taken out of the environment, so plugin code cannot simply read
// them there. This makes going around AICore harder; it is not a sandbox.
const captured = {};
const KEY_VARIABLES = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'LOGIKSAI_API_KEY'];
function captureKeys() {
    let configured = [];
    try { configured = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')).providers.map(p => p.apiKeyEnv); } catch (e) {}
    [...KEY_VARIABLES, ...configured].forEach(name => {
        if (!name || process.env[name] === undefined) return;
        captured[name] = process.env[name];
        delete process.env[name];
    });
}

const secretName = id => `ai:${id}`;
// "apiKey" in the settings is a key saved before keys were encrypted
const keyOf = provider => Secrets.get(secretName(provider.id)) || provider.apiKey
    || (provider.apiKeyEnv ? captured[provider.apiKeyEnv] || process.env[provider.apiKeyEnv] : '') || '';

// Moves such keys into encrypted storage once a secret key is available
function encryptOldKeys() {
    if (!Secrets.available() || !fs.existsSync(CONFIG_FILE)) return;
    const data = config();
    const plain = data.providers.filter(p => p.apiKey);
    if (!plain.length) return;
    plain.forEach(p => { Secrets.set(secretName(p.id), p.apiKey); delete p.apiKey; });
    save(data);
    console.log('AICore: stored API keys are now encrypted');
}

// ── Settings changes (used by AI Manager) ─────────────────────────────────────
// Stored keys are never returned, only whether one is available
function publicConfig() {
    const data = config();
    return {
        providerTypes: PROVIDER_TYPES,
        keyStorageProblem: Secrets.problem(),
        providers: data.providers.map(({ apiKey, ...p }) => ({
            ...p,
            hasStoredKey: Boolean(apiKey) || Secrets.has(secretName(p.id)),
            ready: !NEEDS_KEY.includes(p.type) || Boolean(keyOf({ ...p, apiKey }))
        })),
        models: data.models,
        profiles: data.profiles
    };
}

function checkId(id, what) {
    if (typeof id !== 'string' || !ID.test(id) || RESERVED.includes(id)) throw fail(`Invalid ${what}`);
    return id;
}

function number(value, what) {
    const n = Number(value || 0);
    if (!Number.isFinite(n) || n < 0) throw fail(`${what} must be a number, 0 or more`);
    return n;
}

function saveProvider(input) {
    const data = config();
    const id = checkId(input.id, 'provider id');
    if (!PROVIDER_TYPES.includes(input.type)) throw fail('Unknown provider type');
    const url = String(input.baseUrl || '').trim();
    if (url && !/^https?:\/\/\S+$/i.test(url)) throw fail('The address must start with http:// or https://');
    const env = String(input.apiKeyEnv || '').trim();
    if (env && !/^[A-Z0-9_]*API_KEY$/.test(env)) throw fail('The environment variable name must end in API_KEY');

    const index = data.providers.findIndex(p => p.id === id);
    const provider = { id, name: String(input.name || id).slice(0, 80), type: input.type, baseUrl: url, apiKeyEnv: env };
    const previous = data.providers[index];
    // A stored key is kept unless replaced, but never sent on to a different address
    if (input.apiKey) Secrets.set(secretName(id), String(input.apiKey).trim());
    else if (input.clearKey) Secrets.remove(secretName(id));
    else if (previous && (Secrets.has(secretName(id)) || previous.apiKey)) {
        if (previous.type !== provider.type || (previous.baseUrl || '') !== url) throw fail('Enter the API key again when changing the type or address');
        if (previous.apiKey) provider.apiKey = previous.apiKey;
    }
    if (index === -1) data.providers.push(provider); else data.providers[index] = provider;
    save(data);
}

function removeProvider(id) {
    const data = config();
    if (data.models.some(m => m.provider === id)) throw fail('Remove the models of this provider first', 409);
    data.providers = data.providers.filter(p => p.id !== id);
    Secrets.remove(secretName(id));
    save(data);
}

function saveModel(input) {
    const data = config();
    const id = checkId(input.id, 'model id');
    if (!data.providers.some(p => p.id === input.provider)) throw fail('Unknown provider');
    const model = {
        id,
        provider: input.provider,
        model: checkId(input.model || id, 'model name'),
        label: String(input.label || id).slice(0, 80),
        input: number(input.input, 'Input price'),
        output: number(input.output, 'Output price'),
        cacheRead: number(input.cacheRead, 'Cache read price'),
        cacheWrite: number(input.cacheWrite, 'Cache write price')
    };
    const index = data.models.findIndex(m => m.id === id);
    if (index === -1) data.models.push(model); else data.models[index] = model;
    save(data);
}

function removeModel(id) {
    const data = config();
    const users = Object.keys(data.profiles).filter(name => data.profiles[name].models.includes(id));
    if (users.length) throw fail(`In use by the profile of: ${users.join(', ')}`, 409);
    data.models = data.models.filter(m => m.id !== id);
    save(data);
}

// What an Ollama server has installed, for AI Manager to offer. Only the address
// of a saved Ollama provider is used. Models that only make embeddings are not
// for chat, so they are marked.
async function ollamaModels(id) {
    const data = config();
    const provider = data.providers.find(p => p.id === id);
    if (provider?.type !== 'ollama') throw fail('This is not an Ollama provider', 404);
    const url = baseUrl(provider);
    let installed;
    try { installed = (await axios.get(url + '/api/tags', { timeout: 5000 })).data.models || []; }
    catch (e) { throw fail(`Ollama could not be reached at ${url}: ${e.message}`, 502); }
    const shown = await Promise.all(installed.map(m =>
        axios.post(url + '/api/show', { model: m.name }, { timeout: 5000 }).then(r => r.data).catch(() => null)));
    return installed.map((m, i) => {
        const abilities = shown[i]?.capabilities;
        return {
            name: m.name, size: m.size, parameters: m.details?.parameter_size || '',
            chat: !/embed|rerank/i.test(m.name) && (abilities ? abilities.includes('completion') : !/bert/i.test(m.details?.family || '')),
            added: data.models.some(x => x.provider === id && x.model === m.name)
        };
    });
}

// Local models cost nothing per token. Returns how many were added.
async function addOllamaModels(id, names) {
    const offered = await ollamaModels(id);
    const data = config();
    let added = 0;
    for (const name of [].concat(names || [])) {
        const found = offered.find(m => m.name === name);
        if (!found?.chat || found.added) continue;
        const free = !data.models.some(m => m.id === name);
        data.models.push({ id: free ? name : `${id}/${name}`, provider: id, model: name, label: name, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
        added++;
    }
    if (added) save(data);
    return added;
}

function saveProfile(plugin, input) {
    const data = config();
    checkId(plugin, 'plugin name');
    const known = id => data.models.some(m => m.id === id);
    const models = [...new Set(Array.isArray(input.models) ? input.models : [])].filter(known);
    if (!models.length) throw fail('Choose at least one model');
    const defaultModel = models.includes(input.defaultModel) ? input.defaultModel : models[0];

    const tasks = {};
    Object.entries(input.tasks || {}).forEach(([name, task]) => {
        checkId(name, 'task name');
        if (task.model && !models.includes(task.model)) throw fail(`Task "${name}" uses a model the profile does not allow`);
        tasks[name] = {
            model: task.model || '',
            system: String(task.system || '').slice(0, 20000),
            maxTokens: number(task.maxTokens, 'Task output limit')
        };
    });
    const limits = {};
    LIMITS.forEach(key => { const n = number(input.limits?.[key], key); if (n) limits[key] = n; });

    // Empty: everyone who can use the app
    const roles = [...new Set((Array.isArray(input.roles) ? input.roles : []).map(String).filter(Boolean))];

    data.profiles[plugin] = { enabled: input.enabled !== false, models, defaultModel, tasks, limits, roles };
    save(data);
    trace(`profile of ${plugin} saved, default model ${data.models.find(m => m.id === defaultModel).model}`);
}

function removeProfile(plugin) {
    const data = config();
    delete data.profiles[plugin];
    save(data);
}

function renameProfile(from, to) {
    const data = config();
    const profile = own(data.profiles, from);
    if (!profile) return;
    data.profiles[to] = profile;
    delete data.profiles[from];
    save(data);
}

// ── Usage log ─────────────────────────────────────────────────────────────────
const usageFile = month => path.join(DIR, `usage-${month}.jsonl`);
const months = new Map();   // month -> { list, read }: what has been read of the file

// Every instance appends to the same file, so what was added is read each time
function entries(month) {
    if (!months.has(month)) months.set(month, { list: [], read: 0 });
    const known = months.get(month);
    let size = 0;
    try { size = fs.statSync(usageFile(month)).size; } catch (e) {}
    if (size < known.read) Object.assign(known, { list: [], read: 0 }); // replaced
    if (size > known.read) {
        const added = Buffer.alloc(size - known.read);
        const handle = fs.openSync(usageFile(month), 'r');
        try { fs.readSync(handle, added, 0, added.length, known.read); } finally { fs.closeSync(handle); }
        const end = added.lastIndexOf(10) + 1; // whole lines only
        for (const line of added.toString('utf8', 0, end).split('\n')) {
            try { if (line) known.list.push(JSON.parse(line)); } catch (e) {}
        }
        known.read += end;
    }
    return known.list;
}

function log(entry) {
    const month = entry.ts.slice(0, 7);
    try {
        fs.mkdirSync(DIR, { recursive: true });
        fs.appendFileSync(usageFile(month), JSON.stringify(entry) + '\n');
    } catch (e) {
        entries(month).push(entry); // still counted here
        console.error('AICore: usage could not be saved :', e.message);
    }
}

// Entries between two days (YYYY-MM-DD), both included
function usage(from, to) {
    const result = [];
    const cursor = moment.utc(from).startOf('month');
    const last = moment.utc(to);
    for (; !cursor.isAfter(last); cursor.add(1, 'month')) {
        result.push(...entries(cursor.format('YYYY-MM')).filter(e => e.ts.slice(0, 10) >= from && e.ts.slice(0, 10) <= to));
    }
    return result;
}

const price = (model, u) => model
    ? (u.input * model.input + u.output * model.output + u.cacheRead * model.cacheRead + u.cacheWrite * model.cacheWrite) / 1e6
    : 0;

// ── Profiles and limits ───────────────────────────────────────────────────────
// Calls in progress, so parallel calls cannot slip past a request limit. In a
// file, to count those of every instance
const RUNNING = path.join(DIR, 'running.json');
const inProgress = () => shared.read(RUNNING, []).filter(c => shared.alive(c.pid));

function checkLimits(plugin, user, limits) {
    const now = new Date().toISOString();
    const month = entries(now.slice(0, 7)).filter(e => e.plugin === plugin);
    const today = month.filter(e => e.ts.slice(0, 10) === now.slice(0, 10));
    const busy = inProgress().filter(c => c.plugin === plugin).map(c => c.user);
    const over = what => { throw fail(`AI limit reached for "${plugin}": ${what}`, 429); };

    if (limits.monthlyCostUsd && _.sumBy(month, 'cost') >= limits.monthlyCostUsd) over(`$${limits.monthlyCostUsd} per month`);
    if (limits.monthlyTokens && _.sumBy(month, e => e.input + e.output + e.cacheRead + e.cacheWrite) >= limits.monthlyTokens) {
        over(`${limits.monthlyTokens} tokens per month`);
    }
    if (limits.dailyRequests && today.length + busy.length >= limits.dailyRequests) over(`${limits.dailyRequests} requests per day`);
    if (limits.userDailyRequests
        && today.filter(e => e.user === user).length + busy.filter(u => u === user).length >= limits.userDailyRequests) {
        over(`${limits.userDailyRequests} requests per user per day`);
    }
}

// A profile may be limited to roles. Administrators are always allowed.
function checkRoles(plugin, user, roles) {
    if (!roles?.length) return;
    let account;
    try {
        account = JSON.parse(fs.readFileSync(path.join(_CONFIG.ROOT_PATH, 'data/users.json'), 'utf8'))
            .users.find(u => u.username === user);
    } catch (e) {}
    if (!account) throw fail(`Sign in to HyperApps to use AI in "${plugin}"`, 401);
    if (!(account.roles || []).some(r => r === 'admin' || roles.includes(r))) {
        throw fail(`Your role may not use AI in "${plugin}"`, 403);
    }
}

// Picks the model, key and settings for one call, or says why there cannot be one
function resolve({ plugin, user, task, model, anyUser }) {
    const data = config();
    const profile = own(data.profiles, plugin);
    if (!profile) throw fail(`No AI profile for "${plugin}". Add one in Setup > AI Manager.`, 503);
    if (!profile.enabled) throw fail(`AI is switched off for "${plugin}" in AI Manager`, 503);

    if (!anyUser) checkRoles(plugin, user, profile.roles);

    const settings = (task && own(profile.tasks || {}, task)) || {};
    const wanted = model || settings.model || profile.defaultModel;
    if (!profile.models.includes(wanted)) throw fail(`"${plugin}" may not use the model "${wanted}"`, 403);
    const chosen = data.models.find(m => m.id === wanted);
    const provider = chosen && data.providers.find(p => p.id === chosen.provider);
    if (!provider) throw fail(`The model "${wanted}" is not set up in AI Manager`, 503);
    const apiKey = keyOf(provider);
    if (!apiKey && NEEDS_KEY.includes(provider.type)) {
        throw fail(`No API key for ${provider.name}. Add it in AI Manager or .env${provider.apiKeyEnv ? ` (${provider.apiKeyEnv})` : ''}.`, 503);
    }
    checkLimits(plugin, user, profile.limits || {});
    return { profile, settings, model: chosen, provider, apiKey };
}

function outputLimit(limits, ...wanted) {
    const value = wanted.find(n => n > 0) || DEFAULT_MAX_TOKENS;
    return limits.maxOutputTokens ? Math.min(value, limits.maxOutputTokens) : value;
}

function record({ plugin, user, task, target, usage: u, ms, error, model }) {
    // A fallback may answer with another model; price it as that model when known
    const priced = (model && config().models.find(m => m.model === model && m.provider === target.provider.id)) || target.model;
    const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...u };
    const cost = price(priced, tokens);
    // "asked" is the model the profile chose; "answered" is what the provider says replied
    const asked = target.model.model, answered = model || asked;
    trace(`${plugin}${task ? '/' + task : ''} (${user || 'system'}) -> ${target.provider.id} ${asked}`
        + (answered !== asked ? ` (answered by ${answered})` : '')
        + ` | ${tokens.input + tokens.cacheRead + tokens.cacheWrite} in, ${tokens.output} out, ${ms || 0} ms`
        + (error ? ` | FAILED: ${String(error).replace(/\s+/g, ' ').slice(0, 200)}` : ''));
    log({
        ts: new Date().toISOString(), plugin, user: user || 'system', task: task || '',
        provider: target.provider.id, model: model || target.model.model, ...tokens, cost, ms,
        ok: !error, ...(error ? { error: String(error).slice(0, 300) } : {})
    });
    return cost;
}

const fillVars = (template, vars) =>
    String(template || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => own(vars || {}, key) ?? match);

// ── Calls ─────────────────────────────────────────────────────────────────────
// { plugin, user, task, model, system, prompt | messages, vars, maxTokens, schema, signal,
//   effort, onText, tools }  ("tools" needs a Claude model; calls come back as toolCalls)
async function generate(request) {
    const { plugin, user = 'system', task, schema, signal } = request;
    let target = resolve(request);
    const messages = request.messages || (request.prompt ? [{ role: 'user', content: String(request.prompt) }] : null);
    if (!messages?.length) throw fail('prompt or messages required');

    // Under a request limit, checked again and marked in one step
    const limits = target.profile.limits || {};
    let call = null;
    if (limits.dailyRequests || limits.userDailyRequests) {
        call = { id: uuidv4(), pid: process.pid, plugin, user };
        shared.update(RUNNING, [], list => {
            target = resolve(request);
            list.splice(0, list.length, ...list.filter(c => shared.alive(c.pid)), call);
        });
    }
    const started = Date.now();
    let result;
    const label = `${plugin}${task ? '/' + task : ''}`;
    trace(`${label} started, ${target.model.model}${request.tools ? `, tools offered: ${request.tools.map(t => t.name).join(', ')}` : ''}`);
    try {
        result = await adapters[target.provider.type]({
            provider: target.provider,
            apiKey: target.apiKey,
            model: target.model.model,
            system: fillVars(request.system || target.settings.system, request.vars),
            messages,
            maxTokens: outputLimit(target.profile.limits || {}, request.maxTokens, target.settings.maxTokens),
            schema,
            signal,
            effort: request.effort,
            thinking: thinkingFor(target.model.model),
            onText: request.onText,
            tools: request.tools
        });
    } catch (e) {
        record({ plugin, user, task, target, ms: Date.now() - started, error: e.message });
        throw e;
    } finally {
        if (call) shared.update(RUNNING, [], list => { list.splice(0, list.length, ...list.filter(c => c.id !== call.id)); });
    }

    let error = null, data;
    if (result.stopReason === 'refusal') error = 'The AI declined this request';
    else if (schema) {
        if (result.stopReason === 'max_tokens') error = 'The answer was too long to finish';
        else {
            try { data = JSON.parse(result.text.trim().replace(/^```(json)?\s*|\s*```$/g, '')); }
            catch (e) { error = 'The AI answer could not be read'; }
        }
    }
    if (result.thinking) trace(`${label} thinking: ${short(result.thinking)}`);
    (result.toolCalls || []).forEach(call => trace(`${label} tool call: ${call.name} (${Object.keys(call.input || {}).join(', ')})`));
    const cost = record({ plugin, user, task, target, usage: result.usage, model: result.model, ms: Date.now() - started, error });
    if (error) throw Object.assign(fail(error, 502), { usage: result.usage });
    return { text: result.text, toolCalls: result.toolCalls || [], data, model: result.model, provider: target.provider.id, stopReason: result.stopReason, usage: result.usage, cost };
}

// For plugins that run their own streaming or tool loop: the same checks, and
// the plugin reports what each request used.
function open({ plugin, user = 'system', task, model }) {
    const target = resolve({ plugin, user, task, model });
    return {
        provider: target.provider.type,
        baseUrl: baseUrl(target.provider),
        apiKey: target.apiKey,
        model: target.model.model,
        system: target.settings.system || '',
        maxTokens: outputLimit(target.profile.limits || {}, target.settings.maxTokens, target.profile.limits?.maxOutputTokens, 64000),
        check: () => checkLimits(plugin, user, target.profile.limits || {}),
        // For the console: what the caller's own loop is doing
        log: line => trace(`${plugin}${task ? '/' + task : ''} ${short(line)}`),
        thinking: thinkingFor(target.model.model),
        record: ({ usage: u, ms = 0, error, model: answered } = {}) =>
            record({ plugin, user, task, target, usage: u, ms, error, model: answered })
    };
}

// Whether a plugin can use AI now. Give { user } to also ask whether that person may.
function status(plugin, who) {
    try {
        const target = resolve({ plugin, user: who ? who.user : 'system', anyUser: !who });
        return {
            ready: true, model: target.model.id, models: target.profile.models,
            provider: target.provider.type, name: target.model.model, baseUrl: baseUrl(target.provider)
        };
    } catch (e) {
        return { ready: false, problem: e.message };
    }
}

// What each plugin would use now, so a wrong model or a missing key shows at startup
function announce() {
    const data = config();
    const plugins = Object.keys(data.profiles);
    if (!plugins.length) trace('no plugin has an AI profile yet (Setup > AI Manager)');
    plugins.forEach(plugin => {
        const now = status(plugin);
        if (!now.ready) return trace(`${plugin} -> not ready: ${now.problem}`);
        const tasks = Object.entries(data.profiles[plugin].tasks || {}).filter(([, t]) => t.model)
            .map(([name, t]) => `${name}=${data.models.find(m => m.id === t.model)?.model || t.model}`);
        trace(`${plugin} -> ${data.models.find(m => m.id === now.model).provider} ${now.name}`
            + (tasks.length ? ` (${tasks.join(', ')})` : ''));
    });
}

captureKeys();
Secrets.ready.then(() => { encryptOldKeys(); announce(); })
    .catch(e => console.error('AICore: startup check failed :', e.message));

global.AICore = {
    generate, open, status, usage,
    for: plugin => ({
        generate: request => generate({ ...request, plugin }),
        open: (request = {}) => open({ ...request, plugin }),
        status: who => status(plugin, who)
    }),
    settings: {
        get: publicConfig, saveProvider, removeProvider, saveModel, removeModel, ollamaModels, addOllamaModels,
        saveProfile, removeProfile, renameProfile,
        profile: plugin => own(config().profiles, plugin) || null
    }
};
