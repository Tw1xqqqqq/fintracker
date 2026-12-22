import type { Operation } from "../types";
import type { Week } from "./finance";

// Годы бюджета (замечание куратора 14.12, пункт 14). Бюджет строится по
// календарным годам. Текущий год появляется сам, когда наступает, годы
// вперёд можно добавить в настройках (lastBudgetYear).

export const MAX_YEARS_AHEAD = 5;

export function yearOf(isoDate: string): number {
  return Number(isoDate.slice(0, 4));
}

// Год, в котором начат учёт, открывается с даты начала учёта: иначе после
// перехода на другой год и обратно сетка недель сдвинулась бы.
export function yearRange(year: number, accountingStart = ""): { start: string; end: string } {
  const start = accountingStart && yearOf(accountingStart) === year ? accountingStart : `${year}-01-01`;
  return { start, end: `${year}-12-31` };
}

// Какие годы можно выбрать: от года начала учёта до текущего года или до
// последнего добавленного вручную. Открытый сейчас год входит всегда.
export function availableYears(
  firstYear: number,
  currentYear: number,
  lastAddedYear: number | null,
  selectedYear: number | null
): number[] {
  const from = Math.min(firstYear, selectedYear ?? firstYear, currentYear);
  const to = Math.max(currentYear, lastAddedYear ?? currentYear, selectedYear ?? currentYear);
  const years: number[] = [];
  for (let year = from; year <= to; year += 1) years.push(year);
  return years;
}

// Наступил новый год, а в бюджете открыт прошлый: бюджет сам переходит на
// текущий. Первый год может начинаться не с января, а с даты начала учёта.
// Год с нестандартным концом не трогаем. Переход делается один раз за год
// (lastAutoYear), чтобы в январе можно было вернуться и дозаполнить декабрь.
export function autoAdvanceYear(
  fyStart: string,
  fyEnd: string,
  today: string,
  lastAutoYear: number | null = null
): number | null {
  const isOneYear = yearOf(fyStart) === yearOf(fyEnd) && fyEnd.endsWith("-12-31");
  if (!isOneYear || fyEnd >= today) return null;
  const current = yearOf(today);
  return lastAutoYear !== null && lastAutoYear >= current ? null : current;
}

// Идентификатор ручного плана в ячейке бюджета (как в BudgetTable).
export function manualPlanId(weekStart: string, categoryId: string): string {
  return `manual-plan:${weekStart}:${categoryId}`;
}

// Плановые операции, которые строит программа сама: регулярные правила,
// автоплан погашения кредиток, проценты. Их копировать не нужно, они
// появятся в новом году сами.
function isGeneratedPlan(operation: Operation): boolean {
  return Boolean(operation.recurringId) || /^(rec|rec-edit|cc-repay|dep-interest):/.test(operation.id);
}

function weekIndexOf(weeks: Week[], date: string): number {
  return weeks.findIndex((week) => date >= week.start && date <= week.end);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000
  );
}

export interface PlanCopy {
  operations: Operation[]; // что записать в новый год
  skippedCells: number; // ячейки, где в новом году план уже есть
}

// Копирование плана прошлого года в новый (замечание куратора 14.12, пункт 13).
// Каждая плановая запись переносится в неделю с тем же номером и на тот же
// день недели от её начала. Переносятся ручной план, разовые плановые записи и
// плановые переводы. Ячейки, где в новом году уже есть свой план, не
// трогаются. Идентификаторы детерминированные, поэтому повторное
// копирование не создаёт дублей.
export function copyPlanFromPreviousYear(
  operations: Operation[],
  previousWeeks: Week[],
  weeks: Week[],
  year: number
): PlanCopy {
  // Ячейки нового года, где уже есть свой план, в том числе прошлая копия,
  // которую могли поправить: повторное копирование её не затирает.
  const busy = new Set<string>();
  const existingIds = new Set(operations.map((operation) => operation.id));
  for (const operation of operations) {
    if (operation.status !== "planned" || operation.type === "transfer" || !operation.categoryId) continue;
    if (isGeneratedPlan(operation)) continue;
    const idx = weekIndexOf(weeks, operation.date);
    if (idx >= 0) busy.add(`${idx}|${operation.categoryId}`);
  }

  const result: Operation[] = [];
  const skipped = new Set<string>();
  for (const operation of operations) {
    if (operation.status !== "planned" || isGeneratedPlan(operation)) continue;
    const idx = weekIndexOf(previousWeeks, operation.date);
    if (idx < 0 || idx >= weeks.length) continue;
    const target = weeks[idx];
    const offset = daysBetween(previousWeeks[idx].start, operation.date);
    let date = addDays(target.start, offset);
    if (date > target.end) date = target.end;

    if (operation.type === "transfer") {
      // Перевод хранится двумя ногами, переносим по исходящей.
      if (operation.accountId !== operation.sourceAccountId) continue;
      const sourceId = operation.transferId ?? operation.id;
      if (existingIds.has(`copy:${year}:${sourceId}:out`)) continue;
      result.push({
        ...operation,
        id: `copy:${year}:${sourceId}`,
        transferId: `copy:${year}:${sourceId}`,
        date
      });
      continue;
    }

    if (!operation.categoryId) continue;
    const cell = `${idx}|${operation.categoryId}`;
    if (busy.has(cell)) {
      skipped.add(cell);
      continue;
    }
    result.push({
      ...operation,
      id: operation.id.startsWith("manual-plan:")
        ? manualPlanId(target.start, operation.categoryId)
        : `copy:${year}:${operation.id}`,
      date,
      dueDate: null
    });
  }
  return { operations: result, skippedCells: skipped.size };
}

// Есть ли в году хоть какой-то свой план (не сгенерированный правилами).
export function hasOwnPlan(operations: Operation[], weeks: Week[]): boolean {
  if (weeks.length === 0) return false;
  const from = weeks[0].start;
  const to = weeks[weeks.length - 1].end;
  return operations.some(
    (operation) =>
      operation.status === "planned" &&
      !isGeneratedPlan(operation) &&
      operation.date >= from &&
      operation.date <= to
  );
}
