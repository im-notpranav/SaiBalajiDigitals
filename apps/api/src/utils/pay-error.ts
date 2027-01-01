import type { Response } from "express";
import { z } from "zod";

/** A rule of payroll that was not met: the controller answers with the status and the message. */
export class PayError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const failPay = (res: Response, err: unknown, what: string) => {
  if (err instanceof PayError) return res.status(err.status).json({ message: err.message });
  if (err instanceof z.ZodError) return res.status(400).json({ message: err.issues[0]?.message ?? "Check what you typed." });
  console.error(what, err);
  return res.status(500).json({ message: "Internal server error" });
};
