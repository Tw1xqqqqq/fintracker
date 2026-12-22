import { useEffect, useMemo, useState } from "react";
import { generateWeeks } from "../lib/finance";
import { getSetting, regenerateRecurringOperations, setSetting } from "../lib/repository";
import { BudgetTable } from "./BudgetTable";
import { formatLongDate, todayIso } from "../lib/dates";
import { autoAdvanceYear, availableYears, yearOf, yearRange } from "../lib/budgetYears";

const CURRENT_YEAR = new Date().getFullYear();
const YEARS = [CURRENT_YEAR - 1, CURRENT_YEAR, CURRENT_YEAR + 1];

// Экран «Бюджет». Год выбирается списком в шапке таблицы (замечание куратора
// 14.12, пункт 14): настройка лет живёт в «Настройках», новый год появляется
// сам. Мастер выбора года показывается только при первом запуске, пока год
// ещё ни разу не выбирали.
export function Plan() {
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [accountingStart, setAccountingStart] = useState("");
  const [firstYear, setFirstYear] = useState(CURRENT_YEAR);
  const [lastAddedYear, setLastAddedYear] = useState<number | null>(null);
  const [focusDate, setFocusDate] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function saveYear(start: string, end: string) {
    await setSetting("fyStart", start);
    await setSetting("fyEnd", end);
    // Горизонт изменился — регулярные операции пересобираются под новый год.
    await regenerateRecurringOperations();
  }

  async function load() {
    setLoading(true);
    setError(null);
    try {
      // CORE-4: год живёт в fyStart/fyEnd. startDate — начало учёта, оно
      // нужно как запасной вариант для баз, где год ещё не выбирали.
      const savedStart = (await getSetting("startDate")) ?? "";
      let start = (await getSetting("fyStart")) ?? savedStart;
      let end = (await getSetting("fyEnd")) ?? (start ? `${start.slice(0, 4)}-12-31` : "");
      const lastAdded = await getSetting("lastBudgetYear");

      // Наступил новый год: бюджет сам переходит на текущий, один раз за год.
      const lastAuto = await getSetting("lastAutoYear");
      const advance =
        start && end ? autoAdvanceYear(start, end, todayIso(), lastAuto ? Number(lastAuto) : null) : null;
      if (advance !== null) {
        const range = yearRange(advance);
        await saveYear(range.start, range.end);
        await setSetting("lastAutoYear", String(advance));
        start = range.start;
        end = range.end;
      }

      setStartDate(start);
      setEndDate(end);
      setAccountingStart(savedStart);
      setFirstYear(savedStart ? yearOf(savedStart) : start ? yearOf(start) : CURRENT_YEAR);
      setLastAddedYear(lastAdded ? Number(lastAdded) : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const weeks = useMemo(
    () => (startDate ? generateWeeks(startDate, endDate || undefined) : []),
    [startDate, endDate]
  );

  const valid = startDate !== "" && endDate !== "" && startDate <= endDate;
  const selectedYear = valid ? yearOf(startDate) : null;
  const years = availableYears(firstYear, CURRENT_YEAR, lastAddedYear, selectedYear);

  // Переход на другой год из шапки бюджета или по выбранной в календаре дате.
  const selectYear = async (year: number, focus: string | null = null) => {
    const range = yearRange(year, accountingStart);
    setSaving(true);
    setError(null);
    try {
      await saveYear(range.start, range.end);
      setFocusDate(focus);
      setStartDate(range.start);
      setEndDate(range.end);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="panel panel--empty">Загрузка…</div>;
  }

  if (error) {
    return (
      <div className="panel">
        <p className="panel-lead">Не удалось загрузить бюджет.</p>
        <p className="error-text">{error}</p>
        <p className="panel-lead">
          Бюджет доступен только в десктоп-приложении (SQLite). Запустите его через
          <code> npm run tauri dev</code>.
        </p>
      </div>
    );
  }

  if (valid) {
    return (
      <BudgetTable
        key={startDate}
        weeks={weeks}
        year={selectedYear ?? CURRENT_YEAR}
        years={years}
        focusDate={focusDate}
        onSelectYear={(year, focus) => void selectYear(year, focus)}
      />
    );
  }

  // Первый запуск: год ещё не выбран.
  return (
    <div className="plan-stack">
      <div className="panel">
        <h2 className="panel-title">С какого года начать бюджет</h2>
        <p className="panel-lead">
          Бюджет строится по неделям календарного года. Следующие годы появятся сами, их можно
          добавить заранее в настройках.
        </p>
        <div className="fy-years">
          {YEARS.map((year) => (
            <button
              key={year}
              type="button"
              className="fy-year"
              disabled={saving}
              onClick={() => void selectYear(year)}
            >
              {year}
            </button>
          ))}
        </div>
        <p className="fy-hint">
          Сегодня {formatLongDate(todayIso())}.
        </p>
      </div>
    </div>
  );
}
