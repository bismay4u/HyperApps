// The ways to start an app. All of them end in a brief that is reviewed before anything is built.
const WAYS = [
    ['describe', 'chat', 'Describe it', 'Talk it through'],
    ['template', 'grid', 'Use a template', 'Adjust a common need'],
    ['brief', 'page', 'Write a brief', 'When you already know']
];
const OUTPUTS = ['Single page', 'App with several screens', 'Background service'];
const SERVICES = ['Saved data', 'Email', 'AI answers', 'Outside API'];
const draft = () => (state.draft ||= { services: [], files: [] });

function presetSelect(onchange) {
    const node = h('select', { 'aria-label': 'Preset', onchange: e => { state.preset = e.target.value; if (state.preset) remember('preset', state.preset); node.classList.toggle('needed', !state.preset); onchange?.(); } },
        h('option', { value: '' }, 'Choose a preset…'), PRESETS.map(p => h('option', { value: p.id }, p.name)));
    node.value = state.preset;
    node.className = 'preset' + (state.preset ? '' : ' needed');
    return node;
}

// Held here until the app exists, then moved to its Uploads tab
function attachments() {
    const list = h('div', { class: 'row' });
    const fill = () => list.replaceChildren(...draft().files.map((item, i) => h('button', { type: 'button', class: 'chip', title: 'Remove ' + item.name,
        onclick: () => { draft().files.splice(i, 1); fill(); } }, item.name + '  ×')));
    const add = found => {
        for (const file of found) {
            if (file.size > 8 * 1024 * 1024) { toast(`${file.name} is larger than 8 MB`, true); continue; }
            draft().files.push({ name: file.name, file });
        }
        fill();
    };
    fill();
    const images = filePicker(ACCEPT.image, add), documents = filePicker(ACCEPT.document, add);
    return h('div', { class: 'uploads' },
        h('div', { class: 'row' }, button('＋ Screenshots or photos', () => images.click(), 'ghost small'), images,
            button('＋ Documents', () => documents.click(), 'ghost small'), documents,
            button('＋ Link', () => askLink((url, note) => { draft().files.push({ name: url, url, note }); dialog.close(); fill(); }), 'ghost small')),
        list);
}

function technical() {
    const d = draft();
    const chips = (options, chosen, pick) => {
        const box = h('div', { class: 'presets' });
        const fill = () => box.replaceChildren(...options.map(o => h('button', { type: 'button', class: 'chip' + (chosen(o) ? ' on' : ''), 'aria-pressed': String(!!chosen(o)),
            onclick: () => { pick(o); fill(); } }, o)));
        fill();
        return box;
    };
    return h('details', { class: 'technical', open: !!d.open, ontoggle: e => { d.open = e.target.open; } },
        h('summary', null, 'Technical details (optional)'),
        h('span', { class: 'label' }, 'What to make'), chips(OUTPUTS, o => d.output === o, o => { d.output = d.output === o ? '' : o; }),
        h('span', { class: 'label' }, 'Services it needs'), chips(SERVICES, o => d.services.includes(o), o => { d.services = d.services.includes(o) ? d.services.filter(s => s !== o) : [...d.services, o]; }),
        h('label', { class: 'stack' }, 'Libraries or CDN links', h('input', { value: d.libraries || '', placeholder: 'For example Chart.js, Tailwind', oninput: e => { d.libraries = e.target.value; } })));
}

// What the start panel adds to a brief, whichever way was used
function extras() {
    const d = draft();
    const tech = [d.output, d.services.length && 'Needs: ' + d.services.join(', '), d.libraries && 'Libraries: ' + d.libraries].filter(Boolean).join('\n');
    return { ...(tech && { tech }) };
}

// The chosen preset's ideas; before one is chosen, the first of each
function ideaRow(box) {
    const ideas = SAMPLES.ideas.filter((item, i, all) => state.preset ? item.preset === state.preset : all.findIndex(o => o.preset === item.preset) === i);
    if (!ideas.length) return null;
    return h('div', { class: 'presets' }, h('span', { class: 'label' }, 'Ideas'), ideas.map(item => h('button', { type: 'button', class: 'chip', onclick: () => {
        state.idea = box.value = item.text;
        if (!state.preset && presetOf(item.preset)) { state.preset = item.preset; return render(); }
        box.focus();
    } }, item.text)));
}

function describePanel() {
    const idea = h('textarea', { rows: 4, value: state.idea || '', 'aria-label': 'What do you want to build?',
        placeholder: 'For example: our team notes experiment results in chat and loses them. We want one page to record each run and compare them.',
        oninput: e => { state.idea = e.target.value; },
        onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); startNew(idea.value); } } });
    return [h('h2', null, 'Describe what you need'), h('p', { class: 'muted' }, 'Who it is for and what matters most. A rough idea is enough.'),
        h('div', { class: 'box' }, idea, h('div', { class: 'row between' }, attachments(),
            h('div', { class: 'row' }, presetSelect(render), button('Start exploring', () => startNew(idea.value), 'primary')))),
        ideaRow(idea),
        technical()];
}

function templatePanel() {
    return [h('h2', null, 'Choose a template'), h('p', { class: 'muted' }, 'It fills in the brief. Change anything before it is used.'),
        h('div', { class: 'starters' }, SAMPLES.templates.map(s => h('button', { type: 'button', class: 'starter', style: tint(s.preset), onclick: () => {
            state.draft = { services: [], files: [], goal: s.goal, approach: s.approach, data: s.data };
            state.preset = s.preset;
            state.way = 'brief';
            render();
        } }, h('strong', null, s.name), h('span', { class: 'muted' }, s.hint))))];
}

function briefPanel() {
    const d = draft();
    const written = h('b');
    const count = () => { written.textContent = `${BRIEF_FORM.filter(([key]) => d[key]?.trim()).length} of ${BRIEF_FORM.length}`; };
    count();
    return [h('h2', null, 'Project brief'), h('p', { class: 'muted' }, 'Plain language is fine. Only the goal is required.'),
        h('div', { class: 'brief-form' },
            h('div', { class: 'fields' },
                BRIEF_FORM.map(([key, label, placeholder]) => h('label', { class: 'stack' }, label,
                    h('textarea', { rows: 2, value: d[key] || '', placeholder, oninput: e => { d[key] = e.target.value; count(); } }))),
                technical(), attachments()),
            h('aside', { class: 'summary' },
                h('span', { class: 'label' }, 'Sections written'), written,
                h('span', { class: 'label' }, 'What happens next'),
                h('ol', null, ['The AI reads your brief.', 'You review and adjust it.', 'Building starts when you say so.'].map(t => h('li', null, t))),
                presetSelect(),
                button('Review with AI', () => startNew({ ...Object.fromEntries(BRIEF_FORM.map(([key]) => [key, d[key]?.trim() || ''])) }), 'primary')))];
}

function startPanel() {
    const way = state.way || 'describe';
    return [
        h('div', { class: 'ways' }, WAYS.map(([id, icon, name, hint]) => h('button', { type: 'button', class: 'way' + (way === id ? ' on' : ''), 'aria-pressed': String(way === id),
            onclick: () => { state.way = id; remember('way', id); render(); } }, h('span', { class: 'way-icon' }, svg(icon)), h('span', null, h('strong', null, name), h('small', null, hint))))),
        h('div', { class: 'card panel' }, way === 'template' ? templatePanel() : way === 'brief' ? briefPanel() : describePanel())
    ];
}
