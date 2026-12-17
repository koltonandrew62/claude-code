// STUB — owned by agent S3 (subtitles + sound captions).
export function createCaptionsSystem() {
  let el, until = 0;
  return {
    name: 'captions',
    init(ctx) {
      el = document.createElement('div'); el.id = 'captions'; ctx.uiRoot.appendChild(el);
      ctx.events.on('dialogue', (d) => { if (!ctx.state.settings.subtitles) return; const c = ctx.campaign.characters[d.speaker]; el.textContent = `${c ? c.name : d.speaker}: ${d.text}`; until = performance.now() + (d.duration || 3) * 1000; });
    },
    frame() { if (until && performance.now() > until) { el.textContent = ''; until = 0; } },
  };
}
