import type { Config } from "../config.js";
import type { DB } from "../db.js";

export interface Ctx {
  db: DB;
  config: Config;
  /** Outgoing HTTP (repo integrations). Tests swap in a fake. */
  fetch?: typeof fetch;
}

export interface User {
  id: string;
  username: string;
  email: string | null;
  display_name: string | null;
  is_admin: number;
  created_at: string;
  last_seen_at: string | null;
  password_hash: string | null;
  disabled_at: string | null;
  /** Tinyauth username linked to this account, when it differs from the Racky username. */
  proxy_username: string | null;
}

/** Who is making a request. scope 'read' tokens cannot change anything. */
export interface Actor {
  user: User;
  scope: "read" | "write";
  via: "proxy" | "token" | "session" | "dev";
}
