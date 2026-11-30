import { lazy, Suspense, useCallback, useState, type RefObject } from "react";
import { Icon } from "./Icon";

const EmojiPicker = lazy(() => import("./EmojiPicker"));

/** Insert text at the cursor of a textarea and keep the cursor after it. */
export function insertAtCursor(el: HTMLTextAreaElement | null, value: string, text: string, setValue: (v: string) => void) {
  const start = el?.selectionStart ?? value.length;
  const end = el?.selectionEnd ?? value.length;
  setValue(value.slice(0, start) + text + value.slice(end));
  requestAnimationFrame(() => {
    if (!el) return;
    el.focus();
    el.setSelectionRange(start + text.length, start + text.length);
  });
}

/** Smiley button that opens the emoji picker and inserts the pick into a textarea. */
export function EmojiButton({ target, value, onChange, align = "left" }: { target: RefObject<HTMLTextAreaElement | null>; value: string; onChange: (v: string) => void; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  // Remember the cursor: clicking the picker takes focus away from the textarea.
  const [sel, setSel] = useState<[number, number] | null>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <span className={`emoji-anchor ${align}`}>
      <button type="button" className={`icon-btn ${open ? "on" : ""}`} title="Emoji" aria-label="Emoji"
        onMouseDown={() => { const el = target.current; if (el) setSel([el.selectionStart, el.selectionEnd]); }}
        onClick={() => setOpen(!open)}><Icon name="smile" /></button>
      {open && (
        <Suspense fallback={<div className="emoji-picker"><p className="muted small">Loading…</p></div>}>
          <EmojiPicker
            onClose={close}
            onPick={(e) => {
              const el = target.current;
              if (el && sel) el.setSelectionRange(sel[0], sel[1]);
              insertAtCursor(el, value, e, onChange);
              if (sel) setSel([sel[0] + e.length, sel[0] + e.length]);
            }}
          />
        </Suspense>
      )}
    </span>
  );
}
