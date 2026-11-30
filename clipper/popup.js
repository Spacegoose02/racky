const $ = (id) => document.getElementById(id);
let page = null;
let mode = "page";

function setMode(m) {
  mode = m;
  for (const b of document.querySelectorAll("#modes button")) b.classList.toggle("on", b.dataset.mode === m);
}
function status(text, kind = "") {
  $("status").textContent = text;
  $("status").className = "status " + kind;
}

$("opts").onclick = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); };
for (const b of document.querySelectorAll("#modes button")) b.onclick = () => setMode(b.dataset.mode);

(async () => {
  const s = await Racky.settings();
  if (!s.server || !s.token) {
    $("main").hidden = true;
    status("Set your Racky address and token first.", "err");
    chrome.runtime.openOptionsPage();
    return;
  }
  $("tags").value = s.tags;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    page = await Racky.grabTab(tab.id);
  } catch {
    page = { url: tab.url, title: tab.title, html: "", selection: "", selectionText: "" };
  }
  $("title").value = page.title || "";
  if (!page.html) { setMode("bookmark"); for (const b of document.querySelectorAll("#modes button")) b.disabled = b.dataset.mode !== "bookmark"; }
  else setMode(page.selection || page.selectionText ? "selection" : "page");
  if (!page.selection && !page.selectionText) document.querySelector('[data-mode="selection"]').disabled = true;
  try {
    const nbs = await Racky.call("GET", "/notebooks");
    const list = Array.isArray(nbs) ? nbs : nbs.notebooks || [];
    for (const n of list.filter((n) => (n.role === "owner" || n.role === "editor") && !n.encryption)) {
      const o = document.createElement("option");
      o.value = n.id;
      o.textContent = n.title;
      $("notebook").appendChild(o);
    }
    $("notebook").value = s.notebookId;
  } catch (e) {
    status(e.message, "err");
  }
})();

$("save").onclick = async () => {
  if (!page || !/^https?:/.test(page.url || "")) return status("Only web pages (http and https) can be clipped.", "err");
  $("save").disabled = true;
  status("Saving…");
  try {
    const tags = Racky.splitTags($("tags").value);
    await Racky.store.set({ notebookId: $("notebook").value, tags: $("tags").value });
    const n = await Racky.call("POST", "/clip", {
      url: page.url,
      title: $("title").value.trim() || undefined,
      mode,
      html: mode === "page" ? page.html : mode === "selection" ? page.selection || undefined : undefined,
      text: mode === "selection" && !page.selection ? page.selectionText : undefined,
      comment: $("comment").value.trim() || undefined,
      notebookId: $("notebook").value || undefined,
      tags,
    });
    const { server } = await Racky.settings();
    status("", "ok");
    $("status").append("Saved ✓ ");
    const a = document.createElement("a");
    a.href = `${server}/n/${n.id}`;
    a.target = "_blank";
    a.textContent = "Open";
    $("status").append(a);
    setTimeout(() => window.close(), 2500);
  } catch (e) {
    status(e.message, "err");
    $("save").disabled = false;
  }
};
