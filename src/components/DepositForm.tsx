import { FormEvent, useEffect, useState } from "react";
import { Trash2, X } from "lucide-react";
import type { Account, Capitalization, Category, Deposit } from "../types";
import { currencySymbol } from "../lib/currency";
import { listCategories } from "../lib/repository";
import { newId, todayIso } from "../lib/dates";

export const DEFAULT_CAPITALIZATION: Capitalization = "monthly";

// Замечание куратора 14.12, пункт 5: ежедневный расчёт убран, предварительный
// расчёт остаётся для ежемесячной капитализации и капитализации в конце срока.
const CAPITALIZATION_OPTIONS: { value: Capitalization; label: string }[] = [
  { value: "monthly", label: "Ежемесячно" },
  { value: "end", label: "В конце срока" }
];

type DepositFormProps = {
  account: Account | null;
  deposit: Deposit | null;
  error: string | null;
  onSave: (account: Account, deposit: Deposit) => void;
  onDelete: (accountId: string) => void;
  onCancel: () => void;
};

// Вклад = счёт типа savings (тело вклада в балансе счёта) + условия начисления.
export function DepositForm({
  account,
  deposit,
  error,
  onSave,
  onDelete,
  onCancel
}: DepositFormProps) {
  const [name, setName] = useState(account?.name ?? "");
  const [amount, setAmount] = useState(account ? String(account.balance) : "");
  const [rate, setRate] = useState(deposit ? String(deposit.rate) : "");
  const [openDate, setOpenDate] = useState(deposit?.openDate ?? todayIso());
  const [closeDate, setCloseDate] = useState(deposit?.closeDate ?? "");
  const [capitalization, setCapitalization] = useState<Capitalization>(
    deposit?.capitalization === "none" ? "end" : deposit?.capitalization ?? DEFAULT_CAPITALIZATION
  );
  const [touched, setTouched] = useState(false);
  // Статья «Копилка», с которой связан вклад (двойная запись).
  const [articles, setArticles] = useState<Category[]>([]);
  const [categoryId, setCategoryId] = useState(deposit?.categoryId ?? "");

  useEffect(() => {
    void listCategories()
      .then((list) => {
        const savings = list.filter((item) => item.technical === "savings");
        setArticles(savings);
        setCategoryId((current) =>
          savings.some((item) => item.id === current) ? current : savings[0]?.id ?? ""
        );
      })
      .catch(() => setArticles([]));
  }, []);

  const nAmount = Number(amount);
  const nRate = Number(rate);

  const problems: string[] = [];
  if (name.trim() === "") problems.push("Укажите название вклада.");
  if (amount === "" || !(nAmount >= 0)) problems.push("Сумма — неотрицательное число.");
  if (rate === "" || !(nRate >= 0) || nRate > 100) problems.push("Ставка — от 0 до 100 % годовых.");
  if (openDate === "") problems.push("Укажите дату открытия.");
  if (closeDate !== "" && closeDate < openDate) {
    problems.push("Дата закрытия не может быть раньше даты открытия.");
  }
  const isValid = problems.length === 0;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (!isValid) return;
    const accountId = account?.id ?? newId("acc");
    onSave(
      { id: accountId, name: name.trim(), type: "savings", balance: nAmount },
      {
        accountId,
        rate: nRate,
        openDate,
        closeDate: closeDate === "" ? null : closeDate,
        capitalization,
        // Проценты в доходы плана больше не попадают (замечание куратора).
        planInterest: false,
        categoryId: categoryId || null
      }
    );
  };

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <header className="modal-header">
          <h2>{account ? "Вклад" : "Новый вклад"}</h2>
          <button type="button" className="icon-button" onClick={onCancel} aria-label="Закрыть">
            <X size={18} />
          </button>
        </header>

        <form className="op-form" onSubmit={handleSubmit}>
          <label className="field">
            <span>Название</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Например, Вклад «Накопительный»"
              autoFocus
            />
          </label>

          <div className="op-form-grid">
            <label className="field">
              <span>Сумма на дату открытия, {currencySymbol()}</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Ставка, % годовых</span>
              <input
                type="number"
                min="0"
                max="100"
                step="0.01"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                placeholder="0–100"
              />
            </label>
            <label className="field">
              <span>Дата открытия</span>
              <input type="date" value={openDate} onChange={(e) => setOpenDate(e.target.value)} />
            </label>
            <label className="field">
              <span>Дата закрытия (необязательно)</span>
              <input
                type="date"
                value={closeDate}
                min={openDate}
                onChange={(e) => setCloseDate(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Статья в бюджете</span>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                disabled={articles.length === 0}
                title="Пополнения вклада идут в расход этой статьи, снятия в доход"
              >
                {articles.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Капитализация</span>
              <select
                value={capitalization}
                onChange={(e) => setCapitalization(e.target.value as Capitalization)}
              >
                {CAPITALIZATION_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <p className="panel-lead">
            Программа показывает примерный прогноз процентов: до конца месяца при ежемесячной
            капитализации или к дате закрытия. Фактические пополнения, снятия и проценты вносятся
            на экране «Депозиты» по данным банка. Дату закрытия можно не указывать.
          </p>

          {touched && !isValid && <p className="error-text">{problems[0]}</p>}
          {error && <p className="error-text">{error}</p>}

          <div className="modal-actions">
            {account ? (
              <button type="button" className="danger-button" onClick={() => onDelete(account.id)}>
                <Trash2 size={16} />
                Удалить
              </button>
            ) : (
              <span />
            )}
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
