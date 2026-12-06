import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { DEFAULT_SCHEMA_NAME, parseSchema } from "../lib/schema";
import type { ChatSchema } from "../types";
import { CodeEditor } from "./CodeEditor";

const EMPTY: ChatSchema = { name: DEFAULT_SCHEMA_NAME, text: "" };

/** JSON Schema della chat: nome e schema, con la validazione mentre si scrive (sempre strict). */
export function SchemaEditor({ value, onChange }: { value?: ChatSchema; onChange(next: ChatSchema | undefined): void }) {
  const [draft, setDraft] = useState(value ?? EMPTY);
  useEffect(() => setDraft(value ?? EMPTY), [value]);

  // Si salva uscendo dai campi; uno schema vuoto equivale a nessuno schema.
  const commit = (next: ChatSchema) => onChange(next.text.trim() ? { name: next.name, text: next.text } : undefined);

  // Chiudendo il pannello (Esc, X, clic fuori) il campo non perde il fuoco: si salva ciò che è stato scritto.
  const pending = useRef({ draft, value, commit });
  pending.current = { draft, value, commit };
  useEffect(() => () => {
    const { draft, value, commit } = pending.current;
    const saved = value ?? EMPTY;
    if (draft.name !== saved.name || draft.text !== saved.text) commit(draft);
  }, []);

  const result = draft.text.trim() ? parseSchema(draft) : null;

  return (
    <div className="schema-editor">
      <p className="small muted">{t.schema.intro}</p>
      <label className="field">
        <span>{t.schema.name}</span>
        <input className="mono" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          onBlur={() => commit(draft)} />
      </label>
      <label className="field schema-field">
        <span>{t.schema.text}</span>
        <CodeEditor lang="json" className={"schema-text" + (!result ? "" : "error" in result ? " schema-invalid" : " schema-valid")}
          invalid={!!result && "error" in result} value={draft.text} placeholder={t.schema.placeholder}
          onChange={(text) => setDraft({ ...draft, text })} onBlur={() => commit(draft)} />
      </label>
      {result && (
        <div className={"small " + ("error" in result ? "error-text" : "ok-text")}>
          {"error" in result ? result.error : t.schema.valid}
        </div>
      )}
    </div>
  );
}
