import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import type { Account, Deposit, Operation } from "../types";
import type { InterestEstimate } from "../lib/deposit";
import { estimateInterest } from "../lib/deposit";
import { computeAccountBalances, formatMoney } from "../lib/finance";
import { shortDate, todayIso } from "../lib/dates";
import { deleteBlockedMessage, errorText } from "../lib/usage";
import {
  accountUsage,
  deleteAccount,
  deleteDeposit,
  getSetting,
  listAccounts,
  listCategories,
  listDeposits,
  listOperations,
  regenerateDepositInterest,
  upsertAccount,
  upsertDeposit,
  upsertOperation
} from "../lib/repository";
import { DepositForm, DEFAULT_CAPITALIZATION } from "./DepositForm";
import { DepositFactDialog } from "./DepositFactDialog";
import type { DepositFactKind } from "./DepositFactDialog";

const CAPITALIZATION_SHORT: Record<Deposit["capitalization"], string> = {
  none: "капитализация в конце срока",
  monthly: "капитализация ежемесячно",
  end: "капитализация в конце срока"
};

// Прогноз процентов приблизительный: банк может считать по своим правилам
// округления, поэтому суммы помечаются «≈».
const APPROX_HINT = "Расчёт примерный: банк может округлять иначе";

type Row = {
  account: Account;
  deposit: Deposit;
  configured: boolean;
  balance: number; // фактический остаток: старт + пополнения, снятия и внесённые проценты
  estimate: InterestEstimate | null;
  moves: Operation[]; // движение по вкладу, новые сверху
};

export function DepositsScreen() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [deposits, setDeposits] = useState<Deposit[]>([]);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [primaryId, setPrimaryId] = useState<string | null>(null);
  const [savingsArticleId, setSavingsArticleId] = useState("tech-savings");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Ручной ввод движения: пополнение, снятие, проценты.
  const [fact, setFact] = useState<{ kind: DepositFactKind; row: Row } | null>(null);
  const [factError, setFactError] = useState<string | null>(null);
  const [openMoves, setOpenMoves] = useState<Set<string>>(new Set());

  const today = todayIso();

  async function reload() {
    setLoading(true);
    setError(null);
    try {
      const [accs, depositList, ops, primary, cats] = await Promise.all([
        listAccounts(),
        listDeposits(),
        listOperations(),
        getSetting("primaryAccountId"),
        listCategories()
      ]);
      setAccounts(accs);
      setDeposits(depositList);
      setOperations(ops);
      setPrimaryId(primary);
      const article = cats.find((item) => item.technical === "savings");
      if (article) setSavingsArticleId(article.id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  const rows: Row[] = useMemo(() => {
    const balances = new Map(
      computeAccountBalances(accounts, operations, today).map((item) => [item.account.id, item.balance])
    );
    return accounts
      .filter((account) => account.type === "savings")
      .map((account) => {
        const saved = deposits.find((item) => item.accountId === account.id);
        const deposit: Deposit =
          saved ?? {
            accountId: account.id,
            rate: 0,
            openDate: today,
            closeDate: null,
            capitalization: DEFAULT_CAPITALIZATION,
            planInterest: false
          };
        const balance = balances.get(account.id) ?? account.balance;
        const moves = operations
          .filter((operation) => operation.accountId === account.id && !operation.id.startsWith("dep-interest:"))
          .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
        return {
          account,
          deposit,
          configured: Boolean(saved),
          balance,
          estimate: saved ? estimateInterest(deposit, balance, operations.filter((op) => op.accountId === account.id), today) : null,
          moves
        };
      });
  }, [accounts, deposits, operations, today]);

  const totalBalance = rows.reduce((sum, row) => sum + row.balance, 0);
  const totalMonth = rows.reduce(
    (sum, row) => sum + (row.estimate && row.estimate.kind === "month" ? row.estimate.amount : 0),
    0
  );
  const nearestClose = rows
    .map((row) => row.deposit.closeDate)
    .filter((date): date is string => Boolean(date) && (date as string) >= today)
    .sort()[0];

  const openNew = () => {
    setEditing(null);
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (row: Row) => {
    setEditing(row);
    setFormError(null);
    setFormOpen(true);
  };

  const openFact = (kind: DepositFactKind, row: Row) => {
    setFactError(null);
    setFact({ kind, row });
  };

  const toggleMoves = (id: string) =>
    setOpenMoves((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handleSave = async (account: Account, deposit: Deposit) => {
    try {
      await upsertAccount(account);
      await upsertDeposit(deposit);
      await regenerateDepositInterest();
      setFormOpen(false);
      await reload();
    } catch (err) {
      setFormError(errorText(err));
    }
  };

  const handleDelete = async (accountId: string) => {
    try {
      const blocked = deleteBlockedMessage("Счёт", await accountUsage(accountId));
      if (blocked) {
        setFormError(blocked);
        return;
      }
      await deleteDeposit(accountId);
      await deleteAccount(accountId);
      await regenerateDepositInterest();
      setFormOpen(false);
      await reload();
    } catch (err) {
      setFormError(errorText(err));
    }
  };

  const handleFact = async (operation: Operation) => {
    try {
      await upsertOperation(operation);
      setFact(null);
      await reload();
    } catch (err) {
      setFactError(errorText(err));
    }
  };

  const approx = (value: number) => `≈ ${formatMoney(value)}`;
  const accountName = (id: string | null | undefined) => accounts.find((item) => item.id === id)?.name ?? "—";

  // Строка движения: что произошло и со знаком для вклада.
  const moveLabel = (operation: Operation, depositId: string) => {
    if (operation.type === "transfer") {
      const incoming = operation.targetAccountId === depositId;
      return {
        text: incoming
          ? `Пополнение с «${accountName(operation.sourceAccountId)}»`
          : `Снятие на «${accountName(operation.targetAccountId)}»`,
        sign: incoming ? 1 : -1
      };
    }
    if (operation.type === "income") return { text: operation.description || "Проценты", sign: 1 };
    return { text: operation.description || "Списание", sign: -1 };
  };

  return (
    <div className="cc-page">
      <div className="panel cc-summary">
        <div className="cc-summary-item">
          <span className="cc-summary-label">Всего на вкладах</span>
          <span className="cc-summary-value">{formatMoney(totalBalance)}</span>
        </div>
        <div className="cc-summary-item">
          <span className="cc-summary-label">Ожидается процентов до конца месяца</span>
          <span className="cc-summary-value amount--income" title={APPROX_HINT}>
            {approx(totalMonth)}
          </span>
        </div>
        <div className="cc-summary-item">
          <span className="cc-summary-label">Ближайшее закрытие</span>
          <span className="cc-summary-value">{nearestClose ? shortDate(nearestClose) : "—"}</span>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Депозиты</h2>
            <p className="panel-lead">
              Остаток считается по фактическим пополнениям, снятиям и процентам, которые вы вносите
              по данным банка. Прогноз процентов помечен «≈».
            </p>
          </div>
          {!error && (
            <button type="button" className="intro-submit" onClick={openNew}>
              <Plus size={16} />
              Добавить вклад
            </button>
          )}
        </div>

        {loading ? (
          <p className="panel-lead">Загрузка…</p>
        ) : error ? (
          <p className="error-text">{error}</p>
        ) : rows.length === 0 ? (
          <p className="cat-empty">Вкладов пока нет — добавьте первый.</p>
        ) : (
          <ul className="acc-list">
            {rows.map((row) => {
              const { account, deposit, configured, balance, estimate, moves } = row;
              const isClosed = Boolean(deposit.closeDate && deposit.closeDate < today);
              const movesOpen = openMoves.has(account.id);
              return (
                <li key={account.id}>
                  <div className="acc-item cc-item">
                    <span className="cc-head">
                      <span className="acc-name">{account.name}</span>
                      <span className={`cc-status cc-status--${isClosed ? "clear" : "due"}`}>
                        {isClosed ? "Срок истёк" : configured ? "Открыт" : "Без условий"}
                      </span>
                    </span>

                    <span className="cc-numbers">
                      <span>
                        Остаток <strong>{formatMoney(balance)}</strong>
                      </span>
                      {configured && (
                        <span className="cc-muted">
                          {deposit.rate}% годовых · {CAPITALIZATION_SHORT[deposit.capitalization]}
                          {deposit.closeDate ? ` · до ${shortDate(deposit.closeDate)}` : " · без срока"}
                        </span>
                      )}
                    </span>

                    {!configured ? (
                      <span className="cc-line cc-warn">Укажите ставку, чтобы видеть прогноз процентов.</span>
                    ) : estimate ? (
                      <span className="cc-line" title={APPROX_HINT}>
                        {estimate.kind === "month" ? "До конца месяца" : `К закрытию ${shortDate(estimate.until)}`}{" "}
                        ожидается <strong>{approx(estimate.amount)}</strong> процентов
                      </span>
                    ) : null}

                    <span className="cc-actions">
                      <button type="button" className="intro-secondary" onClick={() => openFact("in", row)}>
                        Пополнить
                      </button>
                      <button type="button" className="intro-secondary" onClick={() => openFact("out", row)}>
                        Снять
                      </button>
                      <button type="button" className="intro-secondary" onClick={() => openFact("interest", row)}>
                        Проценты
                      </button>
                      <button type="button" className="intro-secondary" onClick={() => openEdit(row)}>
                        Настройки вклада
                      </button>
                    </span>

                    {moves.length > 0 && (
                      <button type="button" className="dep-moves-toggle" onClick={() => toggleMoves(account.id)}>
                        {movesOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        Движение по вкладу ({moves.length})
                      </button>
                    )}
                    {movesOpen && (
                      <ul className="dep-moves">
                        {moves.map((operation) => {
                          const { text, sign } = moveLabel(operation, account.id);
                          return (
                            <li key={operation.id} className={operation.status === "planned" ? "dep-move--planned" : undefined}>
                              <span>{shortDate(operation.date)}</span>
                              <span>
                                {text}
                                {operation.status === "planned" && " · план"}
                              </span>
                              <span className={sign > 0 ? "amount--income" : "amount--expense"}>
                                {sign > 0 ? "+" : "−"}
                                {formatMoney(operation.amount)}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {formOpen && (
        <DepositForm
          account={editing?.account ?? null}
          deposit={editing?.configured ? editing.deposit : null}
          error={formError}
          onSave={handleSave}
          onDelete={handleDelete}
          onCancel={() => setFormOpen(false)}
        />
      )}

      {fact && (
        <DepositFactDialog
          kind={fact.kind}
          deposit={fact.row.account}
          accounts={accounts}
          primaryAccountId={primaryId}
          articleId={fact.row.deposit.categoryId || savingsArticleId}
          today={today}
          error={factError}
          onSave={(operation) => void handleFact(operation)}
          onCancel={() => setFact(null)}
        />
      )}
    </div>
  );
}
