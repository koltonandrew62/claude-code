// STUB — owned by agent B2. Signatures are contractual (called from menus).
export function openLeaderboards(ctx, container, { onClose } = {}) { container.innerHTML = '<h2>Leaderboards</h2><button id="nb">Back</button>'; container.querySelector('#nb').onclick = () => onClose?.(); }
export function openAchievements(ctx, container, { onClose } = {}) { container.innerHTML = '<h2>Achievements</h2><button id="nb">Back</button>'; container.querySelector('#nb').onclick = () => onClose?.(); }
