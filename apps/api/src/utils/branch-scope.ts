import { AsyncLocalStorage } from "node:async_hooks";
import { Prisma } from "@prisma/client";

/**
 * The one branch rule (owner, 2026-12-29; docs/planning/BRANCHES_PLAN.md): branch staff see only
 * their own branch, head office sees all.
 *
 * `authenticate` runs the rest of a request inside `inBranch`, and utils/prisma.ts passes every
 * query through `narrow`. So a list, a count, one record opened by its id, a change to it and the
 * lists loaded along with another record all keep to the branch, with nothing to remember in a
 * controller. Outside a request (timers, imports) and for head office there is no branch, and
 * nothing is narrowed.
 *
 * Hand-written SQL does not pass through here: add `currentBranch()` to it by hand. An upsert, a
 * create and a relation used only as a filter are not narrowed either.
 */
const store = new AsyncLocalStorage<{ branch: number | null; picked: boolean }>();

/** `picked`: head office looking at one branch, not someone who works in it. */
export const inBranch = <T>(branch: number | null, run: () => T, picked = false): T => store.run({ branch, picked }, run);

/** The branch this work is held to, or null for all of them. */
export const currentBranch = (): number | null => store.getStore()?.branch ?? null;

/**
 * For the few rules that count every branch, whoever asks: a client's hold (decision 10) and
 * numbers that must be unique in the whole company. Awaits inside, because Prisma sends a query
 * only when it is awaited.
 */
export const acrossBranches = <T>(run: () => Promise<T>): Promise<T> => inBranch(null, async () => await run());

/** The default branch, told by utils/branches.ts before any request is held to a branch. */
let home: number | undefined;
export const setHomeBranch = (id: number) => (home = id);
/** The roles of a branch; the web and the database hold the same list (utils/branches.ts). */
export const BRANCH_ROLES = ["CSM", "OPERATION_MANAGER", "PRODUCTION_MANAGER", "PRODUCTION", "DESIGNER", "PASTER", "HELPER", "DRIVER", "BRANCH_MANAGER"] as const;
/** Head office roles that may be put in one branch; without one they work for every branch (owner, 2027-01-02). */
export const MAY_HAVE_BRANCH = ["PETTY_CASH_EXECUTIVE", "INVENTORY_EXECUTIVE"] as const;

type Where = Record<string, unknown>;
type Rule = (b: number) => Where;

/** A rule reached through a relation: `via("order", order)` is "whose order passes the order rule". */
const via = (relation: string, rule: Rule): Rule => (b) => ({ [relation]: rule(b) });

/** No branch on an order means a general expense number, which everyone uses. */
const order: Rule = (b) => ({ OR: [{ branch_id: b }, { branch_id: null }] });
/** People of the branch and head office, so an Accountant or Admin can still be named and written to. */
const person: Rule = (b) => ({ OR: [{ branch_id: b }, { branch_id: null }] });
const own: Rule = (b) => ({ branch_id: b });
/**
 * People who work in the branch. Someone of head office who also holds a branch role has no branch
 * of their own and works in the default one, so their attendance, leads and leave are there.
 */
const works: Rule = (b) => (b === home ? { OR: [{ branch_id: b }, { branch_id: null, extra_roles: { hasSome: [...BRANCH_ROLES] } }] } : own(b));
const recce = own;
const job = own;
const vehicle = own;
const machine = own;
const byUser = via("user", works);
const attendance = byUser;
/**
 * A payment on a general expense number belongs to the branch of whoever asked for it. Head
 * office's own are its costs, so they are in no branch that head office picks.
 */
const payment: Rule = (b) => ({ OR: [{ order: { branch_id: b } }, { order: { branch_id: null }, requester: store.getStore()?.picked ? works(b) : person(b) }] });
/** One nobody has yet, or a head office person made, is left to the page's own rules. */
const lead: Rule = (b) => ({ OR: [{ csm: works(b) }, { csm_user_id: null }] });
/** Not one about another branch's order: the client's CSM there answers it. */
const ticket: Rule = (b) => ({ AND: [lead(b), { OR: [{ aboutOrder: null }, { aboutOrder: order(b) }] }] });
const quotation = via("creator", person);
const bill = via("order", order);
const line = via("order", order);
const recceInstall = via("recce", recce);

const RULES: Partial<Record<Prisma.ModelName, Rule>> = {
  User: person,
  Order: order,
  Machine: machine,
  Vehicle: vehicle,
  WorkJob: job,
  Recce: recce,
  ClientBranchCsm: own,
  OverheadCost: own,

  OrderCashCustomer: via("order", order),
  OrderPayment: via("order", order),
  OrderItem: line,
  OrderStore: via("order", order),
  OrderAdjustment: via("order", order),
  OrderChangeLog: via("order", order),
  OrderNote: via("order", order),
  OrderUpdate: via("order", order),
  OrderFeedback: via("order", order),
  JobPhoto: via("order", order),
  Invoice: via("order", order),
  CreditNote: via("invoice", bill),
  CreditNoteLine: via("creditNote", via("invoice", bill)),
  CreditNoteFile: via("creditNote", via("invoice", bill)),
  PettyEntry: own,
  PettyMove: own,
  PettyFile: via("entry", own),
  PurchaseBill: own,
  PurchaseLine: via("purchase", own),
  PurchaseFile: via("purchase", own),
  StockMove: own,
  PaymentFollowUp: via("order", order),
  ChangeRequest: via("order", order),
  CloseRequest: via("order", order),
  ClientPaymentClaim: via("order", order),
  BillRequest: bill,
  BillRequestFile: via("request", bill),
  BillRequestAttachment: via("billRequest", bill),
  OrderItemCost: via("orderItem", line),
  OrderItemAssignment: via("orderItem", line),
  OrderItemMachine: via("orderItem", line),

  PaymentRequest: payment,
  PaymentRequestEvent: via("request", payment),
  PayQr: (b) => ({ OR: [{ user: person(b) }, { requests: { some: payment(b) } }] }),
  EmployeeBank: via("user", person),
  PaymentAttachment: via("request", payment),
  PaymentAttachmentBlob: via("attachment", via("request", payment)),

  WorkJobMember: via("job", job),
  WorkJobStore: via("job", job),
  JobRemark: via("job", job),
  RoutePlan: (b) => ({ OR: [{ jobs: { some: job(b) } }, { creator: works(b) }] }),

  RecceWork: via("recce", recce),
  RecceShot: via("recce", recce),
  RecceShotBlob: via("shot", via("recce", recce)),
  RecceFile: via("recce", recce),
  RecceFileBlob: via("file", via("recce", recce)),
  RecceInstall: recceInstall,
  RecceInstallMember: via("install", recceInstall),

  LeaveRecord: byUser,
  CustomJobRequest: byUser,
  // Someone without an account is in the office of the machine they use, or in the default one.
  OvertimeEntry: (b) => ({ OR: [{ user: works(b) }, { user_id: null, branch_id: b }, ...(b === home ? [{ user_id: null, branch_id: null }] : [])] }),
  Attendance: attendance,
  AttendancePhoto: via("attendance", attendance),
  TrackSession: via("attendance", attendance),
  TrackPoint: via("session", via("attendance", attendance)),
  PersonTiming: byUser,
  PayProfile: byUser,
  SalaryRate: byUser,
  SalaryAdvance: byUser,
  LoanEntry: byUser,
  PayAdjustment: byUser,
  PayMessage: byUser,
  Payslip: byUser,
  DaySheetEntry: byUser,
  DaySheetRemark: byUser,
  MonthlyJob: byUser,
  CsmTarget: byUser,
  CsmIncentive: byUser,
  CsmRecovery: via("from", byUser),
  CsmPastMonth: (b) => ({ OR: [{ user: works(b) }, ...(b === home ? [{ user_id: null }] : [])] }),
  CsmLeave: byUser,
  CsmDayRequest: byUser,
  // Someone without an account is in no branch, so whoever asked for them tells it.
  AttendanceRequest: (b) => ({ OR: [{ user: works(b) }, { user_id: null, asker: works(b) }] }),

  BioMachine: own,
  BioPunch: via("machine", own),

  FuelFill: via("vehicle", vehicle),
  FuelFillPhoto: via("fill", via("vehicle", vehicle)),
  VehicleFuelCard: via("vehicle", vehicle),
  MediaMachine: via("machine", machine),
  OperatorMachine: via("machine", machine),

  LumpSumRequest: via("csm", works),
  EmailMessage: via("sender", works),
  ClientAccessRequest: (b) => ({ OR: [{ requester: works(b) }, { owner: works(b) }] }),
  CsmCode: (b) => ({ OR: [{ user_id: null }, { user: person(b) }] }),
  Quotation: quotation,
  QuotationItem: via("quotation", quotation),
  Lead: lead,
  LeadFollowUp: via("lead", lead),
  LeadMessage: via("lead", lead),
  LeadEvent: via("lead", lead),
  ClientTicket: ticket,
  ClientTicketPhoto: via("ticket", ticket),
  ClientTicketMessage: via("ticket", ticket),
  ClientTicketEvent: via("ticket", ticket),
};

/**
 * Who may be told about something of a branch: its own people and head office. `{}` for no branch.
 * Needed when head office or a timer acts on a branch's record, where nothing is narrowed.
 */
export const peopleOf = (branch: number | null | undefined): Prisma.UserWhereInput => (branch == null ? {} : { AND: [person(branch)] });

/** Who works in a branch, without head office: narrower than what a query on people gives by itself. */
export const workersOf = (branch: number): Prisma.UserWhereInput => works(branch);

/** The condition a branch puts on a model, or null for one every branch shares. */
export const branchWhere = (model: string, b: number): Where | null => RULES[model as Prisma.ModelName]?.(b) ?? null;

const NARROWED = new Set([
  "findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany",
  "count", "aggregate", "groupBy", "update", "updateMany", "delete", "deleteMany",
]);

/** The lists each model holds, by field name, and the single records it points to. */
const RELATIONS = new Map(
  Prisma.dmmf.datamodel.models.map((m) => [
    m.name,
    new Map(m.fields.filter((f) => f.kind === "object").map((f) => [f.name, { model: f.type as string, list: f.isList }])),
  ]),
);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** Kept beside the other conditions under AND, so it never overwrites an OR of theirs. */
const and = (where: unknown, extra: Where) => (isObject(where) ? { ...where, AND: [...[where.AND ?? []].flat(), extra] } : { AND: [extra] });

/**
 * Lists loaded along with a record of a shared model (a client's orders) or a person's. A record
 * that is itself held to the branch holds only its own branch's lists, so those are left alone.
 */
function narrowLoaded(model: string, args: Record<string, unknown>, b: number): Record<string, unknown> {
  const relations = RELATIONS.get(model);
  if (!relations) return args;
  const open = model === "User" || !RULES[model as Prisma.ModelName];
  const field = (name: string, value: unknown): unknown => {
    const r = relations.get(name);
    if (!r || !value) return value;
    const inner = isObject(value) ? narrowLoaded(r.model, value, b) : {};
    const rule = r.list && open ? branchWhere(r.model, b) : null;
    if (!rule) return isObject(value) ? inner : value;
    return { ...inner, where: and(inner.where, rule) };
  };
  const out = { ...args };
  for (const key of ["include", "select"] as const) {
    const chosen = args[key];
    if (!isObject(chosen)) continue;
    out[key] = Object.fromEntries(
      Object.entries(chosen).map(([name, value]) => {
        if (name !== "_count") return [name, field(name, value)];
        if (!isObject(value) || !isObject(value.select)) return [name, value];
        return [name, { select: Object.fromEntries(Object.entries(value.select).map(([n, v]) => [n, field(n, v)])) }];
      }),
    );
  }
  return out;
}

/** A query's arguments, held to the branch this work runs in. */
export function narrow(model: string | undefined, action: string, args: unknown): unknown {
  const b = currentBranch();
  if (b === null || !model) return args;
  const given = narrowLoaded(model, isObject(args) ? args : {}, b);
  const rule = NARROWED.has(action) ? branchWhere(model, b) : null;
  return rule ? { ...given, where: and(given.where, rule) } : given;
}
