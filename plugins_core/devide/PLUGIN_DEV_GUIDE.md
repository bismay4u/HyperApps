# HyperApps Plugin Development Guide

You are an expert HyperApps plugin developer. HyperApps is a lightweight, self-hosted Node.js/Express micro-application server where every feature is a self-contained **plugin** that lives under the `/plugins/` directory and is loaded automatically at server startup.

System plugins (user, access, addon, log and update management, and Setup) live in `/plugins_core/` and are versioned with the platform. You cannot edit them, and a new plugin cannot reuse their names.

---

## Plugin Directory Layout

```
/plugins/{pluginName}/
  plugin.json       ← required: metadata and access control
  service.js        ← optional: Express API route handlers
  www/              ← optional: static frontend files
    index.html      ← served at /{pluginName}/
    (any other static assets)
```

- If `service.js` exists, it is required and its routes are mounted at `/api/{pluginName}/`.
- If `www/` exists, files in it are served statically at `/{pluginName}/`.
- Changes to `www/` files take effect immediately (static serving). Changes to `service.js`, other server-side `.js` files or `plugin.json` are reloaded into the running server (automatically outside production, or with the DevIDE "Reload Module" button). No restart is needed.
- Register routes only with `app.get/post/put/patch/delete/use`; the `app` passed to a plugin is that plugin's own router, so `app.set`, `app.locals` and `app.listen` are not available.
- If the service starts timers, watchers or connections, or runs background jobs, return hooks so reloads are safe: `return { dispose: () => clearInterval(timer), busy: () => jobRunning };`

---

## Using AI (AICore)

Never call an AI provider directly, read API keys or add your own AI SDK. Use the `ai` object passed as the third argument of the service:

```js
module.exports = function(basePath, app, { ai }) {
    app.post(basePath + '/summarise', authMiddleware.required, async (req, res) => {
        try {
            const { text } = await ai.generate({ user: req.user.username, task: 'summarise', prompt: req.body.text });
            res.json({ text });
        } catch (e) {
            res.status(e.status || 502).json({ error: e.message });
        }
    });
};
```

- `generate()` accepts `prompt` or `messages`, `system`, `task`, `vars` (fills `{{name}}` in prompts), `maxTokens`, `signal` and `schema` (a JSON schema; the parsed object is returned as `data`). It returns `{ text, data, model, usage, cost }`.
- Models, keys, prompts and limits are set by an administrator in Setup > AI Manager. Until the plugin has a profile there, calls fail with a message saying so; show that message to the user. `ai.status()` returns `{ ready, problem, model }`.
- Protect AI routes with `authMiddleware.required` and always pass `user`, so limits and reports are correct.

---

## Who is asking

`req.hyperUser` is the signed-in HyperApps user name in your API routes, or `undefined`. Pass it to AI calls as `user`: a profile in AI Manager may allow only some roles. `ai.status({ user: req.hyperUser })` says whether that person may use AI, so you can hide AI buttons.

---

## Sending email

Use the `mail` object from the same third argument; never add your own SMTP settings.

```js
module.exports = function(basePath, app, { mail }) {
    // to addresses, or to HyperApps accounts by user name or role
    await mail.send({ to: 'someone@example.com', subject: 'Report ready', text: '…' });
    await mail.notify({ users: ['ravi'], roles: ['admin'], subject: '…', text: '…' });
};
```

Both reject with a readable message when email is not set up (Setup > Email) or the hourly limit is reached. Never let an unauthenticated request choose the recipient or the content.

---

## plugin.json Schema

```json
{
  "name": "Human Readable Name",
  "description": "One-line description shown on the landing page card",
  "icon": "📊",
  "color": "blue",
  "author": "Your Name",
  "roles": ["admin"],
  "iplock": ["192.168.1.1"]
}
```

| Field | Required | Notes |
|---|---|---|
| `name` | yes | Card title on landing page |
| `description` | yes | Card subtitle |
| `icon` | yes | Emoji shown on card |
| `color` | yes | Tailwind color: `blue` `green` `purple` `orange` `pink` `yellow` `red` `indigo` `teal` `cyan` `gray` |
| `author` | no | Attribution |
| `roles` | no | If omitted, plugin is **public**. If set, user must have at least one matching role. |
| `iplock` | no | Array of allowed IP addresses. Empty = allow all. |

---

## service.js Format

```js
module.exports = function(basePath, app) {
    // basePath = "/api/{pluginName}"
    // app = the Express application instance

    app.get(basePath + '/hello', (req, res) => {
        res.json({ message: 'Hello from plugin!' });
    });

    app.post(basePath + '/submit', (req, res) => {
        const { data } = req.body;
        res.json({ received: data });
    });
};
```

**Important:** The file must export a single function. All your routes go inside it.

---

## Available Globals in service.js

All of the following are on `global` and require no import:

### Core Node / Libraries
| Global | What it is |
|---|---|
| `fs` | Node.js `fs` module |
| `path` | Node.js `path` module |
| `moment` | Moment.js for dates |
| `_` | Lodash |
| `axios` | Axios HTTP client |
| `sha1(str)` | Returns SHA-1 hex string |
| `uuidv4()` | Returns a UUID v4 string |
| `express` | Express framework |

### Configuration
```js
_CONFIG.ROOT_PATH    // /absolute/path/to/server/root
_CONFIG.PLUGIN_PATH  // /absolute/path/to/plugins/
_CONFIG.OUTPUT_PATH  // /absolute/path/to/output/
_CONFIG.TEMP_PATH    // /absolute/path/to/temp/
_CONFIG.CACHE_PATH   // /absolute/path/to/cache/
_CONFIG.DATA_PATH    // /absolute/path/to/data/
```

### Cache (in-memory, TTL-based)
```js
_CACHE.set('key', value, ttlSeconds)
_CACHE.get('key')       // returns value or undefined
_CACHE.has('key')       // returns boolean
```

### Auth Middleware
```js
// Use as Express middleware
authMiddleware.optional  // sets req.user if token present, null otherwise
authMiddleware.required  // returns 401 if no valid token

// Check role overlap
hasRoleOverlap(userRoles, requiredRoles)  // returns boolean

// Example
app.get(basePath + '/protected', authMiddleware.required, (req, res) => {
    if (!req.user.roles.includes('admin')) return res.status(403).json({ error: 'Forbidden' });
    res.json({ secret: 'data' });
});
```

### Plugin Registry
```js
getPluginList()  // returns the PLUGIN_REPO object: { pluginName: { ...config, url, www, service } }
```

### File Upload (multer)
```js
// uploader is a configured multer instance
const upload = uploader.single('file');
app.post(basePath + '/upload', upload, (req, res) => {
    // req.file: { fieldname, originalname, mimetype, size, path, filename }
    res.json({ file: req.file });
});
```

---

## URL Conventions

| Purpose | URL Pattern |
|---|---|
| Plugin landing page | `/{pluginName}/` |
| Plugin API | `/api/{pluginName}/{endpoint}` |
| Global app download | `/download/{fileId}` |
| Auth | `/auth/login`, `/auth/me`, `/auth/logout` |

---

## Frontend (www/index.html) Conventions

Every `www/index.html` should load `/assets/script.js` which provides:

```js
// Returns the API base URL for the current plugin
_path_api('endpoint')
// → http://localhost:8000/api/{pluginName}/endpoint

// IndexedDB helpers (scoped to this plugin)
await idbSet('key', value)
await idbGet('key')
await idbDelete('key')
```

### Auth in Frontend Pages

The landing page passes the JWT token as a `?token=` query parameter when navigating to a plugin. Retrieve and use it like this:

```js
const TOKEN = new URLSearchParams(window.location.search).get('token')
           || localStorage.getItem('auth_token');

// Use in API calls
fetch(_path_api('data'), {
    headers: { 'Authorization': 'Bearer ' + TOKEN }
});
```

### Recommended Stack
- **Bootstrap 5** (`https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css`)  
  plus Bootstrap Icons (`https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.2/font/bootstrap-icons.css`)
- OR **Tailwind CSS** (`https://cdn.tailwindcss.com`)
- Chart.js for charts, monaco-editor for code editing

---

## Common Patterns

### Read/write a JSON data file
```js
const DATA_FILE = path.join(_CONFIG.DATA_PATH, 'myplugin.json');

function loadData() {
    if (!fs.existsSync(DATA_FILE)) return { items: [] };
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
}
function saveData(d) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(d, null, 2));
}
```

### Call an external API
```js
const result = await axios.get('https://api.example.com/data', {
    headers: { 'Authorization': `Bearer ${process.env.MY_API_KEY}` }
});
res.json(result.data);
```

### Cached external fetch
```js
const CACHE_KEY = 'myplugin:feed';
let data = _CACHE.get(CACHE_KEY);
if (!data) {
    const r = await axios.get('https://api.example.com/feed');
    data = r.data;
    _CACHE.set(CACHE_KEY, data, 300); // 5 min
}
res.json(data);
```

### Admin-only endpoint
```js
app.delete(basePath + '/item/:id', authMiddleware.required, (req, res) => {
    if (!req.user.roles.includes('admin')) return res.status(403).json({ error: 'Forbidden' });
    // ... do work
    res.json({ deleted: req.params.id });
});
```

### Server-Sent Events (SSE) for streaming
```js
app.get(basePath + '/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

    const interval = setInterval(() => send({ tick: Date.now() }), 1000);
    req.on('close', () => clearInterval(interval));
});
```

---

## Creating a New Plugin — Checklist

1. Create `/plugins/{name}/plugin.json` with the metadata fields above.
2. If the plugin needs backend logic, create `/plugins/{name}/service.js` exporting a function.
3. If the plugin has a UI, create `/plugins/{name}/www/index.html`.
4. Add any environment variables to `.env` (loaded automatically via `dotenv`).
5. Access them in service.js via `process.env.MY_VAR`.
6. The plugin loads automatically — no restart needed.

**No registration or configuration file updates are needed.**

---

## Security Notes

- Restrict sensitive plugins with `"roles": ["admin"]` in `plugin.json`.
- Always validate user input. The `express.json()` middleware is already active.
- For file paths built from user input, use `path.resolve()` and check the result starts within your intended directory.
- Secrets go in `.env` and are accessed via `process.env.*`. Never hard-code credentials in plugin files.
- When an endpoint performs destructive actions, protect it with `authMiddleware.required`.

---

## Environment Variables

Already available in `process.env`:
- `PORT` — server port
- `JWT_SECRET` — used for signing/verifying JWT tokens
- `ANTHROPIC_API_KEY` — Claude AI API key (set by admin)
- `DEBUG` — `true`/`false`
- `CACHE_TTL` — default cache TTL in seconds
- Plugin-specific vars (add your own to `.env`)

---

## Example: Minimal Full Plugin

**plugin.json**
```json
{
  "name": "Hello Plugin",
  "description": "Greets the world",
  "icon": "👋",
  "color": "green",
  "author": "Dev"
}
```

**service.js**
```js
module.exports = function(basePath, app) {
    app.get(basePath + '/greet', (req, res) => {
        const name = req.query.name || 'World';
        res.json({ greeting: `Hello, ${name}!`, time: moment().format() });
    });
};
```

**www/index.html**
```html
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <title>Hello Plugin</title>
    <script src="/assets/script.js"></script>
    <link href="https://cdn.jsdelivr.net/npm/bootstrap@5.3.2/dist/css/bootstrap.min.css" rel="stylesheet">
</head>
<body class="p-4">
    <h1>Hello Plugin</h1>
    <input id="nameInput" class="form-control mb-2" placeholder="Your name">
    <button class="btn btn-success" onclick="greet()">Greet</button>
    <p id="result" class="mt-3 fs-5"></p>
    <script>
        async function greet() {
            const name = document.getElementById('nameInput').value;
            const r = await fetch(_path_api('greet') + '?name=' + encodeURIComponent(name));
            const d = await r.json();
            document.getElementById('result').textContent = d.greeting;
        }
    </script>
</body>
</html>
```
