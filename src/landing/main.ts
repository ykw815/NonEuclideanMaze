/** Landing page — disable dev-only editor links in production builds. */
function disableEditorTiles(): void {
  for (const id of ['tile-editor-2d', 'tile-editor-3d']) {
    const el = document.getElementById(id);
    if (!(el instanceof HTMLAnchorElement)) continue;
    el.classList.add('disabled');
    el.setAttribute('aria-disabled', 'true');
    el.removeAttribute('href');
    const hint = el.querySelector('span');
    if (hint) hint.textContent = 'Dev only — run npm run dev locally.';
  }
}

if (import.meta.env.PROD) disableEditorTiles();
