import { describe, expect, it } from "vitest";
import type { Operation } from "../types";
import { generateWeeks } from "./finance";
import {
  autoAdvanceYear,
  availableYears,
  copyPlanFromPreviousYear,
  hasOwnPlan,
  yearRange
} from "./budgetYears";

const prev = generateWeeks("2026-01-01", "2026-12-31");
const next = generateWeeks("2027-01-01", "2027-12-31");

function planned(id: string, date: string, amount: number, extra: Partial<Operation> = {}): Operation {
  return {
    id,
    date,
    type: "expense",
    status: "planned",
    categoryId: "food",
    accountId: "main",
    amount,
    description: "",
    ...extra
  };
}

describe("годы бюджета", () => {
  it("список лет: от начала учёта до текущего или добавленного года", () => {
    expect(availableYears(2025, 2026, null, 2026)).toEqual([2025, 2026]);
    expect(availableYears(2026, 2026, 2028, 2026)).toEqual([2026, 2027, 2028]);
    expect(availableYears(2026, 2026, null, 2027)).toEqual([2026, 2027]);
  });

  it("в новом году бюджет сам переходит на текущий год", () => {
    expect(autoAdvanceYear("2026-01-01", "2026-12-31", "2027-01-02")).toBe(2027);
    expect(autoAdvanceYear("2026-01-01", "2026-12-31", "2026-12-31")).toBeNull();
    expect(autoAdvanceYear("2026-03-01", "2027-02-28", "2027-03-05")).toBeNull();
  });

  it("первый год, начатый с даты учёта, тоже сменяется новым", () => {
    expect(autoAdvanceYear("2026-10-05", "2026-12-31", "2027-01-01")).toBe(2027);
  });

  it("переход один раз за год: в январе можно вернуться в декабрь", () => {
    expect(autoAdvanceYear("2026-10-05", "2026-12-31", "2027-01-10", 2027)).toBeNull();
    expect(autoAdvanceYear("2026-10-05", "2026-12-31", "2028-01-10", 2027)).toBe(2028);
  });

  it("год начала учёта открывается с даты учёта, остальные с 1 января", () => {
    expect(yearRange(2026, "2026-10-05")).toEqual({ start: "2026-10-05", end: "2026-12-31" });
    expect(yearRange(2027, "2026-10-05")).toEqual({ start: "2027-01-01", end: "2027-12-31" });
  });
});

describe("copyPlanFromPreviousYear", () => {
  it("переносит ручной план в неделю с тем же номером", () => {
    const ops = [planned("manual-plan:2026-01-08:food", "2026-01-08", 5000)];
    const { operations } = copyPlanFromPreviousYear(ops, prev, next, 2027);
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({
      id: "manual-plan:2027-01-08:food",
      date: "2027-01-08",
      amount: 5000,
      status: "planned"
    });
  });

  it("разовая запись сохраняет день от начала недели", () => {
    const ops = [planned("op-1", "2026-03-07", 1200)];
    const [copy] = copyPlanFromPreviousYear(ops, prev, next, 2027).operations;
    const weekIdx = prev.findIndex((w) => "2026-03-07" >= w.start && "2026-03-07" <= w.end);
    const offset = (Date.parse("2026-03-07") - Date.parse(prev[weekIdx].start)) / 86_400_000;
    expect(copy.id).toBe("copy:2027:op-1");
    expect((Date.parse(copy.date) - Date.parse(next[weekIdx].start)) / 86_400_000).toBe(offset);
  });

  it("не копирует то, что строит программа, и факт", () => {
    const ops = [
      planned("rec:r1:2026-02-01", "2026-02-01", 100, { recurringId: "r1" }),
      planned("cc-repay:cc:2026-02-10:out", "2026-02-10", 100, { type: "transfer" }),
      planned("dep-interest:d:2026-02-28", "2026-02-28", 10, { type: "income" }),
      planned("fact", "2026-02-02", 100, { status: "actual" })
    ];
    expect(copyPlanFromPreviousYear(ops, prev, next, 2027).operations).toEqual([]);
  });

  it("не трогает ячейки, где в новом году уже есть свой план", () => {
    const ops = [
      planned("manual-plan:2026-01-08:food", "2026-01-08", 5000),
      planned("manual-plan:2027-01-08:food", "2027-01-08", 7000)
    ];
    const result = copyPlanFromPreviousYear(ops, prev, next, 2027);
    expect(result.operations).toEqual([]);
    expect(result.skippedCells).toBe(1);
  });

  it("плановый перевод переносится одной записью по исходящей ноге", () => {
    const leg = (side: "out" | "in"): Operation => ({
      ...planned(`t1:${side}`, "2026-05-05", 3000, { type: "transfer", categoryId: null }),
      accountId: side === "out" ? "main" : "dep",
      sourceAccountId: "main",
      targetAccountId: "dep",
      transferId: "t1"
    });
    const { operations } = copyPlanFromPreviousYear([leg("out"), leg("in")], prev, next, 2027);
    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({ transferId: "copy:2027:t1", sourceAccountId: "main" });
  });

  it("свой план года находит, план из правил — нет", () => {
    expect(hasOwnPlan([planned("rec:r:2027-01-05", "2027-01-05", 1, { recurringId: "r" })], next)).toBe(false);
    expect(hasOwnPlan([planned("manual-plan:2027-01-01:food", "2027-01-01", 1)], next)).toBe(true);
  });
});
