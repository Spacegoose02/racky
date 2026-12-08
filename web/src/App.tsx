import { lazy, Suspense, type ComponentType } from "react";
import { BrowserRouter, HashRouter, Route, Routes, useLocation } from "react-router-dom";
import { isApp, siteDomainSlug } from "./platform";
import { StoreProvider, useStore } from "./store";

// Every page is its own chunk: a public guide doesn't download the editor, settings or the
// signed-in layout, and the signed-in app doesn't wait for pages it isn't showing.
function page<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  return lazy(() => load().then((m) => ({ default: m[name] as ComponentType<any> }))); // eslint-disable-line @typescript-eslint/no-explicit-any
}
const Layout = page(() => import("./components/Layout"), "Layout");
const StreamPage = page(() => import("./pages/StreamPage"), "StreamPage");
const NotePage = page(() => import("./pages/NotePage"), "NotePage");
const AskPage = page(() => import("./pages/AskPage"), "AskPage");
const SitesPage = page(() => import("./pages/SitesPage"), "SitesPage");
const SearchPage = page(() => import("./pages/SearchPage"), "SearchPage");
const SettingsPage = page(() => import("./pages/SettingsPage"), "SettingsPage");
const SignIn = page(() => import("./pages/SignIn"), "SignIn");
const PublicPage = page(() => import("./pages/PublicPages"), "PublicPage");
const KnowledgePage = page(() => import("./pages/KnowledgePage"), "KnowledgePage");
const GoPage = page(() => import("./pages/KnowledgePage"), "GoPage");
const DailyPage = page(() => import("./pages/DailyPage"), "DailyPage");
const InboxPage = page(() => import("./pages/InboxPage"), "InboxPage");
const GraphPage = page(() => import("./pages/GraphPage"), "GraphPage");
const SharePage = page(() => import("./pages/SharePage"), "SharePage");
const ClipPage = page(() => import("./pages/ClipPage"), "ClipPage");

const APP_PREFIXES = ["/", "/n/", "/nb/", "/search", "/settings", "/trash", "/kb", "/go", "/today", "/daily", "/inbox", "/graph", "/clip", "/ask", "/sites"];
const isAppPath = (p: string) => p === "/" || APP_PREFIXES.slice(1).some((x) => p === x || p.startsWith(x.endsWith("/") ? x : x + "/"));

const Splash = () => <div className="splash"><img src="/racky.png" alt="" /></div>;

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
  if (status === "loading") return <Splash />;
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
        <Suspense fallback={<Splash />}>
          <Routed />
        </Suspense>
      </StoreProvider>
    </Router>
  );
}
