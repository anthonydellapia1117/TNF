// Event key -> renderer. The key's family decides the words; the database
// context decides every value. A dated key must match the database's own date,
// so a batch pulled on one day cannot be sent on another.

import type { EmailContext, EmailSpec, EventArgs, RenderedEmail } from "./types.ts";
import { render } from "./layout.ts";
import { lintEmail, lintVoice } from "./lint.ts";
import { renderedSha } from "./sha.ts";
import { holderCheckin } from "./events/holder-checkin.ts";
import { recruit } from "./events/recruit.ts";
import { recruitBroadcast, RECRUIT_BROADCAST_KEY } from "./events/recruit-broadcast.ts";
import { reply, REPLY_KEY } from "./events/replies.ts";
import { digest } from "./events/digest.ts";
import { status, STATUS_SUBJECT } from "./events/status.ts";
import { gameDay, GAME_DAY_KEY } from "./events/game-day.ts";
import { gameList, GAME_LIST_KEY } from "./events/game-list.ts";
import { answer, ANSWER_KEY } from "./events/answer.ts";
import { formatChange, FORMAT_CHANGE_KEY } from "./events/format-change.ts";
import { gameday, GAMEDAY_KEY, kickoff, KICKOFF_KEY, winners, WINNERS_KEY } from "./events/day.ts";
import { note, NOTE_KEY } from "./events/note.ts";
import { POOL_SUBJECT } from "./copy.ts";
import { broadcastEnvelope, dayEnvelope, ownersOnCcEnvelope, perRecipientEnvelope, type Envelope, type OwnerAddress } from "./envelope.ts";

type Renderer = (ctx: EmailContext, args: EventArgs) => EmailSpec;

interface Family {
  name: string;
  match: RegExp;
  /** Group 1 of match is a YYYY-MM-DD that must equal common.as_of_et. */
  dated: boolean;
  /** One body to many on Cc, with every owner on To. Everything else is per-recipient. */
  broadcast: boolean;
  /** A broadcast whose owners go on Cc, To Anthony alone (the format email, Part L). */
  ownersOnCc?: boolean;
  /**
   * Set, the family can be rendered and sampled to Anthony but has no
   * envelope, so it cannot be sent or drafted to anyone else.
   */
  off?: string;
  /**
   * The game-day emails (Part N): To Anthony, Cc RM, MAP and holders. An
   * owner who holds a block is on Cc as a holder. The key's date is the game
   * date; kickoff and gameday render only on it, winners on it or the morning
   * after (its last game can end past midnight).
   */
  day?: boolean;
  /** Written in Anthony's reply voice to one person: the voice lint applies. */
  voice?: boolean;
  render: Renderer;
}

/** Why the recruit broadcast has no envelope (Anthony's no-Bcc rule, 2026-12-25). The database refuses its plan and claim too (migration 46). */
export const RECRUIT_BROADCAST_OFF =
  "the recruit broadcast is off since 2026-12-25: no TNF email uses Bcc, and on Cc its prospects would all see each other's addresses";

export const FAMILIES: Family[] = [
  { name: "holder_checkin", match: /^holder_checkin_(\d{4}-\d{2}-\d{2})$/, dated: true, broadcast: false, render: holderCheckin },
  { name: "recruit", match: /^recruit_(\d{4}-\d{2}-\d{2})$/, dated: true, broadcast: false, render: recruit },
  { name: "recruit_broadcast", match: RECRUIT_BROADCAST_KEY, dated: true, broadcast: true, off: RECRUIT_BROADCAST_OFF, render: recruitBroadcast },
  { name: "reply", match: REPLY_KEY, dated: false, broadcast: false, voice: true, render: reply },
  { name: "digest", match: /^digest_(\d{4}-\d{2}-\d{2})$/, dated: true, broadcast: false, render: digest },
  { name: "status", match: /^status_[a-z0-9_-]+$/, dated: false, broadcast: false, render: status },
  { name: "game_day", match: GAME_DAY_KEY, dated: false, broadcast: true, render: gameDay },
  { name: "game_list", match: GAME_LIST_KEY, dated: false, broadcast: false, voice: true, render: gameList },
  { name: "answer", match: ANSWER_KEY, dated: false, broadcast: false, voice: true, render: answer },
  { name: "format_change", match: FORMAT_CHANGE_KEY, dated: true, broadcast: true, ownersOnCc: true, render: formatChange },
  { name: "kickoff", match: KICKOFF_KEY, dated: true, broadcast: true, day: true, render: kickoff },
  { name: "gameday", match: GAMEDAY_KEY, dated: true, broadcast: true, day: true, render: gameday },
  { name: "winners", match: WINNERS_KEY, dated: false, broadcast: true, day: true, render: winners },
  // Part S (Anthony, 2026-11-26): a note to one holder, in his words, dated.
  { name: "note", match: NOTE_KEY, dated: true, broadcast: false, voice: true, render: note },
];

/** The day after a YYYY-MM-DD, as YYYY-MM-DD. */
function nextYmd(ymd: string): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Families that answer one inbound message; the key ends in that message's Gmail id. */
export const REPLY_TO_MESSAGE = /^(?:game_list|answer)_([0-9a-f]+)$/;

/** The fixed start of every subject this module writes. The sweep skips mail whose subject begins with one. */
export const SUBJECT_STEMS = [POOL_SUBJECT, "TNF DIGEST", STATUS_SUBJECT] as const;

export function familyOf(eventKey: string): Family {
  const f = FAMILIES.find((x) => x.match.test(eventKey));
  if (!f) throw new Error(`no email event "${eventKey}"; known: ${FAMILIES.map((x) => x.name).join(", ")}`);
  return f;
}

export interface Rendered {
  spec: EmailSpec;
  email: RenderedEmail;
  sha: string;
  problems: string[];
}

/**
 * One-time early sends (Anthony, 2026-11-24 8:27 AM ET, Part P): an event key
 * that may render on one named ET date besides its own. It expires by itself:
 * the database date is never that day again. Mirrored, key and date, in the
 * database claim's email_day_not_ready (migration 44). Nothing else may go
 * early.
 */
export const EARLY_SENDS: Readonly<Record<string, string>> = Object.freeze({
  "gameday_2026-11-25": "2026-11-24",
});

export function renderEvent(ctx: EmailContext, args: EventArgs = {}): Rendered {
  const f = familyOf(ctx.event_key);
  // A sample is a review copy drafted To Anthony, never sent: it may render
  // before its day (the drafts are staged the night before, Part N).
  if (f.name === "winners" && !ctx.sample) {
    const day = f.match.exec(ctx.event_key)?.[1] ?? "";
    if (ctx.common.as_of_et !== day && ctx.common.as_of_et !== nextYmd(day)) {
      throw new Error(`${ctx.event_key}: the database date is ${ctx.common.as_of_et}; winners render on their game date or the morning after`);
    }
  }
  if (f.dated && !ctx.sample) {
    const day = f.match.exec(ctx.event_key)?.[1];
    const early = f.name === "gameday" && EARLY_SENDS[ctx.event_key] === ctx.common.as_of_et;
    if (day !== ctx.common.as_of_et && !early) {
      throw new Error(`${ctx.event_key}: the database date is ${ctx.common.as_of_et}; a dated event renders only on its own day`);
    }
  }
  const spec = f.render(ctx, args);
  const email = render(spec);
  return { spec, email, sha: renderedSha(email), problems: [...lintEmail(email, { images: (spec.images?.length ?? 0) > 0 }), ...(f.voice ? lintVoice(email) : [])] };
}

/**
 * The envelope for an event: a broadcast gets every owner on To and the
 * derived list, minus To, on Cc, never a Bcc; a per-recipient event gets its one
 * recipient and nothing else, whatever owners are passed.
 */
export function envelopeFor(
  eventKey: string,
  opts: { adminEmail: string; recipient?: string; owners?: OwnerAddress[]; derived?: string[]; omit?: string[] },
): Envelope {
  const f = familyOf(eventKey);
  if (f.off) throw new Error(`${eventKey} refused: ${f.off}`);
  if (f.broadcast) {
    if (!opts.owners) throw new Error(`${eventKey} is a broadcast: it needs the owners table export (--owners)`);
    if (f.day) {
      if (opts.omit?.length) throw new Error(`${eventKey} leaves no owner off: it is To Anthony and Cc RM and MAP only`);
      return dayEnvelope(opts.owners, opts.adminEmail, opts.derived ?? []);
    }
    const build = f.ownersOnCc ? ownersOnCcEnvelope : broadcastEnvelope;
    return build(opts.owners, opts.adminEmail, opts.derived ?? [], { omit: opts.omit });
  }
  if (opts.omit?.length) throw new Error(`${eventKey} is per-recipient: leaving an owner off To applies only to a broadcast`);
  return perRecipientEnvelope(opts.recipient ?? "");
}
