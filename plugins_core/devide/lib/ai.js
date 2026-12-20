// AI agent loop. The model writes files through tools into an in-memory draft area;
// nothing reaches disk until the developer applies it in the UI.
const paths = require('./paths');

const RETRY_STATUSES = [429, 500, 502, 503, 529];
const IDLE_TIMEOUT = 120000; // the AI service sends data or pings far more often than this
const PROGRESS_INTERVAL = 400;

// Model, key and limits come from the DevIDE profile in AI Manager.
// Large files take several steps, so very small round limits are raised.
const maxRounds = () => Math.max(20, parseInt(process.env.DEVIDE_AI_MAX_ROUNDS) || 40);

const str = description => ({ type: 'string', description });
const tool = (name, description, properties, required) =>
    ({ name, description, eager_input_streaming: true, input_schema: { type: 'object', properties, required } });

const TOOLS = [
    tool('read_file', 'Read the full content of a file in the current plugin, including your own unapplied drafts.',
        { path: str('Path relative to the plugin root, e.g. www/index.html') }, ['path']),
    tool('write_file', 'Create a file or replace its whole content. For a file longer than about 600 lines, send the first part with more=true and add the rest with append_file.', {
        path: str('Path relative to the plugin root'),
        content: str('File content'),
        more: { type: 'boolean', description: 'true if further parts will follow' }
    }, ['path', 'content']),
    tool('append_file', 'Add the next part to a file started with write_file. Content is appended exactly, with no separator added.', {
        path: str('Path relative to the plugin root'),
        content: str('Next part of the file'),
        more: { type: 'boolean', description: 'true if further parts will follow, false for the last part' }
    }, ['path', 'content', 'more']),
    tool('edit_file', 'Replace one exact piece of text in a file. Preferred for changing existing files.', {
        path: str('Path relative to the plugin root'),
        old_text: str('Text to replace, exactly as it appears. Must occur once unless replace_all is true.'),
        new_text: str('Replacement text'),
        replace_all: { type: 'boolean' }
    }, ['path', 'old_text', 'new_text']),
    tool('read_logs', 'Fetch recent server log lines to diagnose runtime errors or missing routes.', {
        tail: { type: 'number', description: 'How many recent lines (default 50, max 200)' },
        level: str('Filter: log | warn | error | info')
    }, [])
];

const countLines = content => content.split('\n').length - (content.endsWith('\n') ? 1 : 0);

// One line for the developer describing a finished tool call
function describe(name, result) {
    if (name === 'read_file') return `Read ${result.path}`;
    if (name === 'read_logs') return 'Checked the server logs';
    if (name === 'edit_file') return `Edited ${result.path}`;
    const verb = name === 'write_file' ? 'Wrote' : 'Added to';
    return `${verb} ${result.path} (${result.lines} lines${result.complete ? '' : ', more to come'})`;
}

// ── Draft workspace ───────────────────────────────────────────────────────────
function createWorkspace(plugin, initialDrafts) {
    const drafts = new Map(); // path -> { content, complete }
    const touched = new Set(); // changed during this turn
    const put = (rel, draft) => { drafts.set(rel, draft); touched.add(rel); };

    function resolve(file) {
        if (!plugin) throw new Error('No plugin selected in the IDE');
        const abs = paths.filePath(plugin, file);
        const rel = path.relative(paths.pluginDir(plugin), abs).split(path.sep).join('/');
        return { abs, rel };
    }
    const readDisk = abs => fs.existsSync(abs) && fs.statSync(abs).isFile() ? fs.readFileSync(abs, 'utf8') : null;

    function current(file) {
        const { abs, rel } = resolve(file);
        const content = drafts.has(rel) ? drafts.get(rel).content : readDisk(abs);
        if (content === null) throw new Error(`File not found: ${file}`);
        return { rel, content };
    }

    // Proposals from earlier turns that the developer has not applied yet
    (Array.isArray(initialDrafts) ? initialDrafts : []).forEach(d => {
        try {
            if (typeof d.content === 'string') drafts.set(resolve(d.path).rel, { content: d.content, complete: d.complete !== false });
        } catch (e) {}
    });

    function flag(input, key) {
        if (input[key] === undefined) return false;
        if (typeof input[key] !== 'boolean') throw new Error(`"${key}" must be true or false. The call was not applied.`);
        return input[key];
    }
    function requireString(input, key) {
        if (typeof input[key] !== 'string') throw new Error(`"${key}" must be a string. The call was not applied.`);
        return input[key];
    }

    const handlers = {
        read_file(input) {
            const { rel, content } = current(requireString(input, 'path'));
            return { path: rel, content };
        },
        write_file(input) {
            const { rel } = resolve(requireString(input, 'path'));
            const content = requireString(input, 'content');
            const complete = !flag(input, 'more');
            put(rel, { content, complete });
            return { path: rel, characters: content.length, lines: countLines(content), complete };
        },
        append_file(input) {
            const { rel } = resolve(requireString(input, 'path'));
            const content = requireString(input, 'content');
            const draft = drafts.get(rel);
            if (!draft) throw new Error('Start this file with write_file first');
            const complete = !flag(input, 'more');
            put(rel, { content: draft.content + content, complete });
            const updated = drafts.get(rel);
            return { path: rel, characters: updated.content.length, lines: countLines(updated.content), complete, ends_with: updated.content.slice(-200) };
        },
        edit_file(input) {
            const { rel, content } = current(requireString(input, 'path'));
            const oldText = requireString(input, 'old_text');
            const newText = requireString(input, 'new_text');
            if (!oldText) throw new Error('old_text cannot be empty');
            const parts = content.split(oldText);
            if (parts.length === 1) throw new Error('old_text was not found. Read the file and copy the text exactly.');
            if (parts.length > 2 && input.replace_all !== true) {
                throw new Error(`old_text occurs ${parts.length - 1} times. Include more surrounding text or set replace_all.`);
            }
            put(rel, { content: parts.join(newText), complete: drafts.get(rel)?.complete !== false });
            return { path: rel, replaced: parts.length - 1 };
        },
        read_logs(input) {
            const tail = Math.min(parseInt(input.tail) || 50, 200);
            let logs = global._LOG_BUFFER || [];
            if (input.level) logs = logs.filter(l => l.level === input.level);
            return { lines: logs.slice(-tail).map(l => `[${l.ts.slice(11, 19)}] [${l.level}] ${l.line}`) };
        }
    };

    return {
        run(name, input) {
            if (!handlers[name]) throw new Error(`Unknown tool: ${name}`);
            return handlers[name](input || {});
        },
        // Files changed in this turn that differ from what is on disk
        proposals() {
            const out = [];
            for (const rel of touched) {
                const draft = drafts.get(rel);
                try {
                    const disk = readDisk(resolve(rel).abs);
                    if (disk === draft.content) continue;
                    out.push({ path: rel, content: draft.content, complete: draft.complete, isNew: disk === null });
                } catch (e) {}
            }
            return out;
        }
    };
}

// ── Streaming API call ────────────────────────────────────────────────────────
async function readBody(stream) {
    let body = '';
    for await (const chunk of stream) body += chunk;
    return body;
}

async function openStream(body, session, signal, onStatus) {
    for (let attempt = 0; ; attempt++) {
        const response = await axios.post(session.baseUrl + '/v1/messages', body, {
            headers: { 'x-api-key': session.apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
            responseType: 'stream', signal, validateStatus: () => true, timeout: IDLE_TIMEOUT,
            maxBodyLength: Infinity, maxContentLength: Infinity
        });
        response.data.setEncoding('utf8');
        if (response.status === 200) return response.data;

        const raw = await readBody(response.data);
        let message = raw;
        try { message = JSON.parse(raw).error.message; } catch (e) {}
        if (attempt >= 3 || !RETRY_STATUSES.includes(response.status)) {
            throw new Error(`AI request failed (${response.status}): ${message}`);
        }
        onStatus(`AI service busy (${response.status}), retrying…`);
        await new Promise(r => setTimeout(r, 2000 * 2 ** attempt));
    }
}

// Rebuilds the full message from the event stream. A stream that ends early is
// an error, so a partial reply is never mistaken for a complete one.
async function streamMessage(body, session, signal, emit, usage) {
    const stream = await openStream(body, session, signal, text => emit({ type: 'status', text }));
    const blocks = [];
    let stopReason = null, finished = false, buffer = '', lastProgress = 0;

    function progress(block) {
        lastProgress = Date.now();
        const file = block.json.match(/"path"\s*:\s*"([^"]+)"/);
        emit({
            type: 'progress', tool: block.name, path: file ? file[1] : null,
            size: block.json.length, lines: block.json.split('\\n').length
        });
    }

    function handle(event) {
        if (event.type === 'error') throw new Error(event.error?.message || 'AI stream error');
        if (event.type === 'message_start') {
            const u = event.message.usage || {};
            Object.assign(usage, { input: u.input_tokens || 0, output: u.output_tokens || 0,
                cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0 });
        } else if (event.type === 'content_block_start') {
            blocks[event.index] = { ...event.content_block };
            if (event.content_block.type === 'tool_use') {
                blocks[event.index].json = '';
                progress(blocks[event.index]);
            } else if (event.content_block.type === 'text') emit({ type: 'text_start' });
        } else if (event.type === 'content_block_delta') {
            const block = blocks[event.index], delta = event.delta;
            if (delta.type === 'text_delta') {
                block.text += delta.text;
                emit({ type: 'text', text: delta.text });
            } else if (delta.type === 'input_json_delta') {
                block.json += delta.partial_json;
                if (Date.now() - lastProgress > PROGRESS_INTERVAL) progress(block);
            } else if (delta.type === 'thinking_delta') block.thinking += delta.thinking;
            else if (delta.type === 'signature_delta') block.signature = delta.signature;
        } else if (event.type === 'message_delta') {
            stopReason = event.delta.stop_reason || stopReason;
            usage.output = event.usage?.output_tokens ?? usage.output;
        }
        else if (event.type === 'message_stop') finished = true;
    }

    const silent = () => stream.destroy(new Error(`The AI service sent nothing for ${IDLE_TIMEOUT / 1000} seconds. Try again.`));
    let idle = setTimeout(silent, IDLE_TIMEOUT);
    try {
    for await (const chunk of stream) {
        clearTimeout(idle);
        idle = setTimeout(silent, IDLE_TIMEOUT);
        buffer += chunk.replace(/\r/g, '');
        let end;
        while ((end = buffer.indexOf('\n\n')) !== -1) {
            const data = buffer.slice(0, end).split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5)).join('\n').trim();
            buffer = buffer.slice(end + 2);
            if (data) handle(JSON.parse(data));
        }
    }
    } finally {
        clearTimeout(idle);
    }
    if (!finished) throw new Error('The connection to the AI service dropped before the reply finished');
    return { blocks: blocks.filter(Boolean), stopReason };
}

// ── Agent loop ────────────────────────────────────────────────────────────────
async function runChat({ session, system, messages, workspace, signal, emit }) {
    const { model, maxTokens } = session;
    const rounds = maxRounds();
    const history = messages.map(m => ({ role: m.role, content: m.content }));

    // Text written in separate steps is kept apart in the reply
    let hasText = false, needsBreak = false;
    const forward = event => {
        if (event.type === 'text_start') { needsBreak = hasText; return; }
        if (event.type === 'text') {
            if (needsBreak) emit({ type: 'text', text: '\n\n' });
            needsBreak = false;
            hasText = true;
        }
        emit(event);
    };

    for (let round = 0; round < rounds; round++) {
        emit({ type: 'step', step: round + 1 });
        session.check();
        session.log(`step ${round + 1} of at most ${rounds}, ${model}`);
        const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
        const started = Date.now();
        let reply, error;
        try {
            reply = await streamMessage({
                model, max_tokens: maxTokens, system, tools: TOOLS, messages: history,
                cache_control: { type: 'ephemeral' }, stream: true,
                ...(session.thinking ? { thinking: session.thinking } : {})
            }, session, signal, forward, usage);
        } catch (e) {
            error = e.message;
            throw e;
        } finally {
            // Tokens are billed even when a reply is cut off, so always record them
            session.record({ usage, ms: Date.now() - started, error });
        }
        const { blocks, stopReason } = reply;

        const truncated = stopReason === 'max_tokens';
        const toolCalls = [];
        const content = [];

        blocks.forEach((block, index) => {
            if (block.type === 'text' && !block.text) return;
            if (block.type === 'thinking' && block.thinking) session.log(`thinking: ${block.thinking}`);
            if (block.type !== 'tool_use') return content.push(block);

            const { json, ...rest } = block;
            let input = null;
            // The call being written when the output limit hit is incomplete, even if it parses
            if (!(truncated && index === blocks.length - 1)) {
                try { input = json ? JSON.parse(json) : {}; } catch (e) {}
            }
            content.push({ ...rest, input: input || {} });
            toolCalls.push({ id: block.id, name: block.name, input });
        });

        if (content.length) history.push({ role: 'assistant', content });

        if (toolCalls.length) {
            const results = toolCalls.map(call => {
                const result = { type: 'tool_result', tool_use_id: call.id };
                try {
                    if (!call.input) {
                        throw new Error('This call was cut off or malformed and was NOT applied. Retry in smaller parts: '
                            + 'write_file with more=true followed by append_file, or several edit_file calls.');
                    }
                    const output = workspace.run(call.name, call.input);
                    result.content = JSON.stringify(output);
                    session.log(`tool ${call.name}: ${describe(call.name, output)}`);
                    emit({ type: 'result', ok: true, label: describe(call.name, output) });
                } catch (e) {
                    result.content = e.message;
                    result.is_error = true;
                    session.log(`tool ${call.name} failed: ${e.message}`);
                    emit({ type: 'result', ok: false, label: `${call.name} ${call.input?.path || ''} failed, the AI will retry: ${e.message}` });
                }
                return result;
            });
            history.push({ role: 'user', content: results });
            continue;
        }

        if (truncated) {
            emit({ type: 'status', text: 'Reply reached the output limit, continuing…' });
            history.push({ role: 'user', content: 'Your reply hit the output limit. Continue exactly where you stopped, without repeating anything.' });
            continue;
        }
        if (stopReason === 'pause_turn') continue;
        if (stopReason === 'refusal') return 'The AI declined this request.';
        return null;
    }
    return `Stopped after ${rounds} steps. Send "continue" to carry on from the proposed files.`;
}

module.exports = { runChat, createWorkspace };
