import { useState } from "react";
import { t } from "../i18n";
import { isDestructive } from "../lib/danger";
import { memoryQuestion } from "../lib/memory";
import { useApp } from "../state";
import type { ConfirmRequest } from "../types";
import { Diff } from "./Diff";
import { Icon } from "./Icon";

/** Strumenti MCP e prefissi di comando approvati "per sempre" fino alla chiusura dell'app. */
const allowed = new Set<string>();

/** Prima parola di un comando (es. "npm" in "npm run test"). */
export function commandPrefix(command: string): string {
  return command.trim().split(/\s+/)[0] ?? "";
}

/** Concatenazioni, redirezioni, variabili e blocchi: la prima parola non dice più che cosa viene eseguito. */
const SHELL_SYNTAX = /[&|<>;^%!`$()\r\n]/;
/** Programmi che eseguono ciò che ricevono come argomento: approvarli "sempre" varrebbe per qualunque cosa. */
const SHELLS = /^"?(?:.*[\\/])?(?:cmd|powershell|pwsh|bash|sh|zsh|wsl|start|call|for|if|forfiles|env|sudo|runas)(?:\.(?:exe|com))?"?$/i;

/** true se "consenti sempre" può valere per questo comando: un solo programma, senza sintassi della shell. */
export function canAlwaysAllow(command: string): boolean {
  const line = command.trim();
  return !isDestructive(line) && !SHELL_SYNTAX.test(line) && !SHELLS.test(commandPrefix(line));
}

function allowKey(req: ConfirmRequest): string | null {
  if (req.kind === "mcp") return `mcp:${req.server}/${req.tool}`;
  if (req.kind === "command") return !canAlwaysAllow(req.command) ? null : `cmd:${commandPrefix(req.command).toLowerCase()}`;
  return null;
}

/** true se l'utente ha già scelto "consenti sempre" per questa richiesta. Le scritture si confermano sempre. */
export function isPreapproved(req: ConfirmRequest): boolean {
  const key = allowKey(req);
  return key !== null && allowed.has(key);
}

export function ConfirmDialog() {
  const { pendingConfirm } = useApp();
  const [always, setAlways] = useState(false);
  if (!pendingConfirm) return null;
  const { req, resolve, onAlways, onStop } = pendingConfirm;
  const destructive = req.kind === "command" && isDestructive(req.command);

  const memoryFile = req.kind === "write" && req.memory === true;

  const answer = (ok: boolean) => {
    const key = allowKey(req);
    if (ok && always && key) allowed.add(key);
    setAlways(false);
    resolve(ok);
  };

  const approveAlways = () => {
    onAlways?.();
    answer(true);
  };

  const alwaysBox = (label: string) => (
    <label className="check">
      <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
      {label}
    </label>
  );

  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-modal="true">
        {req.agent && <div className="modal-agent"><Icon name="agent" size={13} /> {t.confirm.agent(req.agent)}</div>}
        <h2>
          {req.kind === "write" ? t.confirm.writeTitle : req.kind === "mcp" ? t.confirm.mcpTitle
            : req.kind === "memory" ? t.memory.confirmTitle : t.confirm.commandTitle}
        </h2>
        <div className="modal-body">
        {req.kind === "memory" && (
          <>
            <p>{memoryQuestion(req)}</p>
            {req.previous && <p className="memory-old">{req.previous}</p>}
            <p className="memory-new">{req.text}</p>
          </>
        )}
        {req.kind === "write" && (
          <>
            <p className="mono">
              {req.path} {req.before === null && <span className="badge">{t.confirm.newFile}</span>}
            </p>
            <Diff before={req.before} after={req.after} />
            {memoryFile && <p className="small muted">{t.confirm.memoryFile}</p>}
          </>
        )}
        {req.kind === "mcp" && (
          <>
            <p>
              {t.confirm.server}: <strong>{req.server}</strong> · {t.confirm.tool}: <strong>{req.tool}</strong>
            </p>
            <pre className="code-block">{JSON.stringify(req.args, null, 2)}</pre>
            {alwaysBox(t.confirm.alwaysAllow)}
          </>
        )}
        {req.kind === "command" && (
          <>
            <pre className="code-block terminal">$ {req.command}</pre>
            <p className="small muted">{t.confirm.commandCwd(req.cwd)}</p>
            {destructive && <p className="warn-text"><strong>{t.confirm.destructive}</strong></p>}
            <p className="small warn-text">{t.confirm.commandWarning}</p>
            {canAlwaysAllow(req.command) && alwaysBox(t.confirm.alwaysAllowCommand(commandPrefix(req.command)))}
          </>
        )}
        </div>
        <div className="modal-actions">
          {/* "Approva sempre" non vale per la memoria e per i comandi distruttivi: si chiede ogni volta. */}
          {onAlways && req.kind !== "memory" && !memoryFile && !destructive && (
            <button className="btn btn-warn-outline" title={t.confirm.approveAlwaysHint} onClick={approveAlways}>
              {t.confirm.approveAlways}
            </button>
          )}
          <span className="spacer" />
          {onStop && (
            <button className="btn btn-danger-outline" title={t.confirm.stopAllHint} onClick={onStop}>{t.multi.cancelAll}</button>
          )}
          <button key={destructive ? "no-d" : "no"} className="btn" autoFocus={destructive} onClick={() => answer(false)}>{t.confirm.reject}</button>
          <button key={destructive ? "ok-d" : "ok"} className="btn btn-primary" autoFocus={!destructive} onClick={() => answer(true)}>
            {req.kind === "command" ? t.confirm.run : t.confirm.approve}
          </button>
        </div>
      </div>
    </div>
  );
}
