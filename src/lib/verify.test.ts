import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppConfig, Chat, ChatMessage, ConfirmRequest } from "../types";

// Cartella finta in memoria e modello che segue un copione.
let files: Record<string, string> = {};
vi.mock("./backend", () => ({
  backend: async () => ({
    desktop: true,
    findAgentsMd: async () => [],
    read: async (_root: string | null, path: string) => files[path] ?? null,
    write: async (_root: string, path: string, text: string) => void (files[path] = text),
    list: async () => [],
    snapshotCreate: async () => ({ files: 0, complete: true }),
  }),
}));
vi.mock("./commands", async (orig) => ({
  ...(await orig<typeof import("./commands")>()),
  runCommand: async () => ({ output: "ok", code: 0, timedOut: false, aborted: false }),
}));
type Step = { tool: string; args: Record<string, unknown> } | string;
let steps: Step[] = [];
let requests: { role: string; content: unknown }[][] = [];
vi.mock("./llm", async (orig) => ({
  ...(await orig<typeof import("./llm")>()),
  async *streamChat(_p: unknown, body: { messages: { role: string; content: unknown }[] }) {
    requests.push(body.messages);
    const step = steps.shift() ?? "Fine.";
    if (typeof step === "string") yield { content: step };
    else yield { toolCalls: [{ index: 0, id: `c${requests.length}`, name: step.tool, arguments: JSON.stringify(step.args) }] };
  },
}));

const { autoApproved, liveApproval } = await import("./approval");
const { toApiMessages } = await import("./agent");
const { canAlwaysAllow } = await import("../components/ConfirmDialog");
const { isDestructive } = await import("./danger");
const { EXIT, runHeadless } = await import("./headless");
const { approvalMessage } = await import("./telegram/format");
const { sendMessage, sendMultiMessage } = await import("./runner");
const { checksFrom, isCheck, nudgeText } = await import("./verify");

const provider = { id: "p", name: "p", baseUrl: "http://x", apiKey: "" };
const base: AppConfig = { providers: [], mcpServers: {} };
const chat: Chat = { id: "c", title: "", messages: [], createdAt: 0, updatedAt: 0, workspace: "C:/p" };
const PKG = JSON.stringify({ scripts: { test: "vitest run" } });
const write = (path = "a.ts"): Step => ({ tool: "write_file", args: { path, content: "x" } });
const run = (command: string): Step => ({ tool: "run_command", args: { command } });
const options = (patch: Record<string, unknown> = {}) => ({
  chat, text: "vai", provider, model: "m", config: base, skills: [], mcpNames: [], confirm: async () => true,
  signal: new AbortController().signal, onUpdate() {}, ...patch,
});
const send = (list: Step[], patch: Record<string, unknown> = {}) => {
  steps = list;
  delete files["a.ts"];
  return sendMessage(options(patch));
};
const nudges = (c: { messages: ChatMessage[] }) => c.messages.filter((m) => m.nudge);

beforeEach(() => {
  files = { "package.json": PKG };
  steps = [];
  requests = [];
});

describe("controlli del progetto", () => {
  it("si ricavano solo da nomi noti", () => {
    expect(checksFrom({ "package.json": JSON.stringify({ scripts: { test: "vitest run", lint: "eslint .", evil: "rm -rf /" } }) })).toEqual(["npm run lint", "npm run test"]);
    expect(checksFrom({ "package.json": '{"scripts":{"test":"echo no test specified"}}' })).toEqual([]);
    expect(checksFrom({ "package.json": '{"scripts":{"test":"jest --watch"}}' })).toEqual([]);
    expect(checksFrom({ "package.json": "non json" })).toEqual([]);
    expect(checksFrom({ "Cargo.toml": "" })).toEqual(["cargo test"]);
  });

  it("riconosce i comandi che verificano", () => {
    for (const c of ["npm test", "npx tsc --noEmit", "cd app && npm run build", "cargo clippy", "python -m pytest -q"]) expect(isCheck(c), c).toBe(true);
    for (const c of ["git add src/a.test.ts", "cat test.log", "npm install", 'git commit -m "test"', "node index.js"]) expect(isCheck(c), c).toBe(false);
  });
});

describe("verifica a fine turno", () => {
  it("chiede una volta di verificare, senza messaggi dell'utente in più nella chat", async () => {
    const final = await send([write(), "Fatto.", run("npm run test"), "Fatto, test verdi."]);
    expect(nudges(final)).toHaveLength(1);
    expect(requests).toHaveLength(4);
    expect(requests[2].at(-1)).toEqual({ role: "user", content: nudgeText(["npm run test"]) });
    expect(final.messages.filter((m) => m.role === "user")).toHaveLength(1);
    expect(final.messages.at(-1)?.content).toBe("Fatto, test verdi.");
  });

  it("non insiste se il modello chiude lo stesso", async () => {
    expect(nudges(await send([write(), "Fatto.", "Non serve."]))).toHaveLength(1);
    expect(requests).toHaveLength(3);
  });

  it("le richieste successive restano identiche all'inizio, con ruoli alternati", async () => {
    const first = await send([write(), "Fatto.", "Non serve."]);
    const before = requests[2];
    await send(["Ciao."], { chat: first });
    expect(requests[3].slice(1, before.length)).toEqual(before.slice(1));
    const roles = toApiMessages("S", first.messages).map((m) => m.role);
    expect(roles.slice(-3)).toEqual(["assistant", "user", "assistant"]);
  });

  it("tace se la verifica è stata lanciata dopo l'ultima modifica", async () => {
    expect(nudges(await send([write(), run("npm test"), "Fatto."]))).toHaveLength(0);
    expect(nudges(await send([run("npm test"), write(), "Fatto."]))).toHaveLength(1);
  });

  it("tace se l'utente ha rifiutato i controlli o la modifica", async () => {
    const confirm = async (r: ConfirmRequest) => r.kind !== "command";
    expect(nudges(await send([write(), run("npm test"), "Fatto."], { confirm }))).toHaveLength(0);
    expect(nudges(await send([write(), "Ok."], { confirm: async () => false }))).toHaveLength(0);
  });

  it("tace senza modifiche al codice, senza controlli, senza comandi o da spenta", async () => {
    expect(nudges(await send(["Ciao."]))).toHaveLength(0);
    expect(nudges(await send([write("README.md"), "Fatto."]))).toHaveLength(0);
    expect(nudges(await send([write(), "Fatto."], { config: { ...base, allowCommands: false } }))).toHaveLength(0);
    expect(nudges(await send([write(), "Fatto."], { config: { ...base, features: { verify: false } } }))).toHaveLength(0);
    files = {};
    expect(nudges(await send([write(), "Fatto."]))).toHaveLength(0);
  });

  it("non usa l'ultimo passaggio e non tocca le risposte con schema", async () => {
    expect(nudges(await send([write(), "Fatto."], { config: { ...base, maxSteps: 2 } }))).toHaveLength(0);
    const schema = { name: "r", text: '{"type":"object","properties":{}}' };
    expect(nudges(await send([write(), "{}"], { chat: { ...chat, schema } }))).toHaveLength(0);
  });

  it("in Più agenti la chiede al revisore per il lavoro degli agenti", async () => {
    const task = (f: string) => ({ title: f, instructions: f, area: [f] });
    steps = [JSON.stringify({ parallel: true, tasks: [task("a.ts"), task("b.ts")] })];
    const final = await sendMultiMessage({
      ...options(),
      propose: async () => {
        // Un agente alla volta nel copione: entrambi scrivono, poi il revisore chiude senza verificare.
        steps = [write("a.ts"), write("b.ts"), "Fatto a.", "Fatto b.", "Tutto a posto.", "Verificato."];
        return true;
      },
    });
    expect(nudges(final).map((m) => m.content)).toEqual(["Tutto a posto."]);
  });

  it("vale anche da riga di comando, e una risposta vuota non cancella quella di prima", async () => {
    const config = JSON.stringify({ providers: [{ id: "m", name: "M", baseUrl: "http://x", apiKey: "" }], defaultModel: "m::m", mcpServers: {} });
    const { runTurn } = await import("./agent");
    const out: string[] = [];
    steps = [write(), "Fatto.", run("npm test"), ""];
    const code = await runHeadless({ prompt: "x", cwd: "C:/p", yes: true, maxTurns: 20 }, { out: (s) => out.push(s), err() {} }, {
      readConfig: async () => config, findAgents: async () => [], runTurn, sleep: async () => {},
    });
    expect(code).toBe(EXIT.ok);
    expect(requests).toHaveLength(4);
    expect(out.join("")).toBe("Fatto.\n");
  });
});

describe("comandi distruttivi", () => {
  const BAD = [
    "rm -rf dist", "rm -fr .", "rm dist -r", "/bin/rm -r x", "sudo rm -rf /", "cd x && rm -rf y", 'cmd /c "rmdir /s /q build"', "r^mdir /s x",
    "del /s *.log", "del /q a.txt", "rd /S x", "del/s x", "Remove-Item x -Recurse", "ri x -r -fo", 'powershell -c "Remove-Item -Force x"',
    "npx rimraf dist", "format D:", "dd if=/dev/zero of=/dev/sda", "find . -name x -delete", "robocopy a b /MIR", "chmod -R 777 .",
    "git reset --hard", "git reset --hard HEAD~1", "git -C app reset --hard", "git clean -fd", "git clean -xdf", "git checkout -- .", "git checkout .",
    "git checkout HEAD -- a.ts", "git restore a.ts", "git restore --staged --worktree a", "git switch --discard-changes main",
    "git push --force", "git push -f origin main", "git push --force-with-lease", "git push origin +main", "git push origin :vecchio", "git push -d origin x",
    "git branch -D x", "git stash drop", "git stash clear", 'git commit -m "x" --no-verify', "git filter-branch x",
    'psql -c "DROP TABLE utenti"', "mysql -e 'TRUNCATE TABLE x'", 'sqlite3 a.db "delete from utenti"', "npx prisma migrate reset", "rails db:drop",
    "php artisan migrate:fresh", "docker system prune -a", "docker volume rm x", "docker compose down -v", "kubectl delete pod x", "terraform destroy",
    "npm publish", "gh repo delete x", "reg delete HKCU\\x", 'bash -c "rm -rf x"', "git.exe reset --hard",
  ];
  const OK = [
    "npm test", "npm run build", "npm run format", "npm install", "npm rm lodash", "git status", "git diff", "git log --oneline", "git add .", "git commit -m x",
    "git push", "git push origin main", "git push -u origin feature-f", "git checkout main", "git checkout -b nuovo", "git branch -d x", "git stash", "git stash pop",
    "git restore --staged a.ts", "git reset HEAD a.ts", "cargo test", "cargo build --release", "ls -la", "find . -name x", "npx tsc --noEmit",
    "docker compose up -d", "docker compose down", "docker ps", "kubectl get pods", "mkdir x", "rm a.txt", "dir /s", "prettier --check .", "node form.js",
    'sqlite3 a.db "delete from utenti where id = 1"', "npm run publish-docs-check", "git switch main", "python -m venv .venv", "firm -r",
  ];

  it.each(BAD)("riconosce %s", (c) => expect(isDestructive(c)).toBe(true));
  it.each(OK)("lascia passare %s", (c) => expect(isDestructive(c)).toBe(false));

  it("si confermano anche con Approva sempre; il resto no", () => {
    const req = (command: string): ConfirmRequest => ({ kind: "command", command, cwd: "C:/p" });
    liveApproval.set("c", "auto");
    expect(autoApproved("c", req("npm test"))).toBe(true);
    expect(autoApproved("c", req("git reset --hard"))).toBe(false);
    expect(autoApproved("c", { kind: "write", path: "a", before: null, after: "" })).toBe(true);
    expect(autoApproved("c", { kind: "write", path: "MEMORY.md", before: null, after: "", memory: true })).toBe(false);
    expect(autoApproved("c", { kind: "memory", action: "add", scope: "global", text: "x" })).toBe(false);
    liveApproval.set("c", "ask");
    expect(autoApproved("c", req("npm test"))).toBe(false);
    expect(canAlwaysAllow("git reset --hard")).toBe(false);
    expect(canAlwaysAllow("git status")).toBe(true);
    expect(approvalMessage(req("git reset --hard"), "x")).toContain("⚠️");
    expect(approvalMessage(req("git status"), "x")).not.toContain("⚠️");
  });
});
