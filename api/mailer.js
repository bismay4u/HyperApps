// Email notifications over SMTP, shared by the platform and plugins.
//
// Settings are managed in Setup > Email; the password is stored encrypted (or
// read from SMTP_PASSWORD in .env). Plugins receive `mail` in the third argument
// of their service:
//   await mail.send({ to: 'a@b.com', subject: 'Hello', text: '…' });
//   await mail.notify({ users: ['ravi'], roles: ['admin'], subject: '…', text: '…' });
const nodemailer = require('nodemailer');

const FILE = path.join(_CONFIG.ROOT_PATH, 'data/mail.json');
const LOG_FILE = path.join(_CONFIG.ROOT_PATH, 'data/mail-log.jsonl');
const USERS_FILE = path.join(_CONFIG.ROOT_PATH, 'data/users.json');
const ADDRESS = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const DEFAULTS = { enabled: false, host: '', port: 587, secure: false, user: '', from: '', hourlyLimit: 100 };
const MAX_RECIPIENTS = 50;

const passwordFromEnv = process.env.SMTP_PASSWORD;
delete process.env.SMTP_PASSWORD;

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
// { sender: times of the last hour }, shared by all instances
const RECENT_FILE = path.join(_CONFIG.ROOT_PATH, 'data/limits/mail.json');

function config() {
    try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; }
    catch (e) { return { ...DEFAULTS }; }
}

const settings = () => ({
    ...config(),
    hasStoredPassword: Secrets.has('smtp'),
    passwordFromEnv: Boolean(passwordFromEnv)
});

function save(input) {
    const previous = config();
    const next = {
        enabled: Boolean(input.enabled),
        host: String(input.host || '').trim(),
        port: Number(input.port) || DEFAULTS.port,
        secure: Boolean(input.secure),
        user: String(input.user || '').trim(),
        from: String(input.from || '').trim(),
        hourlyLimit: Math.max(1, Number(input.hourlyLimit) || DEFAULTS.hourlyLimit)
    };
    if (next.enabled && (!next.host || !next.from)) throw fail('A server and a "from" address are required');
    if (!Number.isInteger(next.port) || next.port < 1 || next.port > 65535) throw fail('The port is not valid');
    // A stored password is never sent on to a different server or account
    const moved = previous.host !== next.host || previous.user !== next.user;
    if (input.password) Secrets.set('smtp', input.password);
    else if (input.clearPassword) Secrets.remove('smtp');
    else if (moved && Secrets.has('smtp')) throw fail('Enter the password again when changing the server or user');
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(next, null, 2));
}

function history(limit = 100) {
    try {
        return fs.readFileSync(LOG_FILE, 'utf8').trim().split('\n').slice(-limit).reverse()
            .flatMap(line => { try { return [JSON.parse(line)]; } catch (e) { return []; } });
    } catch (e) { return []; }
}

function record(entry) {
    try {
        fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
        fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n');
    } catch (e) {
        console.error('Mail log could not be saved :', e.message);
    }
}

const list = value => [].concat(value || []).map(v => String(v).trim()).filter(Boolean);

// { to, subject, text, html, plugin }
async function send({ to, subject, text, html, plugin = 'platform' }) {
    const c = config();
    if (!c.enabled) throw fail('Email is not set up. An administrator can do this in Setup > Email.', 503);
    const recipients = [...new Set(list(to))];
    if (!recipients.length || !recipients.every(a => ADDRESS.test(a))) throw fail('Give valid email addresses');
    if (recipients.length > MAX_RECIPIENTS) throw fail(`At most ${MAX_RECIPIENTS} recipients per message`);
    if (!subject || !(text || html)) throw fail('A subject and a message are required');

    const allowed = require('./filestate').update(RECENT_FILE, {}, sent => {
        const recent = (sent[plugin] || []).filter(t => Date.now() - t < 3600000);
        if (recent.length >= c.hourlyLimit) return false;
        sent[plugin] = [...recent, Date.now()];
        return true;
    });
    if (!allowed) throw fail(`Email limit reached for "${plugin}": ${c.hourlyLimit} per hour`, 429);

    const password = Secrets.get('smtp') || passwordFromEnv;
    if (c.user && !password) throw fail('The email password cannot be read. Enter it again in Setup > Email.', 503);
    const transport = nodemailer.createTransport({
        host: c.host, port: c.port, secure: c.secure, connectionTimeout: 15000, socketTimeout: 30000,
        ...(c.user ? { auth: { user: c.user, pass: password } } : {})
    });
    const entry = { plugin, to: recipients, subject: String(subject).slice(0, 200) };
    try {
        // Several recipients do not see each other
        const single = recipients.length === 1;
        const result = await transport.sendMail({
            from: c.from, to: single ? recipients[0] : c.from, bcc: single ? undefined : recipients,
            subject: String(subject), text, html, disableFileAccess: true, disableUrlAccess: true
        });
        record({ ...entry, ok: true });
        return { messageId: result.messageId };
    } catch (e) {
        record({ ...entry, ok: false, error: e.message.slice(0, 300) });
        throw fail(`The email could not be sent: ${e.message}`, 502);
    } finally {
        transport.close();
    }
}

// Sends to HyperApps accounts, by user name or role. Accounts without an address are skipped.
async function notify({ users, roles, ...message }) {
    let accounts = [];
    try { accounts = JSON.parse(fs.readFileSync(USERS_FILE, 'utf8')).users; } catch (e) {}
    const names = list(users), wanted = list(roles);
    const to = accounts
        .filter(u => names.includes(u.username) || (u.roles || []).some(r => wanted.includes(r)))
        .map(u => u.email).filter(a => ADDRESS.test(a || ''));
    if (!to.length) return { skipped: 'No matching account has an email address' };
    return send({ ...message, to });
}

global.Mailer = {
    send, notify, history, settings: { get: settings, save },
    for: plugin => ({
        send: message => send({ ...message, plugin }),
        notify: message => notify({ ...message, plugin })
    })
};
