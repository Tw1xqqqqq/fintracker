import { describe, expect, it } from "vitest";
import type { Account, Category, Operation, RecurringRule, WeekPlan } from "../types";
import {
  aggregateWeeks,
  balanceSeries,
  budgetBalances,
  computeAccountBalances,
  confirmedOperationId,
  editedOccurrenceId,
  occurrencesToGenerate,
  parseRecurringOccurrenceId,
  pendingRecurringOperations,
  computeExpectedBalance,
  computeWeeklyBalance,
  generateWeeks,
  manualPlanAmountForTarget,
  recurringOccurrences,
  recurringRuleOccurrences,
  suggestWeeklyAverages
} from "./finance";

let opSeq = 0;
function op(
  date: string,
  type: Operation["type"],
  status: Operation["status"],
  amount: number
): Operation {
  opSeq += 1;
  return {
    id: `op-${opSeq}`,
    date,
    type,
    status,
    categoryId: "c",
    accountId: "a",
    amount,
    description: ""
  };
}

// Хелпер для компактного описания недели плана/факта.
function week(
  weekStart: string,
  incomePlan: number,
  expensePlan: number,
  incomeActual = 0,
  expenseActual = 0
): WeekPlan {
  return { weekStart, incomePlan, expensePlan, incomeActual, expenseActual };
}

describe("generateWeeks", () => {
  it("строит недели с шагом 7 дней до конца года", () => {
    const weeks = generateWeeks("2026-07-08");
    expect(weeks).toHaveLength(26);
    expect(weeks[0]).toEqual({ index: 0, start: "2026-07-08", end: "2026-07-14" });
    expect(weeks[weeks.length - 1].start).toBe("2026-12-30");
  });

  it("включает неделю, если её начало не позже конца горизонта", () => {
    const weeks = generateWeeks("2026-07-08", "2026-07-28");
    expect(weeks.map((w) => w.start)).toEqual(["2026-07-08", "2026-07-15", "2026-07-22"]);
  });

  it("недели непрерывны: начало каждой = день после конца предыдущей", () => {
    const weeks = generateWeeks("2026-07-08");
    for (let i = 1; i < weeks.length; i += 1) {
      const prevEnd = new Date(`${weeks[i - 1].end}T00:00:00Z`).getTime();
      const start = new Date(`${weeks[i].start}T00:00:00Z`).getTime();
      expect(start - prevEnd).toBe(24 * 60 * 60 * 1000);
    }
  });

  it("возвращает пустой список при мусорной дате или end < start", () => {
    expect(generateWeeks("не дата")).toEqual([]);
    expect(generateWeeks("2026-07-08", "2026-07-01")).toEqual([]);
  });
});

describe("balanceSeries", () => {
  it("переносит остаток недели на следующую (знаки план-нетто)", () => {
    const series = balanceSeries(10, [week("w1", 100, 40), week("w2", 0, 50)]);
    // w1: 10 + (100-40) = 70; w2: 70 + (0-50) = 20
    expect(series[0].balance).toBe(70);
    expect(series[1].openingBalance).toBe(70); // перенос остатка
    expect(series[1].balance).toBe(20);
  });

  it("факт переопределяет план, если по неделе есть факт", () => {
    const [row] = balanceSeries(0, [week("w", 100, 40, 30, 10)]);
    expect(row.planNet).toBe(60);
    expect(row.actualNet).toBe(20);
    expect(row.effectiveNet).toBe(20); // взят факт, не план
    expect(row.balance).toBe(20);
  });

  it("помечает недели с отрицательным балансом как кассовый разрыв", () => {
    const series = balanceSeries(30, [week("w1", 0, 50), week("w2", 100, 0)]);
    // w1: 30 - 50 = -20 (разрыв); w2: -20 + 100 = 80 (норма)
    expect(series[0].balance).toBe(-20);
    expect(series[0].isCashGap).toBe(true);
    expect(series[1].isCashGap).toBe(false);
  });

  it("пустой список недель даёт пустой результат", () => {
    expect(balanceSeries(1000, [])).toEqual([]);
  });
});

describe("budgetBalances", () => {
  it("прогноз недели без факта идёт от фактического остатка (скрин из тестирования)", () => {
    const { plan, effective } = budgetBalances(0, [
      week("w1", 0, 0, 73502, 0),
      week("w2", 0, 0, 50861, 8509),
      week("w3", 9000, 9500),
      week("w4", 0, 0)
    ]);
    // было: неделя 3 = −500 (чисто плановая цепочка), теперь 115854 − 500
    expect(effective).toEqual([73502, 115854, 115354, 115354]);
    expect(plan).toEqual([0, 0, -500, -500]);
  });

  it("неделя без факта между неделями с фактом берёт план", () => {
    const { effective } = budgetBalances(100, [
      week("w1", 0, 0, 0, 50),
      week("w2", 0, 30),
      week("w3", 0, 0, 10, 0)
    ]);
    expect(effective).toEqual([50, 20, 30]);
  });
});

describe("aggregateWeeks", () => {
  const weeks = generateWeeks("2026-07-08", "2026-07-28"); // 08–14, 15–21, 22–28

  it("раскладывает операции по неделям и делит план/факт", () => {
    const plans = aggregateWeeks(
      [
        op("2026-07-08", "income", "actual", 100), // неделя 0, факт-доход
        op("2026-07-14", "expense", "actual", 30), // неделя 0, факт-расход (граница)
        op("2026-07-16", "expense", "planned", 50), // неделя 1, план-расход
        op("2026-07-22", "income", "planned", 200) // неделя 2, план-доход
      ],
      weeks
    );
    expect(plans[0]).toEqual({
      weekStart: "2026-07-08",
      incomePlan: 0,
      expensePlan: 0,
      incomeActual: 100,
      expenseActual: 30
    });
    expect(plans[1].expensePlan).toBe(50);
    expect(plans[2].incomePlan).toBe(200);
  });

  it("суммирует несколько операций в одной неделе", () => {
    const plans = aggregateWeeks(
      [op("2026-07-09", "expense", "actual", 10), op("2026-07-10", "expense", "actual", 15)],
      weeks
    );
    expect(plans[0].expenseActual).toBe(25);
  });

  it("исключает переводы и операции вне диапазона недель", () => {
    const plans = aggregateWeeks(
      [
        op("2026-07-09", "transfer", "actual", 500), // перевод — игнор
        op("2026-07-01", "expense", "actual", 40), // до первой недели — игнор
        op("2026-09-01", "expense", "actual", 70) // после последней недели — игнор
      ],
      weeks
    );
    for (const plan of plans) {
      expect(plan.incomePlan + plan.expensePlan + plan.incomeActual + plan.expenseActual).toBe(0);
    }
  });

  it("результат агрегации подаётся в balanceSeries", () => {
    const plans = aggregateWeeks(
      [op("2026-07-08", "income", "actual", 100), op("2026-07-16", "expense", "planned", 40)],
      weeks
    );
    const series = balanceSeries(0, plans);
    expect(series[0].balance).toBe(100); // факт-доход
    expect(series[1].balance).toBe(60); // 100 − 40 план-расход, перенос остатка
  });
});

describe("computeWeeklyBalance", () => {
  const accounts: Account[] = [
    { id: "a", name: "Карта", type: "card", balance: 1000 },
    { id: "b", name: "Наличные", type: "cash", balance: 500 }
  ];

  it("стартовый баланс = сумма балансов счетов", () => {
    const result = computeWeeklyBalance(null, accounts, []);
    expect(result.initialBalance).toBe(1500);
  });

  it("без даты старта недели не строятся", () => {
    const result = computeWeeklyBalance(null, accounts, [op("2026-07-08", "expense", "actual", 200)]);
    expect(result.weeks).toEqual([]);
  });

  it("считает цепочку баланса от суммы счетов", () => {
    const result = computeWeeklyBalance("2026-07-08", accounts, [
      op("2026-07-08", "expense", "actual", 200)
    ]);
    expect(result.weeks[0].openingBalance).toBe(1500);
    expect(result.weeks[0].balance).toBe(1300); // 1500 − 200
  });

  it("обрезает хвост пустых недель до минимума при активности только в начале", () => {
    // старт в начале года -> 53 недели, но активна только неделя 0
    const result = computeWeeklyBalance("2026-01-01", accounts, [
      op("2026-01-01", "expense", "actual", 200)
    ]);
    expect(result.weeks).toHaveLength(4); // минимум для контекста, а не 53
  });

  it("растягивает диапазон до последней активной недели", () => {
    // операция в неделе с индексом 10 (2026-01-01 + 70 дней = 2026-03-12)
    const result = computeWeeklyBalance("2026-01-01", accounts, [
      op("2026-03-12", "income", "planned", 500)
    ]);
    expect(result.weeks).toHaveLength(11); // недели 0..10 включительно
  });

  it("подхватывает ручной план из planned-операций и пересчитывает баланс", () => {
    const result = computeWeeklyBalance("2026-07-08", accounts, [
      op("2026-07-08", "expense", "planned", 300)
    ]);
    expect(result.weeks[0].expensePlan).toBe(300);
    expect(result.weeks[0].balance).toBe(1200); // 1500 − 300 (план расхода, факта нет)
  });
});

describe("suggestWeeklyAverages", () => {
  it("делит факт прошлого года по статье на 52", () => {
    const averages = suggestWeeklyAverages(
      [
        op("2025-02-01", "expense", "actual", 5200), // прошлый год
        op("2025-06-01", "expense", "actual", 5200), // та же статья 'c'
        op("2026-01-01", "expense", "actual", 9999) // текущий год — игнор
      ],
      2026
    );
    expect(averages.get("c")).toBe(200); // (5200+5200)/52
  });

  it("игнорирует план и переводы", () => {
    const averages = suggestWeeklyAverages(
      [
        op("2025-03-01", "expense", "planned", 5200),
        op("2025-03-01", "transfer", "actual", 5200)
      ],
      2026
    );
    expect(averages.size).toBe(0);
  });
});

// Две связанные ноги перевода (как их создаёт upsertOperation): out на счёте-
// источнике и in на счёте-получателе, с общим transferId.
function transferLegs(
  transferId: string,
  date: string,
  sourceId: string,
  targetId: string,
  amount: number
): Operation[] {
  const base = {
    date,
    type: "transfer" as const,
    status: "actual" as const,
    categoryId: null,
    amount,
    description: "",
    sourceAccountId: sourceId,
    targetAccountId: targetId,
    transferId
  };
  return [
    { ...base, id: `${transferId}:out`, accountId: sourceId },
    { ...base, id: `${transferId}:in`, accountId: targetId }
  ];
}

describe("переводы между счетами (без задвоения)", () => {
  const accounts: Account[] = [
    { id: "card", name: "Карта", type: "card", balance: 1000 },
    { id: "cash", name: "Наличные", type: "cash", balance: 500 }
  ];
  const legs = transferLegs("t1", "2026-07-08", "card", "cash", 300);

  it("aggregateWeeks игнорирует обе ноги перевода", () => {
    const weeks = generateWeeks("2026-07-08", "2026-07-14");
    const [week] = aggregateWeeks(legs, weeks);
    expect(week.incomePlan + week.expensePlan + week.incomeActual + week.expenseActual).toBe(0);
  });

  it("computeWeeklyBalance: общий баланс не меняется от перевода", () => {
    const result = computeWeeklyBalance("2026-07-08", accounts, legs);
    expect(result.initialBalance).toBe(1500);
    expect(result.weeks[0].balance).toBe(1500); // перевод внутри своих счетов нейтрален
  });

  it("computeExpectedBalance: сверка не видит расхождения от перевода", () => {
    expect(computeExpectedBalance(accounts, legs, "2026-07-10")).toBe(1500);
  });

  it("перевод не ломает соседние фактические операции", () => {
    const ops = [...legs, op("2026-07-09", "expense", "actual", 200)];
    const result = computeWeeklyBalance("2026-07-08", accounts, ops);
    expect(result.weeks[0].balance).toBe(1300); // только расход, ноги не считаются
    expect(computeExpectedBalance(accounts, ops, "2026-07-10")).toBe(1300);
  });

  it("перевод двигает остатки счетов, но общий итог не меняет", () => {
    const balances = computeAccountBalances(accounts, legs);
    const byId = Object.fromEntries(balances.map((b) => [b.account.id, b.balance]));
    expect(byId.card).toBe(700); // 1000 − 300 (списание с источника)
    expect(byId.cash).toBe(800); // 500 + 300 (зачисление на получатель)
    // сумма по счетам = общий баланс = сумма стартовых
    expect(balances.reduce((s, b) => s + b.balance, 0)).toBe(1500);
  });
});

describe("pendingRecurringOperations", () => {
  function recurringPlanned(id: string, date: string, amount: number): Operation {
    return {
      id,
      date,
      type: "expense",
      status: "planned",
      categoryId: "c",
      accountId: "a",
      amount,
      description: "",
      recurringId: "rule-1"
    };
  }

  it("возвращает регулярные плановые операции недели, не внесённые в факт", () => {
    const ops = [recurringPlanned("rec:rule-1:2026-07-22", "2026-07-22", 30000)];
    const pending = pendingRecurringOperations(ops, "2026-07-20", "2026-07-26");
    expect(pending.map((op) => op.id)).toEqual(["rec:rule-1:2026-07-22"]);
  });

  it("не возвращает уже подтверждённые", () => {
    const planned = recurringPlanned("rec:rule-1:2026-07-22", "2026-07-22", 30000);
    const confirmed: Operation = {
      ...planned,
      id: confirmedOperationId(planned.id),
      status: "actual",
      recurringId: null
    };
    expect(pendingRecurringOperations([planned, confirmed], "2026-07-20", "2026-07-26")).toEqual([]);
  });

  it("игнорирует нерегулярный план и операции вне диапазона", () => {
    const manual: Operation = {
      ...recurringPlanned("manual-plan:2026-07-22:c", "2026-07-22", 500),
      recurringId: null
    };
    const outside = recurringPlanned("rec:rule-1:2026-08-05", "2026-08-05", 30000);
    expect(pendingRecurringOperations([manual, outside], "2026-07-20", "2026-07-26")).toEqual([]);
  });
});

describe("computeAccountBalances", () => {
  const accounts: Account[] = [
    { id: "card", name: "Карта", type: "card", balance: 1000 },
    { id: "cash", name: "Наличные", type: "cash", balance: 500 }
  ];

  function accOp(
    id: string,
    date: string,
    type: Operation["type"],
    amount: number,
    accountId: string
  ): Operation {
    return {
      id,
      date,
      type,
      status: "actual",
      categoryId: type === "transfer" ? null : "c",
      accountId,
      amount,
      description: ""
    };
  }

  it("доход и расход меняют остаток нужного счёта", () => {
    const ops = [
      accOp("i", "2026-07-01", "income", 2000, "card"),
      accOp("e", "2026-07-02", "expense", 300, "cash")
    ];
    const byId = Object.fromEntries(
      computeAccountBalances(accounts, ops).map((b) => [b.account.id, b.balance])
    );
    expect(byId.card).toBe(3000); // 1000 + 2000
    expect(byId.cash).toBe(200); // 500 − 300
  });

  it("план и будущие (после asOfDate) операции не учитываются", () => {
    const ops = [
      accOp("planned", "2026-07-01", "expense", 999, "card"),
      accOp("future", "2026-08-01", "expense", 100, "card")
    ];
    ops[0].status = "planned";
    const byId = Object.fromEntries(
      computeAccountBalances(accounts, ops, "2026-07-15").map((b) => [b.account.id, b.balance])
    );
    expect(byId.card).toBe(1000); // план и операция позже даты игнорируются
  });

  it("сумма остатков счетов равна computeExpectedBalance", () => {
    const legs = transferLegs("t9", "2026-07-05", "card", "cash", 200);
    const ops = [...legs, accOp("e", "2026-07-06", "expense", 150, "card")];
    const total = computeAccountBalances(accounts, ops, "2026-07-31").reduce(
      (s, b) => s + b.balance,
      0
    );
    expect(total).toBe(computeExpectedBalance(accounts, ops, "2026-07-31"));
    expect(total).toBe(1350); // 1500 − 150
  });
});

describe("computeExpectedBalance", () => {
  const accounts: Account[] = [
    { id: "a", name: "Карта", type: "card", balance: 1000 },
    { id: "b", name: "Наличные", type: "cash", balance: 500 }
  ];

  it("складывает счета и нетто фактических операций по дату", () => {
    const expected = computeExpectedBalance(
      accounts,
      [
        op("2026-07-01", "income", "actual", 300),
        op("2026-07-05", "expense", "actual", 100)
      ],
      "2026-07-10"
    );
    expect(expected).toBe(1700); // 1500 + 300 − 100
  });

  it("игнорирует план, переводы и операции позже даты сверки", () => {
    const expected = computeExpectedBalance(
      accounts,
      [
        op("2026-07-01", "expense", "planned", 999),
        op("2026-07-02", "transfer", "actual", 999),
        op("2026-07-20", "expense", "actual", 999) // позже даты
      ],
      "2026-07-10"
    );
    expect(expected).toBe(1500);
  });
});

describe("recurringOccurrences", () => {
  it("повтор каждые 30 дней до горизонта", () => {
    const dates = recurringOccurrences("2026-01-01", 30, null, "2026-03-15");
    expect(dates).toEqual(["2026-01-01", "2026-01-31", "2026-03-02"]);
  });

  it("останавливается на endDate правила, если он раньше горизонта", () => {
    const dates = recurringOccurrences("2026-01-01", 7, "2026-01-20", "2026-12-31");
    expect(dates).toEqual(["2026-01-01", "2026-01-08", "2026-01-15"]);
  });

  it("возвращает пустой список при некорректных данных", () => {
    expect(recurringOccurrences("2026-01-01", 0, null, "2026-12-31")).toEqual([]);
    expect(recurringOccurrences("2026-05-01", 30, null, "2026-01-01")).toEqual([]);
  });
});

describe("manualPlanAmountForTarget", () => {
  it("вычитает регулярную часть из общего значения ячейки", () => {
    expect(manualPlanAmountForTarget(1500, 1200, 200)).toBe(500);
  });

  it("не позволяет опустить общий план ниже регулярных операций", () => {
    expect(manualPlanAmountForTarget(999, 1200, 200)).toBeNull();
  });

  it("удаляет только ручную часть при выборе суммы регулярных операций", () => {
    expect(manualPlanAmountForTarget(1000, 1200, 200)).toBe(0);
  });
});

function recurringRule(overrides: Partial<RecurringRule> = {}): RecurringRule {
  return {
    id: "rule-1",
    type: "expense",
    categoryId: "c",
    accountId: "a",
    amount: 100,
    recurrenceKind: "daily",
    intervalDays: 1,
    startDate: "2026-07-07",
    endDate: null,
    occurrenceCount: null,
    description: "",
    ...overrides
  };
}

describe("recurringRuleOccurrences", () => {
  it("повторяет ежемесячно в то же число месяца", () => {
    const dates = recurringRuleOccurrences(
      recurringRule({ recurrenceKind: "monthly", intervalDays: 30, occurrenceCount: 4 }),
      "2027-12-31"
    );
    expect(dates).toEqual(["2026-07-07", "2026-08-07", "2026-09-07", "2026-10-07"]);
  });

  it("ежемесячный платёж 31-го числа в коротком месяце уходит на последний день", () => {
    const dates = recurringRuleOccurrences(
      recurringRule({ recurrenceKind: "monthly", startDate: "2026-01-31", occurrenceCount: 3 }),
      "2027-12-31"
    );
    expect(dates).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
  });

  it("старое правило «порядковый день недели» тоже считается по числу", () => {
    const dates = recurringRuleOccurrences(
      recurringRule({
        recurrenceKind: "interval",
        intervalUnit: "month",
        intervalDays: 1,
        monthlyMode: "weekday",
        occurrenceCount: 3
      }),
      "2027-12-31"
    );
    expect(dates).toEqual(["2026-07-07", "2026-08-07", "2026-09-07"]);
  });

  it("пропускает выходные и учитывает количество повторов", () => {
    const dates = recurringRuleOccurrences(
      recurringRule({
        recurrenceKind: "weekdays",
        startDate: "2026-07-10",
        occurrenceCount: 4
      }),
      "2026-07-31"
    );
    expect(dates).toEqual(["2026-07-10", "2026-07-13", "2026-07-14", "2026-07-15"]);
  });

  it("останавливает ежегодные повторы по дате окончания", () => {
    const dates = recurringRuleOccurrences(
      recurringRule({
        recurrenceKind: "yearly",
        intervalDays: 365,
        startDate: "2024-02-29",
        endDate: "2026-12-31"
      }),
      "2030-12-31"
    );
    expect(dates).toEqual(["2024-02-29", "2025-02-28", "2026-02-28"]);
  });

  it("custom: еженедельно по выбранным дням (пн, ср), не раньше даты старта", () => {
    const dates = recurringRuleOccurrences(
      recurringRule({
        recurrenceKind: "interval",
        intervalDays: 1,
        intervalUnit: "week",
        weekdays: [1, 3], // старт 2026-07-07 — вторник; пн той же недели пропускается
        startDate: "2026-07-07"
      }),
      "2026-07-20"
    );
    expect(dates).toEqual(["2026-07-08", "2026-07-13", "2026-07-15", "2026-07-20"]);
  });

  it("custom: каждые 2 недели по вторникам с ограничением по количеству", () => {
    const dates = recurringRuleOccurrences(
      recurringRule({
        recurrenceKind: "interval",
        intervalDays: 2,
        intervalUnit: "week",
        weekdays: [2],
        startDate: "2026-07-07",
        occurrenceCount: 3
      }),
      "2027-12-31"
    );
    expect(dates).toEqual(["2026-07-07", "2026-07-21", "2026-08-04"]);
  });

  it("custom: ежемесячно в то же число с поджатием к концу месяца", () => {
    const dates = recurringRuleOccurrences(
      recurringRule({
        recurrenceKind: "interval",
        intervalDays: 1,
        intervalUnit: "month",
        monthlyMode: "date",
        startDate: "2026-01-31",
        occurrenceCount: 3
      }),
      "2027-12-31"
    );
    expect(dates).toEqual(["2026-01-31", "2026-02-28", "2026-03-31"]);
  });

  it("custom: раз в 2 года", () => {
    const dates = recurringRuleOccurrences(
      recurringRule({
        recurrenceKind: "interval",
        intervalDays: 2,
        intervalUnit: "year",
        startDate: "2026-07-07",
        occurrenceCount: 3
      }),
      "2032-12-31"
    );
    expect(dates).toEqual(["2026-07-07", "2028-07-07", "2030-07-07"]);
  });
});

describe("вхождения регулярных правил", () => {
  it("разбирает id сгенерированного и отредактированного вхождения", () => {
    const occurrence = { ruleId: "9f2e-ab", date: "2026-11-07" };
    expect(parseRecurringOccurrenceId("rec:9f2e-ab:2026-11-07")).toEqual(occurrence);
    expect(parseRecurringOccurrenceId(editedOccurrenceId(occurrence))).toEqual(occurrence);
  });

  // BUG-13: перегенерация сносит будущие вхождения запросом DELETE ... id LIKE 'rec:%'.
  // Отредактированное вхождение переживает её только потому, что его id начинается
  // с другого префикса. Смена префикса на "rec:" молча теряла бы правку пользователя.
  it("id отредактированного вхождения не попадает под удаление при перегенерации", () => {
    const id = editedOccurrenceId({ ruleId: "9f2e-ab", date: "2026-11-07" });
    expect(id.startsWith("rec:")).toBe(false);
    expect(id).toBe("rec-edit:9f2e-ab:2026-11-07");
  });

  it("не путает с подтверждённым фактом и обычными операциями", () => {
    expect(parseRecurringOccurrenceId("confirm:rec:9f2e-ab:2026-11-07")).toBeNull();
    expect(parseRecurringOccurrenceId("manual-plan:2026-11-02:food")).toBeNull();
    expect(parseRecurringOccurrenceId("op-123")).toBeNull();
  });

  const dates = ["2026-10-07", "2026-10-21", "2026-11-04", "2026-11-18"];

  it("у правила с прошлыми вхождениями пересоздаются только будущие даты", () => {
    expect(occurrencesToGenerate(dates, "2026-10-29", true, new Set())).toEqual([
      "2026-11-04",
      "2026-11-18"
    ]);
  });

  it("новое правило со стартом в прошлом раскладывается целиком", () => {
    expect(occurrencesToGenerate(dates, "2026-10-29", false, new Set())).toEqual(dates);
  });

  it("удалённые и отредактированные вручную даты пропускаются", () => {
    expect(occurrencesToGenerate(dates, "2026-10-29", true, new Set(["2026-11-04"]))).toEqual([
      "2026-11-18"
    ]);
  });
});
