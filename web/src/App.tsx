import { BrowserRouter, HashRouter, Route, Routes, useLocation } from "react-router-dom";
import { isApp } from "./platform";
import { StoreProvider, useStore } from "./store";
import { Layout } from "./components/Layout";
import { StreamPage } from "./pages/StreamPage";
import { NotePage } from "./pages/NotePage";
import { AskPage } from "./pages/AskPage";
import { SitesPage } from "./pages/SitesPage";
import { SearchPage } from "./pages/SearchPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SignIn } from "./pages/SignIn";
import { PublicPage, siteDomainSlug } from "./pages/PublicPages";
import { GoPage, KnowledgePage } from "./pages/KnowledgePage";
import { DailyPage } from "./pages/DailyPage";
import { InboxPage } from "./pages/InboxPage";
import { GraphPage } from "./pages/GraphPage";
import { SharePage } from "./pages/SharePage";
import { ClipPage } from "./pages/ClipPage";

const APP_PREFIXES = ["/", "/n/", "/nb/", "/search", "/settings", "/trash", "/kb", "/go", "/today", "/daily", "/inbox", "/graph", "/clip", "/ask", "/sites"];
const isAppPath = (p: string) => p === "/" || APP_PREFIXES.slice(1).some((x) => p === x || p.startsWith(x.endsWith("/") ? x : x + "/"));

function Routed() {
  const { status, error } = useStore();
  const loc = useLocation();

  // A custom doc-site domain shows that one site, at its own root.
  if (siteDomainSlug()) {
    return (
      <Routes>
        <Route path="/" element={<PublicPage />} />
        <Route path="/v/:label" element={<PublicPage />} />
        <Route path="/v/:label/:note" element={<PublicPage />} />
        <Route path="/:note" element={<PublicPage />} />
      </Routes>
    );
  }
  // Share links work without signing in, and look the same whether you're signed in or not.
  if (loc.pathname.startsWith("/s/")) {
    return (
      <Routes>
        <Route path="/s/:token" element={<SharePage />} />
        <Route path="/s/:token/:note" element={<SharePage />} />
      </Routes>
    );
  }
  // Public pages (/:notebook/:note) work without signing in.
  if (!isAppPath(loc.pathname)) {
    return (
      <Routes>
        <Route path="/:nb" element={<PublicPage />} />
        <Route path="/:nb/v/:label" element={<PublicPage />} />
        <Route path="/:nb/v/:label/:note" element={<PublicPage />} />
        <Route path="/:nb/:note" element={<PublicPage />} />
      </Routes>
    );
  }
  if (status === "loading") return <div className="splash"><img src="/racky.png" alt="" /></div>;
  if (status !== "ready") return <SignIn error={status === "error" ? error : null} />;

  return (
    <Routes>
      <Route path="clip" element={<ClipPage />} />
      <Route element={<Layout />}>
        <Route index element={<StreamPage />} />
        <Route path="nb/:slug" element={<StreamPage />} />
        <Route path="n/:id" element={<NotePage />} />
        <Route path="search" element={<SearchPage />} />
        <Route path="ask" element={<AskPage />} />
        <Route path="sites" element={<SitesPage />} />
        <Route path="kb" element={<KnowledgePage />} />
        <Route path="go" element={<GoPage />} />
        <Route path="today" element={<DailyPage />} />
        <Route path="inbox" element={<InboxPage />} />
        <Route path="graph" element={<GraphPage />} />
        <Route path="daily/:date" element={<DailyPage />} />
        <Route path="settings" element={<SettingsPage />} />
        <Route path="trash" element={<StreamPage trash />} />
      </Route>
    </Routes>
  );
}

// The apps load the UI from local files, so routes live in the #hash there.
const Router = isApp ? HashRouter : BrowserRouter;

export default function App() {
  return (
    <Router>
      <StoreProvider>
        <Routed />
      </StoreProvider>
    </Router>
  );
}
