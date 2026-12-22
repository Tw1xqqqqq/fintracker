import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeftRight,
  CalendarDays,
  CalendarSync,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  Copy,
  Plus,
  Repeat,
  Scale,
  Sparkles,
  TriangleAlert,
  Wallet
} from "lucide-react";
import type { Account, Category, CreditCard, Deposit, Operation, RecurringRule } from "../types";
import { RecurringManager } from "./RecurringManager";
import type { Week } from "../lib/finance";
import {
  budgetBalances,
  confirmedOperationId,
  generateWeeks,
  parseRecurringOccurrenceId,
  pendingRecurringOperations,
  suggestWeeklyAverages
} from "../lib/finance";
import {
  accountsInGroup,
  accountWeekSeries,
  initialGroupBalance,
  liquidBalanceAt,
  liquidBalanceSeries,
  liquidWeekFlows,
  technicalEntries
} from "../lib/accounts";
import type { TechnicalEntry, TechnicalFlowKind } from "../lib/accounts";
import { addDaysIso, DEFAULT_GRACE_DAYS } from "../lib/credit";
import {
  categoryUsage,
  deleteCategory,
  deleteOperation,
  ensureAdjustmentCategory,
  getSetting,
  listAccounts,
  listCategories,
  listCreditCards,
  listDeposits,
  listOperations,
  listRecurringRules,
  regenerateCardRepayments,
  regenerateDepositInterest,
  regenerateRecurringOperations,
  updateRecurringOccurrence,
  upsertCategory,
  upsertOperation,
  upsertRecurringRule
} from "../lib/repository";
import { CategoryForm } from "./CategoryForm";
import { OperationPopover } from "./OperationPopover";
import { CellOperationsPopover } from "./CellOperationsPopover";
import { OperationForm } from "./OperationForm";
import { CreditSpendsDialog } from "./CreditSpendsDialog";
import { FactEntryDialog } from "./FactEntryDialog";
import { ReconcileDialog } from "./ReconcileDialog";
import type { Correction } from "./ReconcileDialog";
import { copyPlanFromPreviousYear, hasOwnPlan, yearOf, yearRange } from "../lib/budgetYears";
import { withSymbol } from "../lib/currency";
import { defaultDateInWeek, newId, shortDate, todayIso } from "../lib/dates";
import { deleteBlockedMessage, errorText } from "../lib/usage";

const PAGE_SIZE = 6;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// Суммы в таблице — без группировки, обозначение валюты вплотную, как в макете (35000₽).
const fmtPlain = new Intl.NumberFormat("ru-RU", {
  maximumFractionDigits: 0,
  useGrouping: false
});

function money(value: number): string {
  return withSymbol(fmtPlain.format(value));
}

function planKey(weekStart: string, categoryId: string) {
  return `${weekStart}|${categoryId}`;
}

function manualPlanId(weekStart: string, categoryId: string) {
  return `manual-plan:${weekStart}:${categoryId}`;
}

function pluralOperations(count: number) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} операция`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} операции`;
  return `${count} операций`;
}

type Mode = "plan" | "fact";

// Строка технической статьи: статья, её вид и привязанные счета.
type TechLine = {
  article: Category;
  kind: "savings" | "credit";
  accounts: Account[];
};

function techFlowKind(kind: TechLine["kind"], side: Category["type"]): TechnicalFlowKind {
  if (kind === "savings") return side === "income" ? "fromDeposit" : "toDeposit";
  return side === "income" ? "borrowed" : "repay";
}

const TECH_HINTS: Record<TechnicalFlowKind, string> = {
  toDeposit: "Пополнение вкладов со свободных денег\nВторая сторона записи: приход на вклад",
  fromDeposit: "Снятие с вкладов на свободные деньги\nВторая сторона записи: списание с вклада",
  borrowed: "Заёмные деньги: покупки и снятия по кредиткам\nСама покупка стоит в расходах по своей статье",
  repay: "Погашение кредиток со свободных денег\nВторая сторона записи: долг по карте уменьшается"
};

type BudgetTableProps = {
  weeks: Week[];
  year: number;
  years: number[]; // годы, на которые можно переключиться
  focusDate: string | null; // дата, к которой перейти при открытии
  onSelectYear: (year: number, focusDate: string | null) => void;
};

export function BudgetTable({ weeks, year, years, focusDate, onSelectYear }: BudgetTableProps) {
  const [categories, setCategories] = useState<Category[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  // Счёт для создаваемых план-операций: primaryAccountId из настроек, иначе первый.
  const [defaultAccountId, setDefaultAccountId] = useState("");
  const [operations, setOperations] = useState<Operation[]>([]);
  // Вклады и кредитки: к какой технической статье привязан каждый счёт.
  const [deposits, setDeposits] = useState<Deposit[]>([]);
  const [cards, setCards] = useState<CreditCard[]>([]);
  // Раскрытые технические статьи: ключ `${side}:${articleId}`.
  const [techOpen, setTechOpen] = useState<Set<string>>(new Set());
  // Статьи, на которых висит регулярное правило (для значка-календарика).
  const [recurringCatIds, setRecurringCatIds] = useState<Set<string>>(new Set());
  const [initialBalance, setInitialBalance] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // По умолчанию открывается «Факт»: его заносят чаще, а план правят реже.
  const [mode, setMode] = useState<Mode>("fact");
  // Регулярные платежи живут под таблицей бюджета, раздел по умолчанию свёрнут.
  const [recurringOpen, setRecurringOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<{
    income: boolean;
    expense: boolean;
    transfers: boolean;
  }>({
    income: false,
    expense: false,
    transfers: false
  });
  // Алерт о неподтверждённых регулярных операциях можно скрыть до перезагрузки данных.
  const [alertDismissed, setAlertDismissed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Плавающий тултип (один на таблицу): текст + координаты якоря.
  const [tip, setTip] = useState<{ text: string; x: number; y: number } | null>(null);

  const [formType, setFormType] = useState<Category["type"] | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [operationContext, setOperationContext] = useState<{
    categoryId: string;
    date: string;
    status: "actual" | "planned";
  } | null>(null);
  // Открытая ячейка со списком операций и операция, открытая на правку.
  const [cellContext, setCellContext] = useState<{
    categoryId: string;
    weekIdx: number;
    status: "actual" | "planned";
  } | null>(null);
  const [cellError, setCellError] = useState<string | null>(null);
  const [editingOperation, setEditingOperation] = useState<Operation | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  // Заготовка перевода из ячейки раздела «Переводы».
  const [transferDraft, setTransferDraft] = useState<Operation | null>(null);
  const [transferError, setTransferError] = useState<string | null>(null);
  // Окно трат по кредитке из ячейки дохода «Кредиток».
  const [spendsDraft, setSpendsDraft] = useState<{
    accountId: string;
    status: Operation["status"];
    date: string;
  } | null>(null);
  const [spendsError, setSpendsError] = useState<string | null>(null);
  const [since, setSince] = useState("");
  // Окно ввода факта по статье за неделю (пункт 19).
  const [factContext, setFactContext] = useState<{ categoryId: string; weekIdx: number } | null>(null);
  const [factError, setFactError] = useState<string | null>(null);
  // Сверка остатков с банком (пункт 17).
  const [reconOpen, setReconOpen] = useState(false);
  const [reconError, setReconError] = useState<string | null>(null);
  // Отклонение факта от плана показывается, только если включено в настройках.
  const [showDelta, setShowDelta] = useState(false);
  // Копирование плана прошлого года (пункт 13).
  const [copying, setCopying] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [copyOffered, setCopyOffered] = useState(true);
  // Раздел движения по вкладам и кредиткам (пункт 7).
  const [movesOpen, setMovesOpen] = useState(true);
  const datePickerRef = useRef<HTMLInputElement>(null);

  const today = todayIso();
  const currentIdx = useMemo(
    () => weeks.findIndex((week) => today >= week.start && today <= week.end),
    [weeks, today]
  );

  const [pageStart, setPageStart] = useState(() => {
    const target = focusDate ?? today;
    const idx = weeks.findIndex((week) => target >= week.start && target <= week.end);
    return idx >= 0 ? Math.floor(idx / PAGE_SIZE) * PAGE_SIZE : 0;
  });

  useEffect(() => {
    if (pageStart >= weeks.length) setPageStart(0);
  }, [weeks.length, pageStart]);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [cats, ops, accounts, primaryId, rules, depositList, cardList, startDate, delta] =
        await Promise.all([
          listCategories(),
          listOperations(),
          listAccounts(),
          getSetting("primaryAccountId"),
          listRecurringRules(),
          listDeposits(),
          listCreditCards(),
          getSetting("startDate"),
          getSetting("showPlanDelta")
        ]);
      setSince(startDate ?? "");
      setShowDelta(delta === "1");
      setOperations(ops);
      setDeposits(depositList);
      setCards(cardList);
      setRecurringCatIds(new Set(rules.map((rule) => rule.categoryId)));
      setAccounts(accounts);
      setDefaultAccountId(
        accounts.find((account) => account.id === primaryId)?.id ?? accounts[0]?.id ?? ""
      );
      // Цепочка «Итогового баланса» идёт от свободных денег: долг по кредиткам
      // и деньги на вкладах в неё не входят.
      // CORE-4: стартовый остаток года — свободные деньги на день перед первой
      // неделей. Иначе при переходе на следующий год первая неделя начиналась
      // бы со стартовых балансов счетов, а факт прошлого года терялся.
      const firstWeek = weeks[0];
      setInitialBalance(
        firstWeek
          ? liquidBalanceAt(accounts, ops, addDaysIso(firstWeek.start, -1))
          : initialGroupBalance(accounts, "liquid")
      );
      setCategories([...cats].sort((a, b) => a.name.localeCompare(b.name)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  // При открытии бюджета убираются плановые проценты по вкладам, которые
  // ставила прошлая версия: в доходы плана они больше не попадают.
  useEffect(() => {
    void (async () => {
      try {
        await regenerateDepositInterest();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
      await load();
    })();
  }, []);

  // Обычные статьи. Технические («Копилка», «Кредитки») идут отдельными строками.
  const regularCats = useMemo(() => categories.filter((c) => !c.technical), [categories]);
  const incomeCats = useMemo(
    () => regularCats.filter((c) => c.type === "income"),
    [regularCats]
  );
  const expenseCats = useMemo(
    () => regularCats.filter((c) => c.type === "expense"),
    [regularCats]
  );

  // Двойная запись. Каждая техническая статья собирает свои счета: вклады у
  // «Копилки», карты у «Кредиток». Счёт без явной привязки (вклад, который ещё
  // не настраивали) уходит в первую статью своего вида.
  const techLines = useMemo<TechLine[]>(() => {
    const lines: TechLine[] = [];
    for (const kind of ["savings", "credit"] as const) {
      const articles = categories.filter((c) => c.technical === kind);
      if (articles.length === 0) continue;
      const group = accountsInGroup(accounts, kind === "savings" ? "deposit" : "credit");
      const linkedTo = (accountId: string) => {
        const saved =
          kind === "savings"
            ? deposits.find((item) => item.accountId === accountId)?.categoryId
            : cards.find((item) => item.accountId === accountId)?.categoryId;
        return articles.find((article) => article.id === saved)?.id ?? articles[0].id;
      };
      for (const article of articles) {
        const linked = group.filter((account) => linkedTo(account.id) === article.id);
        if (linked.length > 0) lines.push({ article, kind, accounts: linked });
      }
    }
    return lines;
  }, [categories, accounts, deposits, cards]);

  // Записи технических статей по неделям, отдельно план и факт.
  const techByWeek = useMemo(
    () =>
      weeks.map((week) => ({
        planned: technicalEntries(accounts, operations, "planned", week.start, week.end),
        actual: technicalEntries(accounts, operations, "actual", week.start, week.end)
      })),
    [accounts, operations, weeks]
  );

  const techEntriesAt = useCallback(
    (
      line: TechLine,
      side: Category["type"],
      weekIdx: number,
      status: Operation["status"],
      accountId?: string
    ): TechnicalEntry[] => {
      const entries = techByWeek[weekIdx]?.[status === "planned" ? "planned" : "actual"] ?? [];
      const kind = techFlowKind(line.kind, side);
      const ids = new Set(accountId ? [accountId] : line.accounts.map((account) => account.id));
      return entries.filter((entry) => entry.kind === kind && ids.has(entry.accountId));
    },
    [techByWeek]
  );

  const techAmount = useCallback(
    (
      line: TechLine,
      side: Category["type"],
      weekIdx: number,
      status: Operation["status"],
      accountId?: string
    ) =>
      Math.round(
        techEntriesAt(line, side, weekIdx, status, accountId).reduce(
          (sum, entry) => sum + entry.amount,
          0
        ) * 100
      ) / 100,
    [techEntriesAt]
  );

  const plannedByCell = useMemo(() => {
    const totals = new Map<string, number>();
    const manual = new Map<string, number>();
    for (const operation of operations) {
      if (operation.status !== "planned" || operation.type === "transfer" || !operation.categoryId) {
        continue;
      }
      const week = weeks.find((item) => operation.date >= item.start && operation.date <= item.end);
      if (!week) continue;
      const key = planKey(week.start, operation.categoryId);
      totals.set(key, (totals.get(key) ?? 0) + operation.amount);
      if (operation.id.startsWith("manual-plan:")) {
        manual.set(key, (manual.get(key) ?? 0) + operation.amount);
      }
    }
    return { totals, manual };
  }, [operations, weeks]);

  // Факт по ячейкам: `${weekIdx}|${categoryId}` -> сумма и число операций.
  const factByCell = useMemo(() => {
    const map = new Map<string, { sum: number; count: number }>();
    if (weeks.length === 0) return map;
    const firstMs = Date.parse(`${weeks[0].start}T00:00:00Z`);
    for (const op of operations) {
      if (op.status !== "actual" || op.type === "transfer") continue;
      const ms = Date.parse(`${op.date}T00:00:00Z`);
      if (Number.isNaN(ms)) continue;
      const idx = Math.floor((ms - firstMs) / WEEK_MS);
      if (idx < 0 || idx >= weeks.length) continue;
      if (op.date < weeks[idx].start || op.date > weeks[idx].end) continue;
      const key = `${idx}|${op.categoryId}`;
      const entry = map.get(key) ?? { sum: 0, count: 0 };
      entry.sum += op.amount;
      entry.count += 1;
      map.set(key, entry);
    }
    return map;
  }, [operations, weeks]);

  const planAt = useCallback(
    (weekIdx: number, categoryId: string) =>
      plannedByCell.totals.get(planKey(weeks[weekIdx].start, categoryId)) ?? 0,
    [plannedByCell, weeks]
  );

  const factAt = useCallback(
    (weekIdx: number, categoryId: string) => factByCell.get(`${weekIdx}|${categoryId}`)?.sum ?? 0,
    [factByCell]
  );

  const factCountAt = useCallback(
    (weekIdx: number, categoryId: string) => factByCell.get(`${weekIdx}|${categoryId}`)?.count ?? 0,
    [factByCell]
  );

  // Итоги по группам и балансовые ряды на все недели (не только страницу).
  const totals = useMemo(() => {
    const n = weeks.length;
    const planIncome = new Array<number>(n).fill(0);
    const planExpense = new Array<number>(n).fill(0);
    const factIncome = new Array<number>(n).fill(0);
    const factExpense = new Array<number>(n).fill(0);

    for (let i = 0; i < n; i += 1) {
      for (const cat of incomeCats) {
        planIncome[i] += planAt(i, cat.id);
        factIncome[i] += factAt(i, cat.id);
      }
      for (const cat of expenseCats) {
        planExpense[i] += planAt(i, cat.id);
        factExpense[i] += factAt(i, cat.id);
      }
      // Двойная запись: технические статьи входят в доходы и расходы, поэтому
      // «Баланс» недели совпадает с изменением свободных денег.
      for (const line of techLines) {
        planIncome[i] += techAmount(line, "income", i, "planned");
        factIncome[i] += techAmount(line, "income", i, "actual");
        planExpense[i] += techAmount(line, "expense", i, "planned");
        factExpense[i] += techAmount(line, "expense", i, "actual");
      }
    }

    const balances = budgetBalances(
      initialBalance,
      weeks.map((week, i) => ({
        weekStart: week.start,
        incomePlan: planIncome[i],
        expensePlan: planExpense[i],
        incomeActual: factIncome[i],
        expenseActual: factExpense[i]
      }))
    );

    return {
      planIncome,
      planExpense,
      factIncome,
      factExpense,
      runningPlan: balances.plan,
      runningEffective: balances.effective
    };
  }, [weeks, incomeCats, expenseCats, planAt, factAt, initialBalance, techLines, techAmount]);

  // Цепочка свободных денег: «Итоговый баланс» и кассовые разрывы считаются
  // по ней, а не по сумме всех счетов.
  const liquid = useMemo(() => {
    const flows = liquidWeekFlows(accounts, operations, weeks);
    return liquidBalanceSeries(initialBalance, flows);
  }, [accounts, operations, weeks, initialBalance]);

  // «Данные за неделю заполнены» — по неделе есть хотя бы один факт.
  const weekHasFact = useMemo(
    () => weeks.map((_, i) => totals.factIncome[i] + totals.factExpense[i] > 0),
    [weeks, totals]
  );

  // Остаток свободных денег на конец недели: факт, если неделя заполнена,
  // иначе прогноз по плану — от остатка предыдущей недели.
  const runningEffective = liquid.effective;

  // Кассовый разрыв — неделя, на конец которой остаток уходит в минус.
  const cashGapWeeks = useMemo(() => runningEffective.map((value) => value < 0), [runningEffective]);

  // Регулярные плановые операции текущей недели, ещё не внесённые в факт.
  const pendingRecurring = useMemo(() => {
    if (currentIdx < 0) return [];
    const week = weeks[currentIdx];
    return pendingRecurringOperations(operations, week.start, week.end);
  }, [operations, weeks, currentIdx]);

  // Ячейки текущей недели, ждущие подтверждения (для бейджа «Подтвердите»).
  const pendingCells = useMemo(
    () => new Set(pendingRecurring.map((operation) => `${currentIdx}|${operation.categoryId}`)),
    [pendingRecurring, currentIdx]
  );

  const suggestions = useMemo(
    () =>
      weeks.length > 0
        ? suggestWeeklyAverages(operations, Number(weeks[0].start.slice(0, 4)))
        : new Map<string, number>(),
    [operations, weeks]
  );
  const hasSuggestions = Array.from(suggestions.values()).some((value) => value > 0);

  const applySuggestions = useCallback(async () => {
    const accountId = defaultAccountId;
    if (!accountId) {
      setError("Сначала добавьте хотя бы один счёт.");
      return;
    }
    const writes: Promise<void>[] = [];
    for (const category of categories) {
      const avg = suggestions.get(category.id) ?? 0;
      if (avg <= 0) continue;
      for (let weekIdx = 0; weekIdx < weeks.length; weekIdx += 1) {
        const week = weeks[weekIdx];
        if (planAt(weekIdx, category.id) > 0) continue;
        writes.push(
          upsertOperation({
            id: manualPlanId(week.start, category.id),
            date: week.start,
            type: category.type,
            status: "planned",
            categoryId: category.id,
            accountId,
            amount: avg,
            description: "Ручной план"
          })
        );
      }
    }
    try {
      await Promise.all(writes);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [defaultAccountId, categories, planAt, suggestions, weeks]);

  // Вносит регулярные плановые операции текущей недели в факт.
  // План остаётся на месте — появляется парный факт (модель план/факт).
  const confirmPendingRecurring = async () => {
    if (pendingRecurring.length === 0 || confirming) return;
    setConfirming(true);
    setError(null);
    try {
      for (const planned of pendingRecurring) {
        if (!planned.categoryId) continue;
        await upsertOperation({
          id: confirmedOperationId(planned.id),
          date: planned.date,
          type: planned.type,
          status: "actual",
          categoryId: planned.categoryId,
          accountId: planned.accountId,
          amount: planned.amount,
          description: planned.description
        });
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setConfirming(false);
    }
  };

  const handleSaveCategory = async (category: Category) => {
    try {
      await upsertCategory(category);
      setFormType(null);
      await load();
    } catch (err) {
      setFormError(errorText(err));
    }
  };

  const handleDeleteCategory = async (id: string) => {
    try {
      const blocked = deleteBlockedMessage("Статья", await categoryUsage(id));
      if (blocked) {
        setFormError(blocked);
        return;
      }
      await deleteCategory(id);
      setFormType(null);
      await load();
    } catch (err) {
      setFormError(errorText(err));
    }
  };

  const handleSavePopover = async (
    operation: Operation | null,
    recurringRule: RecurringRule | null
  ) => {
    try {
      if (operation) {
        await upsertOperation(operation);
      }
      if (recurringRule) {
        await upsertRecurringRule(recurringRule);
        await regenerateRecurringOperations();
      }
      // Трата по карте меняет её даты погашения, поэтому автоплан пересобирается.
      await regenerateCardRepayments();
      setOperationContext(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  // Операции ячейки (статья × неделя) в текущем режиме.
  const operationsInCell = (categoryId: string, weekIdx: number, status: Operation["status"]) => {
    const week = weeks[weekIdx];
    if (!week) return [];
    return operations
      .filter(
        (operation) =>
          operation.status === status &&
          operation.categoryId === categoryId &&
          operation.date >= week.start &&
          operation.date <= week.end
      )
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  };

  // Клик по ячейке: есть записи — список с правкой и удалением, пусто — сразу добавление.
  const openCell = (categoryId: string, weekIdx: number, status: "actual" | "planned") => {
    if (operationsInCell(categoryId, weekIdx, status).length > 0) {
      setCellError(null);
      setCellContext({ categoryId, weekIdx, status });
      return;
    }
    openAddInCell(categoryId, weekIdx, status);
  };

  const openAddInCell = (categoryId: string, weekIdx: number, status: "actual" | "planned") => {
    const week = weeks[weekIdx];
    setCellContext(null);
    setOperationContext({
      categoryId,
      date: status === "actual" ? defaultDateInWeek(week, today) : week.start,
      status
    });
  };

  const handleDeleteFromCell = async (operation: Operation) => {
    try {
      await deleteOperation(operation.id);
      await load();
    } catch (err) {
      setCellError(errorText(err));
    }
  };

  const handleSaveEdited = async (operation: Operation) => {
    if (!editingOperation) return;
    try {
      if (parseRecurringOccurrenceId(editingOperation.id)) {
        await updateRecurringOccurrence(editingOperation, operation);
      } else {
        await upsertOperation(operation);
      }
      setEditingOperation(null);
      await load();
    } catch (err) {
      setEditError(errorText(err));
    }
  };

  const handleDeleteEdited = async (id: string) => {
    try {
      await deleteOperation(id);
      setEditingOperation(null);
      await load();
    } catch (err) {
      setEditError(errorText(err));
    }
  };

  // Счета, с которых пишется факт: свободные деньги и кредитки (не вклады).
  const payAccounts = useMemo(
    () => accounts.filter((account) => account.type !== "savings"),
    [accounts]
  );

  const handleSaveFact = async (upserts: Operation[], deleteIds: string[]) => {
    try {
      for (const operation of upserts) await upsertOperation(operation);
      for (const id of deleteIds) await deleteOperation(id);
      // Трата по кредитке меняет её даты погашения.
      await regenerateCardRepayments();
      setFactContext(null);
      await load();
    } catch (err) {
      setFactError(errorText(err));
    }
  };

  // Корректировка баланса: по каждому счёту с расхождением — запись в доход
  // или расход по статье «Корректировка» на сегодня.
  const handleReconcile = async (corrections: Correction[]) => {
    try {
      for (const item of corrections) {
        const type = item.diff > 0 ? "income" : "expense";
        const categoryId = await ensureAdjustmentCategory(type);
        await upsertOperation({
          id: newId("recon"),
          date: today,
          type,
          status: "actual",
          categoryId,
          accountId: item.accountId,
          amount: Math.abs(item.diff),
          description: `Корректировка остатка: в программе ${money(item.expected)}, в банке ${money(item.actual)}`
        });
      }
      setReconOpen(false);
      setNotice(`Записано корректировок: ${corrections.length}. Остатки совпадают с банком.`);
      await load();
    } catch (err) {
      setReconError(errorText(err));
    }
  };

  // Копирование плана прошлого года в этот (пункт 13).
  const previousWeeks = useMemo(() => {
    const range = yearRange(year - 1);
    return generateWeeks(range.start, range.end);
  }, [year]);
  const canCopyPlan = useMemo(() => hasOwnPlan(operations, previousWeeks), [operations, previousWeeks]);
  const thisYearHasPlan = useMemo(() => hasOwnPlan(operations, weeks), [operations, weeks]);

  const copyPlan = async () => {
    if (copying) return;
    setCopying(true);
    setError(null);
    try {
      const fresh = await listOperations();
      const { operations: copies, skippedCells } = copyPlanFromPreviousYear(
        fresh,
        previousWeeks,
        weeks,
        year
      );
      for (const operation of copies) await upsertOperation(operation);
      await regenerateCardRepayments();
      const skippedNote = skippedCells > 0 ? ` Ячейки, где план уже был, не тронуты: ${skippedCells}.` : "";
      setNotice(
        copies.length === 0
          ? `Из плана ${year - 1} года переносить нечего.${skippedNote}`
          : `Перенесено записей плана из ${year - 1} года: ${copies.length}. Теперь можно поправить суммы.${skippedNote}`
      );
      setCopyOffered(false);
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setCopying(false);
    }
  };

  // Переход к дате из календаря (пункт 15): неделя этого года или другой год.
  const jumpToDate = (date: string) => {
    if (!date) return;
    const idx = weeks.findIndex((week) => date >= week.start && date <= week.end);
    if (idx >= 0) {
      setPageStart(Math.floor(idx / PAGE_SIZE) * PAGE_SIZE);
      return;
    }
    const target = yearOf(date);
    if (years.includes(target)) {
      onSelectYear(target, date);
      return;
    }
    setNotice(`${target} год ещё не добавлен в бюджет. Годы вперёд добавляются в настройках.`);
  };

  const openDatePicker = () => {
    const input = datePickerRef.current;
    if (!input) return;
    try {
      input.showPicker();
    } catch {
      input.focus();
    }
  };

  // Движение по вкладам и кредиткам по неделям (пункт 7).
  const moveLines = useMemo(() => {
    const make = (group: "deposit" | "credit") =>
      accountsInGroup(accounts, group).map((account) => ({
        account,
        series: accountWeekSeries(account, operations, weeks, today)
      }));
    return { deposits: make("deposit"), credits: make("credit") };
  }, [accounts, operations, weeks, today]);

  const openDepositMove = (account: Account, weekIdx: number) => {
    const week = weeks[weekIdx];
    if (!week || !defaultAccountId) return;
    setTransferError(null);
    setTransferDraft({
      id: newId("op"),
      date: mode === "fact" ? defaultDateInWeek(week, today) : week.start,
      type: "transfer",
      status: mode === "fact" ? "actual" : "planned",
      categoryId: null,
      accountId: defaultAccountId,
      amount: 0,
      description: "",
      sourceAccountId: defaultAccountId,
      targetAccountId: account.id,
      transferId: null
    });
  };

  const pageWeeks = weeks.slice(pageStart, pageStart + PAGE_SIZE);

  const dash = <span className="budget-dash">—</span>;

  // Ячейка статьи: и в плане, и в факте — клик открывает поповер добавления записи.
  const catCell = (category: Category, globalIdx: number) => {
    if (mode === "plan") {
      const value = planAt(globalIdx, category.id);
      const weekStart = weeks[globalIdx].start;
      return (
        <button
          type="button"
          className="budget-entry-cell"
          aria-label={`Плановые записи: ${category.name}, ${shortDate(weekStart)}`}
          onClick={() => openCell(category.id, globalIdx, "planned")}
        >
          {value ? money(value) : dash}
        </button>
      );
    }

    const fact = factAt(globalIdx, category.id);
    const plan = planAt(globalIdx, category.id);
    const count = factCountAt(globalIdx, category.id);
    const cellTip = factTooltip(fact, plan, count);
    const isPending = pendingCells.has(`${globalIdx}|${category.id}`);

    return (
      <button
        type="button"
        className="budget-entry-cell"
        onMouseEnter={(event) => showTip(event, cellTip)}
        onMouseLeave={hideTip}
        aria-label={`Записи: ${category.name}, ${shortDate(weeks[globalIdx].start)}`}
        onClick={() => {
          setFactError(null);
          setFactContext({ categoryId: category.id, weekIdx: globalIdx });
        }}
      >
        {isPending ? (
          <>
            <span className="budget-confirm-badge">Подтвердите</span>
            <span className="budget-ghost">{money(plan)}</span>
          </>
        ) : (
          factWithDelta(fact, plan, category.type)
        )}
      </button>
    );
  };

  // Ячейка технической статьи: клик открывает запись с уже выбранными счетами.
  // Вторая сторона двойной записи появляется сама: перевод меняет оба счёта.
  const openTech = (line: TechLine, side: Category["type"], weekIdx: number, accountId?: string) => {
    const week = weeks[weekIdx];
    if (!week) return;
    const account = accountId ?? line.accounts[0]?.id ?? "";
    const primary = defaultAccountId;
    if (!account || !primary) {
      setError("Для записи нужен основной счёт в настройках учёта.");
      return;
    }
    const status = mode === "fact" ? "actual" : "planned";
    const date = mode === "fact" ? defaultDateInWeek(week, today) : week.start;
    setTransferError(null);

    // Доход «Кредиток» — заёмные деньги, то есть траты по карте. Каждая трата —
    // обычный расход по своей статье со счёта кредитки, со своей датой
    // погашения (замечания куратора 14.12, пункты 25 и 26).
    if (line.kind === "credit" && side === "income") {
      setSpendsError(null);
      setSpendsDraft({ accountId: account, status, date });
      return;
    }

    // «Копилка»: расход — со свободных денег на вклад, доход — обратно.
    // «Кредитки», расход — погашение карты со свободных денег.
    const [source, target] =
      line.kind === "savings" && side === "income" ? [account, primary] : [primary, account];
    setTransferDraft({
      id: newId("op"),
      date,
      type: "transfer",
      status,
      categoryId: null,
      accountId: source,
      amount: 0,
      description: "",
      sourceAccountId: source,
      targetAccountId: target,
      transferId: null
    });
  };

  // Подсказка ячейки: из каких записей сложилась сумма, по датам и счетам.
  const techTooltip = (entries: TechnicalEntry[]) => {
    if (entries.length === 0) return null;
    const nameOf = (id: string) => accounts.find((account) => account.id === id)?.name ?? "Счёт";
    return entries
      .map((entry) => `${shortDate(entry.date)} · ${nameOf(entry.accountId)}: ${money(entry.amount)}`)
      .join("\n");
  };

  const handleSaveSpends = async (list: Operation[]) => {
    try {
      for (const operation of list) await upsertOperation(operation);
      await regenerateCardRepayments();
      setSpendsDraft(null);
      await load();
    } catch (err) {
      setSpendsError(errorText(err));
    }
  };

  const handleSaveTransfer = async (operation: Operation) => {
    try {
      await upsertOperation(operation);
      await regenerateCardRepayments();
      setTransferDraft(null);
      await load();
    } catch (err) {
      setTransferError(errorText(err));
    }
  };

  const techCell = (
    line: TechLine,
    side: Category["type"],
    globalIdx: number,
    accountId?: string
  ) => {
    const plan = techAmount(line, side, globalIdx, "planned", accountId);
    const fact = techAmount(line, side, globalIdx, "actual", accountId);
    const entries = techEntriesAt(
      line,
      side,
      globalIdx,
      mode === "plan" ? "planned" : "actual",
      accountId
    );
    const cellTip = techTooltip(entries);
    return (
      <button
        type="button"
        className="budget-entry-cell"
        aria-label={`${line.article.name}, ${side === "income" ? "доход" : "расход"}, ${shortDate(
          weeks[globalIdx].start
        )}`}
        onMouseEnter={(event) => showTip(event, cellTip)}
        onMouseLeave={hideTip}
        onClick={() => openTech(line, side, globalIdx, accountId)}
      >
        {mode === "plan" ? (plan ? money(plan) : dash) : factWithDelta(fact, plan, side)}
      </button>
    );
  };

  // Строка технической статьи и раскрывающиеся под ней строки по счетам.
  const techRows = (line: TechLine, side: Category["type"]) => {
    const key = `${side}:${line.article.id}`;
    const open = techOpen.has(key);
    const hint = TECH_HINTS[techFlowKind(line.kind, side)];
    return (
      <Fragment key={key}>
        <tr className="budget-row--tech">
          <td>
            <span className="budget-cat-cell">
              <button
                type="button"
                className="budget-tech-toggle"
                aria-expanded={open}
                aria-label={`${open ? "Свернуть" : "Развернуть"} ${line.article.name}`}
                onClick={() =>
                  setTechOpen((current) => {
                    const next = new Set(current);
                    if (next.has(key)) next.delete(key);
                    else next.add(key);
                    return next;
                  })
                }
              >
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                {line.article.name}
              </button>
              <span
                className="budget-cat-recurring"
                aria-label={hint}
                onMouseEnter={(event) => showTip(event, hint)}
                onMouseLeave={hideTip}
              >
                <ArrowLeftRight size={14} />
              </span>
            </span>
          </td>
          {pageWeeks.map((_, i) => weekTd(pageStart + i, techCell(line, side, pageStart + i)))}
        </tr>
        {open &&
          line.accounts.map((account) => (
            <tr key={`${key}:${account.id}`} className="budget-row--tech-sub">
              <td>
                <span className="budget-cat-cell">{account.name}</span>
              </td>
              {pageWeeks.map((_, i) =>
                weekTd(pageStart + i, techCell(line, side, pageStart + i, account.id))
              )}
            </tr>
          ))}
      </Fragment>
    );
  };

  const showTip = (event: React.MouseEvent<HTMLElement>, text: string | null) => {
    if (!text) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setTip({ text, x: rect.left + rect.width / 2, y: rect.top });
  };
  const hideTip = () => setTip(null);

  // Подсказка по ячейке факта: факт, план, отклонение и число операций.
  const factTooltip = (fact: number, plan: number, count: number): string | null => {
    if (fact === 0 && plan === 0) return null;
    const opsLine = count > 0 ? `\n${pluralOperations(count)}` : "";
    if (fact === 0) return `План: ${money(plan)}\nФакта пока нет`;
    if (fact === plan) return `План и факт совпали${opsLine}`;
    const delta = fact - plan;
    return (
      `Факт: ${money(fact)}\nПлан: ${money(plan)}\n` +
      `Отклонение: ${delta > 0 ? "+" : "−"}${money(Math.abs(delta))}${opsLine}`
    );
  };

  // Факт-ячейка: сумма факта + дельта «к плану»; без факта — план серым.
  const factWithDelta = (fact: number, plan: number, type: Category["type"]) => {
    if (fact) {
      return (
        <>
          <span className="budget-cell-main">{money(fact)}</span>
          {plan > 0 && deltaSub(fact - plan, type)}
        </>
      );
    }
    if (plan) return <span className="budget-ghost">{money(plan)}</span>;
    return dash;
  };

  // Подстрока «к плану»: зелёная — лучше плана, красная — хуже.
  const deltaSub = (delta: number, type: Category["type"] | "balance") => {
    // Отклонение от плана — опция в настройках (пункт 17), по умолчанию скрыто.
    if (!showDelta) return null;
    if (delta === 0) {
      return <span className="budget-cell-sub budget-cell-sub--muted">{money(0)} к плану</span>;
    }
    const good = type === "expense" ? delta < 0 : delta > 0;
    return (
      <span className={`budget-cell-sub ${good ? "amount--income" : "amount--expense"}`}>
        {delta > 0 ? "+" : "−"}
        {money(Math.abs(delta))} к плану
      </span>
    );
  };

  // Итог группы за неделю в текущем режиме.
  const groupValue = (globalIdx: number, type: Category["type"]) => {
    const plan = (type === "income" ? totals.planIncome : totals.planExpense)[globalIdx];
    const fact = (type === "income" ? totals.factIncome : totals.factExpense)[globalIdx];
    if (mode === "plan") return numOrDashColored(plan, type);
    return factWithDelta(fact, plan, type);
  };

  const numOrDashColored = (value: number, type: Category["type"]) => {
    const cls = type === "income" ? "budget-dash budget-dash--income" : "budget-dash budget-dash--expense";
    if (!value) return <span className={cls}>—</span>;
    return (
      <span className={type === "income" ? "amount amount--income" : "amount amount--expense"}>
        {money(value)}
      </span>
    );
  };

  // Недельный нетто (доход − расход) и накопленный остаток в текущем режиме.
  const netValue = (globalIdx: number) => {
    const netPlan = totals.planIncome[globalIdx] - totals.planExpense[globalIdx];
    const netFact = totals.factIncome[globalIdx] - totals.factExpense[globalIdx];
    if (mode === "plan") return netPlan ? money(netPlan) : dash;
    if (weekHasFact[globalIdx]) return money(netFact);
    return netPlan ? <span className="budget-ghost">{money(netPlan)}</span> : dash;
  };

  const runningValue = (globalIdx: number) => {
    if (mode === "plan") return money(liquid.plan[globalIdx]);

    const value = runningEffective[globalIdx];
    const isGap = value < 0;
    // Будущая неделя без факта — прогноз серым; но уход в минус выделяем всегда.
    if (!weekHasFact[globalIdx]) {
      return (
        <span className={isGap ? "amount amount--expense" : "budget-ghost"}>{money(value)}</span>
      );
    }
    const delta = value - liquid.plan[globalIdx];
    return (
      <>
        <span className={isGap ? "budget-cell-main amount--expense" : "budget-cell-main"}>
          {money(value)}
        </span>
        {deltaSub(delta, "balance")}
      </>
    );
  };

  // Класс колонки: кассовый разрыв важнее подсветки текущей недели.
  const weekColumnClass = (globalIdx: number) =>
    cashGapWeeks[globalIdx]
      ? "budget-col--gap"
      : globalIdx === currentIdx
        ? "budget-col--current"
        : "";

  // Ячейка движения: остаток на конец недели и приход/расход за неделю.
  // Будущие недели — прогноз по плану, серым.
  const moveCell = (value: number, plus: number, minus: number, globalIdx: number) => {
    const future = weeks[globalIdx].start > today;
    const parts = [plus ? `+${money(plus)}` : "", minus ? `−${money(minus)}` : ""].filter(Boolean);
    return (
      <>
        <span className={future ? "budget-ghost" : "budget-cell-main"}>{money(value)}</span>
        {parts.length > 0 && <span className="budget-cell-sub budget-cell-sub--muted">{parts.join(" ")}</span>}
      </>
    );
  };

  const moveTotal = (values: number[], globalIdx: number) => {
    const sum = Math.round(values.reduce((acc, value) => acc + value, 0));
    return <span className={weeks[globalIdx].start > today ? "budget-ghost" : ""}>{money(sum)}</span>;
  };

  const weekTd = (globalIdx: number, content: React.ReactNode, extra = "") => (
    <td key={globalIdx} className={`${weekColumnClass(globalIdx)} ${extra}`.trim()}>
      {content}
    </td>
  );

  if (loading) {
    return <div className="panel panel--empty">Загрузка бюджета…</div>;
  }

  if (error && categories.length === 0) {
    return (
      <div className="panel">
        <p className="panel-lead">Не удалось загрузить бюджет.</p>
        <p className="error-text">{error}</p>
        <p className="panel-lead">
          Бюджет доступен только в десктоп-приложении (SQLite). Запустите его через
          <code> npm run tauri dev</code>.
        </p>
      </div>
    );
  }

  const pendingTotal = pendingRecurring.reduce((sum, operation) => sum + operation.amount, 0);
  const pendingNames = pendingRecurring
    .map((operation) => categories.find((c) => c.id === operation.categoryId)?.name)
    .filter((name): name is string => Boolean(name));

  return (
    <div className={`budget-page${mode === "plan" ? " budget-page--plan" : ""}`}>
      {pendingRecurring.length > 0 && !alertDismissed && (
        <div className="budget-alert" role="status">
          <span className="budget-alert-icon">
            <Clock size={18} />
          </span>
          <span className="budget-alert-text">
            <span className="budget-alert-title">
              {pendingRecurring.length}{" "}
              {pendingRecurring.length === 1
                ? "Регулярная операция ожидает подтверждение"
                : "регулярных операций ожидают подтверждения"}
            </span>
            <span className="budget-alert-sub">
              {pendingNames.join(", ")} · {money(pendingTotal)}
            </span>
          </span>
          <span className="budget-alert-actions">
            <button
              type="button"
              className="intro-secondary"
              onClick={() => setAlertDismissed(true)}
            >
              Отмена
            </button>
            <button
              type="button"
              className="intro-submit"
              disabled={confirming}
              onClick={() => void confirmPendingRecurring()}
            >
              {confirming ? "Подтверждение…" : "Подтвердить"}
            </button>
          </span>
        </div>
      )}

      {copyOffered && !thisYearHasPlan && canCopyPlan && (
        <div className="budget-alert budget-alert--info" role="status">
          <span className="budget-alert-icon">
            <Copy size={18} />
          </span>
          <span className="budget-alert-text">
            <span className="budget-alert-title">В {year} году своего плана ещё нет</span>
            <span className="budget-alert-sub">
              Можно перенести план {year - 1} года и дальше поправить только суммы. Регулярные
              платежи появятся сами.
            </span>
          </span>
          <span className="budget-alert-actions">
            <button type="button" className="intro-secondary" onClick={() => setCopyOffered(false)}>
              Не сейчас
            </button>
            <button type="button" className="intro-submit" disabled={copying} onClick={() => void copyPlan()}>
              {copying ? "Перенос…" : `Перенести план ${year - 1}`}
            </button>
          </span>
        </div>
      )}

      <div className="panel budget-panel">
      <div className="budget-toolbar">
        <div className="budget-toolbar-left">
          <span className="budget-title">Бюджет на</span>
          <select
            className="budget-year-select"
            value={year}
            aria-label="Год бюджета"
            title="Год бюджета. Годы вперёд добавляются в настройках"
            onChange={(event) => onSelectYear(Number(event.target.value), null)}
          >
            {years.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
          {mode === "plan" && <span className="budget-mode-badge">Режим плана</span>}
          <button
            type="button"
            className="icon-button"
            aria-label="Предыдущие недели"
            disabled={pageStart === 0}
            onClick={() => setPageStart(Math.max(0, pageStart - PAGE_SIZE))}
          >
            <ChevronLeft size={16} />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Следующие недели"
            disabled={pageStart + PAGE_SIZE >= weeks.length}
            onClick={() => setPageStart(pageStart + PAGE_SIZE)}
          >
            <ChevronRight size={16} />
          </button>
          <span className="budget-range-wrap">
          <button
            type="button"
            className="budget-range budget-range--button"
            title="Перейти к дате"
            onClick={openDatePicker}
          >
            <CalendarDays size={14} />
            Недели {pageStart + 1}–{pageStart + pageWeeks.length}
            {pageWeeks.length > 0 && (
              <span className="budget-range-dates">
                {shortDate(pageWeeks[0].start)} – {shortDate(pageWeeks[pageWeeks.length - 1].end)}
              </span>
            )}
          </button>
          <input
            ref={datePickerRef}
            type="date"
            className="budget-date-picker"
            tabIndex={-1}
            aria-hidden="true"
            min={yearRange(years[0] ?? year).start}
            max={yearRange(years[years.length - 1] ?? year).end}
            onChange={(event) => {
              jumpToDate(event.target.value);
              event.target.value = "";
            }}
          />
          </span>
        </div>

        <div className="budget-toolbar-right">
          <select className="budget-granularity" disabled title="Другие периоды — скоро">
            <option>Неделя</option>
          </select>

          <div className="segmented">
            <button
              type="button"
              className={mode === "plan" ? "segmented--active" : ""}
              onClick={() => setMode("plan")}
            >
              План
            </button>
            <button
              type="button"
              className={mode === "fact" ? "segmented--active" : ""}
              onClick={() => setMode("fact")}
            >
              Факт
            </button>
          </div>

          {mode === "plan" && (
            <button
              type="button"
              className="icon-button"
              disabled={!hasSuggestions}
              title={
                hasSuggestions
                  ? "Заполнить пустые ячейки средними за прошлый год"
                  : "Нет факта за прошлый год — подсказка недоступна"
              }
              onClick={applySuggestions}
            >
              <Sparkles size={16} />
            </button>
          )}

          {mode === "plan" && (
            <button
              type="button"
              className="icon-button"
              disabled={!canCopyPlan || copying}
              title={
                canCopyPlan
                  ? `Скопировать план ${year - 1} года в ${year}`
                  : `В ${year - 1} году своего плана нет`
              }
              aria-label={`Скопировать план ${year - 1} года`}
              onClick={() => void copyPlan()}
            >
              <Copy size={16} />
            </button>
          )}

          <button
            type="button"
            className="icon-button"
            title="Сверить остатки с банком"
            aria-label="Сверить остатки с банком"
            onClick={() => {
              setReconError(null);
              setReconOpen(true);
            }}
          >
            <Scale size={16} />
          </button>

          <button
            type="button"
            className="intro-submit budget-add"
            onClick={() => {
              setFormError(null);
              setFormType("expense");
            }}
          >
            <Plus size={16} />
            Добавить статью
          </button>

          <button
            type="button"
            className="icon-button"
            aria-label="Регулярные платежи"
            title="Регулярные платежи"
            onClick={() => {
              setRecurringOpen(true);
              requestAnimationFrame(() =>
                document
                  .getElementById("recurring-section")
                  ?.scrollIntoView({ behavior: "smooth", block: "start" })
              );
            }}
          >
            <Repeat size={16} />
          </button>

        </div>
      </div>

      {error && categories.length > 0 && <p className="error-text budget-error">{error}</p>}
      {notice && (
        <p className="budget-notice" role="status">
          {notice}
          <button type="button" className="budget-notice-close" onClick={() => setNotice(null)} aria-label="Скрыть">
            ×
          </button>
        </p>
      )}

      <div className="budget-table-wrap">
        <table className="budget-table">
          <thead>
            <tr>
              <th>Статья</th>
              {pageWeeks.map((week, i) => {
                const globalIdx = pageStart + i;
                const isCurrent = globalIdx === currentIdx;
                const isFilled = weekHasFact[globalIdx];
                const isGap = cashGapWeeks[globalIdx];
                return (
                  <th
                    key={week.start}
                    className={
                      isGap
                        ? "budget-col--gap"
                        : isCurrent
                          ? "budget-col--current"
                          : isFilled
                            ? "budget-col--filled"
                            : ""
                    }
                  >
                    <div className="budget-week-head">
                      <span className="budget-week-title">
                        Неделя {globalIdx + 1}
                        {isGap ? (
                          <span
                            className="budget-week-flag budget-week-flag--gap"
                            aria-label="Кассовый разрыв: на этой неделе баланс станет отрицательным"
                            onMouseEnter={(event) =>
                              showTip(
                                event,
                                "Кассовый разрыв\nНа этой неделе баланс станет отрицательным"
                              )
                            }
                            onMouseLeave={hideTip}
                          >
                            <TriangleAlert size={13} />
                          </span>
                        ) : (
                          isFilled &&
                          !isCurrent && (
                            <span
                              className="budget-week-flag"
                              aria-label="Данные за неделю заполнены"
                              onMouseEnter={(event) =>
                                showTip(event, "Данные за неделю заполнены")
                              }
                              onMouseLeave={hideTip}
                            >
                              <CircleAlert size={12} />
                            </span>
                          )
                        )}
                      </span>
                      <span className="budget-week-sub">
                        {shortDate(week.start)} – {shortDate(week.end)}
                      </span>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            <tr className="budget-row--group">
              <td>
                <span className="budget-group-cell">
                  <button
                    type="button"
                    className="budget-group-toggle"
                    aria-label={collapsed.income ? "Развернуть доходы" : "Свернуть доходы"}
                    onClick={() => setCollapsed((c) => ({ ...c, income: !c.income }))}
                  >
                    {collapsed.income ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  </button>
                  Доходы
                  <button
                    type="button"
                    className="budget-group-add"
                    aria-label="Добавить статью дохода"
                    onClick={() => {
                      setFormError(null);
                      setFormType("income");
                    }}
                  >
                    <Plus size={13} />
                  </button>
                </span>
              </td>
              {pageWeeks.map((_, i) => weekTd(pageStart + i, groupValue(pageStart + i, "income")))}
            </tr>

            {!collapsed.income &&
              incomeCats.map((category) => (
                <tr key={category.id}>
                  <td>
                    <span className="budget-cat-cell">
                      {category.name}
                      {recurringCatIds.has(category.id) && (
                        <span
                          className="budget-cat-recurring"
                          title="Есть регулярный платёж"
                          aria-label="Есть регулярный платёж"
                        >
                          <CalendarSync size={14} />
                        </span>
                      )}
                    </span>
                  </td>
                  {pageWeeks.map((_, i) => weekTd(pageStart + i, catCell(category, pageStart + i)))}
                </tr>
              ))}

            {!collapsed.income && techLines.map((line) => techRows(line, "income"))}

            <tr className="budget-row--total budget-row--balance">
              <td>Баланс</td>
              {pageWeeks.map((_, i) => weekTd(pageStart + i, netValue(pageStart + i)))}
            </tr>

            <tr className="budget-row--group">
              <td>
                <span className="budget-group-cell">
                  <button
                    type="button"
                    className="budget-group-toggle"
                    aria-label={collapsed.expense ? "Развернуть расходы" : "Свернуть расходы"}
                    onClick={() => setCollapsed((c) => ({ ...c, expense: !c.expense }))}
                  >
                    {collapsed.expense ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                  </button>
                  Расходы
                  <button
                    type="button"
                    className="budget-group-add"
                    aria-label="Добавить статью расхода"
                    onClick={() => {
                      setFormError(null);
                      setFormType("expense");
                    }}
                  >
                    <Plus size={13} />
                  </button>
                </span>
              </td>
              {pageWeeks.map((_, i) => weekTd(pageStart + i, groupValue(pageStart + i, "expense")))}
            </tr>

            {!collapsed.expense &&
              expenseCats.map((category) => (
                <tr key={category.id}>
                  <td>
                    <span className="budget-cat-cell">
                      {category.name}
                      {recurringCatIds.has(category.id) && (
                        <span
                          className="budget-cat-recurring"
                          title="Есть регулярный платёж"
                          aria-label="Есть регулярный платёж"
                        >
                          <CalendarSync size={14} />
                        </span>
                      )}
                    </span>
                  </td>
                  {pageWeeks.map((_, i) => weekTd(pageStart + i, catCell(category, pageStart + i)))}
                </tr>
              ))}

            {!collapsed.expense && techLines.map((line) => techRows(line, "expense"))}

            <tr className="budget-row--total budget-row--balance">
              <td>
                <span className="budget-cat-cell">
                  Итоговый баланс
                  <span
                    className="budget-cat-recurring"
                    aria-label="Свободные деньги: наличные и дебетовые карты, без вкладов и долга по кредиткам"
                    onMouseEnter={(event) =>
                      showTip(
                        event,
                        "Свободные деньги\nНаличные и дебетовые карты, без вкладов и долга по кредиткам"
                      )
                    }
                    onMouseLeave={hideTip}
                  >
                    <Wallet size={14} />
                  </span>
                </span>
              </td>
              {pageWeeks.map((_, i) => weekTd(pageStart + i, runningValue(pageStart + i)))}
            </tr>

            {(moveLines.deposits.length > 0 || moveLines.credits.length > 0) && (
              <tr className="budget-row--group budget-row--moves">
                <td>
                  <span className="budget-group-cell">
                    <button
                      type="button"
                      className="budget-group-toggle"
                      aria-label={movesOpen ? "Свернуть движение по вкладам и кредиткам" : "Развернуть движение по вкладам и кредиткам"}
                      onClick={() => setMovesOpen((value) => !value)}
                    >
                      {movesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                    Вклады и кредитки
                  </span>
                </td>
                {pageWeeks.map((_, i) => weekTd(pageStart + i, null))}
              </tr>
            )}
            {movesOpen && moveLines.deposits.length > 0 && (
              <tr className="budget-row--moves-head">
                <td>Остаток на вкладах</td>
                {pageWeeks.map((_, i) =>
                  weekTd(
                    pageStart + i,
                    moveTotal(moveLines.deposits.map((line) => line.series.balance[pageStart + i]), pageStart + i)
                  )
                )}
              </tr>
            )}
            {movesOpen &&
              moveLines.deposits.map(({ account, series }) => (
                <tr key={`move:${account.id}`} className="budget-row--tech-sub budget-row--move">
                  <td>
                    <span className="budget-cat-cell">{account.name}</span>
                  </td>
                  {pageWeeks.map((_, i) =>
                    weekTd(
                      pageStart + i,
                      <button
                        type="button"
                        className="budget-entry-cell"
                        title="Пополнить или снять: откроется перевод"
                        onClick={() => openDepositMove(account, pageStart + i)}
                      >
                        {moveCell(series.balance[pageStart + i], series.inflow[pageStart + i], series.outflow[pageStart + i], pageStart + i)}
                      </button>
                    )
                  )}
                </tr>
              ))}
            {movesOpen && moveLines.credits.length > 0 && (
              <tr className="budget-row--moves-head">
                <td>Долг по кредиткам</td>
                {pageWeeks.map((_, i) =>
                  weekTd(
                    pageStart + i,
                    moveTotal(
                      moveLines.credits.map((line) => Math.max(0, -line.series.balance[pageStart + i])),
                      pageStart + i
                    )
                  )
                )}
              </tr>
            )}
            {movesOpen &&
              moveLines.credits.map(({ account, series }) => (
                <tr key={`move:${account.id}`} className="budget-row--tech-sub budget-row--move">
                  <td>
                    <span className="budget-cat-cell">{account.name}</span>
                  </td>
                  {pageWeeks.map((_, i) =>
                    weekTd(
                      pageStart + i,
                      moveCell(
                        Math.max(0, -series.balance[pageStart + i]),
                        series.outflow[pageStart + i],
                        series.inflow[pageStart + i],
                        pageStart + i
                      )
                    )
                  )}
                </tr>
              ))}
          </tbody>
        </table>
      </div>

      {categories.length === 0 && (
        <p className="budget-empty">
          Статей пока нет — добавьте первую кнопкой «Добавить статью».
        </p>
      )}

      {formType !== null && (
        <CategoryForm
          initial={null}
          defaultType={formType}
          error={formError}
          onSave={handleSaveCategory}
          onDelete={handleDeleteCategory}
          onCancel={() => setFormType(null)}
        />
      )}

      {cellContext !== null && (() => {
        const cellOps = operationsInCell(cellContext.categoryId, cellContext.weekIdx, cellContext.status);
        const category = categories.find((item) => item.id === cellContext.categoryId);
        const week = weeks[cellContext.weekIdx];
        if (!week || cellOps.length === 0) return null;
        return (
          <CellOperationsPopover
            title={`${category?.name ?? "Статья"} · ${cellContext.status === "planned" ? "план" : "факт"}`}
            subtitle={`Неделя ${cellContext.weekIdx + 1} · ${shortDate(week.start)} – ${shortDate(week.end)}`}
            operations={cellOps}
            accounts={accounts}
            error={cellError}
            onAdd={() => openAddInCell(cellContext.categoryId, cellContext.weekIdx, cellContext.status)}
            onEdit={(operation) => {
              setEditError(null);
              setEditingOperation(operation);
            }}
            onDelete={handleDeleteFromCell}
            onCancel={() => setCellContext(null)}
          />
        );
      })()}

      {editingOperation !== null && (
        <OperationForm
          accounts={accounts}
          categories={regularCats}
          initial={editingOperation}
          onSave={handleSaveEdited}
          onDelete={handleDeleteEdited}
          onCancel={() => setEditingOperation(null)}
          error={editError}
        />
      )}

      {spendsDraft !== null && (
        <CreditSpendsDialog
          cards={accounts
            .filter((account) => account.type === "credit")
            .map((account) => ({
              account,
              card: cards.find((card) => card.accountId === account.id) ?? {
                accountId: account.id,
                creditLimit: 0,
                graceDays: DEFAULT_GRACE_DAYS
              }
            }))}
          initialAccountId={spendsDraft.accountId}
          categories={regularCats.filter((category) => category.type === "expense")}
          operations={operations}
          since={since}
          today={today}
          status={spendsDraft.status}
          defaultDate={spendsDraft.date}
          error={spendsError}
          onSave={(list) => void handleSaveSpends(list)}
          onCancel={() => setSpendsDraft(null)}
        />
      )}

      {factContext !== null && weeks[factContext.weekIdx] && (
        <FactEntryDialog
          categories={regularCats}
          accounts={payAccounts}
          defaultAccountId={defaultAccountId}
          initialCategoryId={factContext.categoryId}
          week={weeks[factContext.weekIdx]}
          weekNumber={factContext.weekIdx + 1}
          operations={operations}
          pending={factContext.weekIdx === currentIdx ? pendingRecurring : []}
          error={factError}
          onSave={(upserts, deleteIds) => void handleSaveFact(upserts, deleteIds)}
          onCancel={() => setFactContext(null)}
        />
      )}

      {reconOpen && (
        <ReconcileDialog
          accounts={accounts}
          operations={operations}
          today={today}
          error={reconError}
          onSave={(corrections) => void handleReconcile(corrections)}
          onCancel={() => setReconOpen(false)}
        />
      )}

      {transferDraft !== null && (
        <OperationForm
          accounts={accounts}
          categories={regularCats}
          initial={transferDraft}
          title="Новый перевод"
          canDelete={false}
          onSave={handleSaveTransfer}
          onDelete={() => setTransferDraft(null)}
          onCancel={() => setTransferDraft(null)}
          error={transferError}
        />
      )}

      {operationContext !== null && (
        <OperationPopover
          accounts={accounts}
          categories={regularCats}
          initialCategoryId={operationContext.categoryId}
          initialDate={operationContext.date}
          defaultAccountId={defaultAccountId}
          status={operationContext.status}
          onCancel={() => setOperationContext(null)}
          onSave={handleSavePopover}
        />
      )}
      </div>

      <RecurringManager
        open={recurringOpen}
        onToggle={() => setRecurringOpen((value) => !value)}
        onChanged={() => void load()}
      />

      {tip && (
        <div className="budget-tooltip" style={{ left: tip.x, top: tip.y }} role="tooltip">
          {tip.text}
        </div>
      )}
    </div>
  );
}
