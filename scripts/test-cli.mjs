// Test end-to-end della riga di comando di Hexagon (hexagon.exe, modalità non interattiva) sull'eseguibile vero,
// con un provider finto e il Telegram finto (scripts/mock-telegram.mjs).
//
// Prima: npx tauri build --debug --no-bundle   (build di debug: rispetta HEXAGON_DATA_DIR)
// Poi:   npm run test:cli
//
// Ogni test usa una cartella dati e una cartella di lavoro temporanee: i dati veri non si toccano.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WIN = process.platform === "win32";
const CLI = process.env.HEXAGON_CLI ?? join(ROOT, "src-tauri", "target", "debug", WIN ? "hexagon.exe" : "hexagon");
const APP = join(dirname(CLI), WIN ? "hexagon-gui.exe" : "hexagon-gui");

// La build di rilascio ignora HEXAGON_DATA_DIR e userebbe la configurazione vera (con le chiavi vere).
if (!/[\\/]debug[\\/]/.test(CLI)) throw new Error(`Serve la build di debug, non ${CLI}`);
if (!existsSync(CLI) || !existsSync(APP)) throw new Error(`Manca ${CLI} o ${APP}: esegui prima «npx tauri build --debug --no-bundle».`);

const RATE_LIMIT_BODY = JSON.stringify({
  error: { message: "Rate limit reached for model mock in organization org-test on requests per min (RPM): Limit 3. Please try again in 20s.", type: "requests", code: "rate_limit_exceeded" },
});

// --- provider finto -------------------------------------------------------
// Lo scenario si sceglie con una parola del prompt; ogni richiesta viene contata.
const requests = [];
let port = 0;
const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (d) => (raw += d));
  req.on("end", () => {
    const body = JSON.parse(raw || "{}");
    const prompt = String(body.messages?.find((m) => m.role === "user")?.content ?? "");
    const tools = body.messages?.filter((m) => m.role === "tool") ?? [];
    requests.push({ prompt, system: body.messages?.[0]?.content ?? "" });
    const json = (status, data) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(typeof data === "string" ? data : JSON.stringify(data));
    };
    const say = (content) => json(200, { choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }] });
    const call = (name, args) =>
      json(200, {
        choices: [{ message: { role: "assistant", content: null, tool_calls: [{ id: `c${tools.length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }],
      });
    if (req.headers.authorization !== "Bearer test-key-1234") return json(401, { error: { message: "Incorrect API key provided" } });
    if (/429/.test(prompt)) return json(429, RATE_LIMIT_BODY);
    if (/infinito/.test(prompt)) return call("list_files", { path: "" });
    if (/lento/.test(prompt)) return tools.length ? say("fine") : call("run_command", { command: "node figlio.js", timeout_seconds: 600 });
    if (/cancella/.test(prompt)) return tools.length ? say("cancellato") : call("run_command", { command: WIN ? "del /q vittima.txt" : "rm -f vittima.txt" });
    if (/scrivi/.test(prompt)) {
      if (tools.length === 0) return call("write_file", { path: "note.md", content: "ciao città\n" });
      if (tools.length === 1) return call("run_command", { command: "echo eseguito-davvero" });
      return say(`Fatto. Ultimo esito: ${tools.at(-1).content.replace(/\s+/g, " ").slice(0, 200)}`);
    }
    return say(`Ricevuto: «${prompt}»`);
  });
});

// --- Telegram finto ---------------------------------------------------------
// Chat abbinata 42, qualunque token; /phone/log e /phone/press fanno da telefono.
let telegram;
let tgUrl = "";
const TG_TOKEN = "123:token-di-prova";
const tg = async (path, body) => {
  const res = await fetch(`${tgUrl}${path}`, body ? { method: "POST", body: JSON.stringify(body) } : undefined);
  return res.json();
};
async function freePort() {
  const probe = http.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const { port: free } = probe.address();
  await new Promise((r) => probe.close(r));
  return free;
}

let dataDir;
before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  port = server.address().port;
  const tgPort = await freePort();
  tgUrl = `http://127.0.0.1:${tgPort}`;
  telegram = spawn(process.execPath, [join(ROOT, "scripts", "mock-telegram.mjs")], { env: { ...process.env, PORT: String(tgPort) }, windowsHide: true });
  await new Promise((ready, fail) => {
    telegram.stdout.on("data", (d) => /Telegram finto su/.test(String(d)) && ready());
    telegram.on("exit", () => fail(new Error("il Telegram finto non è partito")));
  });
  dataDir = mkdtempSync(join(tmpdir(), "hexagon-test-dati-"));
  writeFileSync(
    join(dataDir, "config.json"),
    JSON.stringify({
      providers: [{ id: "mock", name: "Mock", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "test-key-1234" }],
      defaultModel: "mock::mock",
      mcpServers: {},
      telegram: { token: TG_TOKEN, chatId: 42, user: "prova" },
    }),
  );
});
after(() => {
  server.close();
  telegram?.kill();
  for (const dir of [dataDir, ...workDirs]) rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

const workDirs = [];
function workDir() {
  const dir = mkdtempSync(join(tmpdir(), "hexagon-test-lavoro-"));
  workDirs.push(dir);
  return dir;
}

/** Avvia hexagon e raccoglie output e codice di uscita. */
function cli(args, { cwd = workDir(), input, timeout = 90_000, command = CLI, onSpawn, verbatim = false } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, HEXAGON_DATA_DIR: dataDir, HEXAGON_TELEGRAM_API: tgUrl }, windowsHide: true, windowsVerbatimArguments: verbatim });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill();
      fail(new Error(`hexagon non è terminato entro ${timeout / 1000} s.\nstdout: ${stdout}\nstderr: ${stderr}`));
    }, timeout);
    child.on("error", fail);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      done({ code, signal, stdout, stderr, cwd });
    });
    if (input !== undefined) child.stdin.end(input);
    else child.stdin.end();
    onSpawn?.(child, cwd);
  });
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** PID degli hexagon-gui.exe di questa build (un Hexagon installato e aperto non conta). */
function appProcesses() {
  if (!WIN) return [];
  const ps = spawnSync("powershell", ["-NoProfile", "-Command", `Get-Process hexagon-gui -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq '${APP}' } | ForEach-Object { $_.Id }`], { encoding: "utf8" });
  return ps.stdout.split(/\s+/).filter(Boolean).map(Number);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(check, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const value = await check();
    if (value) return value;
    await sleep(100);
  }
  throw new Error("condizione non raggiunta in tempo");
}

const GRANDCHILD = "require('fs').writeFileSync('figlio.pid', String(process.pid)); setInterval(() => {}, 1000);\n";

describe("hexagon", () => {
  it("prompt come argomento: esce con 0 e stampa la risposta su stdout", async () => {
    const r = await cli(["run", "rispondi con città e \"virgolette\"", "--yes"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "Ricevuto: «rispondi con città e \"virgolette\"»\n");
    // Nessun log di WebView2/Chromium, come «[…:ERROR:ui\gfx\win\window_impl.cc] Failed to unregister class…».
    assert.equal(r.stderr, "");
  });

  it("prompt da file (--prompt-file, percorso relativo alla cartella corrente)", async () => {
    const cwd = workDir();
    mkdirSync(join(cwd, ".agent"));
    writeFileSync(join(cwd, ".agent", "current-prompt.md"), "rispondi dal file\nseconda riga");
    const r = await cli(["run", "--prompt-file", ".agent/current-prompt.md", "--yes"], { cwd });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Ricevuto: «rispondi dal file\nseconda riga»/);
    assert.ok(requests.at(-1).system.includes(cwd), "la cartella di lavoro è quella di avvio");
  });

  it("prompt da file UTF-16 (Out-File di Windows PowerShell)", async () => {
    const cwd = workDir();
    writeFileSync(join(cwd, "p.md"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("rispondi in utf16 è", "utf16le")]));
    const r = await cli(["run", "--prompt-file", "p.md"], { cwd });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /rispondi in utf16 è/);
  });

  it("più esecuzioni insieme e una subito dopo l'altra: nessun conflitto sul profilo WebView2", async () => {
    // Prima la cartella WebView2 era una sola: una seconda esecuzione trovava il profilo in uso (0x800700AA) ed usciva con 101.
    const together = await Promise.all([1, 2, 3].map((n) => cli(["run", `in parallelo ${n}`, "--yes"])));
    for (const [i, r] of together.entries()) {
      assert.equal(r.code, 0, `esecuzione ${i + 1}: ${r.stderr}`);
      assert.match(r.stdout, new RegExp(`Ricevuto: «in parallelo ${i + 1}»`));
    }
    for (let n = 1; n <= 3; n++) {
      const r = await cli(["run", `di seguito ${n}`, "--yes"]);
      assert.equal(r.code, 0, `di seguito ${n}: ${r.stderr}`);
    }
  });

  it("prompt da stdin (--stdin)", async () => {
    const r = await cli(["run", "--stdin", "--yes"], { input: "rispondi da stdin ù" });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Ricevuto: «rispondi da stdin ù»/);
  });

  it("con --yes scrive file ed esegue comandi senza chiedere nulla, output senza escape", async () => {
    const r = await cli(["run", "scrivi e esegui", "--yes"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readFileSync(join(r.cwd, "note.md"), "utf8"), "ciao città\n");
    assert.match(r.stderr, /\[strumento\] write_file \{"path":"note.md"/);
    assert.match(r.stderr, /\[strumento\] run_command \{"command":"echo eseguito-davvero"\}/);
    assert.match(r.stderr, /\[esito\] Codice di uscita: 0/);
    assert.match(r.stdout, /eseguito-davvero/);
    assert.doesNotMatch(r.stdout + r.stderr, /\x1b\[/, "niente colori né sequenze di controllo");
    assert.doesNotMatch(r.stderr, /conferma/);
  });

  it("con --yes un comando distruttivo termina con 4 e non viene eseguito", async () => {
    const cwd = workDir();
    writeFileSync(join(cwd, "vittima.txt"), "intatta");
    const r = await cli(["run", "cancella il file", "--yes"], { cwd, timeout: 60_000 });
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /--yes non lo approva/);
    assert.equal(r.stdout, "");
    assert.equal(existsSync(join(cwd, "vittima.txt")), true);
  });

  it("senza --yes, ciò che chiederebbe conferma termina con errore invece di aspettare", async () => {
    const r = await cli(["run", "scrivi un file"], { timeout: 60_000 });
    assert.equal(r.code, 4, r.stderr);
    assert.match(r.stderr, /(serve una conferma per modificare «note.md»|confirmation needed to modify "note.md")/);
    assert.equal(existsSync(join(r.cwd, "note.md")), false);
  });

  it("429: tre tentativi brevi, poi il messaggio originale del provider ed exit diverso da 0", async () => {
    const start = requests.length;
    const r = await cli(["run", "provoca un 429", "--yes"]);
    assert.notEqual(r.code, 0);
    assert.equal(requests.length - start, 4, "una richiesta più tre tentativi");
    assert.ok(r.stderr.includes(RATE_LIMIT_BODY), `stderr senza il messaggio originale:\n${r.stderr}`);
    assert.match(r.stderr, /HTTP 429/);
    assert.match(r.stderr, /rate limit/i);
    assert.equal(r.stdout, "");
  });

  it("errore non temporaneo (chiave rifiutata): exit 1 subito, senza tentativi", async () => {
    const config = join(dataDir, "config.json");
    const original = readFileSync(config, "utf8");
    writeFileSync(config, original.replace("test-key-1234", "chiave-sbagliata"));
    try {
      const start = requests.length;
      const r = await cli(["run", "rispondi", "--yes"]);
      assert.equal(r.code, 1);
      assert.equal(requests.length - start, 1);
      assert.match(r.stderr, /HTTP 401/);
      assert.match(r.stderr, /Incorrect API key provided/);
      assert.doesNotMatch(r.stderr, /chiave-sbagliata/);
    } finally {
      writeFileSync(config, original);
    }
  });

  it("limite massimo di passaggi (--max-turns): exit 3", async () => {
    const start = requests.length;
    const r = await cli(["run", "ciclo infinito", "--yes", "--max-turns", "3"]);
    assert.equal(r.code, 3, r.stderr);
    assert.equal(requests.length - start, 3);
    assert.match(r.stderr, /(limite di 3 passaggi|limit of 3 steps)/);
  });

  it("uso scorretto dei flag: exit 2", async () => {
    for (const args of [[], ["run"], ["run", "a", "--stdin"], ["run", "a", "--max-turns", "0"], ["run", "a", "--boh"], ["exec", "a"]]) {
      const r = await cli(args);
      assert.equal(r.code, 2, `${args.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, /Uso:/);
    }
    const missing = await cli(["run", "--prompt-file", "non-esiste.md"]);
    assert.equal(missing.code, 2);
  });

  it("terminazione forzata (SIGTERM, che su Windows è TerminateProcess): muoiono anche i figli", async () => {
    const before = appProcesses();
    const cwd = workDir();
    writeFileSync(join(cwd, "figlio.js"), GRANDCHILD);
    let pid = 0;
    const r = await cli(["run", "comando lento", "--yes"], {
      cwd,
      onSpawn: async (child) => {
        await waitFor(() => existsSync(join(cwd, "figlio.pid")));
        pid = Number(readFileSync(join(cwd, "figlio.pid"), "utf8"));
        assert.ok(alive(pid), "il comando avviato dall'agente è in esecuzione");
        child.kill("SIGTERM");
      },
    });
    assert.notEqual(r.code, 0);
    await waitFor(() => !alive(pid), 10_000);
    await waitFor(() => appProcesses().filter((p) => !before.includes(p)).length === 0, 10_000);
  });

  it("Ctrl+Break: chiusura ordinata con exit 130, figli terminati", { skip: !WIN }, async () => {
    const cwd = workDir();
    writeFileSync(join(cwd, "figlio.js"), GRANDCHILD);
    const before = appProcesses();
    // Il segnale si può mandare solo a un gruppo di processi della stessa console: lo fa un aiutante PowerShell.
    const helper = join(cwd, "ctrl-break.ps1");
    writeFileSync(
      helper,
      `$ErrorActionPreference = 'Stop'
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class Ctl {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct SI { public int cb; public string r, d, t; public int x, y, xs, ys, xc, yc, fa, fl; public short sw, r2; public IntPtr r3, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] public struct PI { public IntPtr hp, ht; public int pid, tid; }
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CreateProcess(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref SI si, out PI pi);
  [DllImport("kernel32")] public static extern bool GenerateConsoleCtrlEvent(uint ev, uint group);
  [DllImport("kernel32")] public static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32")] public static extern bool GetExitCodeProcess(IntPtr h, out uint code);
}
"@
$si = New-Object Ctl+SI; $si.cb = [Runtime.InteropServices.Marshal]::SizeOf($si)
$pi = New-Object Ctl+PI
$ok = [Ctl]::CreateProcess([NullString]::Value, '"${CLI}" run "comando lento" --yes', [IntPtr]::Zero, [IntPtr]::Zero, $false, 0x200, [IntPtr]::Zero, '${cwd}', [ref]$si, [ref]$pi)
if (-not $ok) { throw "CreateProcess non riuscita" }
$end = (Get-Date).AddSeconds(60)
while (-not (Test-Path 'figlio.pid') -and (Get-Date) -lt $end) { Start-Sleep -Milliseconds 100 }
Start-Sleep -Milliseconds 300
[void][Ctl]::GenerateConsoleCtrlEvent(1, [uint32]$pi.pid)
[void][Ctl]::WaitForSingleObject($pi.hp, 20000)
$code = 0; [void][Ctl]::GetExitCodeProcess($pi.hp, [ref]$code)
Write-Output "EXIT=$code"
`,
    );
    // Asincrono: con spawnSync il provider finto, che gira in questo processo, non risponderebbe.
    const ps = await cli(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", helper], { cwd, command: "powershell.exe", timeout: 120_000 });
    assert.match(ps.stdout, /EXIT=130/, ps.stdout + ps.stderr);
    const pid = Number(readFileSync(join(cwd, "figlio.pid"), "utf8"));
    await waitFor(() => !alive(pid), 10_000);
    await waitFor(() => appProcesses().filter((p) => !before.includes(p)).length === 0, 10_000);
  });

  it("doppio clic su hexagon.exe (console tutta sua, nessun argomento): apre l'app", { skip: !WIN }, async () => {
    const cwd = workDir();
    const before = appProcesses();
    const helper = join(cwd, "doppio-clic.ps1");
    writeFileSync(
      helper,
      `$ErrorActionPreference = 'Stop'
Add-Type @"
using System; using System.Runtime.InteropServices;
public static class Dbl {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct SI { public int cb; public string r, d, t; public int x, y, xs, ys, xc, yc, fa, fl; public short sw, r2; public IntPtr r3, i, o, e; }
  [StructLayout(LayoutKind.Sequential)] public struct PI { public IntPtr hp, ht; public int pid, tid; }
  [DllImport("kernel32", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CreateProcess(string app, string cmd, IntPtr pa, IntPtr ta, bool inherit, uint flags, IntPtr env, string cwd, ref SI si, out PI pi);
  [DllImport("kernel32")] public static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32")] public static extern bool GetExitCodeProcess(IntPtr h, out uint code);
  [DllImport("kernel32")] public static extern bool FreeConsole();
  [DllImport("kernel32")] public static extern bool SetStdHandle(int which, IntPtr h);
}
"@
$si = New-Object Dbl+SI; $si.cb = [Runtime.InteropServices.Marshal]::SizeOf($si)
$si.fl = 1; $si.sw = 0  # se Windows crea la console (prima della 24H2), resta nascosta durante il test
$pi = New-Object Dbl+PI
# Come Esplora risorse: un genitore senza console e senza handle standard. Prima della 24H2 Windows crea una console
# tutta per hexagon, che la chiude; con il manifest «detached» non la crea affatto. Il risultato va in un file.
[void][Dbl]::FreeConsole()
foreach ($std in -10, -11, -12) { [void][Dbl]::SetStdHandle($std, [IntPtr]::Zero) }
$ok = [Dbl]::CreateProcess([NullString]::Value, '"${CLI}"', [IntPtr]::Zero, [IntPtr]::Zero, $false, 0, [IntPtr]::Zero, '${cwd}', [ref]$si, [ref]$pi)
if (-not $ok) { Set-Content -Path '${join(cwd, "esito.txt")}' -Value "CreateProcess non riuscita"; exit 1 }
[void][Dbl]::WaitForSingleObject($pi.hp, 20000)
$code = 99; [void][Dbl]::GetExitCodeProcess($pi.hp, [ref]$code)
Set-Content -Path '${join(cwd, "esito.txt")}' -Value "EXIT=$code"
`,
    );
    const ps = await cli(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", helper], { cwd, command: "powershell.exe", timeout: 60_000 });
    const result = existsSync(join(cwd, "esito.txt")) ? readFileSync(join(cwd, "esito.txt"), "utf8") : "";
    assert.match(result, /EXIT=0/, result + ps.stdout + ps.stderr);
    let opened = [];
    await waitFor(() => (opened = appProcesses().filter((p) => !before.includes(p))).length > 0, 15_000);
    for (const pid of opened) process.kill(pid);
  });

  it("da cmd e da PowerShell, con argomenti tra virgolette", { skip: !WIN }, async () => {
    const viaCmd = await cli(["/d", "/s", "/c", `""${CLI}" run "rispondi da cmd con spazi" --yes"`], { command: "cmd.exe", verbatim: true });
    assert.equal(viaCmd.code, 0, viaCmd.stderr);
    assert.match(viaCmd.stdout, /Ricevuto: «rispondi da cmd con spazi»/);
    const viaPs = await cli(["-NoProfile", "-Command", `& '${CLI}' run 'rispondi da powershell con spazi' --yes; exit $LASTEXITCODE`], { command: "powershell.exe" });
    assert.equal(viaPs.code, 0, viaPs.stderr);
    assert.match(viaPs.stdout, /rispondi da powershell con spazi/);
    const failing = await cli(["-NoProfile", "-Command", `& '${CLI}' run 'ciclo infinito' --yes --max-turns 1; exit $LASTEXITCODE`], { command: "powershell.exe" });
    assert.equal(failing.code, 3, "PowerShell vede il codice di uscita");
  });
});

describe("installer: PATH dell'utente", { skip: !WIN }, () => {
  it("aggiunge la cartella una volta sola, mantiene le altre voci e la toglie alla disinstallazione", () => {
    const nsh = readFileSync(join(ROOT, "src-tauri", "windows", "hooks.nsh"), "utf8");
    const script = /-Command "(.*)"`/.exec(nsh)[1].replaceAll("$$", "$");
    const key = `Software\\HexagonPathTest${Date.now()}`;
    const ps = (code, env = {}) => {
      const r = spawnSync("powershell", ["-NoProfile", "-Command", code], { encoding: "utf8", env: { ...process.env, ...env } });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    const read = () => ps(`[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('${key}').GetValue('Path', '', 'DoNotExpandEnvironmentNames')`);
    const original = "C:\\uno;%USERPROFILE%\\bin";
    const dir = "C:\\Users\\Prova\\AppData\\Local\\Hexagon";
    ps(`[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('${key}').SetValue('Path', '${original}', 'ExpandString')`);
    try {
      const run = (action) => ps(script, { HEXAGON_PATH_KEY: key, HEXAGON_DIR: dir, HEXAGON_PATH_ACTION: action });
      run("add");
      assert.equal(read(), `${original};${dir}`);
      run("add");
      assert.equal(read(), `${original};${dir}`, "nessun doppione");
      run("remove");
      assert.equal(read(), original);
    } finally {
      ps(`[Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree('${key}', $false)`);
    }
  });
});

describe("hexagon telegram", () => {
  const lastBot = async () => (await tg("/phone/log")).filter((m) => m.from === "bot").at(-1);
  /** Aspetta il messaggio con i pulsanti e tocca Approva (0) o Rifiuta (1). */
  async function answer(text, button) {
    const msg = await waitFor(async () => {
      const m = await lastBot();
      return m?.text === text && m.buttons?.length ? m : null;
    }, 60_000);
    await tg("/phone/press", { data: msg.buttons[0][button].callback_data, message: msg.id });
    return msg.id;
  }

  it("invia un messaggio alla chat abbinata (testo e --stdin)", async () => {
    const r = await cli(["telegram", "Build completata: 42 test verdi"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, "");
    assert.equal(r.stderr, "");
    assert.equal((await lastBot()).text, "Build completata: 42 test verdi");
    const viaStdin = await cli(["telegram", "--stdin"], { input: "dal file è arrivato" });
    assert.equal(viaStdin.code, 0, viaStdin.stderr);
    assert.equal((await lastBot()).text, "dal file è arrivato");
  });

  it("--ask, app chiusa: Approva → 0, il messaggio perde i pulsanti, i messaggi per l'app restano", async () => {
    await tg("/phone/send", { text: "messaggio per l'app" });
    const run = cli(["telegram", "--ask", "Pubblico in produzione?"]);
    const id = await answer("Pubblico in produzione?", 0);
    const r = await run;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^(approvato|approved)\n$/);
    const msg = (await tg("/phone/log")).find((m) => m.id === id);
    assert.match(msg.text, /^Pubblico in produzione\?\n\n✅ (Approvato|Approved)$/);
    assert.deepEqual(msg.buttons, []);
    // hexagon non ha confermato gli aggiornamenti: il messaggio per l'app è ancora da leggere.
    const pending = await tg(`/bot${TG_TOKEN}/getUpdates`, { timeout: 0 });
    assert.ok(pending.result.some((u) => u.message?.text === "messaggio per l'app"));
  });

  it("--ask: Rifiuta → 5", async () => {
    const run = cli(["telegram", "--ask", "Cancello il branch?"]);
    await answer("Cancello il branch?", 1);
    const r = await run;
    assert.equal(r.code, 5, r.stderr);
    assert.match(r.stdout, /^(rifiutato|rejected)\n$/);
  });

  it("--ask senza risposta entro --timeout → 6, richiesta segnata come scaduta", async () => {
    const r = await cli(["telegram", "--ask", "Nessuno risponde?", "--timeout", "2"]);
    assert.equal(r.code, 6, r.stderr);
    assert.match(r.stderr, /(nessuna risposta da Telegram entro 2 s|no reply from Telegram within 2 s)/);
    const msg = await lastBot();
    assert.match(msg.text, /(scaduta|expired)/);
    assert.deepEqual(msg.buttons, []);
  });

  it("bot non abbinato: exit 1 con la spiegazione; uso scorretto: exit 2", async () => {
    const config = join(dataDir, "config.json");
    const original = readFileSync(config, "utf8");
    writeFileSync(config, original.replace(',"chatId":42', ""));
    try {
      const r = await cli(["telegram", "ciao"]);
      assert.equal(r.code, 1);
      assert.match(r.stderr, /non è abbinato/);
      assert.doesNotMatch(r.stderr, /token-di-prova/);
    } finally {
      writeFileSync(config, original);
    }
    for (const args of [["telegram"], ["telegram", "a", "--yes"], ["telegram", "a", "--timeout", "5"]]) {
      const r = await cli(args);
      assert.equal(r.code, 2, `${args.join(" ")}: ${r.stderr}`);
    }
  });

  it("--ask con Hexagon aperto: la risposta la riceve l'app e la passa a hexagon", { skip: !WIN }, async () => {
    const before = appProcesses();
    const app = spawn(APP, [], { env: { ...process.env, HEXAGON_DATA_DIR: dataDir, HEXAGON_TELEGRAM_API: tgUrl }, stdio: "ignore" });
    try {
      // Il bot dell'app segnala di essere in ascolto con il battito in telegram-cli/bot.json.
      const beat = join(dataDir, "telegram-cli", "bot.json");
      await waitFor(() => existsSync(beat) && Date.now() - JSON.parse(readFileSync(beat, "utf8")).at < 10_000, 60_000);
      const run = cli(["telegram", "--ask", "Approvi dall'app?"]);
      const id = await answer("Approvi dall'app?", 0);
      const r = await run;
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, /^(approvato|approved)\n$/);
      assert.match((await tg("/phone/log")).find((m) => m.id === id).text, /^Approvi dall'app\?\n\n✅ (Approvato|Approved)$/);
      // È l'app ad aver letto (e confermato) gli aggiornamenti: il suo offset è andato avanti.
      const state = JSON.parse(readFileSync(join(dataDir, "telegram.json"), "utf8"));
      assert.ok(state.offset > 1);
    } finally {
      app.kill();
      await waitFor(() => appProcesses().filter((p) => !before.includes(p)).length === 0, 15_000).catch(() => {});
    }
  });
});
