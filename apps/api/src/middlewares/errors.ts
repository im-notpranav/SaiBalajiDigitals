import type { ErrorRequestHandler, Request, RequestHandler, Response } from "express";

/**
 * Express 4 does not catch a rejected async handler, and Node ends the process on one, so a single
 * failed query would take the API down for everyone. Wrap any handler that awaits outside a try.
 */
export const safely =
  (handler: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    handler(req, res).catch(next);
  };

/** Last in the app: whatever reached Express as an error is answered in JSON, without its details. */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  // Part of the reply has gone out already; Express closes the connection.
  if (res.headersSent) return next(err);
  // A body that is too large or cannot be read, a broken address: the request's own fault.
  const status = Number(err?.status ?? err?.statusCode);
  if (status >= 400 && status < 500) {
    return res.status(status).json({ message: status === 413 ? "That is too large to send." : "The request could not be read. Please check and try again." });
  }
  console.error(`${req.method} ${req.originalUrl.split("?")[0]}`, err);
  return res.status(500).json({ message: "Internal server error" });
};
