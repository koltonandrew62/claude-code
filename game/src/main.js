// Browser entry point.
import { createGame } from './game.js';

const status = document.getElementById('boot-status');
try {
  const game = await createGame({
    canvas: document.getElementById('game'),
    uiRoot: document.getElementById('ui'),
    seed: 1337,
  });
  // Debug / test hook (used by tools/e2e.mjs and tools/shot.mjs)
  window.__GAME__ = game;
  document.getElementById('boot').remove();
  game.start();
  game.events.emit('game:ready', {});
} catch (err) {
  console.error(err);
  if (status) status.textContent = 'Failed to start: ' + (err && err.message ? err.message : err);
}
