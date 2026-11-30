/** Emoji data for the picker and :shortcode: suggestions. The data (~40 KB gzipped) loads on first use. */
export interface Emoji { e: string; n: string; s: string; tone: boolean }
export interface EmojiGroup { name: string; slug: string; emojis: Emoji[] }

type Raw = { name: string; slug: string; emojis: { emoji: string; name: string; slug: string; skin_tone_support: boolean; emoji_version: string }[] }[];

let cache: Promise<EmojiGroup[]> | null = null;
export function loadEmoji(): Promise<EmojiGroup[]> {
  cache ??= import("unicode-emoji-json/data-by-group.json").then((m) =>
    ((m.default ?? m) as unknown as Raw)
      .filter((g) => g.slug !== "component")
      .map((g) => ({
        name: g.name,
        slug: g.slug,
        // Emoji 15.0 and older render on current Windows, macOS, Android and Linux fonts.
        emojis: g.emojis.filter((e) => parseFloat(e.emoji_version) <= 15).map((e) => ({ e: e.emoji, n: e.name, s: e.slug, tone: e.skin_tone_support })),
      })),
  );
  return cache;
}

export const TONES = ["", "\u{1F3FB}", "\u{1F3FC}", "\u{1F3FD}", "\u{1F3FE}", "\u{1F3FF}"];
export const getTone = () => Number(localStorage.getItem("racky.emoji.tone") ?? 0) || 0;
export const setTone = (i: number) => localStorage.setItem("racky.emoji.tone", String(i));

/** Add a skin tone after the first character (people and hands). */
export function withTone(em: Emoji, tone = getTone()): string {
  if (!em.tone || !tone) return em.e;
  const [first, ...rest] = [...em.e];
  const tail = rest.join("").replace(/^️/, "");
  return first + TONES[tone] + tail;
}

const RECENT_KEY = "racky.emoji.recent";
export function recentEmoji(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); } catch { return []; }
}
export function rememberEmoji(e: string) {
  localStorage.setItem(RECENT_KEY, JSON.stringify([e, ...recentEmoji().filter((x) => x !== e)].slice(0, 32)));
}

/** Every word must match the start of a word in the name (or the shortcode). */
export function searchEmoji(groups: EmojiGroup[], q: string, limit = 120): Emoji[] {
  const words = q.toLowerCase().replace(/[:_]/g, " ").split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: { em: Emoji; score: number }[] = [];
  for (const g of groups)
    for (const em of g.emojis) {
      const parts = em.n.toLowerCase().split(/[\s_-]+/);
      if (!words.every((w) => parts.some((p) => p.startsWith(w)))) continue;
      const score = (em.s === words.join("_") ? 0 : em.s.startsWith(words[0]!) ? 1 : 2) + em.n.length / 100;
      hits.push({ em, score });
    }
  return hits.sort((a, b) => a.score - b.score).slice(0, limit).map((h) => h.em);
}
