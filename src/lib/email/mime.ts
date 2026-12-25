// RFC 5322 bytes for one message: multipart/alternative (plain text that
// stands alone, and the same words as HTML), wrapped in multipart/mixed only
// when files ride along. CRLF line endings, base64 parts.

import type { RenderedEmail } from "./types.ts";

export interface MimeAttachment {
  filename: string;
  mimeType: string;
  content: Uint8Array;
}

/** A picture the HTML part shows by Content-ID (Part R). */
export interface MimeInline {
  cid: string;
  filename: string;
  mimeType: string;
  content: Uint8Array;
}

export interface MimeMessage {
  from: string;
  to: string[];
  /** Everyone on a broadcast besides To. There is no Bcc on any TNF email (Anthony, 2026-12-25). */
  cc?: string[];
  email: RenderedEmail;
  attachments?: MimeAttachment[];
  /** Inline pictures: the HTML part becomes multipart/related with them. */
  inline?: MimeInline[];
  inReplyTo?: string;
  references?: string;
  /** Extra headers, e.g. X-TNF-Event. */
  headers?: Record<string, string>;
  /** Deterministic in tests. */
  boundary?: string;
  date?: Date;
}

function b64(bytes: Uint8Array | string): string {
  const buf = typeof bytes === "string" ? Buffer.from(bytes, "utf8") : Buffer.from(bytes);
  return buf.toString("base64").replace(/(.{76})/g, "$1\r\n");
}

export function encodedWord(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
}

function header(name: string, value: string): string {
  if (/[\r\n]/.test(value)) throw new Error(`mime: header ${name} carries a line break`);
  return `${name}: ${value}`;
}

/**
 * An address list. Short, it is one line as always; long (a broadcast's Cc),
 * it folds after each comma so no line nears RFC 5322's 998-character limit.
 */
function addressHeader(name: string, addrs: string[]): string {
  const flat = header(name, addrs.join(", "));
  return flat.length <= 900 ? flat : `${name}: ${addrs.join(",\r\n ")}`;
}

/**
 * Refuses a message whose header block carries a Bcc. The one place every send
 * and draft passes (Gmail.send and createDraft), so a Bcc cannot leave here
 * however the message was built.
 */
export function assertNoBcc(raw: Buffer | string): void {
  const s = raw.toString();
  const end = s.search(/\r?\n\r?\n/);
  if (/^(?:resent-)?bcc[ \t]*:/im.test(end < 0 ? s : s.slice(0, end))) {
    throw new Error("refused: the message carries a Bcc; no TNF email uses Bcc (Anthony, 2026-12-25)");
  }
}

export function buildMime(m: MimeMessage): Buffer {
  // The scripts run with their types stripped, so the missing field is not enough.
  if ("bcc" in m) throw new Error("mime: refused, a TNF email never has a Bcc (Anthony, 2026-12-25)");
  if (m.to.length === 0) throw new Error("mime: no To address");
  const seed = m.boundary ?? `tnf${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
  const alt = `alt-${seed}`;
  const mixed = `mix-${seed}`;
  const date = (m.date ?? new Date()).toUTCString().replace("GMT", "+0000");

  const head = [
    header("From", m.from),
    addressHeader("To", m.to),
    ...(m.cc?.length ? [addressHeader("Cc", m.cc)] : []),
    header("Subject", encodedWord(m.email.subject)),
    header("Date", date),
    ...(m.inReplyTo ? [header("In-Reply-To", m.inReplyTo)] : []),
    ...(m.references ? [header("References", m.references)] : []),
    ...Object.entries(m.headers ?? {}).map(([k, v]) => header(k, v)),
    "MIME-Version: 1.0",
  ];

  const related = `rel-${seed}`;
  const pics = m.inline ?? [];
  const htmlPart = pics.length === 0
    ? [
        'Content-Type: text/html; charset="UTF-8"',
        "Content-Transfer-Encoding: base64",
        "",
        b64(m.email.html),
      ]
    : [
        `Content-Type: multipart/related; boundary="${related}"`,
        "",
        `--${related}`,
        'Content-Type: text/html; charset="UTF-8"',
        "Content-Transfer-Encoding: base64",
        "",
        b64(m.email.html),
        ...pics.flatMap((p) => [
          `--${related}`,
          `Content-Type: ${p.mimeType}; name="${p.filename}"`,
          "Content-Transfer-Encoding: base64",
          `Content-ID: <${p.cid}>`,
          `Content-Disposition: inline; filename="${p.filename}"`,
          "",
          b64(p.content),
        ]),
        `--${related}--`,
      ];
  const alternative = [
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    "",
    `--${alt}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    b64(m.email.text),
    `--${alt}`,
    ...htmlPart,
    `--${alt}--`,
  ];

  const files = m.attachments ?? [];
  const lines = files.length === 0
    ? [...head, ...alternative, ""]
    : [
        ...head,
        `Content-Type: multipart/mixed; boundary="${mixed}"`,
        "",
        `--${mixed}`,
        ...alternative,
        ...files.flatMap((a) => [
          `--${mixed}`,
          `Content-Type: ${a.mimeType}; name="${a.filename}"`,
          "Content-Transfer-Encoding: base64",
          `Content-Disposition: attachment; filename="${a.filename}"`,
          "",
          b64(a.content),
        ]),
        `--${mixed}--`,
        "",
      ];
  const raw = Buffer.from(lines.join("\r\n"), "utf8");
  assertNoBcc(raw);
  return raw;
}
