import { z } from "zod";
import Anthropic from "@anthropic-ai/sdk";
import type { Actor, Ctx } from "./context.js";
import { HttpError } from "../util.js";
import { READABLE_NOTE_SQL, readableNoteBinds, requireNotebook } from "./notebooks.js";
import { putSetting, setting } from "./capture.js";

/**
 * Ask your notes: a question goes in, Racky finds the notes (and file text) that look relevant,
 * hands them to a language model as documents, and streams back an answer with citations that
 * point at the notes. Admins pick the model in Settings:
 *  - "anthropic": Claude through the Anthropic API, with its built-in document citations.
 *  - "openai": any OpenAI-compatible chat endpoint (Ollama, LM Studio, llama.cpp, vLLM, OpenRouter...),
 *    which is asked to cite sources as [n].
 * Nothing is sent anywhere until an admin sets this up. Encrypted notebooks are never included.
 */

// ---- Settings ----

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
type Effort = (typeof EFFORTS)[number];

export function aiConfig(ctx: Ctx) {
  const provider = (setting(ctx, "ai_provider") ?? process.env.RACKY_AI_PROVIDER ?? (process.env.ANTHROPIC_API_KEY ? "anthropic" : "")) as "" | "anthropic" | "openai";
  const key = setting(ctx, "ai_key") ?? process.env.RACKY_AI_KEY ?? (provider === "anthropic" ? process.env.ANTHROPIC_API_KEY ?? "" : "");
  const url = (setting(ctx, "ai_url") ?? process.env.RACKY_AI_URL ?? "").replace(/\/+$/, "");
  const model = setting(ctx, "ai_model") ?? process.env.RACKY_AI_MODEL ?? (provider === "anthropic" ? DEFAULT_ANTHROPIC_MODEL : "");
  const effort = (setting(ctx, "ai_effort") ?? process.env.RACKY_AI_EFFORT ?? "") as Effort | "";
  return { provider, key, url, model, effort };
}

export function aiEnabled(ctx: Ctx) {
  const c = aiConfig(ctx);
  if (c.provider === "anthropic") return !!c.key;
  if (c.provider === "openai") return !!c.url && !!c.model;
  return false;
}

export function aiSettings(ctx: Ctx) {
  const c = aiConfig(ctx);
  return { provider: c.provider, url: c.url, model: c.model, effort: c.effort, hasKey: !!c.key, enabled: aiEnabled(ctx) };
}

export const AiInput = z.object({
  provider: z.enum(["", "anthropic", "openai"]).optional(),
  url: z.string().trim().max(500).refine((u) => u === "" || /^https?:\/\//.test(u), "use an http(s) address, e.g. http://localhost:11434/v1").optional(),
  key: z.string().trim().max(500).nullable().optional(),
  model: z.string().trim().max(100).optional(),
  effort: z.enum(["", ...EFFORTS]).optional(),
});

export function updateAi(ctx: Ctx, input: z.infer<typeof AiInput>) {
  if (input.provider !== undefined) putSetting(ctx, "ai_provider", input.provider);
  if (input.url !== undefined) putSetting(ctx, "ai_url", input.url);
  if (input.key !== undefined) putSetting(ctx, "ai_key", input.key);
  if (input.model !== undefined) putSetting(ctx, "ai_model", input.model);
  if (input.effort !== undefined) putSetting(ctx, "ai_effort", input.effort);
  return aiSettings(ctx);
}

// ---- Finding the notes to answer from ----

const STOP = new Set(
  ("a an the and or but if of to in on at by for with from as is are was were be been being do does did have has had " +
    "i me my we our you your he she it its they them their this that these those what which who whom whose when where why how " +
    "can could should would will shall may might must not no yes so than then there here about into over under again all any " +
    "some more most other such only own same too very just also up down out off s t don isn aren wasn weren tell show find " +
    "give list explain describe say said get got know please notes note my")
    .split(/\s+/),
);

/** The words worth searching for. Keeps numbers and words of 2+ letters, drops filler. */
export function keywords(text: string): string[] {
  const words = text.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}][\p{L}\p{N}_'-]*/gu) ?? [];
  const out: string[] = [];
  for (const w0 of words) {
    const w = w0.replace(/['-]+$/g, "").replace(/'s$/, "");
    if (w.length < 2 || STOP.has(w) || out.includes(w)) continue;
    out.push(w);
    if (out.length >= 16) break;
  }
  return out;
}

export interface Source {
  n: number;
  noteId: string;
  notebookId: string;
  title: string;
  kind: string;
  updatedAt: string;
  file?: { id: string; filename: string };
  /** The text the model sees. Not sent to the browser. */
  text: string;
}

const PER_DOC = 12_000;
const TOTAL = 60_000;

/** Cut a long text down to the parts around the search words, so the useful bits fit. */
export function excerpt(text: string, words: string[], max = PER_DOC): string {
  if (text.length <= max) return text;
  const lower = text.toLowerCase();
  const hits: number[] = [];
  for (const w of words) {
    let i = lower.indexOf(w);
    while (i >= 0 && hits.length < 60) {
      hits.push(i);
      i = lower.indexOf(w, i + w.length);
    }
  }
  if (!hits.length) return text.slice(0, max) + "\n…";
  hits.sort((a, b) => a - b);
  // Windows of ~1500 chars around the hits, merged, until the budget runs out. Always keep the start.
  const win = 1500;
  const ranges: [number, number][] = [[0, Math.min(1000, text.length)]];
  for (const h of hits) {
    const s = Math.max(0, h - win / 2), e = Math.min(text.length, h + win / 2);
    const last = ranges[ranges.length - 1]!;
    if (s <= last[1]) last[1] = Math.max(last[1], e);
    else ranges.push([s, e]);
  }
  let out = "", used = 0;
  for (const [s, e] of ranges) {
    const piece = text.slice(s, e);
    if (used + piece.length > max) {
      out += (s > 0 ? "\n…\n" : "") + piece.slice(0, Math.max(0, max - used));
      break;
    }
    out += (s > 0 ? "\n…\n" : "") + piece;
    used += piece.length;
  }
  return out + "\n…";
}

interface Row { id: string; notebook_id: string; title: string; content: string; kind: string; updated_at: string }

/** The notes (and attached files) this person can read that best match the question. */
export function findSources(ctx: Ctx, actor: Actor, question: string, opts: { notebookId?: string; noteIds?: string[]; limit?: number } = {}): Source[] {
  const words = keywords(question);
  const where = [READABLE_NOTE_SQL(), "n.deleted_at IS NULL", "n.notebook_id NOT IN (SELECT id FROM notebooks WHERE encryption IS NOT NULL)"];
  const binds: unknown[] = [...readableNoteBinds(actor)];
  if (opts.notebookId) {
    where.push("n.notebook_id = ?");
    binds.push(requireNotebook(ctx, actor, opts.notebookId, "read").nb.id);
  }
  const limit = opts.limit ?? 10;
  const picked: Omit<Source, "n">[] = [];
  const seen = new Set<string>();

  // Notes the person pointed at come first, whatever the search says.
  for (const id of (opts.noteIds ?? []).slice(0, 5)) {
    const r = ctx.db.prepare(`SELECT n.* FROM notes n WHERE n.id = ? AND ${where.join(" AND ")}`).get(id, ...binds) as Row | undefined;
    if (r && !seen.has(r.id)) {
      seen.add(r.id);
      picked.push({ noteId: r.id, notebookId: r.notebook_id, title: r.title || "Untitled", kind: r.kind, updatedAt: r.updated_at, text: excerpt(r.content, words) });
    }
  }

  if (words.length) {
    // Any of the words, best matches first (bm25 already rewards notes that have more of them).
    const match = words.map((w) => `"${w.replace(/"/g, "")}"*`).join(" OR ");
    const rows = ctx.db
      .prepare(
        `SELECT n.*, bm25(notes_fts, 5.0, 1.0) AS rank FROM notes_fts JOIN notes n ON n.rowid = notes_fts.rowid
         WHERE notes_fts MATCH ? AND ${where.join(" AND ")} ORDER BY rank LIMIT ?`,
      )
      .all(match, ...binds, limit) as (Row & { rank: number })[];
    const files = ctx.db
      .prepare(
        `SELECT n.*, a.id AS file_id, a.filename AS file_name, attachment_fts.body AS body, bm25(attachment_fts, 3.0, 1.0) AS rank
         FROM attachment_fts JOIN attachments a ON a.id = attachment_fts.attachment_id JOIN notes n ON n.id = a.note_id
         WHERE attachment_fts MATCH ? AND ${where.join(" AND ")} ORDER BY rank LIMIT ?`,
      )
      .all(match, ...binds, Math.ceil(limit / 2)) as (Row & { rank: number; file_id: string; file_name: string; body: string })[];
    // Interleave by rank so a strong file hit isn't crowded out by weak note hits.
    const all = [
      ...rows.map((r) => ({ r, rank: r.rank, file: undefined as undefined | { id: string; filename: string; body: string } })),
      ...files.map((r) => ({ r, rank: r.rank, file: { id: r.file_id, filename: r.file_name, body: r.body } })),
    ].sort((a, b) => a.rank - b.rank);
    for (const { r, file } of all) {
      const key = file ? `f:${file.id}` : r.id;
      if (seen.has(key) || picked.length >= limit) continue;
      seen.add(key);
      picked.push(
        file
          ? { noteId: r.id, notebookId: r.notebook_id, title: `${r.title || "Untitled"} › ${file.filename}`, kind: r.kind, updatedAt: r.updated_at, file: { id: file.id, filename: file.filename }, text: excerpt(file.body, words) }
          : { noteId: r.id, notebookId: r.notebook_id, title: r.title || "Untitled", kind: r.kind, updatedAt: r.updated_at, text: excerpt(r.content, words) },
      );
    }
  }

  // Stay inside the overall budget: later (weaker) sources get trimmed, then dropped.
  const out: Source[] = [];
  let used = 0;
  for (const s of picked) {
    const room = TOTAL - used;
    if (room < 500) break;
    const text = s.text.length > room ? s.text.slice(0, room) + "\n…" : s.text;
    used += text.length;
    out.push({ ...s, text: text.trim() || "(empty)", n: out.length + 1 });
  }
  return out;
}

export const sourceView = (s: Source) => ({ n: s.n, noteId: s.noteId, notebookId: s.notebookId, title: s.title, kind: s.kind, updatedAt: s.updatedAt, file: s.file });

// ---- Asking ----

export const AskInput = z.object({
  question: z.string().trim().min(1, "ask something").max(4000),
  notebookId: z.string().max(200).optional(),
  noteIds: z.array(z.string().max(100)).max(5).optional(),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(20_000) }))
    .max(20)
    .optional(),
});
export type AskInputT = z.infer<typeof AskInput>;

export type AskEvent =
  | { type: "sources"; sources: ReturnType<typeof sourceView>[] }
  | { type: "text"; text: string }
  | { type: "cite"; n: number; quote: string }
  | { type: "done"; stopReason: string | null; model: string }
  | { type: "error"; code: string; message: string };

const SYSTEM = (who: string, today: string) =>
  `You answer questions about ${who}'s own notes in Racky, a personal notebook app. Today is ${today}.
Answer only from the documents provided, which are the notes that matched the question. Cite the notes you rely on.
If the notes don't contain the answer, say so plainly and briefly, and mention what the notes do cover if that helps. Don't make things up or fill gaps from general knowledge without saying that you are doing so.
Keep answers short and direct. Use Markdown for lists and code when useful.`;

const OPENAI_CITE = `
The documents are numbered. After each sentence that uses a document, cite it with its number in square brackets, like [1] or [2][3]. Only cite numbers that exist.`;

/** Runs the question and yields events as the answer streams in. */
export async function* ask(ctx: Ctx, actor: Actor, input: AskInputT, signal?: AbortSignal): AsyncGenerator<AskEvent> {
  const c = aiConfig(ctx);
  if (!aiEnabled(ctx)) throw new HttpError(409, "not_configured", "Ask isn't set up yet. An admin can turn it on in Settings > AI.");
  const lastUser = [...(input.history ?? [])].reverse().find((h) => h.role === "user")?.content ?? "";
  let sources = findSources(ctx, actor, input.question, { notebookId: input.notebookId, noteIds: input.noteIds });
  // A follow-up like "and when was that?" has few words of its own; lean on the previous question.
  if (sources.length < 3 && lastUser) {
    const more = findSources(ctx, actor, `${input.question} ${lastUser}`, { notebookId: input.notebookId, noteIds: input.noteIds });
    const have = new Set(sources.map((s) => s.noteId + (s.file?.id ?? "")));
    sources = [...sources, ...more.filter((s) => !have.has(s.noteId + (s.file?.id ?? "")))].slice(0, 10).map((s, i) => ({ ...s, n: i + 1 }));
  }
  yield { type: "sources", sources: sources.map(sourceView) };

  const who = actor.user.display_name || actor.user.username;
  const today = new Date().toISOString().slice(0, 10);
  const history = (input.history ?? []).filter((h) => h.content.trim());
  if (c.provider === "anthropic") yield* askAnthropic(c, SYSTEM(who, today), history, input.question, sources, signal);
  else yield* askOpenAi(c, SYSTEM(who, today) + OPENAI_CITE, history, input.question, sources, signal);
}

type Cfg = ReturnType<typeof aiConfig>;
type Turn = { role: "user" | "assistant"; content: string };

async function* askAnthropic(c: Cfg, system: string, history: Turn[], question: string, sources: Source[], signal?: AbortSignal): AsyncGenerator<AskEvent> {
  const client = new Anthropic({ apiKey: c.key, ...(c.url ? { baseURL: c.url } : {}), maxRetries: 2 });
  const docs: Anthropic.Beta.BetaContentBlockParam[] = sources.map((s) => ({
    type: "document",
    source: { type: "text", media_type: "text/plain", data: s.text },
    title: s.title,
    context: `Racky ${s.file ? "file attached to a note" : s.kind}, last changed ${s.updatedAt.slice(0, 10)}`,
    citations: { enabled: true },
  }));
  type Msg = { role: "user" | "assistant"; content: Anthropic.Beta.BetaContentBlockParam[] };
  const messages: Msg[] = [
    ...history.map((h): Msg => ({ role: h.role, content: [{ type: "text", text: h.content }] })),
    {
      role: "user",
      content: [...docs, { type: "text", text: sources.length ? question : `${question}\n\n(No notes matched this question.)` }],
    },
  ];
  // Merge back-to-back turns of the same role (the API wants them alternating, starting with user).
  const merged: Msg[] = [];
  for (const m of messages) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === m.role) prev.content.push(...m.content);
    else merged.push({ role: m.role, content: [...m.content] });
  }
  while (merged[0]?.role === "assistant") merged.shift();

  const model = c.model || DEFAULT_ANTHROPIC_MODEL;
  try {
    const stream = client.beta.messages.stream(
      {
        model,
        max_tokens: 16_000,
        system,
        messages: merged,
        ...(c.effort ? { output_config: { effort: c.effort } } : {}),
        // If the model declines, let the API retry on its default substitute model.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      },
      { signal },
    );
    let pending: { n: number; quote: string }[] = [];
    let inText = false;
    for await (const ev of stream) {
      if (ev.type === "content_block_start") {
        inText = ev.content_block.type === "text";
        pending = [];
      } else if (ev.type === "content_block_delta") {
        if (ev.delta.type === "text_delta") yield { type: "text", text: ev.delta.text };
        else if (ev.delta.type === "citations_delta") {
          const cit = ev.delta.citation as { document_index?: number; cited_text?: string };
          if (typeof cit.document_index === "number") pending.push({ n: cit.document_index + 1, quote: cit.cited_text ?? "" });
        }
      } else if (ev.type === "content_block_stop" && inText) {
        // Citations go at the end of the sentence they belong to.
        const done = new Set<number>();
        for (const p of pending) {
          if (done.has(p.n)) continue;
          done.add(p.n);
          yield { type: "cite", n: p.n, quote: p.quote };
        }
        pending = [];
        inText = false;
      }
    }
    const final = await stream.finalMessage();
    if (final.stop_reason === "refusal") {
      yield { type: "error", code: "refused", message: "The model declined to answer this one." };
      return;
    }
    yield { type: "done", stopReason: final.stop_reason, model: final.model };
  } catch (e) {
    yield { type: "error", ...describeAnthropicError(e) };
  }
}

export function describeAnthropicError(e: unknown): { code: string; message: string } {
  if (e instanceof Anthropic.AuthenticationError) return { code: "auth", message: "The Anthropic API key was refused. An admin can update it in Settings > AI." };
  if (e instanceof Anthropic.PermissionDeniedError) return { code: "forbidden", message: "This API key can't use that model." };
  if (e instanceof Anthropic.NotFoundError) return { code: "model", message: "That model wasn't found. Check the model name in Settings > AI." };
  if (e instanceof Anthropic.RateLimitError) return { code: "rate_limited", message: "Too many questions right now. Try again in a minute." };
  if (e instanceof Anthropic.APIUserAbortError) return { code: "aborted", message: "Stopped." };
  if (e instanceof Anthropic.APIConnectionError) return { code: "unreachable", message: "Couldn't reach the Anthropic API." };
  if (e instanceof Anthropic.APIError) return { code: "api_error", message: `The model service said ${e.status ?? "?"}: ${e.message.slice(0, 300)}` };
  return { code: "error", message: e instanceof Error ? e.message : String(e) };
}

async function* askOpenAi(c: Cfg, system: string, history: Turn[], question: string, sources: Source[], signal?: AbortSignal): AsyncGenerator<AskEvent> {
  const docs = sources.map((s) => `<document n="${s.n}" title="${s.title.replace(/"/g, "'")}">\n${s.text}\n</document>`).join("\n\n");
  const messages = [
    { role: "system", content: system },
    ...history.map((h) => ({ role: h.role, content: h.content })),
    { role: "user", content: `${docs || "(No notes matched this question.)"}\n\nQuestion: ${question}` },
  ];
  let res: Response;
  try {
    res = await fetch(`${c.url}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(c.key ? { authorization: `Bearer ${c.key}` } : {}) },
      body: JSON.stringify({ model: c.model, messages, stream: true }),
      signal,
    });
  } catch (e) {
    yield { type: "error", code: "unreachable", message: `Couldn't reach ${c.url}: ${e instanceof Error ? e.message : e}` };
    return;
  }
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    yield { type: "error", code: "api_error", message: `The model service said ${res.status}: ${text.slice(0, 300)}` };
    return;
  }
  const dec = new TextDecoder();
  let buf = "", finish: string | null = null, model = c.model;
  // Turn "[2]" in the text into cite events, so the browser treats both providers the same way.
  let carry = "";
  const flush = function* (text: string, end = false): Generator<AskEvent> {
    carry += text;
    const re = /\[(\d{1,2})\]/g;
    let last = 0, m: RegExpExecArray | null;
    while ((m = re.exec(carry))) {
      const n = Number(m[1]);
      if (m.index > last) yield { type: "text", text: carry.slice(last, m.index) };
      if (n >= 1 && n <= sources.length) yield { type: "cite", n, quote: "" };
      else yield { type: "text", text: m[0] };
      last = re.lastIndex;
    }
    carry = carry.slice(last);
    // Hold back a possible half-written "[12" at the end, unless the answer is over.
    const open = end ? -1 : carry.search(/\[\d{0,2}$/);
    if (open < 0) {
      if (carry) yield { type: "text", text: carry };
      carry = "";
    } else if (open > 0) {
      yield { type: "text", text: carry.slice(0, open) };
      carry = carry.slice(open);
    }
  };
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buf += dec.decode(chunk, { stream: true });
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") continue;
        let j: { model?: string; choices?: { delta?: { content?: string }; finish_reason?: string | null }[] };
        try { j = JSON.parse(data); } catch { continue; }
        if (j.model) model = j.model;
        const ch = j.choices?.[0];
        if (ch?.delta?.content) yield* flush(ch.delta.content);
        if (ch?.finish_reason) finish = ch.finish_reason;
      }
    }
    yield* flush("", true);
  } catch (e) {
    yield { type: "error", code: signal?.aborted ? "aborted" : "error", message: signal?.aborted ? "Stopped." : String(e) };
    return;
  }
  yield { type: "done", stopReason: finish, model };
}
