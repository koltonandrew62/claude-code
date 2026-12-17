// Input: maps keyboard/mouse to named actions, with per-tick edge detection,
// pointer lock (falls back to click-drag look when the frame refuses it), and a
// virtual layer so tests and replays can drive the player without a DOM.
export const DEFAULT_BINDINGS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  jump: ['Space'],
  crouch: ['KeyC', 'ControlLeft'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  fire: ['Mouse0'],
  ads: ['Mouse2'],
  reload: ['KeyR'],
  interact: ['KeyF'],
  weapon1: ['Digit1'],
  weapon2: ['Digit2'],
  swap: ['WheelUp', 'WheelDown', 'KeyX'],
  frag: ['KeyG'],
  tactical: ['KeyQ'],
  melee: ['KeyV'],
  pause: ['Escape', 'KeyP'],
  objectives: ['Tab'],
  debug: ['F3', 'Backquote'],
};

export const ACTIONS = Object.keys(DEFAULT_BINDINGS);

export function createInput({ target = null, bindings: initialBindings = DEFAULT_BINDINGS } = {}) {
  let bindings = { ...DEFAULT_BINDINGS, ...initialBindings };
  const codeToActions = new Map();
  const rebuild = () => {
    codeToActions.clear();
    for (const [action, codes] of Object.entries(bindings)) {
      for (const c of codes) {
        if (!codeToActions.has(c)) codeToActions.set(c, []);
        codeToActions.get(c).push(action);
      }
    }
  };
  rebuild();
  const down = new Set();       // physical codes held
  const virtualDown = new Set();// actions held by virtual input
  let pressedLatch = new Set(); // actions pressed since last tick
  let releasedLatch = new Set();
  let pressedNow = new Set();   // visible to current tick
  let releasedNow = new Set();
  let lookX = 0, lookY = 0;
  let enabled = true;
  let pointerLocked = false;
  let dragLook = false, dragging = false;
  const listeners = [];

  const actionDown = (a) => {
    if (virtualDown.has(a)) return true;
    const codes = bindings[a] || [];
    for (const c of codes) if (down.has(c)) return true;
    return false;
  };

  function press(code) {
    if (down.has(code)) return;
    down.add(code);
    for (const a of codeToActions.get(code) || []) pressedLatch.add(a);
  }
  function release(code) {
    if (!down.has(code)) return;
    down.delete(code);
    for (const a of codeToActions.get(code) || []) releasedLatch.add(a);
  }
  function tap(code) {
    for (const a of codeToActions.get(code) || []) { pressedLatch.add(a); releasedLatch.add(a); }
  }

  const api = {
    get bindings() { return bindings; },
    /** Replace bindings (partial map action -> codes[]); null restores defaults. */
    setBindings(next) { bindings = { ...DEFAULT_BINDINGS, ...(next || {}) }; rebuild(); },
    /** Code currently bound to an action (first), for UI prompts like "Hold [F]". */
    keyFor(action) { return (bindings[action] || [])[0] || ''; },
    /** Called by the game at the start of every fixed tick. */
    beginTick() {
      pressedNow = pressedLatch; releasedNow = releasedLatch;
      pressedLatch = new Set(); releasedLatch = new Set();
    },
    isDown: (a) => enabled && actionDown(a),
    pressed: (a) => enabled && pressedNow.has(a),
    released: (a) => enabled && releasedNow.has(a),
    /** Returns and clears accumulated look delta in pixels (already includes invert/sensitivity? no — raw). */
    consumeLook() { const r = { x: lookX, y: lookY }; lookX = 0; lookY = 0; return r; },
    get pointerLocked() { return pointerLocked; },
    get dragLook() { return dragLook; },
    setEnabled(v) { enabled = v; if (!v) { down.clear(); virtualDown.clear(); } },

    // ---- virtual layer (tests, replays, bots) ----
    setVirtual(action, isDown) {
      if (isDown && !virtualDown.has(action)) { virtualDown.add(action); pressedLatch.add(action); }
      if (!isDown && virtualDown.has(action)) { virtualDown.delete(action); releasedLatch.add(action); }
    },
    tapVirtual(action) { pressedLatch.add(action); releasedLatch.add(action); },
    injectLook(dx, dy) { lookX += dx; lookY += dy; },
    clearVirtual() { for (const a of virtualDown) releasedLatch.add(a); virtualDown.clear(); },

    // ---- DOM ----
    requestPointerLock() {
      if (!target || !target.requestPointerLock) { dragLook = true; return; }
      try {
        const p = target.requestPointerLock();
        if (p && p.catch) p.catch(() => { dragLook = true; });
      } catch { dragLook = true; }
    },
    exitPointerLock() { try { document.exitPointerLock?.(); } catch {} },
    attach() {
      if (!target || typeof window === 'undefined') return;
      const on = (el, ev, fn, opts) => { el.addEventListener(ev, fn, opts); listeners.push(() => el.removeEventListener(ev, fn, opts)); };
      on(window, 'keydown', (e) => {
        if (codeToActions.has(e.code)) { if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow') || e.code === 'F3') e.preventDefault(); }
        if (!e.repeat) press(e.code);
      });
      on(window, 'keyup', (e) => release(e.code));
      on(window, 'blur', () => { for (const c of [...down]) release(c); });
      on(target, 'mousedown', (e) => { press('Mouse' + e.button); if (dragLook) dragging = true; });
      on(window, 'mouseup', (e) => { release('Mouse' + e.button); dragging = false; });
      on(target, 'contextmenu', (e) => e.preventDefault());
      on(window, 'mousemove', (e) => {
        if (pointerLocked || (dragLook && dragging)) { lookX += e.movementX || 0; lookY += e.movementY || 0; }
      });
      on(target, 'wheel', (e) => { tap(e.deltaY < 0 ? 'WheelUp' : 'WheelDown'); e.preventDefault(); }, { passive: false });
      on(document, 'pointerlockchange', () => { pointerLocked = document.pointerLockElement === target; if (pointerLocked) dragLook = false; });
      on(document, 'pointerlockerror', () => { pointerLocked = false; dragLook = true; });
    },
    detach() { while (listeners.length) listeners.pop()(); },
  };
  return api;
}
