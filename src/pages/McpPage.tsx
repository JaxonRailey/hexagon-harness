import { PageTitle } from "../components/PageTitle";
import { useEffect, useState } from "react";
import { CodeEditor } from "../components/CodeEditor";
import { Icon } from "../components/Icon";
import { t } from "../i18n";
import { mcp, setServerEnabled, type McpServerState } from "../lib/mcp";
import { parseMcpServers } from "../lib/storage";
import { useApp } from "../state";

function useMcpServers(): McpServerState[] {
  const [, force] = useState(0);
  useEffect(() => mcp.subscribe(() => force((n) => n + 1)), []);
  return mcp.snapshot();
}

function ServerRow({ s, onToggle }: { s: McpServerState; onToggle(on: boolean): void }) {
  const [log, setLog] = useState(false);
  const [tools, setTools] = useState(false);
  const label = s.disabled ? t.settings.status.disabled : t.settings.status[s.status];
  return (
    <div className="card">
      <div className="row">
        <span className={`status status-${s.disabled ? "stopped" : s.status}`} role="img" aria-label={label} title={label} />
        <strong className="grow">{s.name}</strong>
        {s.status === "ready" && (s.tools.length > 0 ? (
          <button className="link-btn small" aria-expanded={tools} onClick={() => setTools(!tools)}>
            {t.settings.tools(s.tools.length)} {tools ? "▾" : "▸"}
          </button>
        ) : (
          <span className="small muted">· {t.settings.tools(0)}</span>
        ))}
        {s.stderr.length > 0 && (
          <button className="link-btn small" onClick={() => setLog(!log)}>{t.settings.log}</button>
        )}
        {!s.disabled && s.status !== "starting" && (
          <button className="icon-btn" title={s.status === "stopped" ? t.settings.start : t.mcpPage.restart}
            aria-label={s.status === "stopped" ? t.settings.start : t.mcpPage.restart} onClick={() => mcp.start(s.name).catch(() => {})}>
            <Icon name={s.status === "stopped" ? "play" : "refresh"} size={15} />
          </button>
        )}
        <label className="toggle" title={s.disabled ? t.mcpPage.enable : t.mcpPage.disable}>
          <input type="checkbox" checked={!s.disabled} aria-label={t.mcpPage.toggle(s.name)} onChange={(e) => onToggle(e.target.checked)} />
          <span className="toggle-track"><span className="toggle-thumb" /></span>
        </label>
      </div>
      {s.error && <div className="small error-text">{s.error}</div>}
      {tools && s.status === "ready" && <div className="small muted">{s.tools.map((tool) => tool.name).join(", ")}</div>}
      {log && <pre className="code-block">{s.stderr.join("\n")}</pre>}
    </div>
  );
}

/** Pagina "Server MCP": configurazione (formato di Claude Desktop) e stato dei server. */
export function McpPage() {
  const app = useApp();
  const [text, setText] = useState(JSON.stringify(app.config.mcpServers, null, 2));
  const [saved, setSaved] = useState(false);
  const servers = useMcpServers();

  useEffect(() => setText(JSON.stringify(app.config.mcpServers, null, 2)), [app.config.mcpServers]);

  // Si controlla mentre si scrive, come per il JSON Schema.
  const result = text.trim() ? parseMcpServers(text) : null;
  const invalid = !!result && "error" in result;

  // Lo switch salva subito: cambia solo «disabled» del server, e l'editor sotto si aggiorna.
  const toggle = (name: string, on: boolean) => app.saveConfig({ ...app.config, mcpServers: setServerEnabled(app.config.mcpServers, name, on) });

  const save = async () => {
    const parsed = parseMcpServers(text);
    if ("error" in parsed) return;
    await app.saveConfig({ ...app.config, mcpServers: parsed.servers });
    setSaved(true);
  };

  return (
    <div className="page">
      <div className="page-head">
        <PageTitle icon="server">{t.nav.mcp}</PageTitle>
      </div>
      {!app.desktop && <div className="banner banner-warn">{t.mcpPage.desktopOnly}</div>}

      <section className="section">
        <h2>{t.mcpPage.servers}</h2>
        {servers.length === 0 && <p className="muted small">{t.settings.mcpEmpty}</p>}
        {servers.map((s) => <ServerRow key={s.name} s={s} onToggle={(on) => void toggle(s.name, on)} />)}
      </section>

      <section className="section json-check">
        <h2>{t.mcpPage.config}</h2>
        <p className="muted small">{t.settings.mcpIntro}</p>
        <CodeEditor lang="json" foldable rows={14} className={!result ? "" : invalid ? "schema-invalid" : "schema-valid"} invalid={invalid} value={text}
          onChange={(value) => {
            setText(value);
            setSaved(false);
          }} />
        {result && (
          <div className={"small " + (invalid ? "error-text" : "ok-text")}>
            {"error" in result ? result.error : t.mcpPage.valid}
          </div>
        )}
        <div className="row">
          <button className="btn btn-primary" disabled={invalid} onClick={() => void save()}>{saved ? t.common.saved : t.common.save}</button>
        </div>
      </section>
    </div>
  );
}
