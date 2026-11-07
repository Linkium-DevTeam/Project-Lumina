import type { UserRow } from "./store/rows.js";

export interface Env {
  Variables: {
    userId: number;
    user: UserRow;
  };
}
