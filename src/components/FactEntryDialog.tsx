import { FormEvent, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import type { Account, Category, Operation } from "../types";
import { currencySymbol } from "../lib/currency";
import type { Week } from "../lib/finance";
import { confirmedOperationId, formatMoney } from "../lib/finance";
import { parseAmount } from "../lib/amount";
import { newId, shortDate } from "../lib/dates";
import { AmountInput } from "./AmountInput";

type Row = {
  key: string;
  original: Operation | null; // уже сохранённая запись или null для новой
  planned: Operation | null; // регулярный платёж, который подтверждает строка
  amount: string;
  date: string;
  description: string;
};

type FactEntryDialogProps = {
  categories: Category[]; // обычные статьи
  accounts: Account[]; // счета, с которых можно платить
  defaultAccountId: string;
  initialCategoryId: string;
  week: Week;
  weekNumber: number;
  operations: Operation[];
  pending: Operation[]; // регулярные платежи недели, ждущие подтверждения
  error: string | null;
  onSave: (upserts: Operation[], deleteIds: string[]) => void;
  onCancel: () => void;
};

// Неподтверждённый регулярный платёж подставляется готовой строкой. Сохранение
// подтверждает его, поэтому «Подтвердить» не запишет ту же сумму второй раз.
function rowsFor(operations: Operation[], pending: Operation[], categoryId: string, week: Week): Row[] {
  const rows: Row[] = operations
    .filter(
      (operation) =>
        operation.status === "actual" &&
        operation.type !== "transfer" &&
        operation.categoryId === categoryId &&
        operation.date >= week.start &&
        operation.date <= week.end
    )
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    .map((operation) => ({
      key: operation.id,
      original: operation,
      planned: null,
      amount: String(operation.amount),
      date: operation.date,
      description: operation.description
    }));
  for (const operation of pending) {
    if (operation.categoryId !== categoryId) continue;
    rows.push({
      key: operation.id,
      original: null,
      planned: operation,
      amount: String(operation.amount),
      date: operation.date,
      description: operation.description
    });
  }
  return rows.length > 0 ? rows : [blankRow(week)];
}

function blankRow(week: Week, date = week.start): Row {
  return { key: newId("row"), original: null, planned: null, amount: "", date, description: "" };
}

// Окно ввода факта (замечания куратора 14.12, пункты 19–21): статья сверху,
// ниже таблица «сумма | дата | комментарий». Кнопка «+» добавляет строку, суммы
// складываются, дата новой строки по умолчанию — начало недели. При повторном
// открытии видны все записи недели по статье, чтобы сверяться с банком.
// Валюты и регулярности здесь нет.
export function FactEntryDialog({
  categories,
  accounts,
  defaultAccountId,
  initialCategoryId,
  week,
  weekNumber,
  operations,
  pending,
  error,
  onSave,
  onCancel
}: FactEntryDialogProps) {
  const [categoryId, setCategoryId] = useState(initialCategoryId);
  const [accountId, setAccountId] = useState(
    accounts.some((account) => account.id === defaultAccountId) ? defaultAccountId : accounts[0]?.id ?? ""
  );
  const [rows, setRows] = useState<Row[]>(() => rowsFor(operations, pending, initialCategoryId, week));
  const [removed, setRemoved] = useState<string[]>([]);
  const [touched, setTouched] = useState(false);

  const category = categories.find((item) => item.id === categoryId) ?? null;
  const accountName = (id: string) => accounts.find((account) => account.id === id)?.name ?? "—";

  const changeCategory = (next: string) => {
    setCategoryId(next);
    setRows(rowsFor(operations, pending, next, week));
    setRemoved([]);
    setTouched(false);
  };

  const updateRow = (key: string, patch: Partial<Row>) =>
    setRows((list) => list.map((row) => (row.key === key ? { ...row, ...patch } : row)));

  const removeRow = (row: Row) => {
    if (row.original) setRemoved((list) => [...list, row.original!.id]);
    setRows((list) => {
      const rest = list.filter((item) => item.key !== row.key);
      return rest.length > 0 ? rest : [blankRow(week)];
    });
  };

  const addRow = () => setRows((list) => [...list, blankRow(week)]);

  // Пустые новые строки при сохранении пропускаются.
  const filled = rows.filter((row) => row.original !== null || row.amount.trim() !== "");
  const problems: string[] = [];
  if (!category) problems.push("Выберите статью.");
  if (!accountId) problems.push("Нет счёта для записи: заведите карту или наличные.");
  filled.forEach((row, index) => {
    const value = parseAmount(row.amount);
    if (value === null || value <= 0) problems.push(`Строка ${index + 1}: сумма должна быть больше нуля.`);
    if (!row.date) problems.push(`Строка ${index + 1}: укажите дату.`);
  });
  const isValid = problems.length === 0;
  const total = filled.reduce((sum, row) => sum + (parseAmount(row.amount) ?? 0), 0);
  const outside = filled.some((row) => row.date && (row.date < week.start || row.date > week.end));

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (!isValid || !category) return;
    const upserts: Operation[] = [];
    for (const row of filled) {
      const amount = parseAmount(row.amount) ?? 0;
      const description = row.description.trim();
      if (row.original) {
        const { original } = row;
        if (original.amount === amount && original.date === row.date && original.description === description) {
          continue;
        }
        upserts.push({ ...original, amount, date: row.date, description });
      } else {
        upserts.push({
          id: row.planned ? confirmedOperationId(row.planned.id) : newId("op"),
          date: row.date,
          type: category.type,
          status: "actual",
          categoryId: category.id,
          accountId: row.planned?.accountId ?? accountId,
          amount,
          description
        });
      }
    }
    onSave(upserts, removed);
  };

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal modal--wide" onClick={(event) => event.stopPropagation()}>
        <header className="modal-header">
          <h2>
            Факт за неделю {weekNumber}
            <span className="modal-sub"> · {shortDate(week.start)} – {shortDate(week.end)}</span>
          </h2>
          <button type="button" className="icon-button" onClick={onCancel} aria-label="Закрыть">
            <X size={18} />
          </button>
        </header>

        <form className="op-form" onSubmit={handleSubmit}>
          <div className="op-form-grid">
            <label className="field">
              <span>Статья</span>
              <select value={categoryId} onChange={(e) => changeCategory(e.target.value)}>
                {categories.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.type === "income" ? "доход" : "расход"})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Счёт для новых записей</span>
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="spend-table" role="table">
            <div className="spend-row fact-row spend-row--head" role="row">
              <span>Сумма, {currencySymbol()}</span>
              <span>Дата</span>
              <span>Комментарий</span>
              <span />
            </div>
            {rows.map((row) => (
              <div className="spend-row fact-row" role="row" key={row.key}>
                <AmountInput
                  value={row.amount}
                  onChange={(value) => updateRow(row.key, { amount: value })}
                  aria-label="Сумма"
                  placeholder="0"
                />
                <input
                  type="date"
                  value={row.date}
                  onChange={(e) => updateRow(row.key, { date: e.target.value })}
                  aria-label="Дата"
                />
                <input
                  type="text"
                  value={row.description}
                  onChange={(e) => updateRow(row.key, { description: e.target.value })}
                  placeholder={
                    row.original && row.original.accountId !== accountId
                      ? `Счёт: ${accountName(row.original.accountId)}`
                      : "Необязательно"
                  }
                  title={row.original ? `Счёт: ${accountName(row.original.accountId)}` : undefined}
                  aria-label="Комментарий"
                />
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => removeRow(row)}
                  aria-label="Удалить строку"
                  title={row.original ? "Удалить запись" : "Убрать строку"}
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
          </div>
          <div className="spend-footer">
            <button type="button" className="intro-secondary" onClick={addRow}>
              <Plus size={15} />
              Строка
            </button>
            <span className="cc-muted">
              Итого: <strong>{formatMoney(total)}</strong>
            </span>
          </div>
          {rows.some((row) => row.planned) && (
            <p className="field-note">
              Регулярный платёж подставлен из плана. Сохранение подтвердит его, сумму и дату можно
              поправить.
            </p>
          )}
          {outside && (
            <p className="field-note">Запись с датой вне этой недели попадёт в свою неделю.</p>
          )}
          {removed.length > 0 && (
            <p className="field-note">
              При сохранении будет удалено записей: {removed.length}.
            </p>
          )}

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
