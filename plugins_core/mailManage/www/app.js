const API = '/api/mailManage';
const root = document.getElementById('root');
const body = h('div');

function form(c) {
    const f = {
        host: input(c.host, { placeholder: 'smtp.example.com' }), port: input(c.port, { type: 'number' }),
        user: input(c.user, { autocomplete: 'off', placeholder: 'Leave empty if not needed' }),
        password: input('', { type: 'password', autocomplete: 'new-password',
            placeholder: c.hasStoredPassword ? 'Stored — leave empty to keep' : c.passwordFromEnv ? 'Read from .env' : '' }),
        from: input(c.from, { placeholder: 'notifications@example.com' }), hourlyLimit: input(c.hourlyLimit, { type: 'number', min: 1 })
    };
    const enabled = h('input', { type: 'checkbox', checked: c.enabled });
    const secure = h('input', { type: 'checkbox', checked: c.secure });
    const clearPassword = h('input', { type: 'checkbox' });
    const to = input('', { type: 'email', placeholder: 'you@example.com' });
    const save = () => attempt(async () => {
        await request('PUT', API + '/config', {
            ...Object.fromEntries(Object.entries(f).map(([k, n]) => [k, n.value])),
            enabled: enabled.checked, secure: secure.checked, clearPassword: clearPassword.checked
        });
        await load();
    }, 'Settings saved');

    return [
        c.passwordStorageProblem ? h('div', { class: 'notice' }, 'A password typed here cannot be stored yet. ' + c.passwordStorageProblem) : null,
        h('div', { class: 'card' }, h('h2', null, 'SMTP server'),
            h('label', { class: 'check' }, enabled, 'Send email notifications'),
            h('div', { class: 'fields' }, field('Server', f.host), field('Port', f.port), field('User', f.user), field('Password', f.password),
                field('From address', f.from), field('Most emails per hour, per plugin', f.hourlyLimit)),
            h('label', { class: 'check' }, secure, 'Use TLS from the start (port 465). Leave off for STARTTLS (port 587).'),
            c.hasStoredPassword ? h('label', { class: 'check' }, clearPassword, 'Remove the stored password') : null,
            h('div', { class: 'row' }, button('Save', save, 'primary'))),
        h('div', { class: 'card' }, h('h2', null, 'Send a test'), h('div', { class: 'toolbar' }, h('div', { class: 'grow' }, field('To', to)),
            button('Send test email', () => attempt(async () => {
                try { await request('POST', API + '/test', { to: to.value }); toast('Test email sent'); }
                finally { await load(); }
            }))), h('p', { class: 'muted' }, 'Uses the saved settings.'))
    ];
}

async function load() {
    const c = await request('GET', API + '/config');
    body.replaceChildren(...[...form(c), h('h3', null, 'Recently sent'), dataTable([
        { label: 'When', value: e => new Date(e.ts).toLocaleString() },
        { filter: true, label: 'From plugin', value: e => badge(e.plugin) },
        { label: 'To', value: e => e.to.join(', ') },
        { label: 'Subject', value: e => e.subject },
        { filter: true, label: 'Result', value: e => e.ok ? badge('Sent', 'ok') : h('span', { title: e.error }, badge('Failed', 'bad')) }
    ], c.log, 'Nothing sent yet')].filter(Boolean));
}

root.append(pageHead('Email', 'Notifications from HyperApps and its plugins, over your SMTP server.'), body);
attempt(load);
