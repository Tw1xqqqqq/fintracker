import { FormEvent, useMemo, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import type { Account, Category, CreditCard, Operation } from "../types";
import { currencySymbol } from "../lib/currency";
import { creditCardState, defaultDueDate } from "../lib/credit";
import { formatMoney } from "../lib/finance";
import { newId, shortDate } from "../lib/dates";
import { AmountInput } from "./AmountInput";
import { parseAmount } from "../lib/amount";

export type CardOption = { account: Account; card: CreditCard };

type SpendRow = {
  key: string;
  categoryId: string;
  amount: string;
  date: string;
  dueDate: string;
  dueTouched: boolean; // дату погашения поправили вручную
  description: string;
};

type CreditSpendsDialogProps = {
  cards: CardOption[];
  initialAccountId: string;
  categories: Category[]; // обычные статьи расходов
  operations: Operation[];
  since: string;
  today: string;
  status: Operation["status"];
  defaultDate: string;
  error: string | null;
  onSave: (operations: Operation[]) => void;
  onCancel: () => void;
};

// Замечания куратора 14.12, пункты 25 и 26: несколько трат по кредитке за раз,
// у каждой своя дата. Дата погашения считается как дата траты плюс
// беспроцентный период карты, её можно поправить вручную. Остаток к погашению
// по каждой дате автоплан ставит в бюджет.
export function CreditSpendsDialog({
  cards,
  initialAccountId,
  categories,
  operations,
  since,
  today,
  status,
  defaultDate,
  error,
  onSave,
  onCancel
}: CreditSpendsDialogProps) {
  const [accountId, setAccountId] = useState(
    cards.some((item) => item.account.id === initialAccountId)
      ? initialAccountId
      : cards[0]?.account.id ?? ""
  );
  const current = cards.find((item) => item.account.id === accountId) ?? null;

  const blankRow = (card: CreditCard | null, date: string): SpendRow => ({
    key: newId("row"),
    categoryId: categories[0]?.id ?? "",
    amount: "",
    date,
    dueDate: card ? defaultDueDate(date, card) : "",
    dueTouched: false,
    description: ""
  });

  const [rows, setRows] = useState<SpendRow[]>(() => [blankRow(current?.card ?? null, defaultDate)]);
  const [touched, setTouched] = useState(false);

  const state = useMemo(
    () =>
      current
        ? creditCardState(
            current.card,
            Math.max(0, -current.account.balance),
            operations,
            since || "2000-01-01",
            today
          )
        : null,
    [current, operations, since, today]
  );

  const updateRow = (key: string, patch: Partial<SpendRow>) => {
    setRows((list) =>
      list.map((row) => {
        if (row.key !== key) return row;
        const next = { ...row, ...patch };
        // Пока дату погашения не трогали руками, она идёт за датой траты.
        if (patch.date !== undefined && !next.dueTouched && current && patch.date) {
          next.dueDate = defaultDueDate(patch.date, current.card);
        }
        return next;
      })
    );
  };

  const changeCard = (nextId: string) => {
    setAccountId(nextId);
    const option = cards.find((item) => item.account.id === nextId);
    if (!option) return;
    setRows((list) =>
      list.map((row) =>
        row.dueTouched || !row.date ? row : { ...row, dueDate: defaultDueDate(row.date, option.card) }
      )
    );
  };

  const addRow = () => {
    const last = rows[rows.length - 1];
    setRows((list) => [...list, blankRow(current?.card ?? null, last?.date || defaultDate)]);
  };

  const removeRow = (key: string) => {
    setRows((list) => (list.length > 1 ? list.filter((row) => row.key !== key) : list));
  };

  // Пустые строки (без суммы) при сохранении пропускаются.
  const filled = rows.filter((row) => row.amount.trim() !== "");
  const problems: string[] = [];
  if (!current) problems.push("Выберите кредитку.");
  if (filled.length === 0) problems.push("Введите хотя бы одну трату.");
  filled.forEach((row, index) => {
    const n = index + 1;
    if (!((parseAmount(row.amount) ?? 0) > 0)) problems.push(`Строка ${n}: сумма должна быть больше нуля.`);
    if (!row.categoryId) problems.push(`Строка ${n}: выберите статью.`);
    if (!row.date) problems.push(`Строка ${n}: укажите дату траты.`);
    if (!row.dueDate) problems.push(`Строка ${n}: укажите дату погашения.`);
    else if (row.date && row.dueDate < row.date) {
      problems.push(`Строка ${n}: дата погашения раньше даты траты.`);
    }
  });
  const isValid = problems.length === 0;
  const total = filled.reduce((sum, row) => sum + (parseAmount(row.amount) ?? 0), 0);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (!isValid || !current) return;
    onSave(
      filled.map((row) => ({
        id: newId("op"),
        date: row.date,
        type: "expense",
        status,
        categoryId: row.categoryId,
        accountId: current.account.id,
        amount: parseAmount(row.amount) ?? 0,
        description: row.description.trim(),
        // Дату, совпадающую с расчётной, не храним: тогда смена
        // беспроцентного периода карты пересчитает её сама.
        dueDate:
          row.dueTouched && row.dueDate !== defaultDueDate(row.date, current.card) ? row.dueDate : null
      }))
    );
  };

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal modal--wide" onClick={(event) => event.stopPropagation()}>
        <header className="modal-header">
          <h2>{status === "planned" ? "Траты по кредитке в план" : "Траты по кредитке"}</h2>
          <button type="button" className="icon-button" onClick={onCancel} aria-label="Закрыть">
            <X size={18} />
          </button>
        </header>

        <form className="op-form" onSubmit={handleSubmit}>
          <label className="field">
            <span>Кредитка</span>
            <select value={accountId} onChange={(e) => changeCard(e.target.value)}>
              {cards.map((item) => (
                <option key={item.account.id} value={item.account.id}>
                  {item.account.name}
                </option>
              ))}
            </select>
          </label>
          {current && (
            <p className="field-note">
              Беспроцентный период {current.card.graceDays} дн.: дата погашения подставляется
              сама, её можно поправить.
              {state && state.dues.length > 0 && (
                <>
                  {" "}
                  Уже ждут погашения:{" "}
                  {state.dues
                    .map((due) => `${formatMoney(due.remaining)} до ${shortDate(due.dueDate)}`)
                    .join(", ")}
                  .
                </>
              )}
            </p>
          )}

          <div className="spend-table" role="table">
            <div className="spend-row spend-row--head" role="row">
              <span>Статья</span>
              <span>Сумма, {currencySymbol()}</span>
              <span>Дата траты</span>
              <span>Погасить до</span>
              <span>Комментарий</span>
              <span />
            </div>
            {rows.map((row) => (
              <div className="spend-row" role="row" key={row.key}>
                <select
                  value={row.categoryId}
                  onChange={(e) => updateRow(row.key, { categoryId: e.target.value })}
                  aria-label="Статья"
                >
                  {categories.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
                <AmountInput
                  value={row.amount}
                  onChange={(value) => updateRow(row.key, { amount: value })}
                  aria-label="Сумма"
                />
                <input
                  type="date"
                  value={row.date}
                  onChange={(e) => updateRow(row.key, { date: e.target.value })}
                  aria-label="Дата траты"
                />
                <input
                  type="date"
                  className={row.dueTouched ? "spend-due spend-due--manual" : "spend-due"}
                  value={row.dueDate}
                  onChange={(e) => updateRow(row.key, { dueDate: e.target.value, dueTouched: true })}
                  aria-label="Погасить до"
                  title={row.dueTouched ? "Дата поправлена вручную" : "Дата траты + беспроцентный период"}
                />
                <input
                  type="text"
                  value={row.description}
                  onChange={(e) => updateRow(row.key, { description: e.target.value })}
                  placeholder="Необязательно"
                  aria-label="Комментарий"
                />
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => removeRow(row.key)}
                  disabled={rows.length === 1}
                  aria-label="Убрать строку"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
          </div>
          <div className="spend-footer">
            <button type="button" className="intro-secondary" onClick={addRow}>
              <Plus size={15} />
              Ещё трата
            </button>
            <span className="cc-muted">
              Итого: <strong>{formatMoney(total)}</strong>
            </span>
          </div>

          {touched && !isValid && <p className="error-text">{problems[0]}</p>}
          {error && <p className="error-text">{error}</p>}

          <div className="modal-actions">
            <span />
            <div className="modal-actions-right">
              <button type="button" className="intro-secondary" onClick={onCancel}>
                Отмена
              </button>
              <button type="submit" className="intro-submit">
                Сохранить
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
