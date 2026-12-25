// G4 (Anthony, 2026-10-13): before a broadcast goes, print the arithmetic,
// and stop if the holders on Cc are outside the range, if any is an owner, or
// if the plan the database derived and the envelope the command built are not
// the same people.

import { describe, expect, it } from "vitest";
import { checkBroadcast, envelopeMd5, planArithmetic, type BroadcastPlan } from "@/lib/email/broadcast";
import type { Envelope, OwnerAddress } from "@/lib/email/envelope";

const OWNERS: OwnerAddress[] = [
  { code: "AVD", email: "avd@tnf.test", alt_email: null },
  { code: "RM", email: "rm@tnf.test", alt_email: "rm-alt@tnf.test" },
  { code: "DN", email: null, alt_email: null },
];
const HOLDERS = Array.from({ length: 5 }, (_, i) => `p${i}@tnf.test`);
const PLAN: BroadcastPlan = {
  event_key: "game_day_g01",
  p: 4, h: 3, o: 1, t: 1, x: 0, holder_count: 5,
  to: ["avd@tnf.test", "rm@tnf.test"],
  cc_owners: [], cc_holders: HOLDERS, cc: HOLDERS,
  bcc: [],
  omitted_owners: ["DN"],
};
const ENV: Envelope = { to: ["avd@tnf.test", "rm@tnf.test"], cc: [...HOLDERS], holders: [...HOLDERS] };
/** The same envelope and plan with other holders. */
const env = (h: string[]): Envelope => ({ ...ENV, cc: h, holders: h });
const plan = (h: string[]): BroadcastPlan => ({ ...PLAN, cc_holders: h, cc: h });
const RANGE = { min: 5, max: 6 };
const check = (p = PLAN, e = ENV, omit = ["DN"], range = RANGE) => () => checkBroadcast(p, e, OWNERS, omit, range);

describe("the broadcast arithmetic", () => {
  it("prints P + H - O - T - X = holders on Cc", () => {
    expect(planArithmetic(PLAN)).toBe("P 4 + H 3 - O 1 - T 1 - X 0 = holders on Cc 5");
  });

  it("passes when the plan and the envelope agree and the holders are inside the range", () => {
    expect(check()).not.toThrow();
  });

  it("refuses arithmetic that does not add up, or a holder list that is not its count", () => {
    expect(check({ ...PLAN, o: 0 })).toThrow(/does not add up/);
    expect(check({ ...PLAN, holder_count: 6 })).toThrow(/does not add up/);
  });

  it("refuses holders outside the range, at either end", () => {
    expect(check(PLAN, ENV, ["DN"], { min: 6, max: 9 })).toThrow(/5 holders on Cc, outside 6 to 9/);
    expect(check(PLAN, ENV, ["DN"], { min: 1, max: 4 })).toThrow(/5 holders on Cc, outside 1 to 4/);
  });

  it("refuses an owner address among the holders, primary or alt", () => {
    for (const a of ["rm-alt@tnf.test", "RM@tnf.test"]) {
      const h = [...HOLDERS.slice(1), a];
      expect(check(plan(h.map((x) => x.toLowerCase())), env(h))).toThrow(/owner address among the holders on Cc/);
    }
  });

  it("refuses a plan that carries a Bcc, and a plan from before migration 46", () => {
    expect(check({ ...PLAN, bcc: ["x@tnf.test"] })).toThrow(/the plan carries a Bcc/);
    const old = { event_key: "game_day_g01", p: 4, h: 3, o: 1, t: 1, x: 0, bcc_count: 5, to: PLAN.to, bcc: HOLDERS, omitted_owners: ["DN"] };
    expect(check(old as unknown as BroadcastPlan)).toThrow(/the plan carries a Bcc/);
    expect(check({ ...old, bcc: [] } as unknown as BroadcastPlan)).toThrow(/does not add up/);
  });

  it("refuses an address that is on the envelope twice, and a holder who is not on Cc", () => {
    expect(check(PLAN, { ...ENV, cc: [...HOLDERS, HOLDERS[0]] })).toThrow(/on the envelope twice/);
    expect(check(PLAN, { ...ENV, cc: [...HOLDERS, "AVD@tnf.test"] })).toThrow(/on the envelope twice/);
    expect(check(PLAN, { ...ENV, cc: HOLDERS.slice(1) })).toThrow(/a holder is not on Cc/);
  });

  it("refuses an envelope that is not the plan's people", () => {
    expect(check(PLAN, env([...HOLDERS.slice(1), "stray@tnf.test"]))).toThrow(/holders differ from the plan/);
    expect(check(PLAN, { ...ENV, to: ["avd@tnf.test"] })).toThrow(/To differs from the plan/);
  });

  it("refuses an override that is not exactly the owners the plan says have no address", () => {
    expect(check(PLAN, ENV, [])).toThrow(/override names none; owners with no address: DN/);
    expect(check(PLAN, ENV, ["DN", "RM"])).toThrow(/override names DN, RM; owners with no address: DN/);
  });
});

describe("the envelope md5", () => {
  it("is order-free and case-free, and changes when anyone changes", () => {
    const a = envelopeMd5(ENV);
    expect(envelopeMd5({ to: [...ENV.to].reverse(), cc: [...ENV.cc].reverse().map((x) => x.toUpperCase()) })).toBe(a);
    expect(envelopeMd5({ ...ENV, cc: [...ENV.cc, "p9@tnf.test"] })).not.toBe(a);
    expect(envelopeMd5({ to: ENV.cc, cc: ENV.to })).not.toBe(a);
    expect(a).toMatch(/^[0-9a-f]{32}$/);
  });

  it("is the md5 of sorted To, a bar, then sorted Cc, comma-joined: what the claim hashes", () => {
    // md5("a@x,b@x|c@x"), computed independently with md5sum. Postgres must
    // produce the same string: the claim sorts with collate "C" for this reason.
    expect(envelopeMd5({ to: ["b@x", "a@x"], cc: ["C@x"] })).toBe("99bd6d5ad0e3b2d5928afb411d0a35e4");
  });
});

describe("the format email's plan check (Part L)", () => {
  const FPLAN: BroadcastPlan = {
    event_key: "format_change_2026-11-10",
    p: 0, h: 6, o: 0, t: 1, x: 0, holder_count: 5,
    to: ["avd@tnf.test"],
    cc_owners: ["rm@tnf.test"], cc_holders: HOLDERS, cc: ["rm@tnf.test", ...HOLDERS],
    bcc: [],
    omitted_owners: ["DN"],
  };
  const FENV: Envelope = { to: ["avd@tnf.test"], cc: ["rm@tnf.test", ...HOLDERS], holders: [...HOLDERS] };

  it("passes when To and Cc are the plan's", () => {
    expect(() => checkBroadcast(FPLAN, FENV, OWNERS, ["DN"], RANGE)).not.toThrow();
  });

  it("refuses a Cc that is not the plan's", () => {
    expect(() => checkBroadcast(FPLAN, { ...FENV, cc: HOLDERS }, OWNERS, ["DN"], RANGE)).toThrow(/Cc differs from the plan/);
    expect(() => checkBroadcast({ ...FPLAN, cc: HOLDERS }, FENV, OWNERS, ["DN"], RANGE)).toThrow(/Cc differs from the plan/);
  });
});
