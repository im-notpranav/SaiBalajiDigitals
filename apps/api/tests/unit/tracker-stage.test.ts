import { describe, expect, it } from "vitest";
import { orderStage, storeStage, type StageItem, type StageJob, type StoreStage } from "../../src/utils/tracker-stage";

/** Production Tracker stages (role review D2, 2026-12-11). */

const d = (day: number) => new Date(Date.UTC(2026, 11, day, 6));

const item = (over: Partial<StageItem> = {}): StageItem => ({
  production_completed: false,
  production_completed_at: null,
  assignments: [],
  ...over,
});
const assignment = (name: string, day: number, completed = false) => ({ assigned_at: d(day), completed, user: { name } });
const job = (over: Partial<StageJob> = {}): StageJob => ({
  status: "ASSIGNED",
  start_date: d(10),
  started_at: null,
  completed_at: null,
  members: [],
  ...over,
});

describe("storeStage", () => {
  it("is Not started while no item has an operator, from the order date", () => {
    const s = storeStage([item(), item()], [], "Ravi", d(1));
    expect(s).toEqual({ stage: "WAITING", since: d(1), holder: "Production Executive", on_hold: false });
  });

  it("is In production while an assigned item is unfinished, held by the operators still on it", () => {
    const s = storeStage(
      [
        item({ assignments: [assignment("Anil", 4), assignment("Bala", 3, true)] }),
        item({ production_completed: true, production_completed_at: d(5), assignments: [assignment("Chandu", 2, true)] }),
        item(),
      ],
      [],
      "Ravi",
      d(1),
    );
    expect(s.stage).toBe("IN_PRODUCTION");
    expect(s.since).toEqual(d(2));
    expect(s.holder).toBe("Anil");
  });

  it("names nobody in particular when every operator on an unfinished item has ticked theirs", () => {
    const s = storeStage([item({ assignments: [assignment("Anil", 4, true)] })], [], null, null);
    expect(s.stage).toBe("IN_PRODUCTION");
    expect(s.holder).toBe("Operators");
  });

  it("is Ready for install once produced with no live job, from the last item finished", () => {
    const produced = [
      item({ production_completed: true, production_completed_at: d(5), assignments: [assignment("Anil", 2, true)] }),
      item({ production_completed: true, production_completed_at: d(7), assignments: [assignment("Bala", 2, true)] }),
    ];
    const s = storeStage(produced, [job({ status: "CANCELLED" })], "Ravi", d(1));
    expect(s).toEqual({ stage: "READY", since: d(7), holder: "Needs a field team", on_hold: false });
  });

  it("is Out for install while a job is open, held by its team, and flags a job on hold", () => {
    const produced = [item({ production_completed: true, production_completed_at: d(5), assignments: [assignment("Anil", 2, true)] })];
    const s = storeStage(
      produced,
      [
        job({ status: "HOLD", start_date: d(12), members: [{ user: { name: "Kiran" } }] }),
        job({ status: "STARTED", start_date: d(9), started_at: d(9), members: [{ user: { name: "Mohan" } }, { user: { name: "Kiran" } }] }),
        job({ status: "COMPLETED", completed_at: d(8) }),
      ],
      "Ravi",
      d(1),
    );
    expect(s.stage).toBe("OUT_FOR_INSTALL");
    expect(s.since).toEqual(d(9));
    // Each name once, the earliest job's team first.
    expect(s.holder).toBe("Mohan, Kiran");
    expect(s.on_hold).toBe(true);
  });

  it("counts an assigned job from its start date, and says when it has no team", () => {
    const produced = [item({ production_completed: true, assignments: [assignment("Anil", 2, true)] })];
    const s = storeStage(produced, [job({ start_date: d(11) })], null, null);
    expect(s).toEqual({ stage: "OUT_FOR_INSTALL", since: d(11), holder: "No team yet", on_hold: false });
  });

  it("is Installed, awaiting CSM once every job is done, from the last one finished", () => {
    const produced = [item({ production_completed: true, assignments: [assignment("Anil", 2, true)] })];
    const jobs = [job({ status: "COMPLETED", completed_at: d(8) }), job({ status: "COMPLETED", completed_at: d(9) })];
    expect(storeStage(produced, jobs, "Ravi", d(1))).toEqual({ stage: "AWAITING_CSM", since: d(9), holder: "Ravi", on_hold: false });
    expect(storeStage(produced, jobs, null, d(1)).holder).toBe("CSM");
  });
});

describe("orderStage", () => {
  const at = (stage: StoreStage["stage"]): StoreStage => ({ stage, since: null, holder: stage, on_hold: false });

  it("has no stage without open stores", () => {
    expect(orderStage([])).toBeNull();
  });

  it("is the least advanced open store", () => {
    expect(orderStage([at("AWAITING_CSM"), at("IN_PRODUCTION"), at("READY")])?.stage).toBe("IN_PRODUCTION");
    expect(orderStage([at("OUT_FOR_INSTALL"), at("READY")])?.stage).toBe("READY");
    expect(orderStage([at("AWAITING_CSM")])?.stage).toBe("AWAITING_CSM");
  });

  it("leaves the stores as they were", () => {
    const stores = [at("READY"), at("WAITING")];
    orderStage(stores);
    expect(stores.map((s) => s.stage)).toEqual(["READY", "WAITING"]);
  });
});
