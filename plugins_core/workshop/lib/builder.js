// What Workshop asks the AI, and how it reads the answers. Every call is one
// request through AICore, so any provider works (no tool calls needed).
const { fail } = require('./store');
const uploads = require('./uploads');
const references = require('./references');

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

// Keeping token cost low without sending or asking for less: Claude caches any
// part of a request that is identical to an earlier one, so what rarely changes
// goes first and what is new in this request goes last.
const PAST_TURNS = 12, PAST_CHARS = 4000;
const past = app => app.messages.slice(0, -1).filter(m => (m.who === 'you' || m.who === 'ai') && m.text).slice(-PAST_TURNS)
    .map(m => `${m.who === 'you' ? 'Person' : 'You'}: ${clip(m.text, PAST_CHARS)}`).join('\n');
const pastText = app => past(app) && `\n\nThe conversation so far:\n${past(app)}`;
// Spaces at line ends and runs of blank lines carry nothing
const tidy = text => String(text || '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();

// How long Claude keeps a cached part. The longer one costs more to write, so it
// is only for what should still be there at the person's next message.
const SHORT = { type: 'ephemeral' }, LONG = { type: 'ephemeral', ttl: '1h' };
const mark = (blocks, cache) => { if (blocks.length) blocks[blocks.length - 1] = { ...blocks.at(-1), cache_control: cache }; };

// One user message: references and uploads, then "layers" from the least to the
// most often changed, then this request. Other providers get the same as text.
function compose(app, { preset, layers = [], request, claude }) {
    const extra = uploads.forAI(app, claude);
    const head = [preset ? references.forPrompt(preset) : '', extra.text].map(tidy).filter(Boolean).map(text => ({ type: 'text', text })).concat(extra.blocks);
    const used = layers.filter(l => l.blocks.length);
    const last = { type: 'text', text: request };
    if (!claude) return { content: [...head, ...used.flatMap(l => l.blocks), last].map(b => b.text).filter(Boolean).join('\n\n'), unseen: extra.unseen };
    mark(head, used.some(l => l.cache === LONG) ? LONG : SHORT);
    used.forEach(l => mark(l.blocks, l.cache));
    return { content: [...head, ...used.flatMap(l => l.blocks), last], unseen: extra.unseen };
}

const spent = (total, result) => {
    const u = result.usage || {};
    total.in += (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
    total.out += u.output || 0;
    total.cached += u.cacheRead || 0;
    total.written += u.cacheWrite || 0;
    return total;
};
const noTokens = () => ({ in: 0, out: 0, cached: 0, written: 0 });

// The AI understands a request for documents, in any words, and names them
const docRule = types => !types?.length ? '' : `\n\nProject documents this app can have: ${types.map(t => `${t.id} (${t.name}: ${t.hint})`).join(', ')}. When the person asks you to write, generate or update any of them, do not write the document yourself. `;
const wanted = (ids, types) => [...new Set(ids.map(id => String(id).trim().toLowerCase()))].map(id => types?.find(t => t.id.toLowerCase() === id || t.name.toLowerCase() === id)?.id).filter(Boolean);

// ── Exploring: talk, and fill in the brief ────────────────────────────────────
const EXPLORE = `You are helping a person who does not code work out what a small web app should do, before anything is built. Do not write code.
Ask at most one short question at a time, only about what is still unclear and matters. After about three questions, or sooner if it is clear, stop asking.
Reply with only one JSON object, with no other text:
{"reply": "what you say to the person, plain words, under 60 words",
 "options": ["up to 3 short answers to your question, or an empty list"],
 "brief": {"goal": "", "approach": "", "users": "", "data": "", "success": "", "tech": "", "notes": ""},
 "name": "a name for the app, 2 or 3 words",
 "ready": false}
In "brief" give only the parts that are new or changed; never remove what the person wrote. Set "ready" to true when there is enough to build.`;
const EXPLORE_DOCS = 'Instead, add to the JSON "documents": ["id", ...] with the ids wanted (all of them if they ask for the documentation in general).';

function json(text) {
    const start = text.indexOf('{'), end = text.lastIndexOf('}');
    if (start < 0 || end < start) return null;
    try { return JSON.parse(text.slice(start, end + 1)); } catch (e) { return null; }
}

async function explore(ai, { app, text, preset, user, model, vision, types }) {
    const request = compose(app, { preset, claude: vision, request: `Brief so far:\n${briefText(app)}${attachmentText(app)}${pastText(app)}\n\nThe person says:\n${text}` });
    const result = await ai.generate({
        user, model, task: 'explore', maxTokens: 6000,
        system: `${EXPLORE}\n\nKind of app the person chose: ${preset.name}. ${preset.hint}${docRule(types) && docRule(types) + EXPLORE_DOCS}`,
        messages: [{ role: 'user', content: request.content }]
    });
    const tokens = spent(noTokens(), result);
    const data = json(result.text);
    // A model that ignores the format still gets to answer
    if (!data) return { reply: clip(result.text, 3000), options: [], brief: {}, ready: false, cost: result.cost, tokens, unseen: request.unseen };
    const brief = {};
    BRIEF_KEYS.forEach(k => { if (typeof data.brief?.[k] === 'string' && data.brief[k].trim()) brief[k] = clip(data.brief[k].trim(), 2000); });
    const ready = data.ready === true;
    return {
        reply: ready ? READY : clip(data.reply, 2000) || 'Tell me a little more.',
        options: ready ? [] : (Array.isArray(data.options) ? data.options : []).filter(o => typeof o === 'string' && o.trim()).slice(0, 3).map(o => clip(o, 80)),
        name: typeof data.name === 'string' ? clip(data.name.trim(), 40) : '',
        brief, ready, cost: result.cost, tokens, unseen: request.unseen,
        documents: wanted(Array.isArray(data.documents) ? data.documents : [], types)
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
const BUILD_DOCS = 'Instead, add the line <<<DOCUMENTS id,id>>> with the ids wanted (all of them if they ask for the documentation in general). If they also ask for a change to the app, make the change as usual too.';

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

async function build(ai, { app, text, preset, user, model, vision, onPart, types }) {
    const block = text => ({ type: 'text', text });
    const docs = Object.entries(app.docs || {}).filter(([id]) => id !== 'tests').map(([id, d]) => block(`--- Document: ${id} ---\n${tidy(clip(d.text, 12000))}`));
    // One block for each file, the ones changed last at the end: the others stay cached
    const files = Object.entries(app.files).map(([name, content]) => block(`<<<FILE ${name}>>>\n${content}<<<END>>>`));
    const settled = files.length - Math.min(app.recent || 0, files.length);
    const request = compose(app, { preset, claude: vision,
        layers: [
            { blocks: docs, cache: LONG },
            { blocks: files.length ? [block('Current files:'), ...files.slice(0, settled)] : [], cache: LONG },
            { blocks: files.slice(settled), cache: SHORT }
        ],
        request: `App: ${app.name}\nPlugin name: ${app.plugin}\n\nBrief:\n${briefText(app)}${attachmentText(app)}${files.length ? '' : '\n\nCurrent files:\n(none yet)'}${pastText(app)}\n\nRequest:\n${text}` });
    const messages = [{ role: 'user', content: request.content }];
    const tokens = noTokens();
    let cost = 0;
    // An answer that is cut off is continued: the finished blocks are kept, and the
    // AI is asked for the rest. Nothing is applied until it is all there.
    const ask = async () => {
        let answer = '';
        const talk = [...messages];
        for (let part = 1; part <= MAX_PARTS; part++) {
            if (part > 1) onPart?.(part);
            const result = await ai.generate({ user, model, task: 'build', maxTokens: 64000, system: `${preset.prompt}\n\n${BUILD}${docRule(types) && docRule(types) + BUILD_DOCS}`, messages: talk });
            cost += result.cost || 0;
            spent(tokens, result);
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
    const { files: next, changed } = parsed;
    const asked = [];
    const note = parsed.note.replace(/<<<DOCUMENTS ([^>\n]*)>>>/g, (match, ids) => { asked.push(...ids.split(',')); return ''; }).trim();
    // Keep the files just changed at the end (see above)
    const moved = [...new Set(changed)].filter(name => Object.hasOwn(next, name));
    moved.forEach(name => { const content = next[name]; delete next[name]; next[name] = content; });
    if (changed.length && !next['www/index.html']) throw fail('The AI did not provide a page (www/index.html)', 502);
    return { files: next, changed, recent: moved.length, reply: clip(note, 3000) || (changed.length ? 'Done. Have a look at the preview.' : 'Nothing was changed.'), cost, tokens, unseen: request.unseen, documents: wanted(asked, types) };
}

// ── Documents ─────────────────────────────────────────────────────────────────
const DOCUMENT = 'You write project documents for a small web app, in Markdown and plain language. State what is not yet decided instead of inventing it. Reply with the document only.';

async function document(ai, { app, type, types, preset, user, model, vision }) {
    const based = type.needs.map(id => app.docs?.[id] && `\n--- ${types.find(t => t.id === id)?.name || id} ---\n${tidy(clip(app.docs[id].text, 20000))}`).filter(Boolean).join('');
    const talk = app.messages.filter(m => m.who === 'you').slice(-20).map(m => '- ' + clip(m.text, 500)).join('\n');
    const code = Object.entries(app.files || {}).map(([name, content]) => `--- ${name} ---\n${content}`).join('\n');
    // The app is the same for every document, so the next one reads it from the cache
    const about = `App: ${app.name}\n\nBrief:\n${briefText(app)}${attachmentText(app)}\n\nWhat the person asked for:\n${talk}${code && `\n\nThe app as built (describe what it really does):\n${clip(code, 120000)}`}`;
    const request = compose(app, { preset, claude: vision, layers: [{ blocks: [{ type: 'text', text: about }], cache: SHORT }], request: `${based}\n\nNow write this document. ${type.instructions}`.trim() });
    const messages = [{ role: 'user', content: request.content }];
    const tokens = noTokens();
    let text = '', cost = 0;
    // A long document is carried on where it stopped, so that it is always complete
    for (let part = 1; part <= MAX_PARTS; part++) {
        const result = await ai.generate({ user, model, task: 'documents', maxTokens: 64000, system: DOCUMENT, messages });
        text += result.text;
        cost += result.cost || 0;
        spent(tokens, result);
        if (result.stopReason !== 'max_tokens') {
            if (!text.trim()) throw fail('The AI returned an empty document', 502);
            return { text: text.trim() + '\n', cost, tokens };
        }
        if (result.text) messages.push({ role: 'assistant', content: result.text }, { role: 'user', content: 'Continue exactly where you stopped. Do not repeat anything or add a preamble.' });
    }
    throw fail('The document was too long to finish', 502);
}

// A message that only asks for documents needs no AI call to understand
const DOC_VERB = /\b(generate|create|write|prepare|draft|regenerate|update|make)\b/;
const FILLER = /\b(generate|create|write|prepare|draft|regenerate|update|make|please|kindly|can|could|you|me|us|the|a|an|all|and|also|for|of|this|these|my|our|app|application|now|again|too|with)\b/g;
function documentsAsked(text, types) {
    let rest = String(text).toLowerCase();
    if (!DOC_VERB.test(rest)) return [];
    const found = [];
    const take = (word, id) => {
        const pattern = new RegExp(`\\b${word.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/s$/, '')}s?\\b`, 'g');
        if (pattern.test(rest)) { found.push(id); rest = rest.replace(pattern, ' '); }
    };
    types.forEach(t => { take(t.name, t.id); take(t.id, t.id); });
    const all = /\b(documentation|documents?|docs?)\b/g;
    if (all.test(rest)) { if (!found.length) found.push(...types.map(t => t.id)); rest = rest.replace(all, ' '); }
    return rest.replace(FILLER, ' ').replace(/[^a-z0-9]+/g, '') ? [] : [...new Set(found)];
}

module.exports = { explore, build, document, documentsAsked, parse, READY, BRIEF_KEYS };
