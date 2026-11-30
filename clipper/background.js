/* Right-click menu: clip the page, the selection, or a link, straight to the capture notebook. */
if (typeof Racky === "undefined" && typeof importScripts === "function") importScripts("racky.js");

chrome.runtime.onInstalled.addListener((info) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "page", title: "Clip page to Racky", contexts: ["page"] });
    chrome.contextMenus.create({ id: "selection", title: "Clip selection to Racky", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "link", title: "Save link to Racky", contexts: ["link"] });
    chrome.contextMenus.create({ id: "image", title: "Save image link to Racky", contexts: ["image"] });
  });
  if (info.reason === "install") chrome.runtime.openOptionsPage();
});

function badge(tabId, text, color) {
  chrome.action.setBadgeBackgroundColor({ color, tabId });
  chrome.action.setBadgeText({ text, tabId });
  setTimeout(() => chrome.action.setBadgeText({ text: "", tabId }), 4000);
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const tabId = tab && tab.id;
  try {
    const s = await Racky.settings();
    const base = { notebookId: s.notebookId || undefined, tags: Racky.splitTags(s.tags) };
    let body;
    if (info.menuItemId === "link") body = { url: info.linkUrl, title: info.selectionText || undefined, mode: "bookmark" };
    else if (info.menuItemId === "image") body = { url: info.srcUrl, mode: "bookmark", comment: tab ? `From ${tab.url}` : undefined };
    else {
      const page = await Racky.grabTab(tabId);
      body = info.menuItemId === "selection"
        ? { url: page.url, title: page.title, mode: "selection", html: page.selection || undefined, text: page.selection ? undefined : info.selectionText }
        : { url: page.url, title: page.title, mode: "page", html: page.html };
    }
    await Racky.call("POST", "/clip", { ...base, ...body });
    if (tabId) badge(tabId, "✓", "#2f9e44");
  } catch (e) {
    console.error("[racky]", e);
    if (tabId) badge(tabId, "!", "#e03131");
    if (/options/.test(String(e.message))) chrome.runtime.openOptionsPage();
  }
});
