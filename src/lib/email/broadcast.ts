// Before a broadcast goes (Anthony, 2026-10-13, G4): print the arithmetic,
// and stop if the holders on Cc are outside the range set for the send, if any
// of them is an owner's address, if the plan carries a Bcc at all (no TNF email
// has one, Anthony, 2026-12-25), or if the plan the database derived (admin_email_broadcast_plan)
// and the envelope this command built are not the same people. The database
// re-checks at claim time (admin_email_claim_broadcast); the two agree on who
// was claimed through envelopeMd5, which both compute the same way.

import { createHash } from "node:crypto";
import type { Envelope, OwnerAddress } from "./envelope.ts";

/** admin_email_broadcast_plan(event_key), exactly as it returns it. */
export interface BroadcastPlan {
  event_key: string;
  /** Active prospect addresses. */
  p: number;
  /** Holder addresses: primary and cc for the recruit broadcast, the same for the format and game-day emails. */
  h: number;
  /** In both. */
  o: number;
  /** Of P and H together, already on To. */
  t: number;
  /** Of the rest, excluded: recruit-excluded, blocklisted, an owner's alt, Anthony's. */
  x: number;
  /** The holders on Cc: P + H - O - T - X. */
  holder_count: number;
  /** Every owner's primary address, any order; Anthony's alone for the format email. */
  to: string[];
  /** The owners on Cc: RM then MAP on a game-day email, every other owner on the format email. */
  cc_owners: string[];
  /** Every holder's email and cc_email, sorted, each once. */
  cc_holders: string[];
  /** cc_owners, then cc_holders. */
  cc: string[];
  /** Always empty; anything in it refuses the send. */
  bcc: string[];
  /** Owners with no address on the owners table. */
  omitted_owners: string[];
}

/** How many holders may be on Cc. */
export interface HolderRange {
  min: number;
  max: number;
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** "P 126 + H 35 - O 32 - T 1 - X 0 = holders on Cc 128" */
export function planArithmetic(p: BroadcastPlan): string {
  return `P ${p.p} + H ${p.h} - O ${p.o} - T ${p.t} - X ${p.x} = holders on Cc ${p.holder_count}`;
}

/**
 * md5 of the sorted To list, a bar, then the sorted Cc list, each comma-joined
 * and lowercased. admin_email_claim_broadcast hashes the same string (sorted
 * with collate "C", which is this byte order; migration 46).
 */
export function envelopeMd5(env: { to: string[]; cc: string[] }): string {
  const line = (xs: string[]) => [...new Set(xs.map(norm))].filter(Boolean).sort().join(",");
  return createHash("md5").update(`${line(env.to)}|${line(env.cc)}`).digest("hex");
}

const sameSet = (a: string[], b: string[]) => {
  const x = new Set(a.map(norm));
  const y = new Set(b.map(norm));
  return x.size === y.size && [...x].every((v) => y.has(v));
};

/** Throws, naming every problem at once, unless the broadcast may go. */
export function checkBroadcast(
  plan: BroadcastPlan,
  env: Envelope,
  owners: OwnerAddress[],
  omit: string[],
  range: HolderRange,
  opts: { ownersAsHolders?: boolean } = {},
): void {
  const problems: string[] = [];
  const sum = plan.p + plan.h - plan.o - plan.t - plan.x;
  // A plan from before migration 46 has no cc_holders: it refuses here too.
  const planHolders = plan.cc_holders ?? [];
  if (sum !== plan.holder_count || planHolders.length !== plan.holder_count) {
    problems.push(`the arithmetic does not add up: ${planArithmetic(plan)}, the sum is ${sum}, the holder list has ${planHolders.length}`);
  }
  if (!Array.isArray(plan.bcc) || plan.bcc.length) problems.push("the plan carries a Bcc; no TNF email has one");
  if (!sameSet(env.holders, planHolders)) problems.push("the envelope's holders differ from the plan's");
  const onCc = new Set(env.cc.map(norm));
  if (onCc.size !== env.cc.length || env.cc.some((a) => env.to.map(norm).includes(norm(a)))) problems.push("an address is on the envelope twice");
  if (env.holders.some((a) => !onCc.has(norm(a)))) problems.push("a holder is not on Cc");
  if (!sameSet(env.to, plan.to)) problems.push("the envelope's To differs from the plan's");
  if (!sameSet(env.cc, plan.cc ?? [])) problems.push("the envelope's Cc differs from the plan's");
  const n = new Set(env.holders.map(norm)).size;
  if (n < range.min || n > range.max) problems.push(`${n} holders on Cc, outside ${range.min} to ${range.max}`);
  // The game-day emails (Part N) carry an owner who holds a block on Cc, as a
  // holder; an owner's alt is never addressed, on any email.
  const ownerAddrs = new Set(owners.flatMap((o) => (opts.ownersAsHolders ? [norm(o.alt_email)] : [norm(o.email), norm(o.alt_email)])).filter(Boolean));
  const ownerAmong = env.holders.map(norm).filter((a) => ownerAddrs.has(a));
  if (ownerAmong.length) problems.push(`${ownerAmong.length} owner address among the holders on Cc`);
  const named = [...new Set(omit.map((c) => c.trim().toUpperCase()).filter(Boolean))].sort();
  const none = [...plan.omitted_owners].sort();
  if (named.join(",") !== none.join(",")) {
    problems.push(`the override names ${named.join(", ") || "none"}; owners with no address: ${none.join(", ") || "none"}`);
  }
  if (problems.length) throw new Error(`broadcast refused: ${problems.join("; ")}`);
}
