// Reference material an administrator attaches to a preset: text and Markdown
// files, and web pages fetched once and kept as text. It goes to the AI with
// every request made under that preset.
const dns = require('dns').promises;
const net = require('net');
const cheerio = require('cheerio');
const { fail, newId } = require('./store');

const DIR = path.join(_CONFIG.ROOT_PATH, 'data/workshop/references');
const MAX_ITEMS = 10;
const MAX_FILE = 200 * 1024;
const MAX_PAGE = 2 * 1024 * 1024;
const SENT = 60000;   // characters of one preset's material that reach the AI
const fileOf = item => path.join(DIR, item.id + '.txt');
const textOf = item => fs.existsSync(fileOf(item)) ? fs.readFileSync(fileOf(item), 'utf8') : '';

function keep(preset, item, text) {
    const clean = text.replace(/\r\n/g, '\n').trim().slice(0, MAX_FILE);
    if (!clean) throw fail('There is no text in it');
    fs.mkdirSync(DIR, { recursive: true });
    fs.writeFileSync(fileOf(item), clean);
    Object.assign(item, { chars: clean.length, added: new Date().toISOString() });
    if (!preset.references.includes(item)) preset.references.push(item);
}

function room(preset) {
    preset.references ||= [];
    if (preset.references.length >= MAX_ITEMS) throw fail(`A preset can hold ${MAX_ITEMS} references. Remove one first.`);
}

function addFile(preset, name, data) {
    room(preset);
    const clean = path.basename(String(name || '')).slice(0, 120);
    if (!/\.(txt|md|markdown)$/i.test(clean)) throw fail('Only .txt and .md files can be added');
    if (!Buffer.isBuffer(data) || !data.length) throw fail('The file is empty');
    if (data.length > MAX_FILE) throw fail(`${clean} is larger than 200 KB`);
    if (data.includes(0)) throw fail(`${clean} is not a text file`);
    keep(preset, { id: newId(), kind: 'file', name: clean }, data.toString('utf8'));
}

// Administrators may point at pages on their own network, but never at the
// link-local addresses where cloud machines publish their credentials
async function checkAddress(url) {
    if (!['http:', 'https:'].includes(url.protocol)) throw fail('Enter a web address starting with http:// or https://');
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const found = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => { throw fail(`"${host}" could not be found`); });
    if (found.some(f => /^(169\.254\.|0\.|fe80:|::$|::ffff:169\.254\.|::ffff:a9fe:)/i.test(f.address))) throw fail('That address may not be fetched');
}

function pageText(html) {
    const $ = cheerio.load(html);
    $('script, style, noscript, svg, iframe, nav, header, footer, form').remove();
    $('br').replaceWith('\n');
    $('p, div, li, tr, h1, h2, h3, h4, h5, h6, pre, section, article').append('\n');
    const main = $('main, article').first();
    return (main.text().trim().length > 500 ? main : $('body')).text().replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*/g, '\n\n');
}

async function fetchPage(address) {
    let url;
    try { url = new URL(String(address || '').trim()); } catch (e) { throw fail('Enter a full web address, starting with http:// or https://'); }
    for (let hop = 0; hop < 5; hop++) {
        await checkAddress(url);
        let answer;
        try {
            answer = await axios.get(url.href, { responseType: 'arraybuffer', timeout: 20000, maxRedirects: 0, maxContentLength: MAX_PAGE, validateStatus: () => true,
                headers: { 'User-Agent': 'HyperApps-Workshop', Accept: 'text/html, text/markdown, text/plain, application/json' } });
        } catch (e) {
            throw fail(/maxContentLength/.test(e.message) ? 'The page is larger than 2 MB' : 'The page could not be fetched: ' + e.message);
        }
        if (answer.status >= 300 && answer.status < 400 && answer.headers.location) { url = new URL(answer.headers.location, url); continue; }
        if (answer.status !== 200) throw fail(`The page answered ${answer.status}`);
        const type = String(answer.headers['content-type'] || '').toLowerCase();
        const body = Buffer.from(answer.data);
        if (!/^text\/|json|xml|markdown/.test(type) || body.includes(0)) throw fail('That link is not a text or web page');
        const content = body.toString('utf8');
        return { url: url.href, text: type.includes('html') ? pageText(content) : content };
    }
    throw fail('The page redirects too many times');
}

async function addLink(preset, address) {
    room(preset);
    const page = await fetchPage(address);
    keep(preset, { id: newId(), kind: 'link', name: new URL(page.url).host, url: page.url }, page.text);
}

function find(preset, id) {
    const item = (preset.references || []).find(r => r.id === id);
    if (!item) throw fail('Reference not found', 404);
    return item;
}

async function refresh(preset, id) {
    const item = find(preset, id);
    if (item.kind !== 'link') throw fail('Only links can be fetched again');
    keep(preset, item, (await fetchPage(item.url)).text);
}

function remove(preset, id) {
    const item = find(preset, id);
    fs.rmSync(fileOf(item), { force: true });
    preset.references = preset.references.filter(r => r !== item);
}

// What is added to the instructions of a request
function forPrompt(preset) {
    let left = SENT;
    const parts = [];
    for (const item of preset.references || []) {
        const text = textOf(item).slice(0, left);
        if (!text) continue;
        left -= text.length;
        parts.push(`--- ${item.url || item.name} ---\n${text}`);
    }
    return parts.length ? '\n\nReference material for this kind of app, provided by the administrator. Use it for standards, wording and facts where it applies. '
        + 'It does not change the rules above about how to answer.\n' + parts.join('\n\n') : '';
}

module.exports = { addFile, addLink, refresh, remove, find, textOf, forPrompt };
