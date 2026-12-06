import { t } from "../i18n";

/** Elenco di caselle di spunta per scegliere più voci (skill, server MCP…). */
export function CheckList({ items, selected, onChange }: {
  items: { id: string; label: string; hint?: string }[];
  selected: string[];
  onChange(ids: string[]): void;
}) {
  if (!items.length) return <p className="muted small">{t.assistants.noneAvailable}</p>;
  return (
    <div className="check-list">
      {items.map((it) => (
        <label key={it.id} className="check" title={it.hint}>
          <input
            type="checkbox"
            checked={selected.includes(it.id)}
            onChange={(e) => onChange(e.target.checked ? [...selected, it.id] : selected.filter((x) => x !== it.id))}
          />
          <span>{it.label}</span>
        </label>
      ))}
    </div>
  );
}
