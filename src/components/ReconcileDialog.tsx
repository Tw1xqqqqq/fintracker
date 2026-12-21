import { FormEvent, useState } from "react";
import { X } from "lucide-react";
import type { Account, Operation } from "../types";
import { accountsInGroup } from "../lib/accounts";
import { computeAccountBalances, formatMoney } from "../lib/finance";
import { parseAmount } from "../lib/amount";
import { formatLongDate } from "../lib/dates";
import { AmountInput } from "./AmountInput";

export type Correction = {
  accountId: string;
  expected: number; // остаток по программе
  actual: number; // остаток в банке
  diff: number; // actual − expected
};

type ReconcileDialogProps = {
  accounts: Account[];
  operations: Operation[];
  today: string;
  error: string | null;
  onSave: (corrections: Correction[]) => void;
  onCancel: () => void;
};

// Корректировка баланса (замечание куратора 14.12, пункт 17): вводишь
// фактические остатки на счетах по данным банка, программа показывает
// расхождение и предлагает корректировочную запись в доход или расход по
// статье «Корректировка». Вклады сверяются на экране «Депозиты».
export function ReconcileDialog({ accounts, operations, today, error, onSave, onCancel }: ReconcileDialogProps) {
  const liquid = accountsInGroup(accounts, "liquid");
  const expected = new Map(
    computeAccountBalances(liquid, operations, today).map((item) => [item.account.id, item.balance])
  );
  const [inputs, setInputs] = useState<Record<string, string>>({});

  const corrections: Correction[] = liquid
    .map((account) => {
      const raw = inputs[account.id] ?? "";
      const actual = raw.trim() === "" ? null : parseAmount(raw);
      const exp = Math.round((expected.get(account.id) ?? 0) * 100) / 100;
      if (actual === null) return null;
      return { accountId: account.id, expected: exp, actual, diff: Math.round((actual - exp) * 100) / 100 };
    })
    .filter((item): item is Correction => item !== null && item.diff !== 0);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (corrections.length > 0) onSave(corrections);
  };

  const signed = (value: number) => `${value > 0 ? "+" : "−"}${formatMoney(Math.abs(value))}`;

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <header className="modal-header">
          <h2>Сверка остатков</h2>
          <button type="button" className="icon-button" onClick={onCancel} aria-label="Закрыть">
            <X size={18} />
          </button>
        </header>

        <form className="op-form" onSubmit={handleSubmit}>
          <p className="field-note">
            Введите остатки из мобильного банка на {formatLongDate(today)}. Если сумма не совпала,
            программа добавит запись «Корректировка» в доход или расход, и баланс сойдётся.
          </p>

          <div className="spend-table" role="table">
            <div className="spend-row recon-row spend-row--head" role="row">
              <span>Счёт</span>
              <span>По программе</span>
              <span>В банке</span>
              <span>Разница</span>
            </div>
            {liquid.map((account) => {
              const exp = expected.get(account.id) ?? 0;
              const correction = corrections.find((item) => item.accountId === account.id);
              return (
                <div className="spend-row recon-row" role="row" key={account.id}>
                  <span className="recon-name">{account.name}</span>
                  <span>{formatMoney(exp)}</span>
                  <AmountInput
                    value={inputs[account.id] ?? ""}
                    onChange={(value) => setInputs((current) => ({ ...current, [account.id]: value }))}
                    placeholder={String(Math.round(exp * 100) / 100)}
                    aria-label={`Остаток в банке: ${account.name}`}
                  />
                  <span className={correction ? (correction.diff > 0 ? "amount--income" : "amount--expense") : "cc-muted"}>
                    {correction ? signed(correction.diff) : "—"}
                  </span>
                </div>
              );
            })}
          </div>

          {corrections.length > 0 ? (
            <ul className="recon-list">
              {corrections.map((item) => (
                <li key={item.accountId}>
                  {item.diff > 0 ? "Доход" : "Расход"} «Корректировка» {formatMoney(Math.abs(item.diff))} по
                  счёту {liquid.find((account) => account.id === item.accountId)?.name}
                </li>
              ))}
            </ul>
          ) : (
            <p className="field-note">Расхождений нет. Пустое поле значит, что остаток совпадает.</p>
          )}
          {error && <p className="error-text">{error}</p>}

          <div className="modal-actions">
            <span />
            <div className="modal-actions-right">
              <button type="button" className="intro-secondary" onClick={onCancel}>
                Отмена
              </button>
              <button type="submit" className="intro-submit" disabled={corrections.length === 0}>
                Записать корректировки
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
