/**
 * How an email leaves the server: SMTP when SMTP_HOST is set (owner, 2026-12-27), else Brevo's
 * HTTP API when BREVO_API_KEY is set, else not at all. Every failure comes out as an EmailError
 * whose message says in plain words what to put right, so the person who pressed Send sees it.
 */
import nodemailer, { type Transporter } from "nodemailer";
import {
  BREVO_API_KEY,
  EMAIL_FROM_ADDRESS,
  EMAIL_FROM_NAME,
  SMTP_HOST,
  SMTP_PASS,
  SMTP_PORT,
  SMTP_USER,
} from "../utils/config";

const BREVO_BASE = "https://api.brevo.com/v3";
/** Shorter than the 60 seconds the web app waits, so the real reason reaches the screen. */
const SEND_MS = 45_000;

export interface MailFile {
  name: string;
  data: Buffer;
}
export interface Mail {
  to: string;
  cc?: string[];
  /** Where a reply goes, when not to the sending address. */
  replyTo?: string;
  /** The name the email comes from; EMAIL_FROM_NAME when left out. */
  fromName?: string;
  subject: string;
  html: string;
  files?: MailFile[];
}

/**
 * `message` is fit to show; `detail` is what the mail server answered, for the log. `retryable` is
 * false when sending the same email again cannot help (a wrong address, a file too large).
 */
export class EmailError extends Error {
  constructor(message: string, public detail = "", public retryable = true) {
    super(message);
  }
}

export const NOT_SET_UP = "Email is not set up on the server yet. Add the SMTP details (SMTP_HOST, SMTP_USER, SMTP_PASS) to the server's settings and restart it.";
const UNREACHABLE = "The mail server could not be reached. Please try again in a few minutes.";
const LOGIN_REFUSED = "The mail server refused the login. Check SMTP_USER and SMTP_PASS on the server. Gmail needs an App Password, not the normal one.";
const TOO_LARGE = "The file is too large to email. Pick fewer orders, or download it instead.";

/** A failure from the SMTP library, in plain words. */
export function smtpProblem(err: { code?: string; responseCode?: number; command?: string; message?: string }): EmailError {
  const detail = `${err.code ?? ""} ${err.responseCode ?? ""} ${err.message ?? ""}`.trim();
  const code = err.responseCode ?? 0;
  if (err.code === "EAUTH" || code === 535 || code === 534 || code === 530) return new EmailError(LOGIN_REFUSED, detail);
  if (code === 552 || code === 523) return new EmailError(TOO_LARGE, detail, false);
  if (err.command === "MAIL FROM" || code === 553) {
    return new EmailError("The mail server refused the sender address. EMAIL_FROM_ADDRESS must be the SMTP login's own address or one it may send as.", detail, false);
  }
  if (err.code === "EENVELOPE") return new EmailError("The mail server refused the recipient's address. Check it and try again.", detail, code >= 400 && code < 500);
  if (code) return new EmailError("The mail server refused this email. Please try again later.", detail, code < 500);
  return new EmailError(UNREACHABLE, detail);
}

/** A refusal from Brevo, in plain words. */
export function brevoProblem(status: number, body: string): EmailError {
  const detail = `Brevo ${status}: ${body.slice(0, 300)}`;
  if (status === 401 && /ip/i.test(body) && /unrecogni|authori[sz]ed_ips|address/i.test(body)) {
    return new EmailError("Brevo does not accept email from this server's IP address yet. Add it under Security, Authorised IPs in Brevo.", detail);
  }
  if (status === 401 || status === 403) return new EmailError("Brevo refused the login. Check BREVO_API_KEY on the server, or that the Brevo account is active.", detail);
  if (status === 402) return new EmailError("The Brevo account has no email credits left today.", detail);
  if (status === 413) return new EmailError(TOO_LARGE, detail, false);
  if (status === 400 && /sender/i.test(body)) return new EmailError("Brevo refused the sender address. Verify EMAIL_FROM_ADDRESS as a sender in Brevo.", detail, false);
  if (status === 429) return new EmailError("Too many emails were sent just now. Please try again in a few minutes.", detail);
  return new EmailError("Brevo refused this email. Please try again later.", detail, status >= 500);
}

/** The same words without the design, for mail programs that ask for them; spam filters look for it too. */
export const plainText = (html: string) =>
  html
    .replace(/<(style|head|script)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|h[1-6]|tr|div)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "  ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

let transporter: Transporter | null = null;
function smtp(): Transporter {
  transporter ??= nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    // 465 is encrypted from the first byte; the other ports switch to TLS after the greeting.
    secure: SMTP_PORT === 465,
    // Never send the password or an order list over a plain connection, except to this machine.
    requireTLS: SMTP_PORT !== 465 && !/^(localhost|127\.0\.0\.1)$/.test(SMTP_HOST),
    ...(SMTP_USER ? { auth: { user: SMTP_USER, pass: SMTP_PASS } } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  return transporter;
}

async function viaBrevo(m: Mail) {
  let res: Response;
  try {
    res = await fetch(`${BREVO_BASE}/smtp/email`, {
      method: "POST",
      headers: { "api-key": BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        sender: { name: m.fromName ?? EMAIL_FROM_NAME, email: EMAIL_FROM_ADDRESS },
        to: [{ email: m.to }],
        ...(m.cc?.length ? { cc: m.cc.map((email) => ({ email })) } : {}),
        ...(m.replyTo ? { replyTo: { email: m.replyTo } } : {}),
        subject: m.subject,
        htmlContent: m.html,
        textContent: plainText(m.html),
        ...(m.files?.length ? { attachment: m.files.map((f) => ({ name: f.name, content: f.data.toString("base64") })) } : {}),
      }),
      signal: AbortSignal.timeout(SEND_MS),
    });
  } catch (err) {
    throw new EmailError(UNREACHABLE, String((err as Error)?.message ?? err));
  }
  if (!res.ok) throw brevoProblem(res.status, await res.text().catch(() => ""));
}

/** Sends one email. Throws an EmailError on any failure. */
export async function sendEmail(m: Mail): Promise<void> {
  if (SMTP_HOST) {
    try {
      await smtp().sendMail({
        from: { name: m.fromName ?? EMAIL_FROM_NAME, address: EMAIL_FROM_ADDRESS },
        to: m.to,
        cc: m.cc,
        replyTo: m.replyTo,
        subject: m.subject,
        html: m.html,
        text: plainText(m.html),
        attachments: m.files?.map((f) => ({ filename: f.name, content: f.data })),
      });
    } catch (err) {
      throw smtpProblem(err as Parameters<typeof smtpProblem>[0]);
    }
    return;
  }
  if (!BREVO_API_KEY) throw new EmailError(NOT_SET_UP);
  await viaBrevo(m);
}

/** On start-up: signs in to the mail service without sending anything, and logs how it went. */
export async function checkEmail(): Promise<void> {
  if (SMTP_HOST) {
    try {
      await smtp().verify();
      console.log(`✅ Email ready (SMTP, ${SMTP_HOST}:${SMTP_PORT})`);
    } catch (err) {
      const p = smtpProblem(err as Parameters<typeof smtpProblem>[0]);
      console.error(`❌ Email will not send. ${p.message} [${p.detail}]`);
    }
    return;
  }
  if (!BREVO_API_KEY) {
    console.warn("⚠️  Email is not set up (no SMTP_HOST, no BREVO_API_KEY): nothing will be emailed.");
    return;
  }
  try {
    const res = await fetch(`${BREVO_BASE}/account`, {
      headers: { "api-key": BREVO_API_KEY, accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw brevoProblem(res.status, await res.text().catch(() => ""));
    console.log("✅ Email ready (Brevo)");
  } catch (err) {
    console.error("❌ Email will not send.", err instanceof EmailError ? `${err.message} [${err.detail}]` : err);
  }
}
