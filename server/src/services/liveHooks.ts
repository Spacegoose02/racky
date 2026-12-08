/**
 * Lets sharing and account changes drop live-editing connections without importing live.ts (which imports
 * notes.ts, which imports sharing.ts). live.ts fills these in when it loads.
 */
export const liveHooks = {
  /** Close a user's live connections (to one note, or all of them); they reconnect with fresh access checks. */
  closeUser: (_userId: string, _noteId?: string): void => {},
};
