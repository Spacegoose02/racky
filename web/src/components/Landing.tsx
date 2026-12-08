import { Link } from "react-router-dom";
import type { Note } from "../api";
import { Markdown } from "./Markdown";

/**
 * A doc site's landing page, from the home note's front matter:
 *
 *   ---
 *   layout: landing
 *   headline: Every source. *One signal.*      (the part in *stars* is coloured)
 *   tagline: One player for every self-hosted audio source.
 *   image: /api/attachments/…                  (picture on the right)
 *   start: getting-started                     (page address or a link, for "Get started")
 *   version: v0.18.1
 *   repo: https://github.com/owner/name
 *   website: https://example.com
 *   stats: 62 skins | 6 platforms | Dec 2026 = last update
 *   ---
 *   Text for the About section.
 *
 * Below it, cards for the site's pages ("Explore the documentation") with each page's description.
 */

export function parseLanding(content: string): { props: Record<string, string>; body: string } {
  const m = content.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { props: {}, body: content };
  const props: Record<string, string> = {};
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (kv) props[kv[1]!.toLowerCase()] = kv[2]!.trim().replace(/^"(.*)"$/, "$1");
  }
  return { props, body: content.slice(m[0].length).trim() };
}

export const isLanding = (content?: string) => !!content && parseLanding(content).props.layout === "landing";

/** "62 skins" -> 62 / skins; "Dec 2026 = last update" -> Dec 2026 / last update. */
export function parseStats(s: string | undefined) {
  return (s ?? "").split("|").map((x) => x.trim()).filter(Boolean).map((x) => {
    const eq = x.indexOf("=");
    if (eq > 0) return { value: x.slice(0, eq).trim(), label: x.slice(eq + 1).trim() };
    const sp = x.indexOf(" ");
    return sp > 0 ? { value: x.slice(0, sp), label: x.slice(sp + 1) } : { value: x, label: "" };
  });
}

/** The coloured part of the headline: what's in *stars*, else the last sentence when there are two. */
function Headline({ text }: { text: string }) {
  const star = text.match(/^(.*?)\*([^*]+)\*(.*)$/);
  if (star) return <h1>{star[1]}<span className="landing-accent">{star[2]}</span>{star[3]}</h1>;
  const parts = text.match(/^(.+[.!?])\s+(\S.*)$/);
  if (parts) return <h1>{parts[1]} <span className="landing-accent">{parts[2]}</span></h1>;
  return <h1>{text}</h1>;
}

const sourceLabel = (url: string) => (/github\.com/i.test(url) ? "GitHub" : /gitlab/i.test(url) ? "GitLab" : "Source code");

export function Landing({ page, notes, root, siteTitle, wikiHref, tagHref = () => null }: {
  page: Note; notes: (Note & { description?: string })[]; root: string; siteTitle: string; wikiHref: (t: string) => string;
  /** Where a #tag goes on this public page (default: a plain chip). */
  tagHref?: (tag: string) => string | null;
}) {
  const { props, body } = parseLanding(page.content ?? "");
  const headline = props.headline || siteTitle;
  const name = headline.replace(/\*/g, "").split(/[.!?]/)[0]!.trim() || siteTitle;
  const stats = parseStats(props.stats);
  const start = props.start;
  const startHref = start ? (/^https?:\/\//.test(start) ? start : `${root}/${start.replace(/^\//, "")}`) : null;
  const ext = (href: string) => ({ href, target: "_blank", rel: "noreferrer noopener" });

  // Pages for the cards, in the sidebar's order; sections first show their own page.
  const ids = new Set(notes.map((n) => n.id));
  const kids = new Map<string | null, typeof notes>();
  for (const n of notes) {
    if (n.id === page.id) continue;
    const p = n.parentId && ids.has(n.parentId) ? n.parentId : null;
    kids.set(p, [...(kids.get(p) ?? []), n]);
  }
  const ordered: { n: (typeof notes)[number]; section: boolean }[] = [];
  const walk = (p: string | null, depth: number) => {
    for (const n of kids.get(p) ?? []) { ordered.push({ n, section: (kids.get(n.id)?.length ?? 0) > 0 }); if (depth < 3) walk(n.id, depth + 1); }
  };
  walk(null, 0);
  const cards = ordered.slice(0, 12);

  return (
    <div className="landing">
      <section className="landing-hero">
        <div className="landing-text">
          <Headline text={headline} />
          {props.tagline && <p className="landing-tagline">{props.tagline}</p>}
          <div className="landing-actions">
            {startHref && (/^https?:/.test(startHref)
              ? <a className="btn primary" {...ext(startHref)}>Get started →</a>
              : <Link className="btn primary" to={startHref}>Get started →</Link>)}
            {props.version && <span className="chip small">{props.version}</span>}
            {props.repo && <a className="chip small" {...ext(props.repo)}>{sourceLabel(props.repo)}</a>}
            {props.website && <a className="chip small" {...ext(props.website)}>Website</a>}
          </div>
        </div>
        {props.image && <div className="landing-art"><Markdown eagerImages>{`![${name}](${props.image})`}</Markdown></div>}
      </section>

      {(body || stats.length > 0) && (
        <section className="landing-about">
          <div className="landing-kicker">About</div>
          <h2>{props.about || `What is ${name}?`}</h2>
          <div className="landing-about-row">
            {body && <div className="landing-about-text"><Markdown wikiHref={wikiHref} tagHref={tagHref}>{body}</Markdown></div>}
            {stats.length > 0 && (
              <div className="landing-stats">
                {stats.map((s, i) => <div key={i} className="landing-stat"><b>{s.value}</b><small>{s.label}</small></div>)}
              </div>
            )}
          </div>
        </section>
      )}

      {cards.length > 0 && (
        <section className="landing-explore">
          <div className="landing-kicker">Quick start</div>
          <h2>Explore the documentation</h2>
          <div className="landing-cards">
            {cards.map(({ n, section }) => (
              <Link key={n.id} to={`${root}/${n.slug}`} className="landing-card">
                <span className="landing-card-icon" aria-hidden>{section ? "▤" : "›"}</span>
                <span>
                  <b>{n.title}</b>
                  {(n.description || section) && <small>{n.description || (kids.get(n.id) ?? []).map((k) => k.title).join(", ")}</small>}
                </span>
              </Link>
            ))}
          </div>
          {ordered.length > cards.length && <p className="muted small">And {ordered.length - cards.length} more pages in the sidebar.</p>}
        </section>
      )}
    </div>
  );
}
