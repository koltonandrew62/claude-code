// STUB — owned by agent S2 (settings screens). Signature is contractual.
export function openSettings(ctx, container, { onClose } = {}) {
  container.innerHTML = '<h2>Settings</h2><button id="close-settings">Back</button>';
  container.querySelector('#close-settings').onclick = () => onClose?.();
}
