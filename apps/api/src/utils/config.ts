/**
 * Central configuration module. Validates required environment variables at
 * import time so the server refuses to start if anything critical is missing.
 *
 * dotenv is loaded here (not in server.ts) because ES module imports are
 * hoisted — if server.ts calls dotenv.config() in module body, it runs
 * AFTER all static imports have already been evaluated.
 */
import dotenv from "dotenv";
dotenv.config();

function required(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(
      `Missing required environment variable: ${key}. ` +
      `Set it in your .env file. See apps/api/.env.example for reference.`
    );
  }
  return value;
}

function optional(key: string, fallback: string): string {
  return process.env[key] || fallback;
}

// ─── Required ────────────────────────────────────────────────────────────────

export const JWT_SECRET = required("JWT_SECRET");
export const DATABASE_URL = required("DATABASE_URL");

// ─── Optional with sensible defaults ─────────────────────────────────────────

export const JWT_EXPIRES_IN = optional("JWT_EXPIRES_IN", "7d");

/**
 * Shared secret the Cloudflare Worker sends on `x-proxy-auth` so the API can tell a request
 * really arrived through it. When set, the forwarded client address (`x-real-client-ip`) is
 * trusted only on requests carrying this secret — otherwise anyone hitting the Render origin
 * directly could forge that header and slip the login/rate limits (see utils/rate-limit.ts).
 *
 * Leave it empty to keep the previous behaviour (the forwarded header is always trusted).
 * Roll out in this order so the office is never locked into one rate-limit bucket:
 *   1. set the secret in Cloudflare and deploy the Worker (it starts sending the header),
 *   2. then set PROXY_SHARED_SECRET in Render.
 */
export const PROXY_SHARED_SECRET = process.env.PROXY_SHARED_SECRET || "";
export const PORT = optional("PORT", "3001");
export const NODE_ENV = optional("NODE_ENV", "development");
export const CLIENT_URL = optional("CLIENT_URL", "http://localhost:5173");
/** Who gets the office alerts. Empty sends none: a made-up address could be somebody else's. */
export const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || "").trim();

/**
 * Domains an emailed orders export may be sent to (comma-separated, e.g. "saibalaji.com,gmail.com").
 * Empty means no restriction — the previous behaviour, where an export can be mailed anywhere.
 * Set it to keep order data from being mailed off to arbitrary external addresses (F8).
 */
export const EXPORT_EMAIL_ALLOWED_DOMAINS = (process.env.EXPORT_EMAIL_ALLOWED_DOMAINS || "")
  .split(",")
  .map((d) => d.trim().toLowerCase())
  .filter(Boolean);

// ─── Email: SMTP when SMTP_HOST is set, else Brevo (services/mailer.ts) ─────

/** e.g. smtp.gmail.com. Set it to send through a mailbox of your own (owner, 2026-12-27). */
export const SMTP_HOST = (process.env.SMTP_HOST || "").trim();
/** 587 (switches to TLS) or 465 (TLS from the start). */
export const SMTP_PORT = Number(process.env.SMTP_PORT) || 587;
export const SMTP_USER = (process.env.SMTP_USER || "").trim();
/** Google shows an App Password in groups of four; the spaces are not part of it. */
export const SMTP_PASS = /gmail|google/i.test(SMTP_HOST) ? (process.env.SMTP_PASS || "").replace(/\s+/g, "") : process.env.SMTP_PASS || "";

export const BREVO_API_KEY = process.env.BREVO_API_KEY || "";
/**
 * With SMTP: the mailbox itself, or an address it may send as; left empty, the mailbox.
 * With Brevo: a sender (or on an authenticated domain) verified in the Brevo account.
 */
export const EMAIL_FROM_ADDRESS = process.env.EMAIL_FROM_ADDRESS || (SMTP_HOST && SMTP_USER.includes("@") ? SMTP_USER : "info@saibalajidigitals.com");
export const EMAIL_FROM_NAME = process.env.EMAIL_FROM_NAME || "Sai Balaji BMS";

/** Whether anything can be emailed at all. */
export const EMAIL_READY = !!(SMTP_HOST || BREVO_API_KEY);

// ─── WhatsApp via AskEva (log-only until switched on) ───────────────────────

/** "live" sends through AskEva; anything else writes messages to the log only. */
export const WHATSAPP_MODE: "live" | "log" = process.env.WHATSAPP_MODE === "live" ? "live" : "log";
export const ASKEVA_SEND_URL = optional("ASKEVA_SEND_URL", "https://backend.askeva.io/v1/message/send-message");
export const ASKEVA_TOKEN = process.env.ASKEVA_TOKEN || "";
/** Shared secret for the delivery-report webhook (verify token and ?key= on the URL). */
export const ASKEVA_WEBHOOK_SECRET = process.env.ASKEVA_WEBHOOK_SECRET || "";
/** Where "Open in app" buttons lead: the web app's address (defaults to the first CLIENT_URL). */
export const APP_URL = (process.env.APP_URL || CLIENT_URL.split(",")[0] || "").trim().replace(/\/+$/, "");
/** Live only when asked for and a token is present; otherwise nothing leaves the server. */
export const WHATSAPP_LIVE = WHATSAPP_MODE === "live" && !!ASKEVA_TOKEN;

if (WHATSAPP_MODE === "live" && !ASKEVA_TOKEN) {
  console.warn("⚠️  WHATSAPP_MODE=live but ASKEVA_TOKEN is not set — WhatsApp messages will only be logged.");
}

/**
 * Shared secret the BioMax receiver sends with each punch (deploy/oracle/biomax). Empty: no punch
 * is taken in.
 */
export const BIO_KEY = process.env.BIO_KEY || "";

// ─── File storage: Cloudflare R2 (warn, don't crash — uploads are refused) ──

export const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID || "";
export const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID || "";
export const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY || "";
export const R2_BUCKET = process.env.R2_BUCKET || "";
/** Starts every key, so local files stay apart from production's in a shared bucket. */
export const R2_PREFIX = optional("R2_PREFIX", NODE_ENV === "production" ? "prod/" : "dev/");
export const R2_ENABLED = !!(R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET);

if (!R2_ENABLED && NODE_ENV !== "test") {
  console.warn("⚠️  R2 is not fully set — new file uploads will be refused or kept in the database.");
}

// ─── Push alerts (Web Push, VAPID) ───────────────────────────────────────────

/** The key pair that signs push alerts. Both empty = push alerts off (in-app notifications stay). */
export const VAPID_PUBLIC_KEY = (process.env.VAPID_PUBLIC_KEY || "").trim();
export const VAPID_PRIVATE_KEY = (process.env.VAPID_PRIVATE_KEY || "").trim();
/** A contact the push services can reach about this sender: a mailto: or https: address. */
export const VAPID_SUBJECT = optional("VAPID_SUBJECT", "https://bms.saibalajidigitals.com");
export const PUSH_ENABLED = !!(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);

if (!PUSH_ENABLED && NODE_ENV === "production") {
  console.warn("⚠️  VAPID keys are not set — notifications will not reach phones as push alerts.");
}
