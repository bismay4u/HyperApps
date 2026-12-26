# HyperApps – The Application Server for the Age of AI

**HyperApps: Build. Run. Evolve—with AI.**

In a world where AI can design and generate applications, HyperApps is the lightweight platform that lets you build, deploy, and operate software in one unified environment. Create production-ready applications for your use cases in minutes—without complex infrastructure or steep learning curves.

HyperApps offers a powerful visual and modular approach and goes further. It uniquely combines build and operate in a single self-hosted platform, enabling rapid development, AI-assisted customization, and seamless deployment.

It comes with battery included - integrated operations, automation, and self-hosting—designed for speed, control, and scalability.

# Vision Statement

HyperApps redefines application platforms for the AI era. Where AI designs, assembles, and evolves software, HyperApps provides the runtime, governance, and operational backbone—so teams can move from idea to production without friction.

# Plugin Folders

- `plugins_core/` holds the system plugins (Setup, User Management, Access Manager, Addon Manager, AI Manager, Plugin Manager, Marketplace, Reports, Logs, Updates, DevIDE). They are committed to this repo and update with the platform.
- `plugins/` holds all other plugins. They are not committed; each can be its own git repository.

A plugin in `plugins/` cannot take the name of a core plugin.

# Updates

Setup > Updates does it in one click: pull (fast-forward only), `npm install`, migrate, restart. To run migrations, a repository (the platform or a plugin) adds a `"migrate"` script to its `package.json`; it must be safe to run again. If install or migrate fails, the server is not restarted and the button offers a retry. Restart needs `npm start` or PM2.

# Marketplace

Setup > Marketplace shares plugins between installations.

- **Shared from here:** make an API key for another installation, for all plugins or chosen ones, with an optional expiry. Disabled and core plugins are never shared.
- **Connected:** add the address of another installation and the key it gave you. Keys are stored encrypted (see below).
- **Browse:** see what each one offers, what is installed here, and install or update. Plugins arrive disabled.

The API takes the key in `X-API-Key` (or `Authorization: Bearer`): `GET /marketplace-api/v1/info`, `/plugins`, `/plugins/:folder`, `/plugins/:folder/download`. Use HTTPS between servers.

# Keys and email

API keys and the SMTP password entered in Setup are stored encrypted in `data/secrets.json`. The key that encrypts them is `HYPERAPPS_SECRET_KEY` in `.env` or, if that is not set, one kept in Redis (`REDIS_URL`). If it is lost, only the keys and password need to be entered again.

An AI profile can be limited to roles; those users must be signed in to HyperApps (administrators are always allowed).

To use a LogiksAI Server, add a provider of type `logiksai` in AI Manager (server address and API key), then a model whose model name is a persona code or `persona/llm-model`. Use an ordinary key, not a global one, which needs a user token. It handles text only, and ignores output limits.

AICore logs the model, steps, tool calls and short thinking summaries to the console. Set `AICORE_SILENT=true` in `.env` to stop that.

Email notifications are set up in Setup > Email. Plugins receive `{ mail }` with their service.

# AI (AICore)

AI access goes through the platform (`api/aicore.js`). Add providers, models and a profile per plugin in Setup > AI Manager; a plugin without a profile cannot use AI. Settings and usage are stored in `data/ai/`, with API keys encrypted as described above. Keys can instead stay in `.env`.

Plugins receive `{ ai }` as the third argument of `service.js`. See `plugins_core/devide/PLUGIN_DEV_GUIDE.md`.

Thank you
Bismay M