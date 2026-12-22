// Валюта бюджета (замечание куратора 14.12, пункт 20). Бюджет одновалютный:
// валюта одна на всё приложение и задаётся в настройках. Меняется только
// обозначение, суммы не пересчитываются.
export const CURRENCIES = [
  { code: "RUB", symbol: "₽", name: "Российский рубль" },
  { code: "USD", symbol: "$", name: "Доллар США" },
  { code: "EUR", symbol: "€", name: "Евро" },
  { code: "BYN", symbol: "Br", name: "Белорусский рубль" },
  { code: "KZT", symbol: "₸", name: "Казахстанский тенге" },
  { code: "CNY", symbol: "¥", name: "Китайский юань" },
  { code: "GEL", symbol: "₾", name: "Грузинский лари" },
  { code: "TRY", symbol: "₺", name: "Турецкая лира" }
] as const;

export type Currency = (typeof CURRENCIES)[number];
export type CurrencyCode = Currency["code"];

// Ключ в таблице settings.
export const CURRENCY_SETTING = "currency";

const NBSP = "\u00a0";
const DEFAULT: Currency = CURRENCIES[0];
let current: Currency = DEFAULT;

// Неизвестное или пустое значение из базы означает рубль.
export function findCurrency(code: string | null | undefined): Currency {
  return CURRENCIES.find((item) => item.code === code) ?? DEFAULT;
}

export function currentCurrency(): Currency {
  return current;
}

// Вызывается при запуске и после смены валюты в настройках, до перерисовки.
export function applyCurrency(code: string | null | undefined): void {
  current = findCurrency(code);
}

export function currencySymbol(): string {
  return current.symbol;
}

// Обозначение вплотную к числу, как в таблице бюджета (35000₽).
// Буквенное обозначение отделяется пробелом: 35000 Br.
export function withSymbol(value: string): string {
  return /^\p{L}/u.test(current.symbol) ? `${value}${NBSP}${current.symbol}` : `${value}${current.symbol}`;
}

// Убирает из суммы обозначение выбранной валюты: символ или код.
export function stripCurrency(raw: string): string {
  if (current.code === "RUB") return raw.replace(/₽|руб\.?|rub/gi, "");
  const symbol = current.symbol.replace(/[$]/g, "\\$&");
  return raw.replace(new RegExp(`${current.code}|${symbol}`, "gi"), "");
}
