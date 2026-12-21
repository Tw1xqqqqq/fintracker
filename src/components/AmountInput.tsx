import type { InputHTMLAttributes } from "react";
import { isFormula, parseAmount } from "../lib/amount";

type AmountInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type"> & {
  value: string;
  onChange: (value: string) => void;
};

// Поле суммы, в котором можно написать формулу: «1500+300-200» (замечание
// куратора 14.12, пункт 18). Пока поле в фокусе, справа виден результат, при
// выходе из поля формула заменяется числом.
export function AmountInput({ value, onChange, onBlur, className, ...rest }: AmountInputProps) {
  const formula = isFormula(value);
  const parsed = formula ? parseAmount(value) : null;
  return (
    <span className="amount-input">
      <input
        {...rest}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        className={className}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onBlur={(event) => {
          if (formula && parsed !== null) onChange(String(parsed));
          onBlur?.(event);
        }}
        title={rest.title ?? "Можно ввести формулу, например 1500+300"}
      />
      {formula && (
        <span className={parsed === null ? "amount-input-hint amount-input-hint--bad" : "amount-input-hint"}>
          {parsed === null ? "?" : `= ${parsed}`}
        </span>
      )}
    </span>
  );
}
