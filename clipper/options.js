const $ = (id) => document.getElementById(id);
const status = (t, k = "") => { $("status").textContent = t; $("status").className = "status " + k; };

Racky.settings().then((s) => { $("server").value = s.server; $("token").value = s.token; });

$("save").onclick = async () => {
  let server = $("server").value.trim().replace(/\/+$/, "");
  if (server && !/^https?:\/\//.test(server)) server = "https://" + server;
  const token = $("token").value.trim();
  let origin;
  try { origin = new URL(server).origin; } catch { return status("That isn't a web address.", "err"); }
  // The extension may only talk to your Racky server, and asks for exactly that.
  const granted = await chrome.permissions.request({ origins: [origin + "/*"] }).catch(() => false);
  if (!granted) return status("The clipper needs permission to reach " + origin + ".", "err");
  await Racky.store.set({ server: origin, token });
  $("server").value = origin;
  try {
    const me = await Racky.call("GET", "/me");
    status(`Connected as ${me.user.displayName || me.user.username}${me.scope === "read" ? " (read-only token: clipping won't work)" : ""}.`, me.scope === "read" ? "err" : "ok");
  } catch (e) {
    status(e.message, "err");
  }
};
