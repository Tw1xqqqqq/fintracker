import { useEffect, useMemo, useState } from "react";
import { Plus } from "lucide-react";
import type { Account, Category, CreditCard, Operation } from "../types";
import type { CreditCardState, CreditStatus } from "../lib/credit";
import { creditCardState, DEFAULT_GRACE_DAYS } from "../lib/credit";
import { formatMoney } from "../lib/finance";
import { shortDate, todayIso } from "../lib/dates";
import { deleteBlockedMessage, errorText } from "../lib/usage";
import {
  accountUsage,
  deleteAccount,
  deleteCreditCard,
  getSetting,
  listAccounts,
  listCategories,
  listCreditCards,
  listOperations,
  regenerateCardRepayments,
  upsertAccount,
  upsertCreditCard,
  upsertOperation
} from "../lib/repository";
import { CreditCardForm } from "./CreditCardForm";
import { CreditSpendsDialog } from "./CreditSpendsDialog";
import { RepayCardDialog } from "./RepayCardDialog";

const STATUS_LABELS: Record<CreditStatus, string> = {
  clear: "Нет долга",
  due: "Есть долг",
  soon: "Скоро платёж",
  overdue: "Просрочено"
};

function daysWord(count: number): string {
  const n = Math.abs(count);
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "день";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "дня";
  return "дней";
}

function dueHint(state: CreditCardState): string {
  if (state.daysLeft === null) return "";
  if (state.daysLeft < 0) return `просрочено на ${-state.daysLeft} ${daysWord(state.daysLeft)}`;
  if (state.daysLeft === 0) return "сегодня последний день";
  return `через ${state.daysLeft} ${daysWord(state.daysLeft)}`;
}

type Row = { account: Account; card: CreditCard; configured: boolean; state: CreditCardState };

export function CreditCardsScreen() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [cards, setCards] = useState<CreditCard[]>([]);
  const [operations, setOperations] = useState<Operation[]>([]);
  const [since, setSince] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [repaying, setRepaying] = useState<Row | null>(null);
  const [repayError, setRepayError] = useState<string | null>(null);
  const [primaryAccountId, setPrimaryAccountId] = useState<string | null>(null);

  // Окно трат по карте (замечания куратора 14.12, пункты 25 и 26).
  const [spendsFor, setSpendsFor] = useState<string | null>(null);
  const [spendsError, setSpendsError] = useState<string | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);

  const today = todayIso();

  async function reload() {
    setLoading(true);
    setError(null);
    try {
      const [accs, cardList, ops, startDate, primary, cats] = await Promise.all([
        listAccounts(),
        listCreditCards(),
        listOperations(),
        getSetting("startDate"),
        getSetting("primaryAccountId"),
        listCategories()
      ]);
      setCategories(cats.filter((item) => item.type === "expense" && !item.technical));
      setAccounts(accs);
      setCards(cardList);
      setOperations(ops);
      setSince(startDate ?? "");
      setPrimaryAccountId(primary);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  // Автоплан погашений пересобирается при открытии экрана: траты могли
  // появиться в журнале или из импорта, где он не пересчитывается.
  useEffect(() => {
    void regenerateCardRepayments()
      .catch(() => undefined)
      .finally(() => void reload());
  }, []);

  const rows: Row[] = useMemo(() => {
    const from = since || "2000-01-01";
    return accounts
      .filter((account) => account.type === "credit")
      .map((account) => {
        const saved = cards.find((card) => card.accountId === account.id);
        const card: CreditCard = saved ?? {
          accountId: account.id,
          creditLimit: 0,
          graceDays: DEFAULT_GRACE_DAYS
        };
        const state = creditCardState(card, Math.max(0, -account.balance), operations, from, today);
        return { account, card, configured: Boolean(saved), state };
      });
  }, [accounts, cards, operations, since, today]);

  const totalDebt = rows.reduce((sum, row) => sum + row.state.debt, 0);
  const toPay = rows.reduce((sum, row) => sum + (row.state.nextDue?.remaining ?? 0), 0);
  const nearest = rows
    .map((row) => row.state.nextDue)
    .filter((due): due is NonNullable<typeof due> => due !== null)
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0];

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

  const openRepay = (row: Row) => {
    setRepaying(row);
    setRepayError(null);
  };

  const handleSpends = async (list: Operation[]) => {
    try {
      for (const operation of list) await upsertOperation(operation);
      await regenerateCardRepayments();
      setSpendsFor(null);
      await reload();
    } catch (err) {
      setSpendsError(errorText(err));
    }
  };

  // CC-6: погашение — фактический (или плановый) перевод «свой счёт → карта».
  // После записи автоплан пересобирается: полное погашение убирает плановый
  // перевод, частичное — уменьшает его сумму.
  const handleRepay = async (operation: Operation) => {
    try {
      await upsertOperation(operation);
      await regenerateCardRepayments();
      setRepaying(null);
      await reload();
    } catch (err) {
      setRepayError(errorText(err));
    }
  };

  const handleSave = async (account: Account, card: CreditCard) => {
    try {
      await upsertAccount(account);
      await upsertCreditCard(card);
      // Условия карты меняют даты и суммы выписок — автоплан пересобирается.
      await regenerateCardRepayments();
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
      await deleteCreditCard(accountId);
      await deleteAccount(accountId);
      await regenerateCardRepayments();
      setFormOpen(false);
      await reload();
    } catch (err) {
      setFormError(errorText(err));
    }
  };

  return (
    <div className="cc-page">
      <div className="panel cc-summary">
        <div className="cc-summary-item">
          <span className="cc-summary-label">Общий долг</span>
          <span className={totalDebt > 0 ? "cc-summary-value amount--expense" : "cc-summary-value"}>
            {formatMoney(totalDebt)}
          </span>
        </div>
        <div className="cc-summary-item">
          <span className="cc-summary-label">Ждёт погашения</span>
          <span className="cc-summary-value">{formatMoney(toPay)}</span>
        </div>
        <div className="cc-summary-item">
          <span className="cc-summary-label">Ближайший платёж</span>
          <span className="cc-summary-value">{nearest ? `до ${shortDate(nearest.dueDate)}` : "—"}</span>
        </div>
      </div>

      <div className="panel">
        <div className="panel-head">
          <div>
            <h2 className="panel-title">Кредитки</h2>
            <p className="panel-lead">
              Долг по каждой карте и даты, до которых его нужно погасить без процентов.
            </p>
          </div>
          {!error && (
            <button type="button" className="intro-submit" onClick={openNew}>
              <Plus size={16} />
              Добавить кредитку
            </button>
          )}
        </div>

        {loading ? (
          <p className="panel-lead">Загрузка…</p>
        ) : error ? (
          <p className="error-text">{error}</p>
        ) : rows.length === 0 ? (
          <p className="cat-empty">Кредиток пока нет — добавьте первую.</p>
        ) : (
          <ul className="acc-list">
            {rows.map((row) => {
              const { account, card, configured, state } = row;
              const used = card.creditLimit > 0 ? Math.min(1, state.debt / card.creditLimit) : 0;
              return (
                <li key={account.id}>
                  <div className="acc-item cc-item">
                    <span className="cc-head">
                      <span className="acc-name">{account.name}</span>
                      <span className={`cc-status cc-status--${state.status}`}>
                        {STATUS_LABELS[state.status]}
                      </span>
                    </span>

                    <span className="cc-numbers">
                      <span>
                        Долг <strong>{formatMoney(state.debt)}</strong>
                      </span>
                      {card.creditLimit > 0 && (
                        <span className="cc-muted">
                          из {formatMoney(card.creditLimit)} · доступно {formatMoney(state.available)}
                        </span>
                      )}
                    </span>
                    {card.creditLimit > 0 && (
                      <span className="cc-bar" aria-hidden="true">
                        <span className="cc-bar-fill" style={{ width: `${Math.round(used * 100)}%` }} />
                      </span>
                    )}

                    {!configured ? (
                      <span className="cc-line cc-warn">
                        Укажите беспроцентный период в настройках карты, пока считается{" "}
                        {DEFAULT_GRACE_DAYS} дней.
                      </span>
                    ) : null}
                    {state.dues.length > 0 && (
                      <ul className="cc-dues">
                        {state.dues.map((due, index) => (
                          <li key={due.dueDate} className={due.overdue ? "cc-warn" : undefined}>
                            Погасить <strong>{formatMoney(due.remaining)}</strong> до{" "}
                            <strong>{shortDate(due.dueDate)}</strong>
                            {index === 0 && state.daysLeft !== null && ` (${dueHint(state)})`}
                          </li>
                        ))}
                      </ul>
                    )}

                    <span className="cc-actions">
                      <button
                        type="button"
                        className="intro-secondary"
                        onClick={() => {
                          setSpendsError(null);
                          setSpendsFor(account.id);
                        }}
                      >
                        Записать траты
                      </button>
                      {state.debt > 0 && (
                        <button
                          type="button"
                          className="intro-submit"
                          onClick={() => openRepay(row)}
                        >
                          Погасить
                        </button>
                      )}
                      <button
                        type="button"
                        className="intro-secondary"
                        onClick={() => openEdit(row)}
                      >
                        Настройки карты
                      </button>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {formOpen && (
        <CreditCardForm
          account={editing?.account ?? null}
          card={editing?.configured ? editing.card : null}
          error={formError}
          onSave={handleSave}
          onDelete={handleDelete}
          onCancel={() => setFormOpen(false)}
        />
      )}

      {spendsFor && (
        <CreditSpendsDialog
          cards={rows.map((row) => ({ account: row.account, card: row.card }))}
          initialAccountId={spendsFor}
          categories={categories}
          operations={operations}
          since={since}
          today={today}
          status="actual"
          defaultDate={today}
          error={spendsError}
          onSave={(list) => void handleSpends(list)}
          onCancel={() => setSpendsFor(null)}
        />
      )}

      {repaying && (
        <RepayCardDialog
          account={repaying.account}
          accounts={accounts}
          state={repaying.state}
          primaryAccountId={primaryAccountId}
          error={repayError}
          onSave={handleRepay}
          onCancel={() => setRepaying(null)}
        />
      )}
    </div>
  );
}
