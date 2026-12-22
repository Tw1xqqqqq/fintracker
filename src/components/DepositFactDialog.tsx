import { FormEvent, useState } from "react";
import { X } from "lucide-react";
import type { Account, Operation } from "../types";
import { currencySymbol } from "../lib/currency";
import { accountsInGroup } from "../lib/accounts";
import { parseAmount } from "../lib/amount";
import { newId } from "../lib/dates";
import { AmountInput } from "./AmountInput";

export type DepositFactKind = "in" | "out" | "interest";

const TITLES: Record<DepositFactKind, string> = {
  in: "Пополнение вклада",
  out: "Снятие с вклада",
  interest: "Проценты по вкладу"
};

type DepositFactDialogProps = {
  kind: DepositFactKind;
  deposit: Account;
  accounts: Account[];
  primaryAccountId: string | null;
  articleId: string; // техническая статья вклада («Копилка»)
  today: string;
  error: string | null;
  onSave: (operation: Operation) => void;
  onCancel: () => void;
};

// Ручной ввод движения по вкладу по данным мобильного банка (замечания
// куратора 14.12, пункты 5 и 28). Пополнение и снятие — перевод между своим
// счётом и вкладом, это двойная запись через «Копилку». Проценты — приход на
// вклад по технической статье: в доходы бюджета они не попадают (пункт 6),
// но увеличивают остаток вклада.
export function DepositFactDialog({
  kind,
  deposit,
  accounts,
  primaryAccountId,
  articleId,
  today,
  error,
  onSave,
  onCancel
}: DepositFactDialogProps) {
  const liquid = accountsInGroup(accounts, "liquid");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(today);
  const [status, setStatus] = useState<Operation["status"]>("actual");
  const [otherId, setOtherId] = useState(
    liquid.find((account) => account.id === primaryAccountId)?.id ?? liquid[0]?.id ?? ""
  );
  const [description, setDescription] = useState("");
  const [touched, setTouched] = useState(false);

  const value = parseAmount(amount);
  const problems: string[] = [];
  if (value === null || value <= 0) problems.push("Сумма должна быть больше нуля.");
  if (!date) problems.push("Укажите дату.");
  if (kind !== "interest" && !otherId) problems.push("Нет своего счёта: заведите карту или наличные.");
  const isValid = problems.length === 0;

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setTouched(true);
    if (!isValid || value === null) return;
    const id = newId("op");
    if (kind === "interest") {
      onSave({
        id,
        date,
        type: "income",
        status: "actual",
        categoryId: articleId,
        accountId: deposit.id,
        amount: value,
        description: description.trim() || "Проценты по вкладу"
      });
      return;
    }
    const [source, target] = kind === "in" ? [otherId, deposit.id] : [deposit.id, otherId];
    onSave({
      id,
      date,
      type: "transfer",
      status,
      categoryId: null,
      accountId: source,
      amount: value,
      description: description.trim(),
      sourceAccountId: source,
      targetAccountId: target,
      transferId: id
    });
  };

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <header className="modal-header">
          <h2>
            {TITLES[kind]}
            <span className="modal-sub"> · {deposit.name}</span>
          </h2>
          <button type="button" className="icon-button" onClick={onCancel} aria-label="Закрыть">
            <X size={18} />
          </button>
        </header>

        <form className="op-form" onSubmit={handleSubmit}>
          <div className="op-form-grid">
            <label className="field">
              <span>Сумма, {currencySymbol()}</span>
              <AmountInput value={amount} onChange={setAmount} autoFocus placeholder="0" />
            </label>
            <label className="field">
              <span>Дата</span>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            {kind !== "interest" && (
              <label className="field">
                <span>{kind === "in" ? "Со счёта" : "На счёт"}</span>
                <select value={otherId} onChange={(e) => setOtherId(e.target.value)}>
                  {liquid.map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {kind !== "interest" && (
              <label className="field">
                <span>Статус</span>
                <select value={status} onChange={(e) => setStatus(e.target.value as Operation["status"])}>
                  <option value="actual">Факт</option>
                  <option value="planned">План</option>
                </select>
              </label>
            )}
          </div>
          <label className="field">
            <span>Комментарий</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Необязательно"
            />
          </label>
          <p className="field-note">
            {kind === "interest"
              ? "Сумма из мобильного банка. Проценты увеличат остаток вклада, в доходы бюджета не попадут."
              : kind === "in"
                ? "В бюджете это расход по «Копилке», вторая сторона записи — приход на вклад."
                : "В бюджете это доход «Копилки», вторая сторона записи — списание с вклада."}
          </p>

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
