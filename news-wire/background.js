// Clicking the toolbar button opens The NewsWire, or switches to it if it's already open.
const PAGE = chrome.runtime.getURL('newswire.html');

async function openWire() {
  try {
    const [ctx] = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [PAGE] });
    if (ctx && ctx.tabId >= 0) {
      const tab = await chrome.tabs.update(ctx.tabId, { active: true });
      await chrome.windows.update(tab.windowId, { focused: true });
      return;
    }
  } catch (e) { /* older Chrome: just open a new tab */ }
  chrome.tabs.create({ url: PAGE });
}

chrome.action.onClicked.addListener(openWire);
chrome.runtime.onInstalled.addListener((d) => { if (d.reason === 'install') openWire(); });
