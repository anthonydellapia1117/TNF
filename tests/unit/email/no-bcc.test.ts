// No TNF email has a Bcc (Anthony, 2026-12-25): everyone on it is visible.
//
// This builds the message for every email family there is, exactly as the
// commands do, and reads the headers back. A family added later is covered
// without touching this file, or fails for want of a key.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { OwnerAddress } from "@/lib/email/envelope";
import { assertNoBcc, buildMime, type MimeMessage } from "@/lib/email/mime";
import { envelopeFor, FAMILIES } from "@/lib/email/registry";

const ADMIN = "avd@tnf.test";
const OWNERS: OwnerAddress[] = [
  { code: "AVD", email: ADMIN, alt_email: null },
  { code: "RM", email: "rm@tnf.test", alt_email: null },
  { code: "MAP", email: "map@tnf.test", alt_email: "map-alt@tnf.test" },
  { code: "GD", email: "gd@tnf.test", alt_email: null },
];
const HOLDERS = Array.from({ length: 36 }, (_, i) => `h${String(i).padStart(2, "0")}@tnf.test`);
const KEY: Record<string, string> = {
  holder_checkin: "holder_checkin_2026-12-25",
  recruit: "recruit_2026-12-25",
  recruit_broadcast: "recruit_broadcast_2026-12-25",
  reply: "reply_t3_abc123",
  digest: "digest_2026-12-25",
  status: "status_2026-12-25",
  game_day: "game_day_g07",
  game_list: "game_list_1a116ebc30d629eb",
  answer: "answer_1a116ebc30d629eb",
  format_change: "format_change_2026-12-25",
  kickoff: "kickoff_2026-12-25",
  gameday: "gameday_2026-12-25",
  winners: "winners_2026-12-25",
  note: "note_2026-12-25_holder",
};
const email = { subject: "TNF", text: "x\n", html: "<p>x</p>" };

/** The header names and the addresses on them, unfolded. */
function headers(raw: string): Map<string, string[]> {
  const head = raw.slice(0, raw.indexOf("\r\n\r\n")).replace(/\r\n[ \t]+/g, " ");
  return new Map(head.split("\r\n").map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 1).split(",").map((s) => s.trim())]));
}

const build = (key: string) => {
  const env = envelopeFor(key, { adminEmail: ADMIN, owners: OWNERS, derived: [...HOLDERS, "map-alt@tnf.test", "rm@tnf.test"], recipient: "h00@tnf.test" });
  return { env, h: headers(buildMime({ from: ADMIN, to: env.to, cc: env.cc, email }).toString("utf8")) };
};

describe("no TNF email has a Bcc", () => {
  for (const f of FAMILIES) {
    if (f.off) {
      it(`${f.name} has no envelope at all: it refuses rather than use Bcc or show prospects to each other`, () => {
        expect(() => build(KEY[f.name])).toThrow(/off since 2026-12-25/);
      });
      continue;
    }
    it(`${f.name}: every address is on To or Cc, once, and there is no Bcc`, () => {
      const { env, h } = build(KEY[f.name] ?? `no sample key for ${f.name}`);
      expect(Object.keys(env).sort()).toEqual(["cc", "holders", "to"]);
      expect([...h.keys()].filter((k) => k.includes("bcc"))).toEqual([]);
      const visible = [...(h.get("to") ?? []), ...(h.get("cc") ?? [])];
      expect(visible).toEqual([...env.to, ...env.cc]);
      expect(new Set(visible).size).toBe(visible.length);
      expect(visible).not.toContain("map-alt@tnf.test");
      if (f.broadcast) for (const a of HOLDERS) expect(visible).toContain(a);
      else expect(visible).toEqual(["h00@tnf.test"]);
    });
  }

  it("the only family that is off is the recruit broadcast", () => {
    expect(FAMILIES.filter((f) => f.off).map((f) => f.name)).toEqual(["recruit_broadcast"]);
  });

  it("a day email is To 1, Cc Ron, Mike, then the 36 holders sorted: 39 people", () => {
    for (const k of [KEY.kickoff, KEY.gameday, KEY.winners]) {
      const { h } = build(k);
      expect(h.get("to")).toEqual([ADMIN]);
      expect(h.get("cc")).toEqual(["rm@tnf.test", "map@tnf.test", ...HOLDERS]);
      expect(h.get("cc")).toHaveLength(38);
    }
  });
});

describe("a Bcc cannot be written", () => {
  it("buildMime refuses the field, whatever is in it, since the scripts run without type checks", () => {
    for (const bcc of [["x@tnf.test"], [], undefined]) {
      expect(() => buildMime({ from: ADMIN, to: [ADMIN], email, bcc } as MimeMessage)).toThrow(/never has a Bcc/);
    }
    expect(() => buildMime({ from: ADMIN, to: [ADMIN], email, headers: { Bcc: "x@tnf.test" } })).toThrow(/carries a Bcc/);
  });

  it("assertNoBcc reads the header block only, in any case", () => {
    expect(() => assertNoBcc("To: a@tnf.test\r\nbCC: x@tnf.test\r\n\r\nhi")).toThrow(/carries a Bcc/);
    expect(() => assertNoBcc("Bcc: x@tnf.test")).toThrow(/carries a Bcc/);
    expect(() => assertNoBcc("To: a@tnf.test\r\n\r\nBcc: in the body")).not.toThrow();
  });

  it("both ways out to Gmail check the bytes first", () => {
    const src = readFileSync(join(__dirname, "../../../src/lib/email/transport.ts"), "utf8");
    for (const call of ["/messages/send", "/drafts\", { message"]) {
      const at = src.indexOf(`this.post("${call}`);
      expect(at, call).toBeGreaterThan(0);
      expect(src.slice(at - 60, at), call).toContain("assertNoBcc(raw);");
    }
    expect(src.match(/this\.post\("\/(messages\/send|drafts)"/g)).toHaveLength(2);
  });

  it("no code sets a bcc on a message or takes a Bcc range", () => {
    const ROOT = join(__dirname, "../../..");
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      return statSync(p).isDirectory() ? walk(p) : /\.(ts|tsx|mts)$/.test(n) ? [p] : [];
    });
    const files = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "scripts"))];
    expect(files.length).toBeGreaterThan(50);
    for (const p of files) {
      const code = readFileSync(p, "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
      expect(code, p).not.toMatch(/\bbcc:(?!\s*(?:0\b|string\[\];))|[{,]\s*bcc\s*[,}]|\.bcc\s*=[^=]|intOpt\("(min|max)-bcc"/i);
    }
    for (const p of ["docs/GAME_DAY_PROMPT.md", "docs/RESULTS_PROMPT.md"]) {
      expect(readFileSync(join(ROOT, p), "utf8"), p).not.toMatch(/-bcc \d|Bcc <|Bcc every/);
    }
  });
});
