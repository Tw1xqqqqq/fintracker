import { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { getSetting, regenerateRecurringOperations, setSetting } from "../lib/repository";
import { availableYears, MAX_YEARS_AHEAD, yearOf } from "../lib/budgetYears";
import { currencySymbol } from "../lib/currency";
import { errorText } from "../lib/usage";

const CURRENT_YEAR = new Date().getFullYear();

// Настройки бюджета (замечания куратора 14.12, пункты 14 и 17): годы бюджета
// и показ отклонения факта от плана.
export function BudgetSettings() {
  const [firstYear, setFirstYear] = useState(CURRENT_YEAR);
  const [selectedYear, setSelectedYear] = useState<number | null>(null);
  const [lastAdded, setLastAdded] = useState<number | null>(null);
  const [showDelta, setShowDelta] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [start, fyStart, last, delta] = await Promise.all([
        getSetting("startDate"),
        getSetting("fyStart"),
        getSetting("lastBudgetYear"),
        getSetting("showPlanDelta")
      ]);
      setFirstYear(start ? yearOf(start) : fyStart ? yearOf(fyStart) : CURRENT_YEAR);
      setSelectedYear(fyStart ? yearOf(fyStart) : null);
      setLastAdded(last ? Number(last) : null);
      setShowDelta(delta === "1");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const years = availableYears(firstYear, CURRENT_YEAR, lastAdded, selectedYear);
  const lastYear = years[years.length - 1];
  const nextYear = lastYear + 1;
  const canAdd = nextYear <= CURRENT_YEAR + MAX_YEARS_AHEAD;

  const addYear = async () => {
    if (!canAdd) return;
    setBusy(true);
    setError(null);
    try {
      await setSetting("lastBudgetYear", String(nextYear));
      // Регулярные платежи раскладываются и на добавленный год.
      await regenerateRecurringOperations();
      setLastAdded(nextYear);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleDelta = async (value: boolean) => {
    setShowDelta(value);
    try {
      await setSetting("showPlanDelta", value ? "1" : "0");
    } catch (err) {
      setError(errorText(err));
    }
  };

  return (
    <div className="panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Бюджет</h2>
          <p className="panel-lead">Годы бюджета и что показывать в таблице.</p>
        </div>
      </div>

      {loading ? (
        <p className="panel-lead">Загрузка…</p>
      ) : (
        <>
          <h3 className="settings-subtitle">Годы бюджета</h3>
          <div className="year-chips">
            {years.map((year) => (
              <span key={year} className={year === selectedYear ? "year-chip year-chip--current" : "year-chip"}>
                {year}
              </span>
            ))}
            <button
              type="button"
              className="intro-secondary"
              disabled={!canAdd || busy}
              onClick={() => void addYear()}
              title={canAdd ? undefined : `Вперёд можно добавить до ${CURRENT_YEAR + MAX_YEARS_AHEAD} года`}
            >
              <Plus size={14} />
              Добавить {nextYear}
            </button>
          </div>
          <p className="panel-lead">
            Год выбирается в шапке бюджета. Следующий год появится сам 1 января, и бюджет на него
            переключится; регулярные платежи разложатся автоматически, а план прошлого года можно
            перенести одной кнопкой. Год можно добавить заранее, чтобы начать его планировать.
          </p>

          <h3 className="settings-subtitle">Таблица</h3>
          <label className="settings-toggle">
            <input
              type="checkbox"
              checked={showDelta}
              onChange={(event) => void toggleDelta(event.target.checked)}
            />
            <span>
              Показывать отклонение факта от плана
              <span className="field-note"> Под суммой факта появится «+N {currencySymbol()} к плану».</span>
            </span>
          </label>
        </>
      )}
      {error && <p className="error-text">{error}</p>}
    </div>
  );
}
