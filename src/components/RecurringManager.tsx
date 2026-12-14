import { useEffect, useMemo, useState } from "react";
import { ChevronDown, Plus, Repeat } from "lucide-react";
import type { Account, Category, RecurringRule } from "../types";
import { formatMoney } from "../lib/finance";
import {
  deleteRecurringRule,
  getSetting,
  listAccounts,
  listCategories,
  listRecurringRules,
  regenerateRecurringOperations,
  upsertRecurringRule
} from "../lib/repository";
import { errorText } from "../lib/usage";
import { RecurringForm } from "./RecurringForm";
import { customRecurrenceLabel, ruleToCustomRecurrence } from "./RecurrenceCustomDialog";

function intervalLabel(rule: RecurringRule) {
  return customRecurrenceLabel(ruleToCustomRecurrence(rule, rule.startDate), rule.startDate);
}

function rulesCountLabel(count: number) {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return `${count} платёж`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${count} платежа`;
  return `${count} платежей`;
}

type RecurringManagerProps = {
  // Раздел живёт под таблицей бюджета и по умолчанию свёрнут.
  open: boolean;
  onToggle: () => void;
  // Вызывается после сохранения или удаления правила, чтобы бюджет перечитал план.
  onChanged?: () => void;
};

export function RecurringManager({ open, onToggle, onChanged }: RecurringManagerProps) {
  const [rules, setRules] = useState<RecurringRule[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [primaryAccountId, setPrimaryAccountId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<RecurringRule | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  async function reload() {
    setLoading(true);
    setError(null);
    try {
      const [rls, cats, accs, primary] = await Promise.all([
        listRecurringRules(),
        listCategories(),
        listAccounts(),
        getSetting("primaryAccountId")
      ]);
      setRules(rls);
      setCategories(cats);
      setAccounts(accs);
      setPrimaryAccountId(primary);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  // Статьи могут появиться прямо в бюджете, поэтому справочники
  // перечитываются при каждом раскрытии раздела.
  useEffect(() => {
    void reload();
  }, [open]);

  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const openNew = () => {
    setEditing(null);
    setFormError(null);
    setFormOpen(true);
  };

  const openEdit = (rule: RecurringRule) => {
    setEditing(rule);
    setFormError(null);
    setFormOpen(true);
  };

  const handleSave = async (rule: RecurringRule) => {
    try {
      await upsertRecurringRule(rule);
      await regenerateRecurringOperations();
      setFormOpen(false);
      await reload();
      onChanged?.();
    } catch (err) {
      setFormError(errorText(err));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteRecurringRule(id);
      await regenerateRecurringOperations();
      setFormOpen(false);
      await reload();
      onChanged?.();
    } catch (err) {
      setFormError(errorText(err));
    }
  };

  const canAdd = !error && accounts.length > 0 && categories.length > 0;

  return (
    <section
      id="recurring-section"
      className={`panel rec-section${open ? " rec-section--open" : ""}`}
    >
      <div className="panel-head">
        <button
          type="button"
          className="rec-toggle"
          aria-expanded={open}
          onClick={onToggle}
        >
          <ChevronDown size={16} className="rec-chevron" />
          <span>
            <span className="panel-title">Регулярные платежи</span>
            <span className="panel-lead">
              {rules.length > 0
                ? `${rulesCountLabel(rules.length)}, раскладываются в план автоматически`
                : "Повторяющиеся доходы и расходы раскладываются в план автоматически"}
            </span>
          </span>
        </button>
        {open && canAdd && (
          <button type="button" className="intro-submit" onClick={openNew}>
            <Plus size={16} />
            Добавить
          </button>
        )}
      </div>

      {open &&
        (loading ? (
          <p className="panel-lead">Загрузка…</p>
        ) : error ? (
          <>
            <p className="error-text">{error}</p>
            <p className="panel-lead">
              Доступно только в десктоп-приложении (SQLite). Запустите его через
              <code> npm run tauri dev</code>.
            </p>
          </>
        ) : accounts.length === 0 || categories.length === 0 ? (
          <p className="cat-empty">Сначала добавьте счёт и статьи.</p>
        ) : rules.length === 0 ? (
          <p className="cat-empty">Регулярных платежей пока нет.</p>
        ) : (
          <ul className="rec-list">
            {rules.map((rule) => {
              const category = categoryMap.get(rule.categoryId);
              return (
                <li key={rule.id}>
                  <button type="button" className="rec-item" onClick={() => openEdit(rule)}>
                    <span className="rec-icon">
                      <Repeat size={16} />
                    </span>
                    <span className="rec-info">
                      <span className="rec-name">
                        {rule.description || category?.name || "Платёж"}
                      </span>
                      <span className="rec-meta">
                        {category?.name ?? "—"} · {intervalLabel(rule)}
                      </span>
                    </span>
                    <span className={`amount amount--${rule.type}`}>
                      {rule.type === "expense" ? "−" : "+"}
                      {formatMoney(rule.amount)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ))}

      {formOpen && (
        <RecurringForm
          initial={editing}
          categories={categories}
          accounts={accounts}
          primaryAccountId={primaryAccountId}
          onSave={handleSave}
          onDelete={handleDelete}
          onCancel={() => setFormOpen(false)}
          error={formError}
        />
      )}
    </section>
  );
}
