// Сумма с формулой (замечание куратора 14.12, пункт 18): в поле суммы можно
// написать «1500+300-200» или «3*450», как в таблице. Поддерживаются
// + − * /, скобки, запятая или точка как разделитель дробной части и пробелы
// между разрядами. Возвращает число с точностью до копеек или null, если
// выражение не разобрать.

export function parseAmount(input: string): number | null {
  const text = input.replace(/\s+/g, "").replace(/,/g, ".").replace(/[−–]/g, "-").replace(/^=/, "");
  if (text === "") return null;
  let pos = 0;

  const peek = () => text[pos];

  function number(): number | null {
    const match = /^\d+(?:\.\d+)?|^\.\d+/.exec(text.slice(pos));
    if (!match) return null;
    pos += match[0].length;
    return Number(match[0]);
  }

  function factor(): number | null {
    const ch = peek();
    if (ch === "+" || ch === "-") {
      pos += 1;
      const value = factor();
      return value === null ? null : ch === "-" ? -value : value;
    }
    if (ch === "(") {
      pos += 1;
      const value = expression();
      if (value === null || peek() !== ")") return null;
      pos += 1;
      return value;
    }
    return number();
  }

  function term(): number | null {
    let value = factor();
    while (value !== null && (peek() === "*" || peek() === "/")) {
      const op = text[pos];
      pos += 1;
      const right = factor();
      if (right === null) return null;
      if (op === "/" && right === 0) return null;
      value = op === "*" ? value * right : value / right;
    }
    return value;
  }

  function expression(): number | null {
    let value = term();
    while (value !== null && (peek() === "+" || peek() === "-")) {
      const op = text[pos];
      pos += 1;
      const right = term();
      if (right === null) return null;
      value = op === "+" ? value + right : value - right;
    }
    return value;
  }

  const result = expression();
  if (result === null || pos !== text.length || !Number.isFinite(result)) return null;
  return Math.round(result * 100) / 100;
}

// Есть ли в строке действие, то есть стоит ли показывать результат рядом с полем.
export function isFormula(input: string): boolean {
  return /\d\s*[-+*/−–]\s*[\d(]/.test(input.trim().replace(/^[-+]/, ""));
}
