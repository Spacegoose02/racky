import { useEffect, useMemo, useRef, useState } from "react";
import { getTone, loadEmoji, recentEmoji, rememberEmoji, searchEmoji, setTone, TONES, withTone, type Emoji, type EmojiGroup } from "../emoji";

/** Emoji picker popover: search, categories, recently used, skin tone. Loaded on demand. */
export default function EmojiPicker({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  const [groups, setGroups] = useState<EmojiGroup[] | null>(null);
  const [q, setQ] = useState("");
  const [tone, setToneState] = useState(getTone);
  const [recent, setRecent] = useState(recentEmoji);
  const ref = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  useEffect(() => { loadEmoji().then(setGroups); }, []);
  useEffect(() => {
    const away = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    setTimeout(() => document.addEventListener("mousedown", away));
    document.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc, true); };
  }, [onClose]);

  const results = useMemo(() => (groups && q.trim() ? searchEmoji(groups, q) : null), [groups, q]);
  const pick = (em: Emoji | string, keepOpen = false) => {
    const s = typeof em === "string" ? em : withTone(em, tone);
    rememberEmoji(s);
    setRecent(recentEmoji());
    onPick(s);
    if (!keepOpen) onClose();
  };
  const cell = (em: Emoji) => (
    <button key={em.s} type="button" title={`${em.n}  :${em.s}:`} onClick={(e) => pick(em, e.shiftKey)}>{withTone(em, tone)}</button>
  );

  return (
    <div className="emoji-picker" ref={ref} role="dialog" aria-label="Emoji">
      <div className="emoji-top">
        <input autoFocus placeholder="Search emoji" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && results?.[0]) { e.preventDefault(); pick(results[0]); } }} />
        <div className="emoji-tones" title="Skin tone">
          {TONES.map((t, i) => (
            <button key={i} type="button" className={i === tone ? "on" : ""} onClick={() => { setTone(i); setToneState(i); }}>{"\u{1F44B}" + t}</button>
          ))}
        </div>
      </div>
      {!q && groups && (
        <div className="emoji-tabs">
          {recent.length > 0 && <button type="button" title="Recent" onClick={() => grid.current?.querySelector("#emoji-recent")?.scrollIntoView()}>🕘</button>}
          {groups.map((g) => (
            <button key={g.slug} type="button" title={g.name} onClick={() => grid.current?.querySelector(`#emoji-${g.slug}`)?.scrollIntoView()}>{g.emojis[0]?.e}</button>
          ))}
        </div>
      )}
      <div className="emoji-grid" ref={grid}>
        {!groups && <p className="muted small">Loading…</p>}
        {results && (results.length ? <div className="emoji-cells">{results.map(cell)}</div> : <p className="muted small">No emoji match "{q}".</p>)}
        {!results && groups && (
          <>
            {recent.length > 0 && (
              <section id="emoji-recent">
                <h4>Recent</h4>
                <div className="emoji-cells">{recent.map((e) => <button key={e} type="button" onClick={(ev) => pick(e, ev.shiftKey)}>{e}</button>)}</div>
              </section>
            )}
            {groups.map((g) => (
              <section key={g.slug} id={`emoji-${g.slug}`}>
                <h4>{g.name}</h4>
                <div className="emoji-cells">{g.emojis.map(cell)}</div>
              </section>
            ))}
          </>
        )}
      </div>
      <div className="emoji-foot muted small">Shift-click adds several · or type <code>:name</code></div>
    </div>
  );
}
