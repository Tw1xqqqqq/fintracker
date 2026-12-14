import type { CreditCard, Operation } from "../types";

// Кредитка по замечанию куратора 14.12. Вместо дня выписки и платёжного
// периода задаётся беспроцентный период в днях. У каждой траты своя дата
// погашения: по умолчанию это дата траты плюс беспроцентный период, и
// пользователь может её поправить, чтобы совпадало с банком.
// Погашения закрывают траты с самой ранней датой погашения. Остаток каждой
// даты погашения встаёт в план бюджета на эту дату.

export const DEFAULT_GRACE_DAYS = 50;
export const SOON_DAYS = 5;

// Долг с одной датой погашения: сколько потрачено, сколько уже внесено.
export interface CreditDue {
  dueDate: string; // до какой даты погасить, чтобы не платить проценты
  spent: number;
  paid: number;
  remaining: number;
  overdue: boolean; // дата прошла, а долг не закрыт
}

export type CreditStatus = "clear" | "due" | "soon" | "overdue";

export interface CreditCardState {
  debt: number; // текущий долг
  available: number; // доступный лимит
  dues: CreditDue[]; // даты погашения с остатком, по возрастанию
  nextDue: CreditDue | null; // ближайшая из них
  status: CreditStatus;
  daysLeft: number | null; // дней до nextDue (отрицательно — просрочка)
}

// Префикс плановых погашений, которые строит автоплан. В расчёт долга они не
// входят: иначе план погашал бы собственный план.
export const REPAY_ID_PREFIX = "cc-repay";

export function repaymentPlanId(accountId: string, dueDate: string): string {
  return `${REPAY_ID_PREFIX}:${accountId}:${dueDate}`;
}

export function isRepaymentPlanId(id: string): boolean {
  return id.startsWith(`${REPAY_ID_PREFIX}:`);
}

function parse(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function addDaysIso(date: string, days: number): string {
  const d = parse(date);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((parse(to).getTime() - parse(from).getTime()) / 86_400_000);
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

export function graceDaysOf(card: CreditCard): number {
  return card.graceDays > 0 ? card.graceDays : DEFAULT_GRACE_DAYS;
}

// Дата погашения по умолчанию: дата траты плюс беспроцентный период.
export function defaultDueDate(spendDate: string, card: CreditCard): string {
  return addDaysIso(spendDate, graceDaysOf(card));
}

// Дата погашения траты: заданная пользователем или по умолчанию.
export function spendDueDate(operation: Operation, card: CreditCard): string {
  return operation.dueDate || defaultDueDate(operation.date, card);
}

// Влияние операции на долг по карте: покупка и списание с карты увеличивают
// долг, возврат и погашение (перевод на карту) — уменьшают.
export function debtDelta(operation: Operation, accountId: string): number {
  if (operation.type === "transfer") {
    if (operation.accountId !== accountId) return 0;
    if (operation.targetAccountId === accountId) return -operation.amount;
    if (operation.sourceAccountId === accountId) return operation.amount;
    return 0;
  }
  if (operation.accountId !== accountId) return 0;
  return operation.type === "expense" ? operation.amount : -operation.amount;
}

// Раскладывает долг по датам погашения. Стартовый долг (на начало учёта)
// считается тратой в день начала учёта. Все погашения и возвраты закрывают
// долг, начиная с самой ранней даты погашения.
export function debtByDueDate(
  card: CreditCard,
  startDebt: number,
  operations: Operation[],
  since: string,
  asOf: string
): CreditDue[] {
  const spent = new Map<string, number>();
  if (startDebt > 0) spent.set(defaultDueDate(since, card), startDebt);
  let repaid = 0;

  for (const operation of operations) {
    const delta = debtDelta(operation, card.accountId);
    if (delta > 0) {
      const due = spendDueDate(operation, card);
      spent.set(due, (spent.get(due) ?? 0) + delta);
    } else if (delta < 0) {
      repaid -= delta;
    }
  }

  return Array.from(spent.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([dueDate, amount]) => {
      const paid = Math.min(amount, repaid);
      repaid -= paid;
      const remaining = round(amount - paid);
      return {
        dueDate,
        spent: round(amount),
        paid: round(paid),
        remaining,
        overdue: remaining > 0 && asOf > dueDate
      };
    });
}

// Состояние карты на дату asOf по фактическим операциям.
export function creditCardState(
  card: CreditCard,
  startDebt: number,
  operations: Operation[],
  since: string,
  asOf: string
): CreditCardState {
  const actual = operations.filter(
    (op) => op.status === "actual" && op.date >= since && op.date <= asOf
  );
  const debt = round(
    Math.max(0, actual.reduce((sum, op) => sum + debtDelta(op, card.accountId), startDebt))
  );
  const dues = debtByDueDate(card, startDebt, actual, since, asOf).filter(
    (due) => due.remaining > 0
  );
  const nextDue = dues[0] ?? null;

  let status: CreditStatus = "clear";
  let daysLeft: number | null = null;
  if (nextDue) {
    daysLeft = daysBetween(asOf, nextDue.dueDate);
    status = nextDue.overdue ? "overdue" : daysLeft <= SOON_DAYS ? "soon" : "due";
  }

  return {
    debt,
    available: round(Math.max(0, card.creditLimit - debt)),
    dues,
    nextDue,
    status,
    daysLeft
  };
}

export interface RepaymentPlanItem {
  id: string; // детерминированный: cc-repay:<карта>:<дата погашения>
  cardId: string;
  dueDate: string;
  date: string; // дата в плане: дата погашения, а если она прошла — сегодня
  amount: number;
}

// Автоплан погашения: по каждой дате погашения с остатком ставится плановый
// перевод «свой счёт → карта». Учитываются и фактические, и плановые траты и
// погашения, кроме самих плановых погашений автоплана.
export function plannedRepayments(
  card: CreditCard,
  startDebt: number,
  operations: Operation[],
  since: string,
  horizon: string,
  today: string
): RepaymentPlanItem[] {
  if (horizon < since) return [];
  const relevant = operations.filter(
    (op) => !isRepaymentPlanId(op.id) && op.date >= since && op.date <= horizon
  );
  return debtByDueDate(card, startDebt, relevant, since, today)
    .filter((due) => due.remaining > 0)
    .map((due) => ({
      id: repaymentPlanId(card.accountId, due.dueDate),
      cardId: card.accountId,
      dueDate: due.dueDate,
      date: due.dueDate < today ? today : due.dueDate,
      amount: due.remaining
    }));
}

// Что подставить в диалог погашения. Отдельная функция, а не логика в
// компоненте: сумму и дату проверяют тесты.
export interface RepaymentDraft {
  amount: number; // сколько вносим по умолчанию
  date: string; // дата операции
  dueDate: string | null; // ближайшая дата погашения
  target: "due" | "debt" | "none"; // что гасим: ближайшую дату, весь долг или нечего
}

// status = actual — «погасил сегодня», датой берётся today.
// status = planned — датой берётся ближайшая дата погашения, а если она уже
// прошла — сегодня.
export function repaymentDraft(
  state: CreditCardState,
  today: string,
  status: "actual" | "planned"
): RepaymentDraft {
  const due = state.nextDue;
  if (due && due.remaining > 0) {
    return {
      amount: round(due.remaining),
      date: status === "planned" && due.dueDate > today ? due.dueDate : today,
      dueDate: due.dueDate,
      target: "due"
    };
  }
  if (state.debt > 0) {
    return { amount: round(state.debt), date: today, dueDate: null, target: "debt" };
  }
  return { amount: 0, date: today, dueDate: null, target: "none" };
}
