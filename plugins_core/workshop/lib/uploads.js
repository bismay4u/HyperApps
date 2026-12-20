// What people add to an app: screenshots, documents and links. Files are kept in
// data/workshop/uploads/<app id>/; the list itself is part of the app record.
const { fail, newId } = require('./store');

const DIR = path.join(_CONFIG.ROOT_PATH, 'data/workshop/uploads');
const MB = 1024 * 1024;
const MAX_ITEMS = 30;
const starts = (...bytes) => data => bytes.every((b, i) => data[i] === b);
const isText = data => !data.includes(0);
const TYPES = {
    png: ['image', 'image/png', 5 * MB, starts(0x89, 0x50, 0x4e, 0x47)],
    jpg: ['image', 'image/jpeg', 5 * MB, starts(0xff, 0xd8, 0xff)],
    jpeg: ['image', 'image/jpeg', 5 * MB, starts(0xff, 0xd8, 0xff)],
    gif: ['image', 'image/gif', 5 * MB, starts(0x47, 0x49, 0x46)],
    webp: ['image', 'image/webp', 5 * MB, starts(0x52, 0x49, 0x46, 0x46)],
    pdf: ['document', 'application/pdf', 8 * MB, starts(0x25, 0x50, 0x44, 0x46)],
    txt: ['document', 'text/plain', MB, isText], md: ['document', 'text/markdown', MB, isText],
    csv: ['document', 'text/csv', MB, isText], json: ['document', 'application/json', MB, isText]
};

const fileOf = (app, item) => path.join(DIR, app.id, item.id);

function add(app, item) {
    app.uploads ||= [];
    if (app.uploads.length >= MAX_ITEMS) throw fail(`An app can hold ${MAX_ITEMS} uploads. Remove some first.`);
    app.uploads.push({ id: newId(), note: '', added: new Date().toISOString(), ...item });
    return app.uploads.at(-1);
}

function addFile(app, name, data) {
    const clean = path.basename(String(name || '')).slice(0, 120);
    const type = TYPES[clean.split('.').pop().toLowerCase()];
    if (!type) throw fail('Add images (PNG, JPG, GIF, WebP), PDF or text files (TXT, MD, CSV, JSON). Save Word files as PDF.');
    const [kind, mime, limit, matches] = type;
    if (!Buffer.isBuffer(data) || !data.length) throw fail('The file is empty');
    if (data.length > limit) throw fail(`${clean} is larger than ${limit / MB} MB`);
    if (!matches(data)) throw fail(`${clean} does not look like a ${clean.split('.').pop()} file`);
    const item = add(app, { kind, type: mime, name: clean, size: data.length });
    fs.mkdirSync(path.join(DIR, app.id), { recursive: true });
    fs.writeFileSync(fileOf(app, item), data);
}

function addLink(app, url, note) {
    let parsed;
    try { parsed = new URL(String(url || '').trim()); } catch (e) {}
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) throw fail('Enter a full web address, starting with http:// or https://');
    const item = add(app, { kind: 'link', name: parsed.host, url: parsed.href.slice(0, 2000) });
    item.note = String(note || '').slice(0, 300);
}

function find(app, id) {
    const item = (app.uploads || []).find(u => u.id === id);
    if (!item) throw fail('Upload not found', 404);
    return item;
}

function remove(app, id) {
    const item = find(app, id);
    if (item.kind !== 'link') fs.rmSync(fileOf(app, item), { force: true });
    app.uploads = app.uploads.filter(u => u !== item);
}

const removeAll = app => fs.rmSync(path.join(DIR, app.id), { recursive: true, force: true });
function copyAll(from, to) {
    if (fs.existsSync(path.join(DIR, from.id))) fs.cpSync(path.join(DIR, from.id), path.join(DIR, to.id), { recursive: true });
    to.uploads = (from.uploads || []).map(u => ({ ...u }));
}

// What the AI is told about them. Only Claude can be shown images and PDFs.
// Returns { text, blocks, unseen }: "unseen" names the files this AI cannot read.
function forAI(app, vision) {
    const lines = [], blocks = [], unseen = [];
    let textRoom = 80000, binaryRoom = 15 * MB;
    for (const item of app.uploads || []) {
        const note = item.note ? ` (${item.note})` : '';
        if (item.kind === 'link') { lines.push(`Reference link${note}: ${item.url} - you cannot open it`); continue; }
        if (!fs.existsSync(fileOf(app, item))) continue;
        const binary = item.kind === 'image' || item.type === 'application/pdf';
        if (!binary) {
            const content = fs.readFileSync(fileOf(app, item), 'utf8').slice(0, Math.min(30000, textRoom));
            textRoom -= content.length;
            lines.push(`--- Uploaded file: ${item.name}${note} ---\n${content}`);
        } else if (vision && item.size <= binaryRoom) {
            binaryRoom -= item.size;
            const source = { type: 'base64', media_type: item.type, data: fs.readFileSync(fileOf(app, item)).toString('base64') };
            blocks.push({ type: 'text', text: `Uploaded ${item.kind === 'image' ? 'image' : 'document'}: ${item.name}${note}` }, { type: item.kind, source });
        } else {
            unseen.push(item.name);
            lines.push(`Uploaded file you cannot see: ${item.name}${note}`);
        }
    }
    return { text: lines.length ? '\n\n' + lines.join('\n') : '', blocks, unseen };
}

module.exports = { addFile, addLink, find, remove, removeAll, copyAll, forAI, fileOf };
