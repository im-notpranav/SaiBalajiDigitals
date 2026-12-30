import { PrismaClient } from "@prisma/client";
import { narrow } from "./branch-scope";

const globalForPrisma = global as unknown as { prisma: PrismaClient };

const LISTS = new Set(["findMany", "count", "aggregate", "groupBy"]);

function create() {
  const client = new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["query", "error", "warn"] : ["error"],
  });
  // The general expense numbers (2026-12-25) are orders only so that payment requests can hang on
  // them. Every list, count and report of orders leaves them out, unless it asks for is_general.
  client.$use((params, next) => {
    if (params.model === "Order" && LISTS.has(params.action)) {
      const where = params.args?.where;
      if (!JSON.stringify(where ?? {}).includes('"is_general"')) {
        params.args = { ...params.args, where: where ? { AND: [where, { is_general: false }] } : { is_general: false } };
      }
    }
    // Branch staff reach only their own branch (utils/branch-scope.ts).
    params.args = narrow(params.model, params.action, params.args);
    return next(params);
  });
  return client;
}

export const prisma = globalForPrisma.prisma || create();

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
