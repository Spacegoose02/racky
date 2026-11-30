import { useEffect, useRef, useState } from "react";
import { api, attachmentMarkdown, type Attachment } from "../api";
import { Icon } from "./Icon";

/** Does this server turn speech into text? Asked once per page load. */
let transcribing: Promise<boolean> | null = null;
export const canTranscribe = () => (transcribing ??= api.capture().then((c) => c.transcription).catch(() => false));

const TYPES: [string, string][] = [
  ["audio/webm;codecs=opus", "weba"],
  ["audio/webm", "weba"],
  ["audio/ogg;codecs=opus", "ogg"],
  ["audio/mp4", "m4a"],
];

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};

/**
 * Record a voice note: click to start, click again to stop. The recording is uploaded and
 * inserted as an audio player; when the server has a transcription service, the words follow it.
 */
export function VoiceButton({ noteId, onInsert, onError }: { noteId?: string; onInsert: (markdown: string) => void; onError: (msg: string) => void }) {
  const [state, setState] = useState<"idle" | "recording" | "saving" | "transcribing">("idle");
  const [secs, setSecs] = useState(0);
  const rec = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(() => () => { rec.current?.stream.getTracks().forEach((t) => t.stop()); if (timer.current) clearInterval(timer.current); }, []);

  if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return null;

  const finish = async (blob: Blob, ext: string) => {
    setState("saving");
    let att: Attachment;
    try {
      att = await api.upload(new File([blob], `voice-${stamp()}.${ext}`, { type: blob.type.split(";")[0] || "audio/webm" }), noteId);
    } catch (e) {
      onError(`Voice note not saved: ${(e as Error).message}`);
      setState("idle");
      return;
    }
    onInsert(attachmentMarkdown(att));
    if (await canTranscribe()) {
      setState("transcribing");
      try {
        const text = await api.transcribe(att.id);
        if (text) onInsert(text);
      } catch (e) {
        onError(`Couldn't transcribe it: ${(e as Error).message}`);
      }
    }
    setState("idle");
  };

  const start = async () => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      onError("Racky can't use the microphone. Allow it for this site and try again.");
      return;
    }
    const [type, ext] = TYPES.find(([t]) => MediaRecorder.isTypeSupported(t)) ?? ["", "weba"];
    const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    const chunks: Blob[] = [];
    r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      if (timer.current) clearInterval(timer.current);
      const blob = new Blob(chunks, { type: r.mimeType || type || "audio/webm" });
      if (blob.size) void finish(blob, ext);
      else setState("idle");
    };
    rec.current = r;
    r.start(1000);
    setSecs(0);
    timer.current = window.setInterval(() => setSecs((s) => s + 1), 1000);
    setState("recording");
  };

  const stop = () => rec.current?.state === "recording" && rec.current.stop();

  if (state === "recording")
    return (
      <button className="icon-btn recording" title="Stop recording" onClick={stop}>
        <Icon name="stop" /> <span className="small">{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}</span>
      </button>
    );
  if (state !== "idle") return <span className="muted small">{state === "saving" ? "Saving voice note…" : "Transcribing…"}</span>;
  return <button className="icon-btn" title="Record a voice note" onClick={start}><Icon name="mic" /></button>;
}

/** Add a block of text at the end of a note, with a blank line before it. */
export const appendBlock = (cur: string, add: string) => (cur.trim() ? cur.replace(/\s*$/, "\n\n") : "") + add;
