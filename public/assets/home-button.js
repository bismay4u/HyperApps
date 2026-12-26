// The floating Home button the server adds to every plugin page (api/baseapp.js).
// Invisible until the pointer comes to the top left corner. A page with its own says <meta name="hyperapps-home" content="none">.
(() => {
    // Framed pages (Setup sections, previews) are left to the page around them
    if (window !== window.top || document.querySelector('meta[name="hyperapps-home"][content="none"]')) return;

    // A shadow root, so the page's styles and the button's do not mix
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' }).innerHTML = `
        <style>
            a { position: fixed; top: 6px; left: 6px; z-index: 2147483647; width: 28px; height: 28px; border-radius: 50%;
                display: grid; place-items: center; color: #fff; background: #4f46e5; opacity: 0; pointer-events: none;
                box-shadow: 0 2px 8px rgba(15,23,42,.3); transition: opacity .15s, transform .15s; }
            a.near, a:focus-visible { opacity: 1; pointer-events: auto; }
            a:hover, a:focus-visible { transform: scale(1.1); }
            @media print { a { display: none; } }
        </style>
        <a href="/" title="Home" aria-label="Home">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"
                 stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10"/></svg>
        </a>`;
    // While hidden it takes no clicks, so what is under it stays usable
    const link = host.shadowRoot.querySelector('a');
    const CORNER = 60;
    const reveal = e => link.classList.toggle('near', e.clientX < CORNER && e.clientY < CORNER);
    // Captured, so a page that stops these events does not keep the button hidden
    addEventListener('pointermove', reveal, true);
    addEventListener('pointerdown', reveal, true); // touch screens: tap the corner first
    document.documentElement.addEventListener('pointerleave', () => link.classList.remove('near'));

    // Outside <body>, which some pages replace entirely
    document.documentElement.append(host);
})();
