export type OperationType = "income" | "expense" | "transfer";

export type OperationStatus = "planned" | "actual";

export interface Account {
  id: string;
  name: string;
  type: "cash" | "card" | "savings" | "credit";
  balance: number;
}

// Настройки кредитки (льготный период по расчётному периоду).
// Долг хранится в балансе счёта: стартовый баланс кредитки ≤ 0.
export interface CreditCard {
  accountId: string;
  creditLimit: number;
  statementDay: number; // день выписки, 1–31 (31 в коротком месяце — последний день)
  paymentDays: number; // платёжный период: дней от выписки до даты платежа
  repayBufferDays: number; // за сколько дней до даты платежа планировать погашение
  categoryId?: string | null; // техническая статья «Кредитки», с которой связана карта
}

export type Capitalization = "none" | "monthly" | "end";

// Вклад: счёт типа savings плюс условия начисления процентов.
// Тело вклада живёт в балансе счёта и в пополнениях и снятиях (переводах).
export interface Deposit {
  accountId: string;
  rate: number; // % годовых, 0–100
  openDate: string;
  closeDate: string | null; // null — вклад без срока
  capitalization: Capitalization;
  planInterest: boolean; // устарело: проценты в доходы плана больше не попадают
  categoryId?: string | null; // техническая статья «Копилка», с которой связан вклад
}

// Техническая статья двойной записи: «Копилка» связывает вклады, «Кредитки»
// связывают кредитные карты. Стоит и в доходах, и в расходах бюджета.
export type TechnicalKind = "savings" | "credit";

export interface Category {
  id: string;
  name: string;
  type: Exclude<OperationType, "transfer">;
  color: string;
  technical?: TechnicalKind | null; // null — обычная статья
}

export interface Operation {
  id: string;
  date: string;
  type: OperationType;
  status: OperationStatus;
  categoryId: string | null;
  accountId: string;
  amount: number;
  description: string;
  recurringId?: string | null;
  sourceAccountId?: string | null;
  targetAccountId?: string | null;
  transferId?: string | null;
}

export interface WeekPlan {
  weekStart: string;
  incomePlan: number;
  expensePlan: number;
  incomeActual: number;
  expenseActual: number;
}

export interface Reconciliation {
  id: string;
  date: string;
  expected: number;
  actual: number;
  diff: number;
  operationId: string | null; // корректирующая операция, если создавалась
  createdAt: string;
}

export type RecurrenceKind =
  | "interval"
  | "daily"
  | "weekly"
  | "monthly"
  | "yearly"
  | "weekdays";

export type IntervalUnit = "day" | "week" | "month" | "year";

export interface RecurringRule {
  id: string;
  type: Exclude<OperationType, "transfer">;
  categoryId: string;
  accountId: string;
  amount: number;
  recurrenceKind: RecurrenceKind;
  intervalDays: number; // счётчик интервала (в единицах intervalUnit; для kind != interval — дни)
  intervalUnit?: IntervalUnit; // для kind = interval; по умолчанию "day"
  weekdays?: number[] | null; // для unit = week: 1 (пн) … 7 (вс)
  monthlyMode?: "date" | "weekday" | null; // unit = month: то же число / порядковый день недели
  startDate: string;
  endDate: string | null; // null = без конца
  occurrenceCount: number | null; // null = ограничение по количеству не задано
  description: string;
}

