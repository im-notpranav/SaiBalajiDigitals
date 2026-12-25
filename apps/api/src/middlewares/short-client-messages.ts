import type { NextFunction, Request, Response } from "express";
import { shortenClients } from "../utils/client-short-names";

/**
 * Error messages name clients by their short names, as the pages do. Only Accounts and the
 * quotation pages show full names (owner, 2026-12-25), so their messages are left as they are.
 */
export function shortClientMessages(req: Request, res: Response, next: NextFunction) {
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const message = (body as { message?: unknown } | null)?.message;
    if (res.statusCode < 400 || typeof message !== "string" || req.user?.role === "ACCOUNTS" || req.originalUrl.startsWith("/api/quotations")) return json(body);
    void shortenClients([message]).then(([short]) => json({ ...(body as object), message: short }));
    return res;
  };
  next();
}
