// User management and authentication
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const shared = require('./filestate');

const USERS_FILE = path.join(_CONFIG.ROOT_PATH, 'data/users.json');
const SECRET_FILE = path.join(_CONFIG.ROOT_PATH, 'data/jwt.secret');
const ROLES_FILE = path.join(_CONFIG.ROOT_PATH, 'data/roles.json');
const BUILTIN_ROLES = ['user', 'developer', 'admin'];
const PUBLIC_DEFAULT_SECRET = 'hyperapps-jwt-secret-change-in-production';
const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
// { "ip|username": { count, resetAt } }, shared by all instances
const FAILURES_FILE = path.join(_CONFIG.ROOT_PATH, 'data/limits/login.json');

// A secret that is missing, short or published in the source would let anyone
// sign their own admin token, so a random one is generated and kept instead
function loadSecret() {
    const configured = (process.env.JWT_SECRET || '').trim();
    if (configured.length >= 32 && configured !== PUBLIC_DEFAULT_SECRET) return configured;
    if (configured) console.warn('JWT_SECRET is the public default or shorter than 32 characters. Ignoring it.');

    fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
    try {
        fs.writeFileSync(SECRET_FILE, crypto.randomBytes(48).toString('hex'), { mode: 0o600, flag: 'wx' });
    } catch(e) {
        if (e.code !== 'EEXIST') throw e;
    }
    const secret = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (secret.length < 32) throw new Error(`${SECRET_FILE} is invalid. Delete it and restart.`);
    return secret;
}

const JWT_SECRET = loadSecret();
const JWT_EXPIRES_IN = '24h';

function hashPassword(password) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
    return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
    const [salt, hash] = stored.split(':');
    const hashToVerify = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
    return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(hashToVerify, 'hex'));
}

function loadUsers() {
    if (!fs.existsSync(USERS_FILE)) {
        const dataDir = path.dirname(USERS_FILE);
        if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
        const seed = { users: [] };
        fs.writeFileSync(USERS_FILE, JSON.stringify(seed, null, 2));
    }
    return JSON.parse(fs.readFileSync(USERS_FILE, 'utf8'));
}

function saveUsers(data) {
    fs.writeFileSync(USERS_FILE, JSON.stringify(data, null, 2));
}

function loadRoles() {
    try { return JSON.parse(fs.readFileSync(ROLES_FILE, 'utf8')).roles; }
    catch(e) {
        if (e.code === 'ENOENT') return [];
        throw e;
    }
}

function saveRoles(roles) {
    fs.mkdirSync(path.dirname(ROLES_FILE), { recursive: true });
    fs.writeFileSync(ROLES_FILE, JSON.stringify({ roles }, null, 2));
}

function seedDefaultAdmin() {
    const data = loadUsers();
    if (data.users.length === 0) {
        data.users.push({
            id: uuidv4(),
            username: 'admin',
            email: 'admin@example.com',
            password: hashPassword('admin123'),
            roles: ['admin', 'admin_products'],
            createdAt: moment().format()
        });
        saveUsers(data);
        console.log('\x1b[32m%s\x1b[0m', 'Default admin user created (username: admin, password: admin123)');
    }
}

// Changes with the password, so changing it signs out older tokens
function passwordVersion(user) {
    return crypto.createHash('sha256').update(user.password).digest('hex').slice(0, 16);
}

// The token only says who someone is. Roles are read from the user record on
// every request, so removing a user or a role takes effect immediately.
global.resolveUser = function(token) {
    try {
        const claims = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
        const user = loadUsers().users.find(u => u.id === claims.id);
        if (!user || claims.pv !== passwordVersion(user)) return null;
        return { id: user.id, username: user.username, roles: user.roles || [] };
    } catch(e) {
        return null;
    }
};

function signToken(user) {
    return jwt.sign(
        { id: user.id, username: user.username, roles: user.roles, pv: passwordVersion(user) },
        JWT_SECRET,
        { expiresIn: JWT_EXPIRES_IN }
    );
}

// Global middleware helpers
global.authMiddleware = {
    optional: function(req, res, next) {
        const authHeader = req.headers.authorization;
        const token = (authHeader && authHeader.startsWith('Bearer '))
            ? authHeader.slice(7)
            : req.query.token;
        req.user = token ? resolveUser(token) : null;
        next();
    },

    required: function(req, res, next) {
        const authHeader = req.headers.authorization;
        const token = (authHeader && authHeader.startsWith('Bearer '))
            ? authHeader.slice(7)
            : req.query.token;
        if (!token) return res.status(401).json({ error: 'Unauthorized' });
        req.user = resolveUser(token);
        if (!req.user) return res.status(401).json({ error: 'Invalid or expired token' });
        next();
    }
};

// Who is using a plugin page. Plugin pages do not send the Authorization header,
// so the token is also kept in a cookie. It only identifies (e.g. who may use
// AI): routes that change accounts or settings still require the header.
const COOKIE = 'hyperapps_user';

const cookieToken = req => String(req.headers.cookie || '').split(';')
    .map(c => c.trim()).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);

const bearerToken = req => {
    const header = req.headers.authorization;
    return header && header.startsWith('Bearer ') ? header.slice(7) : null;
};

global.signedInUser = function(req) {
    const token = bearerToken(req) || req.query?.token || cookieToken(req);
    return (token && resolveUser(token)?.username) || undefined;
};

function setUserCookie(req, res, token) {
    res.append('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? 86400 : 0}${req.secure ? '; Secure' : ''}`);
}

global.hasRoleOverlap = function(userRoles, requiredRoles) {
    if (!requiredRoles || requiredRoles.length === 0) return true;
    if (!userRoles || userRoles.length === 0) return false;
    return requiredRoles.some(r => userRoles.includes(r));
};

module.exports = function(app) {
    seedDefaultAdmin();

    app.use((req, res, next) => {
        const token = bearerToken(req);
        if (token && token !== cookieToken(req) && resolveUser(token)) setUserCookie(req, res, token);
        next();
    });

    app.post('/auth/logout', (req, res) => {
        setUserCookie(req, res, '');
        res.json({ ok: true });
    });

    const admin = loadUsers().users.find(u => u.username === 'admin');
    if (admin && verifyPassword('admin123', admin.password)) {
        console.warn('SECURITY: the "admin" user still has the default password. Change it in Setup > User Management.');
    }

    // POST /auth/login
    app.post('/auth/login', (req, res) => {
        const { username, password } = req.body;
        if (!username || !password) {
            return res.status(400).json({ error: 'Username and password are required' });
        }

        // Slow down password guessing. Each attempt is counted before it is
        // checked, and the count cleared by a right password
        const now = Date.now();
        const key = `${req.ip}|${String(username).toLowerCase()}`;
        const allowed = shared.update(FAILURES_FILE, {}, failures => {
            Object.keys(failures).filter(k => failures[k].resetAt <= now).forEach(k => delete failures[k]);
            const attempts = failures[key] || { count: 0, resetAt: now + LOGIN_WINDOW_MS };
            if (attempts.count >= LOGIN_MAX_FAILURES) return false;
            attempts.count++;
            failures[key] = attempts;
            return true;
        });
        if (!allowed) return res.status(429).json({ error: 'Too many failed attempts. Try again in 15 minutes.' });
        const reject = () => {
            console.warn(`Failed login for "${String(username).slice(0, 64)}" from ${req.ip}`);
            res.status(401).json({ error: 'Invalid credentials' });
        };

        const data = loadUsers();
        const user = data.users.find(u => u.username === username);
        if (!user) return reject();

        let valid = false;
        try {
            valid = verifyPassword(password, user.password);
        } catch(e) {
            return reject();
        }

        if (!valid) return reject();
        shared.update(FAILURES_FILE, {}, failures => { delete failures[key]; });

        const token = signToken(user);
        setUserCookie(req, res, token);
        res.json({
            token,
            user: { id: user.id, username: user.username, email: user.email, roles: user.roles }
        });
    });

    // GET /auth/me
    app.get('/auth/me', authMiddleware.required, (req, res) => {
        const data = loadUsers();
        const user = data.users.find(u => u.id === req.user.id);
        if (!user) return res.status(404).json({ error: 'User not found' });
        res.json({ id: user.id, username: user.username, email: user.email, roles: user.roles });
    });

    // POST /auth/logout — token invalidation is client-side; server just confirms
    app.post('/auth/logout', (req, res) => {
        res.json({ message: 'Logged out successfully' });
    });

    const adminOnly = [authMiddleware.required, (req, res, next) =>
        req.user.roles.includes('admin') ? next() : res.status(403).json({ error: 'Forbidden' })];

    // Built-in roles, created ones, and any already given to a user
    app.get('/roles', adminOnly, (req, res) => {
        const created = loadRoles();
        const names = [...new Set([...BUILTIN_ROLES, ...created.map(r => r.name), ...loadUsers().users.flatMap(u => u.roles || [])])];
        res.json(names.map(name => ({
            name,
            description: created.find(r => r.name === name)?.description || '',
            builtin: BUILTIN_ROLES.includes(name)
        })));
    });

    app.post('/roles', adminOnly, (req, res) => {
        const name = String(req.body.name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
        const description = String(req.body.description || '').trim().slice(0, 300);
        if (!name) return res.status(400).json({ error: 'Give the role a name' });
        const roles = loadRoles();
        if (BUILTIN_ROLES.includes(name) || roles.some(r => r.name === name)) {
            return res.status(409).json({ error: 'That role already exists' });
        }
        saveRoles([...roles, { name, description }]);
        res.status(201).json({ name, description, builtin: false });
    });

    // Refused while an app is restricted to it: removing its only role would open the app to everyone
    app.delete('/roles/:name', adminOnly, (req, res) => {
        const { name } = req.params;
        if (BUILTIN_ROLES.includes(name)) return res.status(400).json({ error: 'Built-in roles cannot be deleted' });
        const apps = Object.entries(getPluginList())
            .filter(([folder, plugin]) => getEffectiveRoles(folder, plugin.roles).includes(name))
            .map(([folder, plugin]) => plugin.name || folder);
        if (apps.length) return res.status(409).json({ error: `Change access of these apps first: ${apps.join(', ')}` });
        const profiles = Object.entries(AICore.settings.get().profiles)
            .filter(([, p]) => (p.roles || []).includes(name)).map(([plugin]) => plugin);
        if (profiles.length) return res.status(409).json({ error: `Change these AI profiles first: ${profiles.join(', ')}` });
        const data = loadUsers();
        data.users.forEach(u => { u.roles = (u.roles || []).filter(r => r !== name); });
        saveUsers(data);
        saveRoles(loadRoles().filter(r => r.name !== name));
        res.json({ message: 'Role deleted' });
    });

    // GET /users — admin only
    app.get('/users', authMiddleware.required, (req, res) => {
        if (!req.user.roles.includes('admin')) {
            return res.status(403).json({ error: 'Forbidden' });
        }
        const data = loadUsers();
        const safeUsers = data.users.map(({ password, ...u }) => u);
        res.json(safeUsers);
    });

    // POST /users — admin only: create user
    app.post('/users', authMiddleware.required, (req, res) => {
        if (!req.user.roles.includes('admin')) {
            return res.status(403).json({ error: 'Forbidden' });
        }
        const { username, email, password, roles } = req.body;
        if (!username || !password) {
            return res.status(400).json({ error: 'Username and password are required' });
        }
        const data = loadUsers();
        if (data.users.find(u => u.username === username)) {
            return res.status(409).json({ error: 'Username already exists' });
        }
        const newUser = {
            id: uuidv4(),
            username,
            email: email || '',
            password: hashPassword(password),
            roles: Array.isArray(roles) ? roles : [],
            createdAt: moment().format()
        };
        data.users.push(newUser);
        saveUsers(data);
        const { password: _, ...safeUser } = newUser;
        res.status(201).json(safeUser);
    });

    // PUT /users/:id — admin only: update roles/email
    app.put('/users/:id', authMiddleware.required, (req, res) => {
        if (!req.user.roles.includes('admin')) {
            return res.status(403).json({ error: 'Forbidden' });
        }
        const data = loadUsers();
        const idx = data.users.findIndex(u => u.id === req.params.id);
        if (idx === -1) return res.status(404).json({ error: 'User not found' });

        const { email, roles, password } = req.body;
        if (data.users[idx].username === 'admin' && Array.isArray(roles) && !roles.includes('admin')) {
            return res.status(400).json({ error: 'The admin user must keep the admin role' });
        }
        if (email !== undefined) data.users[idx].email = email;
        if (Array.isArray(roles)) data.users[idx].roles = roles;
        if (password) data.users[idx].password = hashPassword(password);

        saveUsers(data);
        const { password: _, ...safeUser } = data.users[idx];
        res.json(safeUser);
    });

    // DELETE /users/:id — admin only
    app.delete('/users/:id', authMiddleware.required, (req, res) => {
        if (!req.user.roles.includes('admin')) {
            return res.status(403).json({ error: 'Forbidden' });
        }
        const data = loadUsers();
        const idx = data.users.findIndex(u => u.id === req.params.id);
        if (idx === -1) return res.status(404).json({ error: 'User not found' });
        if (data.users[idx].username === 'admin') {
            return res.status(400).json({ error: 'Cannot delete the admin user' });
        }
        data.users.splice(idx, 1);
        saveUsers(data);
        res.json({ message: 'User deleted' });
    });
};
