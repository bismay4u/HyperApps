// What Workshop asks the AI, and how it reads the answers. Every call is one
// request through AICore, so any provider works (no tool calls needed).
const { fail } = require('./store');
const uploads = require('./uploads');

const BRIEF_KEYS = ['goal', 'approach', 'users', 'data', 'success', 'tech', 'notes'];
const READY = 'Your app requirements are complete. You can review them under Brief, or build the app now.';
const FILE_PATH = /^(routes\.js|www\/([a-zA-Z0-9_-]+\/){0,2}[a-zA-Z0-9_.-]+\.(html|css|js|json|svg|md|txt))$/;
const MAX_FILES = 25;
const MAX_BYTES = 600 * 1024;
const MAX_PARTS = 4;
const CUT_OFF = 'That change was too large to finish, even in several parts. Ask for it in smaller steps.';

const clip = (text, max) => String(text || '').slice(0, max);
const briefText = app => BRIEF_KEYS.concat('files').filter(k => app.brief?.[k]).map(k => `${k}: ${app.brief[k]}`).join('\n') || '(empty)';
const attachmentText = app => (app.attachments || []).map(a => `\n--- Attached file: ${a.name} ---\n${a.text}`).join('');

// Earlier turns, oldest first, ending before the message being answered
function history(app) {
    const turns = app.messages.slice(0, -1).filter(m => (m.who === 'you' || m.who === 'ai') && m.text).slice(-12);
    const out = [];
    for (const m of turns) {
        const role = m.who === 'you' ? 'user' : 'assistant';
        if (out.at(-1)?.role === role) out.at(-1).content += '\n' + clip(m.text, 4000);
        else out.push({ role, content: clip(m.text, 4000) });
    }
    while (out.length && out[0].role !== 'user') out.shift();
    if (out.at(-1)?.role === 'user') out.pop();
    return out;
}

// The request, with what was uploaded; images and PDFs go as attachments
function withUploads(app, text, vision) {
    const extra = uploads.forAI(app, vision);
    return { content: extra.blocks.length ? [...extra.blocks, { type: 'text', text: text + extra.text }] : text + extra.text, unseen: extra.unseen };
}

// ── Exploring: talk, and fill in the brief ────────────────────────────────────
const EXPLORE = `You are helping a person who does not code work out what a small web app should do, before anything is built. Do not write code.
Ask at most one short question at a time, only about what is still unclear and matters. After about three questions, or sooner if it is clear, stop asking.
Reply with only one JSON object, with no other text:
{"reply": "what you say to the person, plain words, under 60 words",
 "options": ["up to 3 short answers to your question, or an empty list"],
 "brief": {"goal": "", "approach": "", "users": "", "data": "", "success": "", "tech": "", "notes": ""},
 "name": "a name for the app, 2 or 3 words",
 "ready": false}
In "brief" give only the parts you can fill or improve; never remove what the person wrote. Set "ready" to true when there is enough to build.`;

function json(text) {
    const start = text.indexOf('{'), end = text.lastIndexOf('}');
    if (start < 0 || end < start) return null;
    try { return JSON.parse(text.slice(start, end + 1)); } catch (e) { return null; }
}

async function explore(ai, { app, text, preset, user, model, vision }) {
    const request = withUploads(app, `Brief so far:\n${briefText(app)}${attachmentText(app)}\n\nThe person says:\n${text}`, vision);
    const result = await ai.generate({
        user, model, task: 'explore', maxTokens: 6000,
        system: `${EXPLORE}\n\nKind of app the person chose: ${preset.name}. ${preset.hint}`,
        messages: [...history(app), { role: 'user', content: request.content }]
    });
    const data = json(result.text);
    // A model that ignores the format still gets to answer
    if (!data) return { reply: clip(result.text, 3000), options: [], brief: {}, ready: false, cost: result.cost, unseen: request.unseen };
    const brief = {};
    BRIEF_KEYS.forEach(k => { if (typeof data.brief?.[k] === 'string' && data.brief[k].trim()) brief[k] = clip(data.brief[k].trim(), 2000); });
    const ready = data.ready === true;
    return {
        reply: ready ? READY : clip(data.reply, 2000) || 'Tell me a little more.',
        options: ready ? [] : (Array.isArray(data.options) ? data.options : []).filter(o => typeof o === 'string' && o.trim()).slice(0, 3).map(o => clip(o, 80)),
        name: typeof data.name === 'string' ? clip(data.name.trim(), 40) : '',
        brief, ready, cost: result.cost, unseen: request.unseen
    };
}

// ── Building: complete files in, complete files out ───────────────────────────
const BUILD = `You write the files of one small app for the HyperApps platform.

Answer with a short plain-words note (at most two sentences) about what you made or changed, followed by the changes to the files.
A new file, or one you are largely rewriting, is given in full:
<<<FILE www/index.html>>>
...the whole file...
<<<END>>>
To change part of an existing file, give only that part (one block per change, as many as needed):
<<<EDIT www/app.js>>>
<<<FIND>>>
lines copied exactly from the current file, enough of them to appear only once
<<<REPLACE>>>
what they become
<<<END>>>
To remove a file: <<<DELETE www/old.js>>>
Files you do not mention stay as they are. Prefer EDIT for existing files: a long answer is cut off and lost. Keep the code compact, and split a large page into several files.

Rules:
- www/index.html is the page. Other files go under www/ (.html .css .js .json .svg .md .txt) and are linked with relative paths such as "style.css".
- Libraries may be loaded from a CDN. No build step.
- The preview runs the page in a sandbox: browser storage lasts only while it is open.
- Only when the app must save data for several people or call a protected service, add routes.js (Node, CommonJS):
    module.exports = function(basePath, router) { router.get(basePath + '/items', (req, res) => res.json([])); };
  It is mounted at basePath = "/api/<plugin name>"; express.json() is active and access control is added for you. Use the global fs and path, and keep data only under path.join(_CONFIG.ROOT_PATH, 'data', require('./plugin.json').folder), creating the folder when needed.
  In the page, call it with fetch and the plugin name written out, as given below: fetch('/api/<plugin name>/items'). Never work the name out from the address. Send JSON bodies, and the header Authorization: 'Bearer ' + (new URLSearchParams(location.search).get('token') || localStorage.getItem('auth_token')).
  The preview runs routes.js too, with separate test data.
- Expect failures: check response.ok, catch errors from fetch and from reading data, and show a plain message on screen. Never leave the page blank or loading for ever. In routes.js answer errors with a JSON { error } and a matching status.
- Never read or change anything that belongs to the platform or another app.`;

function parse(text, current) {
    const files = { ...current };
    const changed = [];
    const allowedName = name => {
        const file = name.trim();
        if (!FILE_PATH.test(file) || file.includes('..')) throw fail(`The AI tried to write "${file}", which is not allowed`, 502);
        return file;
    };
    const block = /<<<(FILE|EDIT) ([^>\n]+)>>>\r?\n([\s\S]*?)\r?\n?<<<END>>>|<<<DELETE ([^>\n]+)>>>/g;
    const note = text.replace(block, (match, kind, name, body, removed) => {
        if (removed) {
            const file = removed.trim();
            if (Object.hasOwn(files, file)) { delete files[file]; changed.push(file); }
            return '';
        }
        const file = allowedName(name);
        if (kind === 'FILE') files[file] = body + '\n';
        else {
            const parts = body.match(/^<<<FIND>>>\r?\n([\s\S]*?)\r?\n<<<REPLACE>>>(?:\r?\n([\s\S]*))?$/);
            const found = parts && files[file] !== undefined ? files[file].split(parts[1]).length - 1 : 0;
            if (found !== 1) throw Object.assign(fail(`A change to "${file}" did not match the file`, 502), { mismatch: true });
            files[file] = files[file].replace(parts[1], () => parts[2] || '');
        }
        changed.push(file);
        return '';
    });
    if (/<<<(FILE|EDIT) /.test(note)) throw fail(CUT_OFF, 502);
    if (Object.keys(files).length > MAX_FILES || Buffer.byteLength(JSON.stringify(files)) > MAX_BYTES) throw fail('The app has grown too large for Workshop', 502);
    return { files, changed, note: note.replace(/```[a-z]*\s*```/g, '').replace(/\n{3,}/g, '\n\n').trim() };
}

// Everything up to the last complete block of a cut-off answer
function finished(text) {
    const ends = [...text.matchAll(/<<<END>>>|<<<DELETE [^>\n]+>>>/g)];
    return ends.length ? text.slice(0, ends.at(-1).index + ends.at(-1)[0].length) : '';
}
const withNote = (message, note) => ({ role: message.role, content: Array.isArray(message.content) ? [...message.content, { type: 'text', text: note }] : `${message.content}\n\n${note}` });

async function build(ai, { app, text, preset, user, model, vision, onPart }) {
    const files = Object.entries(app.files).map(([name, content]) => `<<<FILE ${name}>>>\n${content}<<<END>>>`).join('\n');
    const docs = Object.entries(app.docs || {}).filter(([id]) => id !== 'tests').map(([id, d]) => `\n--- Document: ${id} ---\n${clip(d.text, 12000)}`).join('');
    const request = withUploads(app, `App: ${app.name}\nPlugin name: ${app.plugin}\n\nBrief:\n${briefText(app)}${docs}${attachmentText(app)}\n\nCurrent files:\n${files || '(none yet)'}\n\nRequest:\n${text}`, vision);
    const messages = [...history(app), { role: 'user', content: request.content }];
    let cost = 0;
    // An answer that is cut off is continued: the finished blocks are kept, and the
    // AI is asked for the rest. Nothing is applied until it is all there.
    const ask = async () => {
        let answer = '';
        const talk = [...messages];
        for (let part = 1; part <= MAX_PARTS; part++) {
            if (part > 1) onPart?.(part);
            const result = await ai.generate({ user, model, task: 'build', maxTokens: 64000, system: `${preset.prompt}\n\n${BUILD}`, messages: talk });
            cost += result.cost || 0;
            if (result.stopReason !== 'max_tokens') return answer + result.text;
            const done = finished(result.text);
            answer += done + '\n';
            const next = done ? 'Your answer was cut off. The finished blocks above are kept. Give only the files and changes not yet given, each block from its beginning.'
                : 'Your answer was cut off before any block was finished. Do the same work in smaller blocks: split large files into several small ones.';
            // Roles must alternate, so with nothing finished the note joins the request
            if (done) talk.push({ role: 'assistant', content: done }, { role: 'user', content: next });
            else talk[talk.length - 1] = withNote(talk.at(-1), next);
        }
        throw fail(CUT_OFF, 502);
    };
    let answer = await ask(), parsed;
    try {
        parsed = parse(answer, app.files);
    } catch (e) {
        if (!e.mismatch) throw e;
        // One more try, with whole files instead of edits
        messages.push({ role: 'assistant', content: answer }, { role: 'user', content: `${e.message}, so nothing was applied. Answer again, giving each file you change in full with FILE blocks.` });
        answer = await ask();
        parsed = parse(answer, app.files);
    }
    const { files: next, changed, note } = parsed;
    if (changed.length && !next['www/index.html']) throw fail('The AI did not provide a page (www/index.html)', 502);
    return { files: next, changed, reply: clip(note, 3000) || (changed.length ? 'Done. Have a look at the preview.' : 'Nothing was changed.'), cost, unseen: request.unseen };
}

// ── Documents ─────────────────────────────────────────────────────────────────
async function document(ai, { app, type, types, user, model, vision }) {
    const based = type.needs.map(id => app.docs?.[id] && `\n--- ${types.find(t => t.id === id)?.name || id} ---\n${clip(app.docs[id].text, 20000)}`).filter(Boolean).join('');
    const talk = app.messages.filter(m => m.who === 'you').slice(-20).map(m => '- ' + clip(m.text, 500)).join('\n');
    const request = withUploads(app, `App: ${app.name}\n\nBrief:\n${briefText(app)}${attachmentText(app)}\n\nWhat the person asked for:\n${talk}${based}`, vision);
    const result = await ai.generate({
        user, model, task: 'documents', maxTokens: 12000,
        system: `${type.instructions}\nWrite in Markdown, in plain language. State what is not yet decided instead of inventing it. Reply with the document only.`,
        messages: [{ role: 'user', content: request.content }]
    });
    if (!result.text.trim()) throw fail('The AI returned an empty document', 502);
    return { text: result.text.trim() + '\n', cost: result.cost };
}

module.exports = { explore, build, document, parse, READY, BRIEF_KEYS };
