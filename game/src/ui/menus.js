// STUB — owned by agent A3 (main menu, briefing, pause, death, debrief, credits).
import { openSettings } from './settingsMenu.js';
export function createMenuSystem() {
  let el, lastMode = null;
  const render = (ctx) => {
    const { state, campaign, game } = ctx; const mode = state.mode;
    el.style.display = mode === 'playing' ? 'none' : 'flex';
    if (mode === 'menu') {
      el.innerHTML = `<h1>${campaign.title}</h1><p>${campaign.tagline}</p>` + campaign.missions.map((m, i) => `<button data-m="${m.id}" ${i + 1 > state.progress.unlocked && !state.debug.unlockAll ? 'disabled' : ''}>${i + 1}. ${m.title}</button>`).join('') + '<button data-settings>Settings</button>';
      el.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => game.loadMission(b.dataset.m)));
      el.querySelector('[data-settings]').onclick = () => openSettings(ctx, el, { onClose: () => render(ctx) });
    } else if (mode === 'briefing') {
      el.innerHTML = `<h2>${ctx.mission.title}</h2>` + ctx.mission.briefing.lines.map((l) => `<p>${l.text}</p>`).join('') + '<button id="deploy">Deploy</button>';
      el.querySelector('#deploy').onclick = () => { ctx.services.audio.unlock(); game.startMission(); };
    } else if (mode === 'paused') {
      el.innerHTML = '<h2>Paused</h2><button id="resume">Resume</button><button id="quit">Quit to menu</button>';
      el.querySelector('#resume').onclick = () => game.resume(); el.querySelector('#quit').onclick = () => game.setMode('menu');
    } else if (mode === 'dead') {
      el.innerHTML = '<h2>KIA</h2><button id="retry">Retry from checkpoint</button>'; el.querySelector('#retry').onclick = () => game.restartFromCheckpoint();
    } else if (mode === 'debrief') {
      el.innerHTML = `<h2>Mission complete</h2><button id="menu">Continue</button>`; el.querySelector('#menu').onclick = () => game.setMode('menu');
    }
  };
  return { name: 'menus', init(ctx) { el = document.createElement('div'); el.id = 'menus'; ctx.uiRoot.appendChild(el); }, frame(ctx) { if (ctx.state.mode !== lastMode) { lastMode = ctx.state.mode; render(ctx); } } };
}
