import type { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

/** Bills nothing was received on, for a query. One credited in full has nothing left to pay. */
export const notPaid = () => {
  const f = prisma.invoice.fields;
  return { payment_received_at: null, OR: [{ credit_amount: { lt: f.bill_amount } }, { credit_tax: { lt: f.tax_amount } }] } satisfies Prisma.InvoiceWhereInput;
};
