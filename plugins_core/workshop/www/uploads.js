// The Uploads tab: screenshots, documents and links added to an app
const ACCEPT = { image: '.png,.jpg,.jpeg,.gif,.webp', document: '.pdf,.txt,.md,.csv,.json' };
const sizeText = bytes => bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';

async function uploadFiles(app, files) {
    let added = 0;
    for (const file of files) {
        // A pasted screenshot has no useful name of its own
        const name = file.name && file.name !== 'image.png' ? file.name : `screenshot-${new Date().toISOString().slice(11, 19).replace(/:/g, '')}.png`;
        if (file.size > 8 * 1024 * 1024) { toast(`${name} is larger than 8 MB`, true); continue; }
        if (await act(app, 'POST', '/uploads?name=' + encodeURIComponent(name), new Blob([file], { type: 'application/octet-stream' }))) added++;
    }
    if (added) toast(added === 1 ? 'Added to Uploads' : `${added} files added to Uploads`);
}

function filePicker(accept, onfiles) {
    const input = h('input', { type: 'file', accept, multiple: true, hidden: true, onchange: () => { onfiles([...input.files]); input.value = ''; } });
    return input;
}

function askLink(save) {
    const url = h('input', { type: 'url', placeholder: 'https://…', 'aria-label': 'Web address' });
    const note = h('input', { placeholder: 'What is it for? (optional)', 'aria-label': 'Note' });
    modal(h('h2', null, 'Add a link'), h('label', { class: 'stack' }, 'Web address', url), h('label', { class: 'stack' }, 'Note', note),
        h('div', { class: 'row end' }, button('Cancel', () => dialog.close()), button('Add', () => {
            if (!/^https?:\/\/\S+$/i.test(url.value.trim())) return toast('Enter an address starting with http:// or https://', true);
            dialog.close();
            save(url.value.trim(), note.value.trim());
        }, 'primary')));
}

// Files need the sign-in header, so they are fetched and shown from memory
const blobs = new Map();
function blobOf(app, item) {
    if (!blobs.has(item.id)) {
        blobs.set(item.id, request('GET', `/api/workshop/apps/${app.id}/uploads/${item.id}`)
            .then(data => URL.createObjectURL(new Blob([data], { type: item.type }))).catch(e => { blobs.delete(item.id); throw e; }));
    }
    return blobs.get(item.id);
}

function uploadsPanel(app) {
    const items = app.uploads || [];
    const picker = filePicker(ACCEPT.image + ',' + ACCEPT.document, files => uploadFiles(app, files));
    const note = item => h('input', { class: 'note-input', value: item.note || '', placeholder: 'What is it for?', 'aria-label': 'Note for ' + item.name, maxLength: 300,
        oninput: e => { item.note = e.target.value; later('note' + item.id, async () => { await api('PATCH', `/apps/${app.id}/uploads/${item.id}`, { note: item.note }); }); } });
    const drop = item => iconButton('trash', 'Remove ' + item.name, () => act(app, 'DELETE', '/uploads/' + item.id), 'small');
    const save = item => button('Download', async () => {
        try { const a = h('a', { href: await blobOf(app, item), download: item.name }); a.click(); }
        catch (e) { toast(e.message, true); }
    }, 'small');
    const thumb = item => {
        const img = h('img', { alt: item.name });
        blobOf(app, item).then(url => { img.src = url; }, () => {});
        return h('figure', null, img, h('figcaption', null, h('strong', null, item.name), h('small', { class: 'muted' }, sizeText(item.size))), note(item), h('div', { class: 'row end' }, save(item), drop(item)));
    };
    const line = item => h('div', { class: 'upload' },
        h('div', null, item.kind === 'link' ? h('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer' }, item.url) : h('strong', null, item.name),
            h('small', { class: 'muted' }, item.kind === 'link' ? 'Link' : sizeText(item.size))),
        note(item), h('div', { class: 'row' }, item.kind !== 'link' && save(item), drop(item)));
    const section = (kind, title, render) => {
        const found = items.filter(i => i.kind === kind);
        return found.length ? [h('h3', null, `${title} (${found.length})`), render(found)] : null;
    };
    const card = h('div', { class: 'card', ondragover: e => e.preventDefault(), ondrop: e => { e.preventDefault(); uploadFiles(app, [...e.dataTransfer.files]); } },
        h('div', { class: 'row between' }, h('h2', null, 'Uploads'), h('div', { class: 'row' }, button('Add files', () => picker.click(), 'small primary'), picker,
            button('Add link', () => askLink((url, text) => act(app, 'POST', '/links', { url, note: text })), 'small'))),
        h('p', { class: 'muted' }, 'Screenshots, documents and links for the AI to work from. Images and PDFs can only be read by Claude. Links are noted, not opened.'),
        section('image', 'Images', list => h('div', { class: 'thumbs' }, list.map(thumb))),
        section('document', 'Documents', list => list.map(line)),
        section('link', 'Links', list => list.map(line)),
        !items.length && h('div', { class: 'empty' }, 'Drop files here, or use the buttons above.'));
    return card;
}
