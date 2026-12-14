import { describe, expect, it } from "vitest";
import type { CreditCard, Operation } from "../types";
import {
  creditCardState,
  debtByDueDate,
  defaultDueDate,
  plannedRepayments,
  repaymentDraft,
  spendDueDate
} from "./credit";

// Модель куратора 14.12: беспроцентный период в днях, у каждой траты своя
// дата погашения.
const card: CreditCard = {
  accountId: "cc",
  creditLimit: 100000,
  graceDays: 50
};

let seq = 0;
function spend(
  date: string,
  amount: number,
  dueDate: string | null = null,
  status: Operation["status"] = "actual"
): Operation {
  seq += 1;
  return {
    id: `p${seq}`,
    date,
    type: "expense",
    status,
    categoryId: "food",
    accountId: "cc",
    amount,
    description: "",
    dueDate
  };
}

// Погашение — входящая нога перевода «основной счёт → кредитка».
function repay(date: string, amount: number, status: Operation["status"] = "actual"): Operation {
  seq += 1;
  return {
    id: `t${seq}:in`,
    date,
    type: "transfer",
    status,
    categoryId: null,
    accountId: "cc",
    amount,
    description: "",
    sourceAccountId: "main",
    targetAccountId: "cc",
    transferId: `t${seq}`
  };
}

const SINCE = "2026-09-01";

describe("дата погашения траты", () => {
  it("по умолчанию — дата траты плюс беспроцентный период", () => {
    expect(defaultDueDate("2026-12-01", card)).toBe("2027-01-20");
    expect(spendDueDate(spend("2026-12-01", 100), card)).toBe("2027-01-20");
  });

  it("дату, поправленную вручную, не пересчитывает", () => {
    expect(spendDueDate(spend("2026-12-01", 100, "2026-12-25"), card)).toBe("2026-12-25");
  });

  it("без заданного периода берёт 50 дней", () => {
    expect(defaultDueDate("2026-12-01", { ...card, graceDays: 0 })).toBe("2027-01-20");
  });
});

describe("debtByDueDate", () => {
  it("траты с одной датой погашения складываются", () => {
    const dues = debtByDueDate(
      card,
      0,
      [spend("2026-12-01", 1000, "2026-12-25"), spend("2026-12-03", 500, "2026-12-25")],
      SINCE,
      "2026-12-10"
    );
    expect(dues).toEqual([
      { dueDate: "2026-12-25", spent: 1500, paid: 0, remaining: 1500, overdue: false }
    ]);
  });

  it("погашение закрывает сначала самую раннюю дату", () => {
    const dues = debtByDueDate(
      card,
      0,
      [
        spend("2026-12-01", 1000, "2027-01-10"),
        spend("2026-12-05", 700, "2026-12-20"),
        repay("2026-12-15", 900)
      ],
      SINCE,
      "2026-12-15"
    );
    expect(dues.map((due) => [due.dueDate, due.remaining])).toEqual([
      ["2026-12-20", 0],
      ["2027-01-10", 800]
    ]);
  });

  it("стартовый долг считается тратой в день начала учёта", () => {
    const [due] = debtByDueDate(card, 5000, [], SINCE, SINCE);
    expect(due).toMatchObject({ dueDate: "2026-10-21", remaining: 5000 });
  });

  it("непогашенная дата в прошлом — просрочка", () => {
    const [due] = debtByDueDate(card, 0, [spend("2026-10-01", 300, "2026-11-01")], SINCE, "2026-11-02");
    expect(due.overdue).toBe(true);
  });
});

describe("creditCardState", () => {
  it("показывает долг, ближайшую дату и дни до неё", () => {
    const state = creditCardState(
      card,
      0,
      [spend("2026-12-01", 2000, "2026-12-20"), spend("2026-12-02", 1000, "2027-01-15")],
      SINCE,
      "2026-12-10"
    );
    expect(state.debt).toBe(3000);
    expect(state.available).toBe(97000);
    expect(state.nextDue).toMatchObject({ dueDate: "2026-12-20", remaining: 2000 });
    expect(state.dues).toHaveLength(2);
    expect(state.daysLeft).toBe(10);
    expect(state.status).toBe("due");
  });

  it("за 5 дней до даты погашения — статус «скоро»", () => {
    const state = creditCardState(card, 0, [spend("2026-12-01", 100, "2026-12-20")], SINCE, "2026-12-16");
    expect(state.status).toBe("soon");
  });

  it("дата погашения прошла — просрочка", () => {
    const state = creditCardState(card, 0, [spend("2026-12-01", 100, "2026-12-20")], SINCE, "2026-12-21");
    expect(state.status).toBe("overdue");
    expect(state.daysLeft).toBe(-1);
  });

  it("полное погашение — долга нет", () => {
    const state = creditCardState(
      card,
      0,
      [spend("2026-12-01", 100, "2026-12-20"), repay("2026-12-05", 100)],
      SINCE,
      "2026-12-10"
    );
    expect(state).toMatchObject({ debt: 0, nextDue: null, status: "clear" });
  });

  it("не учитывает плановые операции и будущие даты", () => {
    const state = creditCardState(
      card,
      0,
      [spend("2026-12-01", 100, null, "planned"), spend("2026-12-20", 50)],
      SINCE,
      "2026-12-10"
    );
    expect(state.debt).toBe(0);
  });
});

describe("plannedRepayments", () => {
  const TODAY = "2026-12-10";
  const HORIZON = "2027-12-31";

  it("ставит погашение на дату погашения траты на её сумму", () => {
    const plan = plannedRepayments(card, 0, [spend("2026-12-01", 1500, "2026-12-24")], SINCE, HORIZON, TODAY);
    expect(plan).toEqual([
      {
        id: "cc-repay:cc:2026-12-24",
        cardId: "cc",
        dueDate: "2026-12-24",
        date: "2026-12-24",
        amount: 1500
      }
    ]);
  });

  it("траты с разными датами погашения дают разные плановые платежи", () => {
    const plan = plannedRepayments(
      card,
      0,
      [spend("2026-12-01", 1000, "2026-12-24"), spend("2026-12-02", 400, "2027-01-15")],
      SINCE,
      HORIZON,
      TODAY
    );
    expect(plan.map((item) => [item.date, item.amount])).toEqual([
      ["2026-12-24", 1000],
      ["2027-01-15", 400]
    ]);
  });

  it("учитывает плановые траты, а не только факт", () => {
    const plan = plannedRepayments(card, 0, [spend("2026-12-20", 800, null, "planned")], SINCE, HORIZON, TODAY);
    expect(plan).toMatchObject([{ dueDate: "2027-02-08", amount: 800 }]);
  });

  it("частичное погашение уменьшает плановую сумму, полное убирает её", () => {
    const partial = plannedRepayments(
      card,
      0,
      [spend("2026-12-01", 1000, "2026-12-24"), repay("2026-12-05", 300)],
      SINCE,
      HORIZON,
      TODAY
    );
    expect(partial).toMatchObject([{ amount: 700 }]);
    const full = plannedRepayments(
      card,
      0,
      [spend("2026-12-01", 1000, "2026-12-24"), repay("2026-12-05", 1000)],
      SINCE,
      HORIZON,
      TODAY
    );
    expect(full).toEqual([]);
  });

  it("просроченная дата переносится в план на сегодня", () => {
    const plan = plannedRepayments(card, 0, [spend("2026-11-01", 200, "2026-12-01")], SINCE, HORIZON, TODAY);
    expect(plan).toMatchObject([{ dueDate: "2026-12-01", date: TODAY, amount: 200 }]);
  });

  it("сам плановый перевод погашения в расчёт не входит", () => {
    const own: Operation = {
      ...repay("2026-12-24", 1000, "planned"),
      id: "cc-repay:cc:2026-12-24:in"
    };
    const plan = plannedRepayments(card, 0, [spend("2026-12-01", 1000, "2026-12-24"), own], SINCE, HORIZON, TODAY);
    expect(plan).toMatchObject([{ amount: 1000 }]);
  });

  it("без долга плана нет", () => {
    expect(plannedRepayments(card, 0, [], SINCE, HORIZON, TODAY)).toEqual([]);
  });

  it("горизонт раньше начала учёта плана не даёт", () => {
    expect(plannedRepayments(card, 1000, [], SINCE, "2026-08-01", TODAY)).toEqual([]);
  });
});

describe("repaymentDraft", () => {
  const state = (ops: Operation[], asOf = "2026-12-10") => creditCardState(card, 0, ops, SINCE, asOf);

  it("подставляет остаток ближайшей даты погашения", () => {
    const draft = repaymentDraft(state([spend("2026-12-01", 1200, "2026-12-24")]), "2026-12-10", "actual");
    expect(draft).toEqual({ amount: 1200, date: "2026-12-10", dueDate: "2026-12-24", target: "due" });
  });

  it("для плана датой берётся дата погашения", () => {
    const draft = repaymentDraft(state([spend("2026-12-01", 1200, "2026-12-24")]), "2026-12-10", "planned");
    expect(draft.date).toBe("2026-12-24");
  });

  it("если дата погашения прошла, план ставится на сегодня", () => {
    const draft = repaymentDraft(state([spend("2026-11-01", 100, "2026-12-01")]), "2026-12-10", "planned");
    expect(draft.date).toBe("2026-12-10");
  });

  it("долга нет — гасить нечего", () => {
    expect(repaymentDraft(state([]), "2026-12-10", "actual")).toMatchObject({ amount: 0, target: "none" });
  });
});
