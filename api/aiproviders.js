// One request shape for every AI provider. Each adapter returns
// { text, model, stopReason, usage: { input, output, cacheRead, cacheWrite } }
const DEFAULT_URLS = {
    anthropic: 'https://api.anthropic.com',
    openai: 'https://api.openai.com/v1',
    ollama: 'http://localhost:11434',
    logiksai: 'http://localhost:8888'
};
const TIMEOUT = 10 * 60 * 1000;
// Models whose declined requests the API can pass to another model
const WITH_FALLBACK = ['claude-opus-5-5', 'claude-sonnet-5-5'];

const baseUrl = provider => String(provider.baseUrl || DEFAULT_URLS[provider.type]).replace(/\/+$/, '');

async function anthropic({ provider, apiKey, model, system, messages, maxTokens, schema, signal, effort, thinking, onText, tools }) {
    const sdk = require('@anthropic-ai/sdk');
    const Anthropic = sdk.default || sdk;
    const client = new Anthropic({ apiKey, baseURL: baseUrl(provider) });
    const params = { model, max_tokens: maxTokens, messages };
    if (system) params.system = system;
    const output = {};
    if (schema) output.format = { type: 'json_schema', schema };
    // Older small models reject the effort setting
    if (effort && !/haiku-4|sonnet-4-5/.test(model)) output.effort = effort;
    if (Object.keys(output).length) params.output_config = output;
    if (tools) params.tools = tools;
    if (thinking) params.thinking = thinking;

    // Fallbacks exist on Anthropic's own API only, not behind a proxy
    const stream = WITH_FALLBACK.includes(model) && baseUrl(provider) === DEFAULT_URLS.anthropic
        ? client.beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, { signal })
        : client.messages.stream(params, { signal });
    if (onText) stream.on('text', text => onText(text));
    const message = await stream.finalMessage();

    // After a fallback, only the text of the model that answered counts
    const from = message.content.map(b => b.type).lastIndexOf('fallback') + 1;
    return {
        text: message.content.slice(from).filter(b => b.type === 'text').map(b => b.text).join(''),
        thinking: message.content.slice(from).filter(b => b.type === 'thinking').map(b => b.thinking).join(' ').trim(),
        toolCalls: message.content.slice(from).filter(b => b.type === 'tool_use').map(b => ({ name: b.name, input: b.input })),
        model: message.model || model,
        stopReason: message.stop_reason,
        usage: {
            input: message.usage?.input_tokens || 0,
            output: message.usage?.output_tokens || 0,
            cacheRead: message.usage?.cache_read_input_tokens || 0,
            cacheWrite: message.usage?.cache_creation_input_tokens || 0
        }
    };
}

async function post(url, body, headers, signal) {
    const response = await axios.post(url, body, { headers, signal, timeout: TIMEOUT, validateStatus: () => true });
    if (response.status >= 300) {
        const error = response.data?.error;
        throw new Error(`AI request failed (${response.status}): ${error?.message || error || response.data?.message || response.statusText}`);
    }
    return response.data;
}

const withSystem = (system, messages) => system ? [{ role: 'system', content: system }, ...messages] : messages;

// OpenAI and compatible services (OpenRouter, Gemini's OpenAI endpoint, vLLM, LM Studio…)
async function openai({ provider, apiKey, model, system, messages, maxTokens, schema, signal, onText, tools }) {
    if (tools) throw new Error('This feature needs a Claude model');
    const body = { model, messages: withSystem(system, messages) };
    body[baseUrl(provider) === DEFAULT_URLS.openai ? 'max_completion_tokens' : 'max_tokens'] = maxTokens;
    if (schema) body.response_format = { type: 'json_schema', json_schema: { name: 'answer', schema } };
    const data = await post(baseUrl(provider) + '/chat/completions', body,
        apiKey ? { authorization: `Bearer ${apiKey}` } : {}, signal);
    const choice = data.choices?.[0];
    const cached = data.usage?.prompt_tokens_details?.cached_tokens || 0;
    if (onText && choice?.message?.content) onText(choice.message.content);
    return {
        text: choice?.message?.content || '',
        model: data.model || model,
        stopReason: { length: 'max_tokens', content_filter: 'refusal' }[choice?.finish_reason] || 'end_turn',
        usage: {
            input: Math.max(0, (data.usage?.prompt_tokens || 0) - cached),
            output: data.usage?.completion_tokens || 0,
            cacheRead: cached,
            cacheWrite: 0
        }
    };
}

async function ollama({ provider, model, system, messages, maxTokens, schema, signal, onText, tools }) {
    if (tools) throw new Error('This feature needs a Claude model');
    const body = { model, messages: withSystem(system, messages), stream: false, options: { num_predict: maxTokens } };
    if (schema) body.format = schema;
    const data = await post(baseUrl(provider) + '/api/chat', body, {}, signal);
    if (onText && data.message?.content) onText(data.message.content);
    return {
        text: data.message?.content || '',
        thinking: data.message?.thinking || '',
        model: data.model || model,
        stopReason: data.done_reason === 'length' ? 'max_tokens' : 'end_turn',
        usage: { input: data.prompt_eval_count || 0, output: data.eval_count || 0, cacheRead: 0, cacheWrite: 0 }
    };
}

// LogiksAI Server, through its Chat Completions endpoint. "model" is a persona
// code, or "persona/llm-model". The persona's prompt, knowledge and guardrails
// apply. Text only; the server sets the output length itself.
async function logiksai({ provider, apiKey, model, system, messages, schema, signal, onText, tools }) {
    if (tools) throw new Error('This feature needs a Claude model');
    const text = content => {
        if (!Array.isArray(content)) return String(content);
        if (content.some(part => part.type !== 'text')) throw new Error('LogiksAI accepts text only, not files or images');
        return content.map(part => part.text).join('\n\n');
    };
    // There is no response_format, so the shape is asked for in words
    const shape = schema ? `Reply with only a JSON value matching this JSON schema, with no other text:\n${JSON.stringify(schema)}` : '';
    const instructions = [system, shape].filter(Boolean).join('\n\n');
    const data = await post(baseUrl(provider) + '/chat/completions', {
        model,
        messages: withSystem(instructions, messages.map(m => ({ role: m.role, content: text(m.content) }))),
        // Every plugin shares one key, so nothing may be remembered between calls
        no_memory: true
    }, { authorization: `Bearer ${apiKey}` }, signal);

    if (instructions && data.x_logiksai?.ignored?.includes('system')) {
        throw new Error('LogiksAI ignored the instructions. Turn on allow_system_in_request for the application there.');
    }
    const choice = data.choices?.[0];
    if (onText && choice?.message?.content) onText(choice.message.content);
    return {
        text: choice?.message?.content || '',
        model,
        stopReason: choice?.finish_reason === 'length' ? 'max_tokens' : 'end_turn',
        usage: { input: data.usage?.prompt_tokens || 0, output: data.usage?.completion_tokens || 0, cacheRead: 0, cacheWrite: 0 }
    };
}

module.exports = { adapters: { anthropic, openai, ollama, logiksai }, baseUrl, DEFAULT_URLS };
