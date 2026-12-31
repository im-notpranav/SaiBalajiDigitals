import rateLimit from "express-rate-limit";
import { userOrIpKey } from "./rate-limit";

/** Emails to clients: 40 per 15 minutes per person. */
export const emailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  keyGenerator: userOrIpKey,
  message: { message: "Too many emails sent just now. Please try again in a few minutes." },
});
