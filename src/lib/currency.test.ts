import { afterEach, describe, expect, it } from "vitest";
import { applyCurrency, currencySymbol, CURRENCIES, currentCurrency, withSymbol } from "./currency";
import { parseAmount } from "./csvImport";
import { formatMoney } from "./finance";

afterEach(() => applyCurrency(null));

describe("валюта бюджета", () => {
  it("по умолчанию рубль, вид сумм прежний", () => {
    const before = new Intl.NumberFormat("ru-RU", {
      style: "currency",
      currency: "RUB",
      maximumFractionDigits: 0
    });
    for (const value of [0, 5, 1234, 1234567, -1500, 99.6]) {
      expect(formatMoney(value)).toBe(before.format(value));
    }
    expect(withSymbol("35000")).toBe("35000₽");
  });

  it("неизвестная валюта в базе не ломает запуск", () => {
    for (const code of [null, undefined, "", "XXX"]) {
      applyCurrency(code);
      expect(currentCurrency().code).toBe("RUB");
    }
  });

  it("после смены суммы не пересчитываются, меняется обозначение", () => {
    applyCurrency("USD");
    expect(formatMoney(1500)).toBe("1\u00a0500\u00a0$");
    expect(currencySymbol()).toBe("$");
    applyCurrency("BYN");
    expect(withSymbol("35000")).toBe("35000\u00a0Br");
  });

  it("импорт понимает обозначение каждой валюты", () => {
    for (const { code, symbol } of CURRENCIES) {
      applyCurrency(code);
      expect(parseAmount(`1 500,50 ${symbol}`)).toBe(1500.5);
      expect(parseAmount(`-200 ${code}`)).toBe(-200);
    }
  });

  it("сумма в чужой валюте не принимается за свою", () => {
    applyCurrency("USD");
    expect(parseAmount("2000 ₽")).toBeNull();
  });
});
