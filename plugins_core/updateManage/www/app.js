document.getElementById('root').append(
    pageHead('Updates', h('span', { id: 'server-info' }),
        h('button', { type: 'button', class: 'btn', id: 'check-btn' }, icon('cloud-download'), 'Check for updates'),
        h('button', { type: 'button', class: 'btn danger', id: 'restart-btn', disabled: true }, icon('power'), 'Restart server')),
    h('div', { id: 'error', class: 'notice bad', hidden: true }),
    h('div', { id: 'notice', class: 'notice', hidden: true }),
    h('div', { id: 'repos' }, h('div', { class: 'card muted' }, 'Loading…')));

const $ = id => document.getElementById(id);

function showError(msg) {
    $('error').textContent = msg || '';
    $('error').hidden = !msg;
}

let repos = [];
let status = {};
const results = {};   // last update outcome per repo
let working = false;

function notice(msg) {
    $('notice').textContent = msg || '';
    $('notice').hidden = !msg;
}

function setWorking(on) {
    working = on;
    document.querySelectorAll('button').forEach(b => b.disabled = on);
    if (!on) render();
}

function status_(r) {
    if (r.error) return badge('Error', 'bad');
    if (!r.upstream) return badge('No upstream');
    if (r.behind && r.ahead) return badge(`Diverged: ${r.ahead} ahead, ${r.behind} behind`, 'bad');
    if (r.behind) return badge(`${r.behind} behind`, 'warn');
    if (r.ahead) return badge(`${r.ahead} ahead`, 'brand');
    return badge('Up to date', 'ok');
}

const block = (title, lines) => h('div', null, h('h3', null, title), h('pre', null, lines.join('\n')));

function resultNode(res) {
    if (!res) return null;
    if (res.error) return h('div', { class: 'notice bad' }, res.error);
    if (!res.updated) return h('div', { class: 'notice ok' }, 'Already up to date.');
    return h('div', null, block(`Updated ${res.from} → ${res.to}`, res.files),
        res.steps.length ? h('p', { class: 'muted' }, 'Completed: ' + res.steps.join(', ')) : null,
        res.failed ? h('div', { class: 'notice bad' }, `Code updated, but ${res.failed.step} failed, so the server was not restarted. Fix it and retry. ${res.failed.error}`) : null);
}

const repoCard = (r, i) => h('div', { class: 'card' },
    h('div', { class: 'page-head' },
        identity(icon(r.id === '_platform' ? 'hdd-stack' : 'box-seam'), r.name,
            r.error || `${r.branch}${r.upstream ? ' → ' + r.upstream : ''} · ${r.remoteUrl || 'no remote'}`),
        h('div', { class: 'row' }, status_(r), h('button', { type: 'button', class: 'btn primary small', 'data-update': i,
            disabled: working || (!r.behind && !r.pending) || Boolean(r.ahead) || Boolean(r.changes?.length) }, icon('arrow-down-circle'), r.pending && !r.behind ? 'Retry' : 'Update'))),
    r.commit ? h('div', null, h('code', null, r.commit.hash), ' ' + r.commit.subject, h('span', { class: 'muted' }, ` (${new Date(r.commit.date).toLocaleDateString()})`)) : null,
    r.changes?.length ? [h('div', { class: 'notice bad' }, 'Local changes block updating. Commit, stash or discard them first.'), block('Changed files', r.changes)] : null,
    r.incoming?.length ? block('Incoming commits', r.incoming) : null,
    resultNode(results[r.id]));

function render() {
    $('server-info').textContent = status.startedAt ? `Server running since ${new Date(status.startedAt).toLocaleString()}` : '';
    $('restart-btn').disabled = working || !status.supervised;
    $('check-btn').disabled = working;
    if (!status.supervised) notice('Restart is unavailable because nothing would start the server again. Stop it once and run it with "npm start" or PM2.');
    else notice(status.restartPending ? 'An update is installed. Restart the server to apply it.' : '');

    $('repos').replaceChildren(...(repos.length ? repos.map(repoCard) : [h('div', { class: 'card' }, empty('No git repositories found.', 'git'))]));
}

async function load() {
    [status, repos] = await Promise.all([request('GET', '/api/updateManage/status'), request('GET', '/api/updateManage/repos')]);
    render();
}

$('check-btn').addEventListener('click', async () => {
    showError();
    setWorking(true);
    const failures = [];
    for (const r of repos) {
        delete results[r.id];
        try { await request('POST', `/api/updateManage/repos/${encodeURIComponent(r.id)}/fetch`); }
        catch(e) { failures.push(`${r.name}: ${e.message}`); }
    }
    await load().catch(e => failures.push(e.message));
    showError(failures.join(' | '));
    setWorking(false);
});

$('repos').addEventListener('click', async e => {
    const btn = e.target.closest('[data-update]');
    if (!btn) return;
    const repo = repos[btn.dataset.update];
    if (!await ask(`Update ${repo.name}?`, `It moves to the latest ${repo.upstream}, installs dependencies, runs migrations and restarts the server. Requests in progress will be dropped.`, 'Update')) return;
    showError();
    setWorking(true);
    const oldBoot = status.bootId;
    notice('Updating… this can take a few minutes.');
    try { results[repo.id] = await request('POST', `/api/updateManage/repos/${encodeURIComponent(repo.id)}/update`); }
    catch(err) { results[repo.id] = { error: err.message }; }
    if (results[repo.id].restarting) return waitForRestart(oldBoot);
    await load().catch(err => showError(err.message));
    setWorking(false);
});

$('restart-btn').addEventListener('click', async () => {
    if (!await ask('Restart the server?', 'Requests in progress will be dropped.', 'Restart', true)) return;
    showError();
    setWorking(true);
    const oldBoot = status.bootId;
    try {
        await request('POST', '/api/updateManage/restart');
    } catch(e) {
        showError(e.message);
        return setWorking(false);
    }
    await waitForRestart(oldBoot);
});

async function waitForRestart(oldBoot) {
    notice('Restarting…');
    for (let i = 0; i < 60; i++) {
        await new Promise(r => setTimeout(r, 1000));
        try {
            const next = await request('GET', '/api/updateManage/status');
            if (next.bootId !== oldBoot) {
                await load();
                setWorking(false);
                return notice('Server restarted.');
            }
        } catch(e) { /* still down */ }
    }
    showError('The server did not come back within 60 seconds. Check the terminal or the files in logs/.');
    notice('');
}

load().catch(e => { $('repos').replaceChildren(); showError(e.message); });
