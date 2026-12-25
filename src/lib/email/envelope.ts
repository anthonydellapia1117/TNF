// Who a message is addressed to. Two shapes, and only two.
//
// No TNF email has a Bcc (Anthony, 2026-12-25): everyone who gets one is
// visible on To or Cc. There is no bcc field to fill, and buildMime and the
// Gmail transport both refuse one.
//
// Broadcast (one body, many recipients on Cc): To is Anthony and then every
// other owner, one address each, read at send time from the admin-only owners
// table (handed to the command as an export of that table, never from an
// environment variable or a repo file). Cc is the derived recipient list
// minus every address already on To and every owner's alt address, so an
// owner who also holds a block appears once, on To. Anthony's rule, 2026-10-07.
//
// Per-recipient (holder check-in, recruit, T1-T7 replies, the digest, status):
// To is the one recipient. No owner is ever added, and no Cc.
//
// An owner's alt_email is never a recipient of either shape: an owner whose
// second address is a prospect or a holder's still gets one copy, at his
// primary (Anthony, 2026-10-14). MAP's is the one on file since that day.

export interface OwnerAddress {
  code: string;
  email: string | null;
  alt_email: string | null;
}

export interface Envelope {
  to: string[];
  /** The owners on Cc, if any, then the holders, in the order the header is written. */
  cc: string[];
  /** The holders among cc, sorted: what a broadcast's range counts. */
  holders: string[];
}

/** To order: Anthony first, then the order Anthony named them on 2026-10-07, then TJA and DN (2026-10-08); any later code after, by code. */
export const OWNER_ORDER = ["AVD", "RM", "MAP", "JPOD", "GD", "EJD", "NL", "BG", "TJA", "DN"] as const;

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/** Every owner's alt address: never on To, never on Cc. */
export function neverAddressed(owners: OwnerAddress[]): Set<string> {
  return new Set(owners.map((o) => norm(o.alt_email)).filter(Boolean));
}

export interface BroadcastOptions {
  /**
   * A one-time override (Anthony, 2026-10-13, G4): each owner named here has
   * no address and is left off To for this one send. Every owner with no
   * address must be named, a named owner may not have one, and AVD is never
   * left off. The claim before the send writes one audit row per owner left
   * off (admin_email_claim_broadcast). Without it a broadcast refuses, as always.
   */
  omit?: string[];
}

/**
 * Anthony, then each other owner's primary address. Refuses rather than
 * sending short: an owner with no address (every such owner is named, so one
 * refusal says everything that has to be set) unless a one-time override names
 * it, Anthony's row not carrying ADMIN_EMAIL, two owners sharing an address,
 * or a primary that is someone's alt address.
 */
export function broadcastTo(owners: OwnerAddress[], adminEmail: string, opts: BroadcastOptions = {}): string[] {
  const admin = norm(adminEmail);
  if (!admin) throw new Error("broadcast: ADMIN_EMAIL is blank");
  const rank = (code: string) => {
    const i = (OWNER_ORDER as readonly string[]).indexOf(code);
    return i < 0 ? OWNER_ORDER.length : i;
  };
  const rows = [...owners].sort((a, b) => rank(a.code) - rank(b.code) || a.code.localeCompare(b.code));
  const avd = rows.find((o) => o.code === "AVD");
  if (!avd) throw new Error("broadcast: the owners export has no AVD row");
  if (norm(avd.email) !== admin) throw new Error("broadcast: AVD's address on the owners table is not ADMIN_EMAIL");
  const omit = [...new Set((opts.omit ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean))];
  for (const code of omit) {
    const o = rows.find((r) => r.code === code);
    if (!o) throw new Error(`broadcast: the override names ${code}, and there is no owner ${code}`);
    if (code === "AVD") throw new Error("broadcast: AVD is never left off; Anthony is first on To");
    if (norm(o.email)) throw new Error(`broadcast: the override names ${code}, but ${code} has an address; only an owner with none is left off`);
  }
  const missing = rows.filter((o) => !norm(o.email) && !omit.includes(o.code)).map((o) => o.code);
  if (missing.length === 1) {
    throw new Error(`broadcast: owner ${missing[0]} has no address on the owners table; every broadcast refuses until it is set`);
  }
  if (missing.length > 1) {
    throw new Error(`broadcast: owners ${missing.join(", ")} have no address on the owners table; every broadcast refuses until they are set`);
  }
  const never = neverAddressed(owners);
  const to: string[] = [];
  for (const o of rows) {
    if (omit.includes(o.code)) continue;
    const a = norm(o.email);
    if (never.has(a)) throw new Error(`broadcast: owner ${o.code}'s address is an alt address`);
    if (to.includes(a)) throw new Error(`broadcast: owner ${o.code} shares an address with another owner`);
    to.push(a);
  }
  return to;
}

/** The derived list, each address once, sorted, minus who is already on the envelope and every owner's alt. */
function holdersOnCc(owners: OwnerAddress[], derived: string[], on: string[]): string[] {
  const skip = new Set([...on, ...neverAddressed(owners)]);
  return [...new Set(derived.map(norm))].filter((a) => a && !skip.has(a)).sort();
}

export function broadcastEnvelope(
  owners: OwnerAddress[],
  adminEmail: string,
  derived: string[],
  opts: BroadcastOptions = {},
): Envelope {
  const to = broadcastTo(owners, adminEmail, opts);
  const holders = holdersOnCc(owners, derived, to);
  return { to, cc: holders, holders };
}

/**
 * The format email (Anthony, 2026-11-10, Part L): To is Anthony alone, Cc is
 * every other owner's primary, in the To order above, then the derived list
 * minus both and minus every owner's alt. The owners are checked exactly
 * as broadcastTo checks them, the one-time override included.
 */
export function ownersOnCcEnvelope(
  owners: OwnerAddress[],
  adminEmail: string,
  derived: string[],
  opts: BroadcastOptions = {},
): Envelope {
  const all = broadcastTo(owners, adminEmail, opts);
  const admin = norm(adminEmail);
  if (all[0] !== admin) throw new Error("broadcast: Anthony is not first among the owners");
  const holders = holdersOnCc(owners, derived, all);
  return { to: [admin], cc: [...all.slice(1), ...holders], holders };
}

/** The two owners on Cc of the game-day emails, first and in this order (Anthony, 2026-11-23, Part N). */
export const DAY_CC = ["RM", "MAP"] as const;

/**
 * The game-day emails (kickoff, game day, winners; Part N): To Anthony alone,
 * Cc RM, then MAP, then the derived list (every holder's email and cc_email), sorted,
 * minus those three and every owner's alt (holders moved from Bcc to Cc on
 * 2026-12-25). No other owner is on it, unless he holds a block, and then he
 * is on Cc as a holder. DN having no address does not
 * matter here: DN is not on it.
 */
export function dayEnvelope(owners: OwnerAddress[], adminEmail: string, derived: string[]): Envelope {
  const admin = norm(adminEmail);
  if (!admin) throw new Error("game-day email: ADMIN_EMAIL is blank");
  const avd = owners.find((o) => o.code === "AVD");
  if (!avd || norm(avd.email) !== admin) throw new Error("game-day email: AVD's address on the owners table is not ADMIN_EMAIL");
  const ccOwners = DAY_CC.map((code) => {
    const a = norm(owners.find((o) => o.code === code)?.email);
    if (!a) throw new Error(`game-day email: owner ${code} has no address on the owners table; it is Cc ${DAY_CC.join(" and ")}`);
    return a;
  });
  const never = neverAddressed(owners);
  const on = [admin, ...ccOwners];
  if (on.some((a) => never.has(a))) throw new Error("game-day email: an address on To or Cc is an owner's alt");
  if (new Set(on).size !== on.length) throw new Error("game-day email: two of Anthony, RM and MAP share an address");
  const holders = holdersOnCc(owners, derived, on);
  return { to: [admin], cc: [...ccOwners, ...holders], holders };
}

export function perRecipientEnvelope(recipient: string): Envelope {
  const r = norm(recipient);
  if (!r) throw new Error("per-recipient email with no recipient");
  return { to: [r], cc: [], holders: [] };
}
