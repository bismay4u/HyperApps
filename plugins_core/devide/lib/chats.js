// Saved AI conversations, one JSON file each. They live outside the plugin folder,
// so they are never served, never committed, and survive deleting the plugin.
const paths = require('./paths');

const CHAT_DIR = path.join(_CONFIG.ROOT_PATH, 'data', 'devide', 'chats');
const ID_PATTERN = /^[a-z0-9-]{6,64}$/;

const pluginChats = plugin => path.join(CHAT_DIR, paths.checkName(plugin));

function chatFile(plugin, id) {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new Error('Invalid chat id');
    return path.join(pluginChats(plugin), `${id}.json`);
}

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));

// Newest first
function list(plugin) {
    const dir = pluginChats(plugin);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(f => f.endsWith('.json')).flatMap(f => {
        try {
            const { id, title, user, createdAt, updatedAt, messages } = read(path.join(dir, f));
            return [{ id, title, user, createdAt, updatedAt, count: messages.length }];
        } catch (e) {
            console.warn(`[devide] Unreadable chat file ${plugin}/${f}: ${e.message}`);
            return [];
        }
    }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function get(plugin, id) {
    const file = chatFile(plugin, id);
    if (!fs.existsSync(file)) throw Object.assign(new Error('Chat not found'), { status: 404 });
    return read(file);
}

function save(plugin, chat, user) {
    if (!chat || !Array.isArray(chat.messages) || !chat.messages.length || !Array.isArray(chat.proposals)) {
        throw new Error('Invalid chat');
    }
    const file = chatFile(plugin, chat.id);
    const now = new Date().toISOString();
    let previous = null;
    try { previous = read(file); } catch (e) {}
    const record = {
        id: chat.id,
        plugin,
        title: String(chat.title || 'Chat').slice(0, 120),
        user: previous?.user || user,
        createdAt: previous?.createdAt || now,
        updatedAt: now,
        messages: chat.messages,
        proposals: chat.proposals
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Written to a temporary file first, so a crash cannot leave half a chat
    fs.writeFileSync(file + '.tmp', JSON.stringify(record));
    fs.renameSync(file + '.tmp', file);
    return { id: record.id, updatedAt: now };
}

const remove = (plugin, id) => fs.rmSync(chatFile(plugin, id), { force: true });

module.exports = { list, get, save, remove };
