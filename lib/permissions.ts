// Per-module access levels. Pure (no server imports) so client components can use the labels.
import { MODULES, type Action, type Entity } from "./schema";

export type Level = "none" | "view" | "edit" | "full";
export const LEVELS: Level[] = ["none", "view", "edit", "full"];
export const LEVEL_LABELS: Record<Level, string> = {
  none: "No access",
  view: "View only",
  edit: "Create & edit",
  full: "Full (post, approve, cancel, delete)",
};
export type Perms = Record<string, Level>;

/** Modules that get their own access setting. Reports follow the module they belong to. */
export const PERM_MODULES = MODULES.filter((m) => m.key !== "reports");

/** Which module's access is needed to see each report. */
export const REPORT_MODULE: Record<string, string> = {
  "profit-loss": "accounting", "balance-sheet": "accounting", "trial-balance": "accounting",
  "general-ledger": "accounting", "cash-flow": "accounting", "budget-vs-actual": "accounting",
  inventory: "inventory", sales: "sales", receivables: "sales",
  purchases: "procurement", payables: "procurement", outlets: "pos", "sales-tax": "accounting",
};

const rank = (l: Level) => LEVELS.indexOf(l);
const isLevel = (v: unknown): v is Level => typeof v === "string" && (LEVELS as string[]).includes(v);

export function parsePerms(json: unknown): Perms {
  const out: Perms = {};
  try {
    const raw = typeof json === "string" && json ? JSON.parse(json) : {};
    for (const m of PERM_MODULES) out[m.key] = isLevel(raw?.[m.key]) ? raw[m.key] : "none";
  } catch {
    for (const m of PERM_MODULES) out[m.key] = "none";
  }
  return out;
}

export interface Who { role: string; perms: Perms }

export function moduleLevel(u: Who, moduleKey: string): Level {
  if (u.role === "admin") return "full";
  return u.perms[moduleKey] ?? "none";
}

/**
 * Access to a record type: full level from its own module; modules that merely
 * share it (e.g. Items under Sales) give at most "Create & edit".
 */
export function entityLevel(u: Who, e: Entity): Level {
  let best = moduleLevel(u, e.module);
  for (const m of e.also ?? []) {
    const l = moduleLevel(u, m);
    const capped = rank(l) > rank("edit") ? "edit" : l;
    if (rank(capped) > rank(best)) best = capped;
  }
  return best;
}

export const atLeast = (have: Level, need: Level) => rank(have) >= rank(need);
export const canEntity = (u: Who, e: Entity, need: Level) => atLeast(entityLevel(u, e), need);
export const canModule = (u: Who, moduleKey: string, need: Level) => atLeast(moduleLevel(u, moduleKey), need);
export const canReport = (u: Who, reportKey: string) => canModule(u, REPORT_MODULE[reportKey] ?? "accounting", "view");

/** Buttons that only create drafts or move a draft along need "edit"; anything that posts needs "full". */
export const actionNeeds = (a: Action): Level => a.level ?? "full";
