import { FormEvent, useEffect, useState } from "react";
import { Trash2, X } from "lucide-react";
import type { Account, Category, CreditCard } from "../types";
import { currencySymbol } from "../lib/currency";
import { listCategories } from "../lib/repository";
import { newId } from "../lib/dates";
import { DEFAULT_GRACE_DAYS } from "../lib/credit";

type CreditCardFormProps = {
  account: Account | null;
  card: CreditCard | null;
  error: string | null;
  onSave: (account: Account, card: CreditCard) => void;
  onDelete: (accountId: string) => void;
  onCancel: () => void;
};

// Кредитка = счёт типа credit (долг — отрицательный стартовый баланс) +
// беспроцентный период в днях (замечание куратора 14.12, пункты 8 и 9).
export function CreditCardForm({ account, card, error, onSave, onDelete, onCancel }: CreditCardFormProps) {
  const [name, setName] = useState(account?.name ?? "");
  const [limit, setLimit] = useState(card ? String(card.creditLimit) : "");
  const [graceDays, setGraceDays] = useState(String(card?.graceDays ?? DEFAULT_GRACE_DAYS));
  const [startDebt, setStartDebt] = useState(account ? String(Math.max(0, -account.balance)) : "0");
  // Статья «Кредитки», с которой связана карта (двойная запись).
  const [articles, setArticles] = useState<Category[]>([]);
  const [categoryId, setCategoryId] = useState(card?.categoryId ?? "");

  useEffect(() => {
    void listCategories()
      .then((list) => {
        const credit = list.filter((item) => item.technical === "credit");
        setArticles(credit);
        setCategoryId((current) =>
          credit.some((item) => item.id === current) ? current : credit[0]?.id ?? ""
        );
      })
      .catch(() => setArticles([]));
  }, []);

  const nLimit = Number(limit);
  const nGrace = Number(graceDays);
  const nDebt = Number(startDebt);

  const problems: string[] = [];
  if (name.trim() === "") problems.push("Укажите название карты.");
  if (!(nLimit >= 0) || limit === "") problems.push("Лимит — неотрицательное число.");
  if (!Number.isInteger(nGrace) || nGrace < 1 || nGrace > 365) {
    problems.push("Беспроцентный период — целое число дней от 1 до 365.");
  }
  if (!(nDebt >= 0)) problems.push("Долг — неотрицательное число.");
  const isValid = problems.length === 0;
  const [touched, setTouched] = useState(false);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (!isValid) return;
    const accountId = account?.id ?? newId("acc");
    onSave(
      { id: accountId, name: name.trim(), type: "credit", balance: nDebt === 0 ? 0 : -nDebt },
      {
        accountId,
        creditLimit: nLimit,
        graceDays: nGrace,
        categoryId: categoryId || null
      }
    );
  };

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <header className="modal-header">
          <h2>{account ? "Кредитка" : "Новая кредитка"}</h2>
          <button type="button" className="icon-button" onClick={onCancel} aria-label="Закрыть">
            <X size={18} />
          </button>
        </header>

        <form className="op-form" onSubmit={handleSubmit}>
          <label className="field">
            <span>Статья в бюджете</span>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              disabled={articles.length === 0}
              title="Покупки по карте идут в доход этой статьи как заёмные деньги, погашение в расход"
            >
              {articles.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Название</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Например, Альфа 100 дней"
              autoFocus
            />
          </label>

          <div className="op-form-grid">
            <label className="field">
              <span>Кредитный лимит, {currencySymbol()}</span>
              <input type="number" min="0" step="0.01" value={limit} onChange={(e) => setLimit(e.target.value)} />
            </label>
            <label className="field">
              <span>Долг на начало учёта, {currencySymbol()}</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={startDebt}
                onChange={(e) => setStartDebt(e.target.value)}
              />
            </label>
            <label className="field">
              <span>Беспроцентный период, дней</span>
              <input
                type="number"
                min="1"
                max="365"
                value={graceDays}
                onChange={(e) => setGraceDays(e.target.value)}
              />
            </label>
          </div>

          <p className="panel-lead">
            Дата погашения каждой траты считается как дата траты плюс беспроцентный период. Её можно
            поправить при вводе траты. Сумма к погашению сама встаёт в план бюджета на эту дату.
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
