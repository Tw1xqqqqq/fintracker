import { FormEvent, useState } from "react";
import { Trash2, X } from "lucide-react";
import type { Category, TechnicalKind } from "../types";

// Вид статьи в форме: обычный доход или расход либо техническая статья.
type Kind = Category["type"] | TechnicalKind;

const KIND_OPTIONS: { value: Kind; label: string }[] = [
  { value: "expense", label: "Расход" },
  { value: "income", label: "Доход" },
  { value: "savings", label: "Копилка" },
  { value: "credit", label: "Кредитки" }
];

const KIND_HINTS: Partial<Record<Kind, string>> = {
  savings:
    "Техническая статья для вкладов: пополнение вклада идёт в расход, снятие в доход.",
  credit:
    "Техническая статья для кредиток: покупки по карте идут в доход как заёмные деньги, погашение в расход."
};
import { newId } from "../lib/dates";

type CategoryFormProps = {
  initial: Category | null;
  defaultType?: Category["type"];
  error: string | null;
  onSave: (category: Category) => void;
  onDelete: (id: string) => void;
  onCancel: () => void;
};

export function CategoryForm({
  initial,
  defaultType,
  error,
  onSave,
  onDelete,
  onCancel
}: CategoryFormProps) {
  const [name, setName] = useState(initial?.name ?? "");
  const [kind, setKind] = useState<Kind>(
    initial?.technical ?? initial?.type ?? defaultType ?? "expense"
  );
  const color = initial?.color ?? "#171717";

  const isValid = name.trim() !== "";

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isValid) return;
    onSave({
      id: initial?.id ?? newId("cat"),
      name: name.trim(),
      type: kind === "income" ? "income" : "expense",
      color,
      technical: kind === "savings" || kind === "credit" ? kind : null
    });
  };

  return (
    <div className="modal-overlay" onClick={onCancel}>
      <div
        className="modal modal--category"
        role="dialog"
        aria-modal="true"
        aria-labelledby="category-dialog-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="category-modal-header">
          <h2 id="category-dialog-title">
            {initial ? "Редактирование статьи" : "Создание статьи"}
          </h2>
          <button type="button" className="icon-button" onClick={onCancel} aria-label="Закрыть">
            <X size={14} />
          </button>
        </header>

        <form className="category-form" onSubmit={handleSubmit}>
          <div className="category-type-switch">
            {KIND_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={
                  kind === option.value
                    ? "category-type-option category-type-option--active"
                    : "category-type-option"
                }
                aria-pressed={kind === option.value}
                onClick={() => setKind(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          {KIND_HINTS[kind] && <p className="panel-lead category-kind-hint">{KIND_HINTS[kind]}</p>}

          <label className="field category-field">
            <span>Название статьи</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Например: подписки"
              autoFocus
              required
            />
          </label>

          {error && <p className="error-text">{error}</p>}

          <div className="category-modal-actions">
            {initial ? (
              <button
                type="button"
                className="danger-button"
                onClick={() => onDelete(initial.id)}
              >
                <Trash2 size={16} />
                Удалить
              </button>
            ) : (
              <span />
            )}
            <div className="modal-actions-right">
              <button type="button" className="intro-secondary" onClick={onCancel}>
                Отмена
              </button>
              <button type="submit" className="intro-submit" disabled={!isValid}>
                {initial ? "Сохранить" : "Создать"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
