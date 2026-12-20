// Routing. Log, preset, document and access screens are for administrators.
const ADMIN_PAGES = { log: () => buildLog(), presets: () => presetsPage(), samples: () => samplesPage(), templates: () => templatesPage(), doctypes: () => docTypesPage(), access: () => accessPage() };

function render() {
    const [page, id] = route();
    if (page === 'app') {
        const open = APPS.find(a => a.id === id);
        if (open?.loaded) return builder(open);
        return root.replaceChildren(nav(''), h('div', { class: 'empty' }, 'Opening your app…'));
    }
    root.replaceChildren(...(ME.admin && ADMIN_PAGES[page] ? ADMIN_PAGES[page]() : gallery()));
}

// Gets what the new screen needs, then draws it
async function visitPage() {
    const [page, id] = route();
    try {
        await flush();
        if (page === 'app') await loadApp(id);
        else {
            await boot();
            if (page === 'log' || page === 'presets') LOG = (await api('GET', '/log').catch(() => ({ entries: [] }))).entries;
        }
        render();
    } catch (e) {
        toast(e.message, true);
        if (page === 'app') location.hash = '';
    }
}

window.addEventListener('hashchange', () => { state.show = 'chat'; state.view = 'preview'; if (!['samples', 'templates'].includes(route()[0])) state.samples = null; dialog.close(); render(); visitPage(); });
boot().then(() => {
    if (!PRESETS.some(p => p.id === state.preset)) state.preset = '';
    render();
    return visitPage();
}).catch(e => root.replaceChildren(h('div', { class: 'empty' }, 'Workshop could not load: ' + e.message)));
