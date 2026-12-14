import type { AgentsFile, FileChange, Snapshot } from "../../types";
import { t, pick } from "../../i18n";
import { buildSystemPrompt, type PromptParts } from "../agent";
import { backend, type Backend } from "../backend";
import { DEFAULT_CONTEXT_WINDOW } from "../context";
import { mcp } from "../mcp";
import { enabledSkills } from "../skills";
import { features, loadKnowledgeDocs, newId } from "../storage";
import { apiParams, mergeParams } from "../params";
import { responseFormat, schemaActive } from "../schema";
import { fromBase64 } from "../bytes";
import { prepareImage, saveImage } from "../images";
import { formatPageReport, pageUrl } from "../inspect";
import { detectChecks, nudgeText } from "../verify";
import { Toolbox, type ToolContext } from "../tools";
import { chatMode, effective, spaceFiles, type SendOptions, type Turn } from "./turn";
import { prepareMemory } from "./memory";
import { prepareLoop } from "./loopTools";

/** Istantanee conservate per chat (le più vecchie si eliminano). */
const MAX_SNAPSHOTS = 10;

export type Context = Awaited<ReturnType<typeof prepare>>;

/** Contesto del turno (cartella, AGENTS.md, knowledge, MCP) e costruttori di strumenti e system prompt. */
export async function prepare(o: SendOptions, turn: Turn, allowLoop = false) {
  const on = features(o.config);
  // Funzionalità spente nelle Impostazioni: il controllo qui vale per chat, Più agenti e attività.
  const space = on.spaces ? o.space : undefined;
  const eff = effective(turn.chat, o.assistant, on.skills ? enabledSkills(o.skills, o.config) : [], on.mcp ? o.mcpNames : [], space);
  const b = await backend();
  let agentsFiles: AgentsFile[] = [];
  if (eff.workspace) {
    o.onPhase?.(t.chat.phase.agents);
    agentsFiles = await b.findAgentsMd(eff.workspace).catch(() => []);
    o.onAgents?.(agentsFiles);
  }
  if (on.knowledge && eff.knowledgeId) o.onPhase?.(t.chat.phase.knowledge);
  const docs = on.knowledge && eff.knowledgeId ? await loadKnowledgeDocs(eff.knowledgeId) : [];
  if (eff.mcpServers.length) o.onPhase?.(t.chat.phase.mcp(eff.mcpServers.join(", ")));
  await mcp.ensure(eff.mcpServers);
  const allowCommands = o.config.allowCommands !== false && b.desktop;
  const mode = chatMode(turn.chat, o.config);
  const askUser = o.task ? undefined : o.askUser;
  const canInspect = on.goLive && b.desktop && !!o.onLiveStarted;

  // Memoria: accesa nelle Impostazioni e non spenta nella chat. Si legge sempre (anche nelle attività),
  // si modifica solo nelle chat con qualcuno davanti.
  const useMemory = on.memory && turn.chat.memory !== false;
  const contextWindow = o.contextWindow ?? o.config.contextWindow ?? DEFAULT_CONTEXT_WINDOW;
  const { memoryRead, memoryTools } = await prepareMemory(o, turn, eff.workspace, mode, useMemory);
  const { loopTools, notebook, loopRun, loopSkill } = prepareLoop(o, turn, allowLoop, {
    cyclic: eff.skills.filter(skill => skill.loop),
    workspace: eff.workspace,
    contextWindow,
    useMemory,
    verify: on.verify,
  });

  const toolbox = createToolbox(turn, b, canInspect ? o.onLiveStarted : undefined, {
    workspace: eff.workspace,
    skills: eff.skills,
    mcpServers: eff.mcpServers,
    knowledge: docs,
    mode,
    allowCommands,
    confirm: o.confirm,
    askUser,
    memory: memoryTools,
    memoryConfirm: o.config.memoryConfirm,
    loop: loopTools,
    knownFiles: turn.user.attachments,
  });

  // Fine turno con codice cambiato e non verificato: i controlli del progetto si cercano solo in quel momento.
  const verifier = (tools: Toolbox) => async () => {
    if (!on.verify || !eff.workspace || !tools.names().includes("run_command") || !tools.unverified.pending) return null;
    const checks = await detectChecks(eff.workspace);
    return checks.length ? nudgeText(checks) : null;
  };

  const system = (extra: Partial<PromptParts> = {}) =>
    buildSystemPrompt({
      globalPrompt: o.config.systemPrompt,
      spacePrompt: space?.systemPrompt,
      spaceFiles: spaceFiles(space),
      systemPrompt: o.assistant?.systemPrompt,
      agentsFiles,
      workspace: eff.workspace,
      mode,
      canRunCommands: allowCommands,
      canAsk: !!askUser,
      canInspect,
      memory: memoryRead && { ...memoryRead, canEdit: !!memoryTools },
      loop: loopRun ? { skill: loopSkill?.name ?? "", goal: loopRun.goal, body: loopSkill?.body ?? "",
        planning: loopRun.planningAttempts !== undefined } : undefined,
      ctx: { skills: eff.skills },
      ...extra,
    });

  // Parametri di generazione (chat sopra globali) e Structured Outputs, se le funzionalità sono accese.
  const params = on.params ? apiParams(mergeParams(o.config.modelParams, space?.params, turn.chat.params)) : undefined;
  const schema = on.schema && !o.task && schemaActive(turn.chat.schema) ? responseFormat(turn.chat.schema) : undefined;
  const request = { provider: o.provider, model: o.model, params, maxSteps: o.config.maxSteps, contextWindow };

  return { docs, toolbox, verifier, system, request, responseFormat: schema, loopReady: !loopRun?.skill || !!loopSkill, notebook, useMemory };
}

/** Le restrizioni del singolo agente si applicano per ultime, anche quando disabilitano uno strumento. */
function createToolbox(turn: Turn, b: Backend, onLiveStarted: SendOptions["onLiveStarted"], base: ToolContext) {
  const { workspace } = base;
  return (extra: Partial<ToolContext> & { onWrite?(path: string): void } = {}) => {
    const { onWrite, ...ctx } = extra;
    return new Toolbox({
      ...base,
      async saveToolImage(name, image) {
        const img = await prepareImage(new Blob([fromBase64(image.data) as BlobPart], { type: image.mime }), name);
        URL.revokeObjectURL(img.preview);
        return saveImage(turn.chat.id, img);
      },
      // Pagine della cartella viste dall'AI: avvia Go Live se serve. Solo nell'app desktop e con qualcuno davanti.
      inspectPage: onLiveStarted
        ? async (path, screenshot) => {
            const port = await b.liveStart(workspace!);
            onLiveStarted(workspace!, port);
            const res = await b.inspectPage(pageUrl(port, path), 1500, screenshot);
            const images = res.screenshot
              ? [await saveImage(turn.chat.id, { name: `screenshot ${path || "index"}.png`, mime: "image/png", bytes: fromBase64(res.screenshot) })]
              : [];
            const note = screenshot && !res.screenshot && res.report ? pick(`Screenshot non disponibile: ${res.screenshotError ?? "motivo sconosciuto"}.`, `Screenshot not available: ${res.screenshotError ?? "unknown reason"}.`) : "";
            return { text: formatPageReport(res.report, note), images };
          }
        : undefined,
      // Prima del primo comando del turno si copia la cartella, così si possono annullare anche i suoi effetti.
      async beforeCommand(command) {
        if (!workspace || turn.chat.snapshots?.some((s) => s.turnId === turn.user.id)) return;
        const chatId = turn.chat.id;
        const id = newId();
        const at = Date.now();
        const info = await b.snapshotCreate(workspace, chatId, id);
        const snap: Snapshot = { id, turnId: turn.user.id, root: workspace, at, command, files: info.files, complete: info.complete };
        // Si tengono le ultime istantanee: quelle più vecchie occupano spazio e si eliminano.
        const all = [...(turn.chat.snapshots ?? []), snap];
        const old = all.slice(0, Math.max(0, all.length - MAX_SNAPSHOTS));
        for (const s of old) await b.snapshotDelete(chatId, s.id).catch(() => {});
        turn.set({ ...turn.chat, snapshots: all.slice(old.length) });
      },
      // Le modifiche approvate si registrano subito: restano annullabili anche se il turno si interrompe.
      onChange(c) {
        const change: FileChange = { ...c, turnId: turn.user.id, root: workspace!, at: Date.now() };
        turn.set({ ...turn.chat, changes: [...(turn.chat.changes ?? []), change] });
        onWrite?.(c.path);
      },
      ...ctx,
    });
  };
}
