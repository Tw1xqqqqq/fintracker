import { describe, expect, it } from "vitest";
import { isFormula, parseAmount } from "./amount";

describe("parseAmount", () => {
  it("читает обычное число, с запятой и пробелами между разрядами", () => {
    expect(parseAmount("1500")).toBe(1500);
    expect(parseAmount("1 500,50")).toBe(1500.5);
    expect(parseAmount("0.1")).toBe(0.1);
  });

  it("складывает и вычитает, как формула в таблице", () => {
    expect(parseAmount("1500+300-200")).toBe(1600);
    expect(parseAmount("=250+250")).toBe(500);
    expect(parseAmount("1000 − 1")).toBe(999);
  });

  it("умножает и делит с приоритетом и скобками", () => {
    expect(parseAmount("3*450+100")).toBe(1450);
    expect(parseAmount("(100+50)*2")).toBe(300);
    expect(parseAmount("100/3")).toBe(33.33);
  });

  it("на мусор и деление на ноль возвращает null", () => {
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("abc")).toBeNull();
    expect(parseAmount("10+")).toBeNull();
    expect(parseAmount("(1+2")).toBeNull();
    expect(parseAmount("5/0")).toBeNull();
  });
});

describe("isFormula", () => {
  it("отличает формулу от числа", () => {
    expect(isFormula("1500")).toBe(false);
    expect(isFormula("-1500")).toBe(false);
    expect(isFormula("1500+300")).toBe(true);
    expect(isFormula("2*(3+4)")).toBe(true);
  });
});
