// Project documents. The Admin defines the types, so more can be added without code.
const typeOf = id => DOC_TYPES.find(t => t.id === id);
function docStatus(app, type) {
    const doc = app.docs?.[type.id];
    if (app.writing?.includes(type.id)) return ['Writing…', ''];
    if (!doc) return ['Not written', ''];
    return doc.stale ? ['Out of date', 'warn'] : ['Up to date', 'ok'];
}
const missingDocs = app => DOC_TYPES.filter(t => t.required && !app.docs?.[t.id]);

// The server writes what the document is based on first
async function generate(app, id) {
    if (await act(app, 'POST', '/docs/' + id, { model: choice() })) await follow(app);
}

function writeDocument(app, id) {
    if (!app.docs?.[id]?.edited) return generate(app, id);
    modal(h('h2', null, 'Replace your edits?'), h('p', { class: 'muted' }, 'A new version is written. You can restore the current one afterwards.'),
        h('div', { class: 'row end' }, button('Cancel', () => dialog.close()), button('Write again', () => { dialog.close(); generate(app, id); }, 'primary')));
}

function docsPanel(app) {
    const current = typeOf(state.doc) || DOC_TYPES[0];
    if (!current) return h('div', { class: 'empty' }, 'No document types yet.');
    const doc = app.docs?.[current.id];
    const busy = app.writing?.includes(current.id);
    const waiting = DOC_TYPES.filter(t => docStatus(app, t)[0] !== 'Up to date');
    // One after another, so a document can use the ones before it
    const writeAll = async list => { for (const t of list) if (docStatus(app, t)[0] !== 'Up to date') { await generate(app, t.id); if (app.docError) break; } };
    return h('div', { class: 'docs' },
        h('div', { class: 'list' },
            DOC_TYPES.map(t => h('button', { type: 'button', class: t === current ? 'on' : '', style: tint(app.preset), onclick: () => { state.doc = t.id; render(); } },
                h('strong', null, t.name, t.required && h('span', { class: 'muted' }, ' · needed')), h('small', null, t.hint), pill(...docStatus(app, t)))),
            button('Write all', () => writeAll(waiting.filter(t => !app.docs?.[t.id]?.edited)), 'small')),
        h('div', { class: 'card paper' },
            h('div', { class: 'row between' },
                h('h2', null, current.name, doc && h('span', { class: 'muted' }, `  v${doc.version}`)),
                h('div', { class: 'row' },
                    doc?.previous && button('Restore previous', () => act(app, 'POST', `/docs/${current.id}/restore`), 'ghost small'),
                    doc && button('Download', () => download(`${app.name} - ${current.name}.md`, new Blob([doc.text], { type: 'text/markdown' })), 'small'),
                    h('button', { type: 'button', class: 'btn primary small', disabled: busy || Boolean(working(app)), onclick: () => writeDocument(app, current.id) }, busy ? 'Writing…' : doc ? 'Write again' : 'Write it'))),
            doc ? h('textarea', { rows: 22, 'aria-label': current.name, value: doc.text, oninput: e => {
                doc.text = e.target.value;
                doc.edited = true;
                later(`doc${app.id}${current.id}`, async () => { await api('PUT', `/apps/${app.id}/docs/${current.id}`, { text: doc.text }); });
            } })
                : h('div', { class: 'empty' }, `Written from the brief and your chat${current.needs.length ? ', after the ' + current.needs.map(n => typeOf(n)?.name).join(' and ') : ''}.`)));
}

// Admin: the document types
function docTypesPage() {
    const current = typeOf(state.docEditing) || DOC_TYPES[0];
    const name = h('input', { value: current.name });
    const hint = h('input', { value: current.hint });
    const instructions = h('textarea', { rows: 8, value: current.instructions });
    const needs = DOC_TYPES.filter(t => t !== current).map(t => [t, h('input', { type: 'checkbox', checked: current.needs.includes(t.id) })]);
    const required = h('input', { type: 'checkbox', checked: current.required });
    const store = async body => {
        try {
            const done = await api('POST', '/doctypes', body);
            DOC_TYPES = done.docTypes;
            state.docEditing = done.id;
            render();
            toast('Saved');
        } catch (e) { toast(e.message, true); }
    };
    const save = () => store({ id: current.id, name: name.value, hint: hint.value, instructions: instructions.value,
        needs: needs.filter(([, box]) => box.checked).map(([t]) => t.id), required: required.checked });
    return [nav('doctypes'), h('main', { class: 'page wide' },
        setupTabs('doctypes'),
        h('div', { class: 'head' }, h('div', null, h('h1', null, 'Document types'), h('p', { class: 'muted' }, 'What can be written for every app. Add your own here.')),
            button('New document type', () => store({ name: 'New document', instructions: 'Describe what this document must contain.' }))),
        h('div', { class: 'two' },
            h('div', { class: 'list' }, DOC_TYPES.map(t => h('button', { type: 'button', class: t === current ? 'on' : '', style: tint('free'), onclick: () => { state.docEditing = t.id; render(); } },
                h('strong', null, t.name), h('small', null, t.hint || '–')))),
            h('div', { class: 'card editor' },
                h('label', { class: 'stack' }, 'Name', name), h('label', { class: 'stack' }, 'Short description', hint), h('label', { class: 'stack' }, 'Instructions to the AI', instructions),
                needs.length > 0 && h('div', { class: 'row' }, h('span', { class: 'label' }, 'Based on'), needs.map(([t, box]) => h('label', { class: 'chip' }, box, ' ' + t.name))),
                h('label', { class: 'row' }, required, 'Needed before building can start'),
                h('div', { class: 'row' }, button('Save', save, 'primary')))))];
}
