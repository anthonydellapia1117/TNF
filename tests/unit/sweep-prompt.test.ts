import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// docs/SWEEP_PROMPT.md is the source of truth for the one routine that writes,
// so its ordering is behaviour, not prose. These tests exist because the
// ordering has already failed once in production: on 2026-09-08 the sweep
// labelled Tom Nataloni's Venmo thread Pool-TNF-Done and staged a
// payment_candidate row, then never wrote a ledger row. A labelled thread is
// not read again, so block 23 sat reserved for two days with his $500 already
// in Anthony's account. The label was applied before the write it depended on.
const PROMPT = readFileSync(
  join(process.cwd(), "docs/SWEEP_PROMPT.md"),
  "utf8",
);

/** The numbered step a line belongs to, e.g. "6a. ..." -> 6. */
function stepOf(line: string): number | null {
  const m = /^(\d+)[a-z]?\./.exec(line.trim());
  return m ? Number(m[1]) : null;
}

/** The lowest-numbered step whose text matches, or null. */
function firstStepMatching(re: RegExp): number | null {
  let found: number | null = null;
  for (const line of PROMPT.split("\n")) {
    const step = stepOf(line);
    if (step === null || !re.test(line)) continue;
    if (found === null || step < found) found = step;
  }
  return found;
}

describe("sweep prompt: the label never runs before the write", () => {
  it("the Pool-TNF-Done label lives in a later step than staging a row", () => {
    const stage = firstStepMatching(/admin_stage_pending/);
    const label = firstStepMatching(/CLOSE THE LOOP/);
    expect(stage).not.toBeNull();
    expect(label).not.toBeNull();
    expect(label!).toBeGreaterThan(stage!);
  });

  it("the close-the-loop step states the label waits on a committed write", () => {
    const step = PROMPT.split("\n").find((l) => /^6\. /.test(l.trim()));
    expect(step).toBeDefined();
    expect(step!).toMatch(/ONLY AFTER THE WRITE IT DEPENDS ON HAS COMMITTED/);
    expect(step!).toMatch(/LAST step for a thread/);
  });

  it("an uncommitted or failed write leaves the thread unlabelled", () => {
    expect(PROMPT).toMatch(/LEAVE THE THREAD UNLABELLED/);
  });

  it("the earlier steps never label a thread before their own write", () => {
    // 4c stages then labels. It must say the label follows the staging, not
    // precede it. "Then label" with no dependency was the shape that failed.
    const line = PROMPT.split("\n").find((l) => l.trim().startsWith("4c."));
    expect(line).toBeDefined();
    expect(line!).toMatch(/only after that staging has come back successful/);
  });

  it("records the defect so the ordering is not quietly reverted", () => {
    expect(PROMPT).toMatch(/2026-09-08/);
    expect(PROMPT).toMatch(/payment_candidate/);
  });
});

describe("sweep prompt: the kind string is a closed list", () => {
  it("says the list is closed and that staging rejects anything else", () => {
    expect(PROMPT).toMatch(/THE KIND STRING IS A CLOSED LIST/);
    expect(PROMPT).toMatch(/rejects anything not on it/);
  });

  it("forbids the two kinds that must never be staged again", () => {
    expect(PROMPT).toMatch(/NEVER stage "payment_candidate"/);
    expect(PROMPT).toMatch(/NEVER stage "owner_owes_refund"/);
  });
});

describe("sweep prompt: the money scope", () => {
  it("narrows chasing to Anthony's own money", () => {
    expect(PROMPT).toMatch(/Anthony tracks HIS OWN money only/);
    expect(PROMPT).toMatch(/never stage a queue row about it/);
  });

  it("keeps the arithmetic whole-pool", () => {
    expect(PROMPT).toMatch(/never filtered by owner code/);
    expect(PROMPT).toMatch(/what narrows is the chasing, not the arithmetic/);
  });

  it("keeps the AVD move for money that reached Anthony", () => {
    expect(PROMPT).toMatch(/moves that participant to AVD as usual/);
  });
});

/**
 * The mail search. 2a used to find threads by the Pool-TNF label alone, so a
 * participant writing from an address the Gmail filter does not match was
 * invisible to every run - no label, no read, no row. Venmo receipts were
 * already safe because 2b catches them regardless of label; participant mail
 * was not, and that asymmetry was the whole gap. These fail against the
 * label-only wording.
 */
describe("sweep prompt: the mail search is not label-only", () => {
  const stepA = PROMPT.split("\n").find((l) => l.trim().startsWith("2a."));

  it("2a exists and still reads threads in full", () => {
    expect(stepA).toBeDefined();
    expect(stepA!).toMatch(/get_thread/);
  });

  it("2a searches participant addresses, both columns", () => {
    expect(stepA!).toMatch(/participants\.email/);
    expect(stepA!).toMatch(/participants\.cc_email/);
  });

  it("2a does not let the label be the only way in", () => {
    // The regression shape: a 2a that names Label_112 and nothing else.
    expect(stepA!).toMatch(/regardless of subject/);
    expect(stepA!).toMatch(/regardless of label/);
  });

  it("2a reads the address list live rather than carrying a copy", () => {
    expect(stepA!).toMatch(/never hardcode it/);
  });

  it("2a classifies what it newly catches the same as labelled mail", () => {
    expect(stepA!).toMatch(/same actions, same staging kinds/);
  });

  it("2a keeps the season floor on both sources", () => {
    expect(stepA!).toMatch(/2026-08-01/);
    expect(stepA!).toMatch(/0e/);
  });

  // Gmail's label: operator takes the label's NAME. label:Label_112 matches
  // nothing and says nothing, so a run that searched by id saw an empty label
  // door (verified 2026-10-09: by id 0 threads, by name 13). The id is only
  // for adding or removing the label.
  it("2a searches the label by its name, never by its id", () => {
    expect(stepA!).toMatch(/search label:pool-tnf is:unread/);
    expect(stepA!).toMatch(/Never search by the id/);
  });
});

/**
 * The admin claim. is_admin() is true only when the request carries Anthony's
 * email in request.jwt.claims, and the Supabase connector sends none. From the
 * move to this prompt (2026-10-09) every admin_* call the sweep made was
 * refused "not authorized": step 9a could not build the digest, and nothing
 * could be staged, recorded or replied to. Found and fixed 2026-10-13.
 */
describe("sweep prompt: every admin call carries the admin claim", () => {
  const CLAIM = `set_config('request.jwt.claims', '{"email":"anthonydellapia@gmail.com"}', true)`;
  const line = (prefix: string) => PROMPT.split("\n").find((l) => l.trim().startsWith(prefix));

  it("0c sets the claim, in the same call, before any admin_* function", () => {
    const step = line("0c.");
    expect(step).toBeDefined();
    expect(step!).toContain(CLAIM);
    expect(step!).toMatch(/same execute_sql call/);
    expect(step!).toMatch(/not authorized/);
  });

  it("9a builds the digest context in a call that sets it", () => {
    const step = line("9a.");
    expect(step).toBeDefined();
    expect(step!).toContain(CLAIM);
  });
});

// Part L (Anthony, 2026-11-10): a holder asking for fewer blocks after the
// format email is Anthony's call. The sweep stages it and does nothing else:
// no release, no count change, no refund row, no reply. This pins the words
// that make the live routine behave that way, since the file is behaviour.
describe("sweep prompt: 8b, fewer blocks after the format email", () => {
  const item = PROMPT.split("\n").find((l) => l.trim().startsWith("8b.")) ?? "";

  it("exists and covers any message from a holder, in any thread, zero included", () => {
    expect(item).toMatch(/ANY MESSAGE FROM A HOLDER, IN ANY THREAD/);
    expect(item).toMatch(/FEWER blocks/);
    expect(item).toMatch(/ZERO INCLUDED/);
  });

  it("forbids the release, the count change, the refund row and every reply", () => {
    expect(item).toMatch(/NEVER release a block/);
    expect(item).toMatch(/NEVER change blocks_requested/);
    expect(item).toMatch(/NEVER stage "refund_needed"/);
    expect(item).toMatch(/SEND NO REPLY AT ALL, no T4/);
  });

  it("outranks the rules that would otherwise act, 8a and 11 included", () => {
    expect(item).toMatch(/outranks 1b, 5, 8a, 10, 10d, 11b and 11d/);
    const eleven = PROMPT.split("\n").find((l) => /^11\. /.test(l.trim())) ?? "";
    expect(eleven).toMatch(/8a, 8b and 8c still hold/);
  });

  it("stages once, as NEEDS ANTHONY, and labels only after the row is resolved", () => {
    expect(item).toMatch(/Stage ONE "unclassified_mail" row per message/);
    expect(item).toMatch(/NEEDS ANTHONY - fewer blocks \(Part L\)/);
    expect(item).toMatch(/Leave the message unlabelled while its row is open/);
    expect(item).toMatch(/never stage a second row/);
  });

  it("keeps the shared reply thread safe: answer_M only, never over Anthony's drafts", () => {
    expect(item).toMatch(/answer_M only, never a T1-T6 template/);
    expect(item).toMatch(/drafts_to_delete above 0/);
  });
});

// Part M (Anthony, 2026-11-20): any Esgro mail is about all three crew rows,
// their money waits for a DECISION, and the sweep keeps at most one open queue
// row for the crew. Six per-message rows piled up from Oct 26 to Nov 18 before
// this; these pin the words that stop a seventh.
describe("sweep prompt: 8c, Esgro's crew", () => {
  const item = PROMPT.split("\n").find((l) => l.trim().startsWith("8c.")) ?? "";

  it("names the three crew rows as on file, and Nicco as separate", () => {
    expect(item).toMatch(/ALL ON FILE/);
    expect(item).toMatch(/Anthony Esgro \(Scro, blocks 11 and 28\), frank animal \(63 and 80\) and M & M \(70 and 77\)/);
    expect(item).toMatch(/three MAP participant rows/);
    expect(item).toMatch(/Nicco Esgro is a SEPARATE participant/);
    expect(item).toMatch(/covers his own two blocks and nobody else's/);
  });

  it("reads crew mail as about all three rows, and keeps receipts, Nicco and Anthony's own intake out of it", () => {
    expect(item).toMatch(/CREW MAIL is any message, in any thread and from any sender, about the crew/);
    expect(item).toMatch(/It is about all three rows at once/);
    expect(item).toMatch(/however it names them \(full name, Scro, Animal, M&M, Esgro, or their block numbers\)/);
    expect(item).toMatch(/Nicco's mail about his own blocks 15 and 24/);
    expect(item).toMatch(/a Venmo receipt, under 3 whoever sent it/);
    expect(item).toMatch(/every message from Anthony's own address, DECISION TNF:, UPDATE TNF: and NOTE TNF: included \(4 and 1b\)/);
  });

  // Review of PR 41: "recorded" follows each member's live balance, never a
  // constant, so a dropped block or a partial payment cannot keep it alive.
  it("tracks the money per member from the ledger, recorded only by Anthony's DECISION mails", () => {
    expect(item).toMatch(/amount_due_cents minus amount_paid_cents in v_participant_finance is above 0/);
    expect(item).not.toMatch(/150000/);
    expect(item).toMatch(/one per crew member for that member's own balance/);
    expect(item).toMatch(/one Venmo transaction id can sit on only one payment row/);
    expect(item).toMatch(/never record a payment, never promote a block and never reply about the money/);
    expect(item).toMatch(/WHEN NOBODY OWES, this item is done/);
  });

  // Round two of the PR 41 review: a fixed source key lets the open-row unique
  // index refuse a second crew row, where a NULL source never would.
  it("keeps at most one open money row, held to one by the fixed source key crew:esgro", () => {
    expect(item).toMatch(/KEEP AT MOST ONE OPEN QUEUE ROW FOR IT, and the database holds it to one/);
    expect(item).toMatch(/payload crew "esgro"/);
    expect(item).toMatch(/crew mail about the money stages NOTHING more/);
    expect(item).toMatch(/outranks 1c's one row per message, 5, 10c and 11e for it/);
    expect(item).toMatch(/source_message_id = 'crew:esgro'/);
    expect(item).toMatch(/p_source_message_id 'crew:esgro' \(never a Gmail id/);
    expect(item).not.toMatch(/p_source_message_id null/);
    expect(item).toMatch(/amount_cents equal to what they still owe in total/);
    // Money given to Billy counts as Mike's (Anthony, 2026-11-27).
    expect(item).toMatch(/held_by "Mike Pungitore \(MAP\)"/);
    expect(item).not.toMatch(/held_by "Billy Agnes"/);
    expect(item).toMatch(/Never stage one for a message dated before the last crew row was resolved/);
    const eleven = PROMPT.split("\n").find((l) => /^11\. /.test(l.trim())) ?? "";
    expect(eleven).toMatch(/8a, 8b and 8c still hold/);
  });

  it("leaves a waiting money question unlabelled, as 8b does, and never routes around 11g", () => {
    expect(item).toMatch(/stays unlabelled while the crew row is open/);
    expect(item).toMatch(/Label it Pool-TNF-Done once the crew row is resolved, or once Anthony himself has answered that message in its own thread/);
    expect(item).not.toMatch(/11g does not hold it back|exception to 11g/);
  });

  it("sends every other decision through its own step, beside the crew row", () => {
    expect(item).toMatch(/asking for FEWER blocks is 8b's/);
    expect(item).toMatch(/a release asked for by anyone other than the holder, Billy included, is 1e's/);
    expect(item).toMatch(/A message that carries the money and anything else gets no reply while the crew row is open/);
    expect(item).toMatch(/put every other part of it in ONE "unclassified_mail" row for that message/);
  });
});
