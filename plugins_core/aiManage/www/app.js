const API = '/api/aiManage';
const root = document.getElementById('root');
let config, knownRoles = [];

// Draws a tab from fresh settings; "refresh" draws it again after a change
const page = draw => async view => {
    const refresh = async () => {
        config = await request('GET', API + '/config');
        knownRoles = (await request('GET', '/roles')).map(r => r.name);
        view.replaceChildren();
        draw(view, refresh);
    };
    await refresh();
};

// Delete button for the foot of a drawer
const remove = (what, url, refresh) => ({ text: 'Delete', kind: 'danger', left: true, run: async () => {
    if (!await ask(`Delete ${what}?`, 'This cannot be undone.', 'Delete', true)) return false;
    await request('DELETE', url);
    await refresh();
} });
const toolbar = (...items) => h('div', { class: 'toolbar' }, items);

// Shown when adding a provider of a known kind: what to fill in for the person
const STARTERS = {
    ollama: { id: 'ollama', name: 'Ollama', type: 'ollama', baseUrl: 'http://localhost:11434',
        help: 'Runs models on your own machine or network. After saving, you pick from the models it has installed.' },
    logiksai: { id: 'logiksai', name: 'LogiksAI', type: 'logiksai', baseUrl: 'http://localhost:8888', apiKeyEnv: 'LOGIKSAI_API_KEY',
        help: 'Your LogiksAI Server. A model here is a persona, such as Coding01. In LogiksAI, turn on allow_system_in_request for the application.' }
};
const freeId = base => { let id = base, n = 2; while (config.providers.some(p => p.id === id)) id = base + n++; return id; };

// Lists what an Ollama server has installed, to choose from
async function findOllamaModels(provider, refresh) {
    const found = await request('GET', `${API}/providers/${encodeURIComponent(provider.id)}/ollama-models`);
    const boxes = found.filter(m => m.chat && !m.added).map(m => ({ name: m.name, box: h('input', { type: 'checkbox', checked: true }),
        label: `${m.name}${m.parameters ? ' · ' + m.parameters : ''}${m.size ? ' · ' + (m.size / 1e9).toFixed(1) + ' GB' : ''}` }));
    const skipped = found.filter(m => !m.chat).map(m => m.name);
    drawer({
        title: `Models on ${provider.name}`, subtitle: 'Tick the ones to add. They cost nothing per token.',
        content: h('div', null,
            boxes.length ? boxes.map(b => h('label', { class: 'check' }, b.box, b.label))
                : h('p', { class: 'muted' }, found.length ? 'All of its models are added already.' : 'Nothing is installed there yet. Pull a model in Ollama first.'),
            skipped.length ? h('p', { class: 'muted' }, 'Not for chat, so not offered: ' + skipped.join(', ')) : null),
        actions: boxes.length ? [{ text: 'Add selected', kind: 'primary', run: async () => {
            const names = boxes.filter(b => b.box.checked).map(b => b.name);
            if (!names.length) throw new Error('Tick at least one model');
            const { added } = await request('POST', `${API}/providers/${encodeURIComponent(provider.id)}/ollama-models`, { names });
            await refresh();
            toast(`${added} model${added === 1 ? '' : 's'} added. Allow them for a plugin under Plugin profiles.`);
        } }] : []
    });
}

function providers(view, refresh) {
    const edit = (p, starter) => {
        const s = !p && starter ? STARTERS[starter] : null;
        if (s) p = null;
        const f = {
            id: input(p?.id || (s && freeId(s.id)), { readOnly: Boolean(p) }), name: input(p?.name || s?.name),
            type: select(config.providerTypes, p?.type || s?.type || 'anthropic'),
            baseUrl: input(p?.baseUrl || s?.baseUrl, { placeholder: 'Default address' }),
            apiKey: input('', { type: 'password', autocomplete: 'new-password', placeholder: p?.hasStoredKey ? 'Stored — leave empty to keep' : '' }),
            apiKeyEnv: input(p?.apiKeyEnv || s?.apiKeyEnv, { placeholder: 'e.g. OPENAI_API_KEY' })
        };
        // LogiksAI models are personas, so they can be named here
        const personas = s?.type === 'logiksai' ? input('Coding01', { placeholder: 'Coding01, Support' }) : null;
        const clearKey = h('input', { type: 'checkbox' });
        drawer({
            title: p ? p.name : 'New provider', subtitle: 'Where AI requests are sent',
            content: h('div', null, s ? h('div', { class: 'notice' }, s.help) : null, h('div', { class: 'fields' }, field('Id', f.id), field('Name', f.name),
                field('Type (openai = any compatible API)', f.type), field('Address (for logiksai, the server root)', f.baseUrl),
                h('div', { class: 'wide' }, field('API key', f.apiKey)), h('div', { class: 'wide' }, field('…or read it from .env', f.apiKeyEnv)),
                personas ? h('div', { class: 'wide' }, field('Personas to add as models (separated by commas)', personas)) : null),
                p?.hasStoredKey ? h('label', { class: 'check' }, clearKey, 'Remove the stored key') : null),
            actions: [p ? remove(`provider ${p.id}`, `${API}/providers/${encodeURIComponent(p.id)}`, refresh) : null,
                { text: 'Save provider', kind: 'primary', run: async () => {
                    const values = Object.fromEntries(Object.entries(f).map(([k, n]) => [k, n.value.trim()]));
                    await request('POST', API + '/providers', { ...values, clearKey: clearKey.checked });
                    for (const persona of (personas?.value || '').split(',').map(v => v.trim()).filter(Boolean)) {
                        await request('POST', API + '/models', { id: persona, provider: values.id, model: persona, label: persona, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
                    }
                    await refresh();
                    toast('Provider saved');
                    // A new Ollama provider is for its models, so show them
                    if (!p && values.type === 'ollama') setTimeout(() => findOllamaModels(values, refresh).catch(e => toast(e.message, true)), 100);
                } }].filter(Boolean)
        });
    };
    if (config.keyStorageProblem) view.append(h('div', { class: 'notice' }, 'API keys typed here cannot be stored yet. ' + config.keyStorageProblem));
    view.append(toolbar(button('Add Ollama', () => edit(null, 'ollama'), 'primary'), button('Add LogiksAI', () => edit(null, 'logiksai'), 'primary'),
        button('Add other provider', () => edit(null))), dataTable([
        { label: 'Provider', value: p => identity(p.name.charAt(0).toUpperCase(), p.name, p.id) },
        { filter: true, label: 'Type', value: p => badge(p.type) },
        { label: 'Key', value: p => badge(p.hasStoredKey ? 'Stored' : !p.ready ? 'Missing' : p.apiKeyEnv ? 'From ' + p.apiKeyEnv : 'Not needed', p.ready ? 'ok' : 'warn') },
        { label: '', end: true, value: p => h('span', null, p.type === 'ollama' ? button('Find models', () => attempt(() => findOllamaModels(p, refresh)), 'small') : null, button('Edit', () => edit(p), 'small')) }
    ], config.providers, 'No providers yet', edit));
}

function models(view, refresh) {
    const edit = m => {
        const price = v => input(v, { type: 'number', min: 0, step: 'any' });
        const f = {
            id: input(m?.id, { readOnly: Boolean(m) }), label: input(m?.label),
            provider: select(config.providers.map(p => [p.id, p.name]), m?.provider),
            model: input(m?.model, { placeholder: 'Name the provider uses' }),
            input: price(m?.input), output: price(m?.output), cacheRead: price(m?.cacheRead), cacheWrite: price(m?.cacheWrite)
        };
        drawer({
            title: m ? m.label : 'New model', subtitle: 'Prices are in USD per 1 million tokens',
            content: h('div', { class: 'fields' }, field('Id', f.id), field('Label', f.label), field('Provider', f.provider), field('Model name', f.model),
                field('Input price', f.input), field('Output price', f.output), field('Cache read price', f.cacheRead), field('Cache write price', f.cacheWrite)),
            actions: [m ? remove(`model ${m.id}`, `${API}/models?id=${encodeURIComponent(m.id)}`, refresh) : null,
                { text: 'Save model', kind: 'primary', run: async () => {
                    await request('POST', API + '/models', Object.fromEntries(Object.entries(f).map(([k, n]) => [k, n.value.trim()])));
                    await refresh();
                    toast('Model saved');
                } }].filter(Boolean)
        });
    };
    const ollama = config.providers.filter(p => p.type === 'ollama');
    view.append(toolbar(button('Add model', () => edit(null), 'primary'),
        ...ollama.map(p => button(ollama.length > 1 ? `Add from ${p.name}` : 'Add from Ollama', () => attempt(() => findOllamaModels(p, refresh))))), dataTable([
        { label: 'Model', value: m => identity(m.label.charAt(0).toUpperCase(), m.label, m.id) },
        { filter: true, label: 'Provider', value: m => badge(m.provider) },
        { label: 'Input $/1M', num: true, value: m => String(m.input) },
        { label: 'Output $/1M', num: true, value: m => String(m.output) },
        { label: '', end: true, value: m => button('Edit', () => edit(m), 'small') }
    ], config.models, 'No models yet', edit),
    h('p', { class: 'muted' }, 'Costs in reports are estimates from these prices. Check them against your provider.'));
}

function profiles(view, refresh) {
    const edit = plugin => {
        const p = config.profiles[plugin] || { enabled: true, models: [], tasks: {}, limits: {} };
        const exists = Boolean(config.profiles[plugin]);
        const name = input(plugin, { readOnly: Boolean(plugin), list: 'plugin-names' });
        const enabled = h('input', { type: 'checkbox', checked: p.enabled });
        const boxes = config.models.map(m => ({ id: m.id, label: m.label, box: h('input', { type: 'checkbox', checked: p.models.includes(m.id) }) }));
        const def = select(config.models.map(m => [m.id, m.label]), p.defaultModel);
        const limit = key => input(p.limits[key], { type: 'number', min: 0, step: 'any', placeholder: 'No limit' });
        const limits = {
            monthlyCostUsd: limit('monthlyCostUsd'), monthlyTokens: limit('monthlyTokens'), dailyRequests: limit('dailyRequests'),
            userDailyRequests: limit('userDailyRequests'), maxOutputTokens: limit('maxOutputTokens')
        };
        const access = rolePicker(p.roles || [], knownRoles);
        const taskRows = [], taskBox = h('div');
        const addTask = (taskName = '', task = {}) => {
            const row = {
                name: input(taskName, { placeholder: 'e.g. summarise' }),
                model: select([['', 'Default model'], ...config.models.map(m => [m.id, m.label])], task.model || ''),
                maxTokens: input(task.maxTokens || '', { type: 'number', min: 0 }),
                system: h('textarea', { rows: 4, value: task.system || '', placeholder: 'System prompt. {{name}} is filled in by the plugin.' })
            };
            const node = h('div', { class: 'card' }, h('div', { class: 'fields' }, field('Task name', row.name), field('Model', row.model),
                field('Output limit (tokens)', row.maxTokens), h('div', { class: 'wide' }, field('Prompt', row.system))),
                button('Remove task', () => { taskRows.splice(taskRows.indexOf(row), 1); node.remove(); }, 'small danger'));
            taskRows.push(row);
            taskBox.append(node);
        };
        Object.entries(p.tasks).forEach(([n, t]) => addTask(n, t));

        const save = async () => {
            const id = name.value.trim();
            if (!id) throw new Error('Enter the plugin folder name');
            await request('PUT', `${API}/profiles/${encodeURIComponent(id)}`, {
                enabled: enabled.checked,
                roles: access.get(),
                models: boxes.filter(b => b.box.checked).map(b => b.id),
                defaultModel: def.value,
                limits: Object.fromEntries(Object.entries(limits).map(([k, n]) => [k, n.value])),
                tasks: Object.fromEntries(taskRows.filter(r => r.name.value.trim()).map(r =>
                    [r.name.value.trim(), { model: r.model.value, maxTokens: r.maxTokens.value, system: r.system.value }]))
            });
            await refresh();
            toast('Profile saved');
        };

        drawer({
            title: plugin || 'New profile', subtitle: 'What this plugin may use AI for',
            content: h('div', null,
                h('datalist', { id: 'plugin-names' }, config.plugins.map(v => h('option', { value: v }))),
                h('div', { class: 'fields' }, field('Plugin (folder name)', name), field('Default model', def)),
                h('label', { class: 'check' }, enabled, 'AI is allowed for this plugin'),
                h('h3', null, 'Access roles'),
                h('p', { class: 'muted' }, 'Choose none to let everyone who can open the app use its AI. With roles chosen, the person must be signed in to HyperApps with one of them; administrators are always allowed.'),
                access.node,
                h('h3', null, 'Allowed models'), boxes.map(b => h('label', { class: 'check' }, b.box, b.label)),
                h('h3', null, 'Limits'), h('div', { class: 'fields' },
                    field('Cost per month (USD)', limits.monthlyCostUsd), field('Tokens per month', limits.monthlyTokens),
                    field('Requests per day', limits.dailyRequests), field('Requests per user per day', limits.userDailyRequests),
                    field('Output tokens per request', limits.maxOutputTokens)),
                h('h3', null, 'Tasks and prompts'), taskBox, button('Add task', () => addTask(), 'small')),
            actions: [
                exists ? remove(`the AI profile of ${plugin}`, `${API}/profiles/${encodeURIComponent(plugin)}`, refresh) : null,
                exists ? { text: 'Test saved profile', run: async () => {
                    const r = await request('POST', API + '/test', { plugin });
                    toast(`${r.model} replied "${r.text.slice(0, 80)}" (${usd(r.cost)})`);
                    return false;
                } } : null,
                { text: 'Save profile', kind: 'primary', run: save }
            ].filter(Boolean)
        });
    };
    view.append(toolbar(button('New profile', () => edit(''), 'primary')), dataTable([
        { label: 'Plugin', value: n => identity(n.charAt(0).toUpperCase(), n) },
        { filter: true, label: 'Type', value: n => badge(...{ core: ['Core', 'brand'], plugin: ['Plugin'], missing: ['Not loaded', 'warn'] }[config.kinds[n]]) },
        { filter: true, label: 'AI', value: n => { const p = config.profiles[n];
            return badge(!p ? 'No profile' : p.enabled ? 'Allowed' : 'Off', p?.enabled ? 'ok' : p ? 'warn' : ''); } },
        { label: 'Who', value: n => { const roles = config.profiles[n]?.roles;
            return roles?.length ? roleBadges(roles) : h('span', { class: 'muted' }, config.profiles[n] ? 'Everyone' : '—'); } },
        { label: 'Default model', value: n => config.profiles[n]?.defaultModel || h('span', { class: 'muted' }, '—') },
        { label: 'Monthly cap', value: n => config.profiles[n]?.limits.monthlyCostUsd ? usd(config.profiles[n].limits.monthlyCostUsd) : h('span', { class: 'muted' }, '—') },
        { label: '', end: true, value: n => button(config.profiles[n] ? 'Edit' : 'Add profile', () => edit(n), 'small') }
    ], config.plugins, 'No plugins use AI yet', edit));
}

async function usage(view) {
    const from = input(daysAgo(29), { type: 'date' }), to = input(today(), { type: 'date' });
    const by = select([['plugin', 'Plugin'], ['user', 'User'], ['model', 'Model'], ['task', 'Task'], ['day', 'Day']], 'plugin');
    const out = h('div');
    let entries = [], rows = [];
    const draw = () => {
        const groups = {}, daily = {};
        entries.forEach(e => {
            const day = e.ts.slice(0, 10);
            daily[day] = (daily[day] || 0) + e.cost;
            const key = (by.value === 'day' ? day : e[by.value]) || '—';
            const g = groups[key] = groups[key] || { [by.value]: key, requests: 0, errors: 0, input: 0, output: 0, cached: 0, cost: 0 };
            g.requests++;
            g.errors += e.ok ? 0 : 1;
            g.input += e.input + e.cacheWrite;
            g.output += e.output;
            g.cached += e.cacheRead;
            g.cost += e.cost;
        });
        rows = Object.values(groups).sort(by.value === 'day' ? (a, b) => b.day.localeCompare(a.day) : (a, b) => b.cost - a.cost);
        const sum = key => rows.reduce((t, r) => t + r[key], 0);
        out.replaceChildren(
            stats([['Estimated cost', usd(sum('cost'))], ['Requests', fmt(sum('requests'))],
                ['Tokens', fmt(sum('input') + sum('output') + sum('cached'))], ['Errors', fmt(sum('errors'))]]),
            h('div', { class: 'card' }, h('h2', null, 'Cost per day'), columnChart(dailySeries(from.value, to.value, daily), usd)),
            dataTable([{ label: by.value, value: r => r[by.value] },
                ...['requests', 'input', 'output', 'cached', 'errors'].map(k => ({ label: k, num: true, value: r => fmt(r[k]) })),
                { label: 'cost', num: true, value: r => usd(r.cost) }], rows, 'No AI calls in this period'));
    };
    const load = () => attempt(async () => {
        entries = await request('GET', `${API}/usage?from=${from.value}&to=${to.value}`);
        draw();
    });
    from.onchange = to.onchange = load;
    by.onchange = draw;
    view.append(toolbar(field('From', from), field('To', to), field('Group by', by),
        button('Export CSV', () => downloadCsv(`ai-usage-${from.value}-${to.value}.csv`, rows))), out);
    await load();
}

root.append(pageHead('AI Manager', 'Providers, models, per-plugin profiles and what they cost.'));
tabs(root, { 'Plugin profiles': page(profiles), 'Providers': page(providers), 'Models': page(models), 'Usage': usage });
