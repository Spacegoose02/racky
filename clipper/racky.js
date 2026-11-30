/* Shared by the popup, the options page and the background worker. */
var Racky = (() => {
  const store = chrome.storage.local;

  async function settings() {
    const s = await store.get(["server", "token", "notebookId", "tags"]);
    return { server: (s.server || "").replace(/\/+$/, ""), token: s.token || "", notebookId: s.notebookId || "", tags: s.tags || "" };
  }

  async function call(method, path, body) {
    const s = await settings();
    if (!s.server || !s.token) throw new Error("Set the Racky address and token in the extension's options first.");
    const res = await fetch(s.server + "/api" + path, {
      method,
      headers: { authorization: "Bearer " + s.token, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
    if (!res.ok) throw new Error((data && data.message) || `Racky said ${res.status}`);
    return data;
  }

  /** Runs inside the page: its HTML and what is selected. */
  function grab() {
    const s = getSelection();
    let selection = "";
    if (s && s.rangeCount && !s.isCollapsed) {
      const d = document.createElement("div");
      for (let i = 0; i < s.rangeCount; i++) d.appendChild(s.getRangeAt(i).cloneContents());
      selection = d.innerHTML;
    }
    return { url: location.href, title: document.title, html: document.documentElement.outerHTML, selection, selectionText: String(s || "") };
  }

  async function grabTab(tabId) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: grab });
    return r && r.result;
  }

  const splitTags = (t) => (t || "").split(/[\s,]+/).map((x) => x.replace(/^#/, "")).filter(Boolean);

  return { settings, call, grabTab, splitTags, store };
})();
