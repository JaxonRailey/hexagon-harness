//! Riga di comando: `hexagon run "<testo>" [--yes]` esegue un compito e termina.
//!
//! `hexagon` è un piccolo eseguibile da console: legge argomenti e prompt, avvia
//! `hexagon-gui --headless` con la finestra nascosta e ne inoltra output e codice di uscita.
//! L'agente gira nel frontend come nell'app (`src/lib/headless.ts`); il compito arriva su stdin
//! in una riga JSON. Lo stdin resta aperto: quando si chiude (Ctrl+C, terminazione di hexagon)
//! Hexagon termina i comandi avviati ed esce. Su Windows un Job Object chiude comunque tutto
//! l'albero dei processi quando hexagon termina, anche se viene ucciso.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

pub const DEFAULT_MAX_TURNS: u32 = 100;
pub const MAX_TURNS_LIMIT: u32 = 1000;
/// Attesa della risposta di `hexagon telegram --ask`, in secondi.
pub const DEFAULT_ASK_TIMEOUT: u32 = 600;
pub const MAX_ASK_TIMEOUT: u32 = 86_400;

/// Codici di uscita (documentati nel README).
pub const EXIT_ERROR: i32 = 1;
pub const EXIT_USAGE: i32 = 2;
pub const EXIT_INTERRUPTED: i32 = 130;

/// Attesa massima della chiusura pulita dopo Ctrl+C, prima di terminare tutto.
const STOP_GRACE: Duration = Duration::from_secs(5);
/// Se il frontend non si fa vivo entro questo tempo, la finestra nascosta non è partita.
const START_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    /// `hexagon run`: un compito per l'agente.
    #[default]
    Run,
    /// `hexagon telegram`: un messaggio, o una richiesta di conferma, alla chat Telegram abbinata.
    Telegram,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    #[serde(default)]
    pub kind: Kind,
    /// Prompt di `run` o testo del messaggio di `telegram`.
    pub prompt: String,
    pub cwd: String,
    #[serde(default)]
    pub yes: bool,
    #[serde(default)]
    pub max_turns: u32,
    /// `telegram --ask`: pulsanti Approva/Rifiuta e attesa della risposta.
    #[serde(default)]
    pub ask: bool,
    /// Secondi di attesa della risposta (`--timeout`).
    #[serde(default)]
    pub timeout: u32,
}

#[derive(Debug, PartialEq)]
pub enum Source {
    Text(String),
    File(String),
    Stdin,
}

#[derive(Debug, PartialEq)]
pub enum Cli {
    Help,
    Version,
    Run { source: Source, yes: bool, max_turns: u32 },
    Telegram { source: Source, ask: bool, timeout: u32 },
}

const USAGE_IT: &str = "Uso:
  hexagon run \"<testo>\" [opzioni]
  hexagon run --prompt-file <percorso> [opzioni]
  hexagon run --stdin [opzioni]
  hexagon telegram \"<testo>\" [--ask] [--timeout <secondi>]
  hexagon telegram --stdin [--ask] [--timeout <secondi>]

run: esegue un compito nella cartella corrente e termina.
  -y, --yes            approva in automatico scritture e comandi (non quelli distruttivi)
                       (senza, ciò che chiede conferma termina con errore)
  --max-turns <n>      passaggi massimi del modello (predefinito 100, massimo 1000)

telegram: scrive alla chat Telegram abbinata in Hexagon.
  --ask                aggiunge i pulsanti Approva e Rifiuta e aspetta la risposta
  --timeout <secondi>  attesa massima della risposta (predefinito 600, massimo 86400)

  -h, --help           mostra questo aiuto
  --version            mostra la versione

Codici di uscita: 0 completato (o approvato), 1 errore, 2 uso scorretto,
3 limite di passaggi raggiunto, 4 serviva una conferma, 5 rifiutato,
6 nessuna risposta entro il timeout, 130 interrotto.";

const USAGE_EN: &str = "Usage:
  hexagon run \"<text>\" [options]
  hexagon run --prompt-file <path> [options]
  hexagon run --stdin [options]
  hexagon telegram \"<text>\" [--ask] [--timeout <seconds>]
  hexagon telegram --stdin [--ask] [--timeout <seconds>]

run: runs a task in the current folder and exits.
  -y, --yes            automatically approves writes and commands (not destructive ones)
                       (without it, anything that asks for confirmation ends with an error)
  --max-turns <n>      maximum model steps (default 100, maximum 1000)

telegram: writes to the Telegram chat paired in Hexagon.
  --ask                adds the Approve and Reject buttons and waits for the reply
  --timeout <seconds>  maximum wait for the reply (default 600, maximum 86400)

  -h, --help           shows this help
  --version            shows the version

Exit codes: 0 completed (or approved), 1 error, 2 incorrect usage,
3 step limit reached, 4 a confirmation was needed, 5 rejected,
6 no reply within the timeout, 130 interrupted.";

pub fn usage() -> &'static str {
    if crate::lang::italian() { USAGE_IT } else { USAGE_EN }
}

/// Interpreta gli argomenti di hexagon (senza il nome del programma).
pub fn parse_args(args: &[String]) -> Result<Cli, String> {
    let mut it = args.iter().map(String::as_str);
    let telegram = match it.next() {
        None => return Err(crate::lang::tr("manca il comando: usa «hexagon run» o «hexagon telegram».", "missing command: use \"hexagon run\" or \"hexagon telegram\".")),
        Some("-h" | "--help" | "help") => return Ok(Cli::Help),
        Some("--version" | "-V") => return Ok(Cli::Version),
        Some("run") => false,
        Some("telegram") => true,
        Some(other) => return Err(crate::lang::pick(format!("comando sconosciuto «{other}»: usa «hexagon run» o «hexagon telegram»."), format!("unknown command \"{other}\": use \"hexagon run\" or \"hexagon telegram\"."))),
    };
    let mut text: Option<String> = None;
    let mut file: Option<String> = None;
    let mut stdin = false;
    let mut yes = false;
    let mut max_turns: Option<u32> = None;
    let mut ask = false;
    let mut timeout: Option<u32> = None;
    let mut only_text = false;
    let what = if telegram { crate::lang::tr("il testo", "the text") } else { crate::lang::tr("il prompt", "the prompt") };
    while let Some(arg) = it.next() {
        if only_text || !arg.starts_with('-') || arg == "-" {
            if text.is_some() {
                return Err(crate::lang::pick(format!("{what} va passato come un solo argomento: mettilo tra virgolette."), format!("{what} must be passed as a single argument: put it in quotes.")));
            }
            text = Some(arg.to_string());
            continue;
        }
        let (flag, inline) = match arg.split_once('=') {
            Some((f, v)) if f.starts_with("--") => (f, Some(v.to_string())),
            _ => (arg, None),
        };
        let mut value = |name: &str| -> Result<String, String> {
            inline.clone().or_else(|| it.next().map(str::to_string)).ok_or_else(|| crate::lang::pick(format!("{name} richiede un valore."), format!("{name} requires a value.")))
        };
        match flag {
            "--" => only_text = true,
            "--stdin" => stdin = true,
            "-h" | "--help" => return Ok(Cli::Help),
            "-y" | "--yes" if !telegram => yes = true,
            "--ask" if telegram => ask = true,
            "--timeout" if telegram => {
                let v = value("--timeout")?;
                let n: u32 = v.trim().parse().map_err(|_| crate::lang::pick(format!("--timeout deve essere un numero intero di secondi, non «{v}»."), format!("--timeout must be an integer number of seconds, not \"{v}\".")))?;
                if n == 0 || n > MAX_ASK_TIMEOUT {
                    return Err(crate::lang::pick(format!("--timeout deve essere fra 1 e {MAX_ASK_TIMEOUT} secondi."), format!("--timeout must be between 1 and {MAX_ASK_TIMEOUT} seconds.")));
                }
                timeout = Some(n);
            }
            "--prompt-file" if !telegram => {
                if file.is_some() {
                    return Err(crate::lang::tr("--prompt-file indicato più volte.", "--prompt-file given more than once."));
                }
                let v = value("--prompt-file")?;
                if v.trim().is_empty() {
                    return Err(crate::lang::tr("--prompt-file richiede un percorso.", "--prompt-file requires a path."));
                }
                file = Some(v);
            }
            "--max-turns" if !telegram => {
                let v = value("--max-turns")?;
                let n: u32 = v.trim().parse().map_err(|_| crate::lang::pick(format!("--max-turns deve essere un numero intero, non «{v}»."), format!("--max-turns must be an integer, not \"{v}\".")))?;
                if n == 0 || n > MAX_TURNS_LIMIT {
                    return Err(crate::lang::pick(format!("--max-turns deve essere fra 1 e {MAX_TURNS_LIMIT}."), format!("--max-turns must be between 1 and {MAX_TURNS_LIMIT}.")));
                }
                max_turns = Some(n);
            }
            _ => return Err(crate::lang::pick(format!("opzione sconosciuta «{arg}»."), format!("unknown option \"{arg}\"."))),
        }
    }
    let source = match (text, file, stdin) {
        (Some(t), None, false) => Source::Text(t),
        (None, Some(f), false) => Source::File(f),
        (None, None, true) => Source::Stdin,
        (None, None, false) if telegram => return Err(crate::lang::tr("manca il testo: passalo come argomento o con --stdin.", "missing text: pass it as an argument or with --stdin.")),
        (None, None, false) => return Err(crate::lang::tr("manca il prompt: passalo come testo, con --prompt-file o con --stdin.", "missing prompt: pass it as text, with --prompt-file or with --stdin.")),
        _ if telegram => return Err(crate::lang::tr("indica il testo in un solo modo: argomento oppure --stdin.", "give the text in one way only: argument or --stdin.")),
        _ => return Err(crate::lang::tr("indica il prompt in un solo modo: testo, --prompt-file oppure --stdin.", "give the prompt in one way only: text, --prompt-file or --stdin.")),
    };
    if telegram {
        if timeout.is_some() && !ask {
            return Err("--timeout vale solo con --ask.".into());
        }
        return Ok(Cli::Telegram { source, ask, timeout: timeout.unwrap_or(DEFAULT_ASK_TIMEOUT) });
    }
    Ok(Cli::Run { source, yes, max_turns: max_turns.unwrap_or(DEFAULT_MAX_TURNS) })
}

/// Testo di un prompt letto da file o da stdin: UTF-8 (con o senza BOM), UTF-16 con BOM
/// (`>` e `Out-File` di Windows PowerShell 5) o, in mancanza, la code page della console.
pub fn decode_prompt(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    let utf16 = |rest: &[u8], le: bool| {
        let units: Vec<u16> = rest
            .chunks_exact(2)
            .map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) })
            .collect();
        String::from_utf16_lossy(&units)
    };
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return utf16(rest, true);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return utf16(rest, false);
    }
    crate::process::decode_output(bytes)
}

fn read_prompt(source: &Source, cwd: &Path) -> Result<String, String> {
    let text = match source {
        Source::Text(t) => t.clone(),
        Source::File(f) => {
            let path = cwd.join(f);
            let bytes = std::fs::read(&path).map_err(|e| crate::lang::pick(format!("impossibile leggere il file del prompt «{f}»: {e}"), format!("cannot read the prompt file \"{f}\": {e}")))?;
            decode_prompt(&bytes)
        }
        Source::Stdin => {
            let mut bytes = Vec::new();
            std::io::stdin().read_to_end(&mut bytes).map_err(|e| crate::lang::pick(format!("impossibile leggere il prompt da stdin: {e}"), format!("cannot read the prompt from stdin: {e}")))?;
            decode_prompt(&bytes)
        }
    };
    if text.trim().is_empty() {
        return Err(crate::lang::tr("il testo è vuoto.", "the text is empty."));
    }
    Ok(text)
}

// ---------------------------------------------------------------------------
// hexagon (riga di comando): lato console
// ---------------------------------------------------------------------------

static STOP: AtomicBool = AtomicBool::new(false);

/// Punto di ingresso di hexagon: restituisce il codice di uscita.
pub fn cli_main() -> i32 {
    #[cfg(windows)]
    attach_parent_console();
    let args: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    // Doppio clic o vecchio collegamento: fino alla 0.3.6 hexagon.exe era l'app, quindi si apre quella.
    if args.is_empty() && !in_terminal() {
        // La console è già chiusa: niente stdio ereditato e niente stampe (eprintln! andrebbe in panic).
        let opened = app_exe().and_then(|exe| {
            Command::new(exe).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().map_err(|e| e.to_string())
        });
        return if opened.is_ok() { 0 } else { EXIT_ERROR };
    }
    let (kind, source, yes, max_turns, ask, timeout) = match parse_args(&args) {
        Ok(Cli::Help) => {
            println!("{}", usage());
            return 0;
        }
        Ok(Cli::Version) => {
            println!("hexagon {}", env!("CARGO_PKG_VERSION"));
            return 0;
        }
        Ok(Cli::Run { source, yes, max_turns }) => (Kind::Run, source, yes, max_turns, false, 0),
        Ok(Cli::Telegram { source, ask, timeout }) => (Kind::Telegram, source, false, 0, ask, timeout),
        Err(e) => {
            eprintln!("hexagon: {e}\n\n{}", usage());
            return EXIT_USAGE;
        }
    };
    let cwd = match std::env::current_dir() {
        Ok(d) => d,
        Err(e) => {
            eprintln!("{}", crate::lang::pick(format!("hexagon: cartella corrente non disponibile: {e}"), format!("hexagon: current folder not available: {e}")));
            return EXIT_ERROR;
        }
    };
    let prompt = match read_prompt(&source, &cwd) {
        Ok(p) => p,
        Err(e) => {
            eprintln!("hexagon: {e}");
            return EXIT_USAGE;
        }
    };
    let job = Job { kind, prompt, cwd: cwd.to_string_lossy().into_owned(), yes, max_turns, ask, timeout };
    match supervise(&job) {
        Ok(code) => code,
        Err(e) => {
            eprintln!("hexagon: {e}");
            EXIT_ERROR
        }
    }
}

/// Processi collegati alla console di hexagon; 0 se non ne ha una.
#[cfg(windows)]
fn console_processes() -> u32 {
    use windows_sys::Win32::System::Console::GetConsoleProcessList;
    let mut list = [0u32; 4];
    // SAFETY: il buffer è valido e della lunghezza indicata.
    unsafe { GetConsoleProcessList(list.as_mut_ptr(), list.len() as u32) }
}

/// Con il manifest «detached» (build.rs, Windows 11 24H2 e successivi) Windows non dà una console a hexagon:
/// se il programma che lo ha avviato ne ha una (cmd, PowerShell, Windows Terminal), ci si aggancia lì.
/// Doppio clic e collegamenti non ne hanno: nessuna console e nessuna finestra nera.
#[cfg(windows)]
fn attach_parent_console() {
    use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
    if console_processes() == 0 {
        // SAFETY: nessun argomento da validare; se il genitore non ha una console non succede nulla.
        unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
    }
}

/// Uscita standard ricevuta dal genitore (file o pipe)? Senza console e senza un handle valido è un doppio clic.
/// Si guarda il tipo, non solo il valore: senza STARTF_USESTDHANDLES il figlio può ricevere il numero dell'handle
/// del genitore, che nel suo processo non vale nulla (tipo sconosciuto).
#[cfg(windows)]
fn has_stdout_handle() -> bool {
    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::Storage::FileSystem::{GetFileType, FILE_TYPE_UNKNOWN};
    use windows_sys::Win32::System::Console::{GetStdHandle, STD_OUTPUT_HANDLE};
    // SAFETY: legge l'handle standard del processo e ne chiede il tipo; un handle non valido dà FILE_TYPE_UNKNOWN.
    unsafe {
        let h = GetStdHandle(STD_OUTPUT_HANDLE);
        !h.is_null() && h != INVALID_HANDLE_VALUE && GetFileType(h) != FILE_TYPE_UNKNOWN
    }
}

/// Avviato da un terminale o da un programma? Senza console (manifest «detached») decide l'uscita standard:
/// un programma la passa rediretta, il doppio clic no. Sui Windows più vecchi una console creata solo per noi
/// (doppio clic, collegamento) ha un solo processo e l'output non è rediretto; la si chiude subito.
#[cfg(windows)]
fn in_terminal() -> bool {
    use std::io::IsTerminal;
    use windows_sys::Win32::System::Console::FreeConsole;
    let count = console_processes();
    if count == 0 {
        return has_stdout_handle();
    }
    if !std::io::stdout().is_terminal() {
        return true;
    }
    if count == 1 {
        // SAFETY: stacca il processo dalla sua console, senza altri effetti.
        unsafe { FreeConsole() };
        return false;
    }
    true
}

#[cfg(not(windows))]
fn in_terminal() -> bool {
    use std::io::IsTerminal;
    std::io::stdin().is_terminal() || std::io::stderr().is_terminal()
}

/// Eseguibile dell'app con l'interfaccia (hexagon-gui) accanto alla riga di comando.
fn app_exe() -> Result<PathBuf, String> {
    let me = std::env::current_exe().map_err(|e| e.to_string())?;
    let name = if cfg!(windows) { "hexagon-gui.exe" } else { "hexagon-gui" };
    let exe = me.with_file_name(name);
    if exe.is_file() {
        Ok(exe)
    } else {
        Err(crate::lang::pick(format!("non trovo {} accanto a hexagon: reinstalla Hexagon.", exe.display()), format!("cannot find {} next to hexagon: reinstall Hexagon.", exe.display())))
    }
}

/// Avvia Hexagon senza finestra, inoltra l'output e aspetta la fine o un'interruzione.
fn supervise(job: &Job) -> Result<i32, String> {
    contain_process_tree();
    install_stop_handler();

    let mut cmd = Command::new(app_exe()?);
    cmd.arg("--headless").current_dir(&job.cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // Nelle build di debug anche hexagon-gui è un programma da console: così non riceve il Ctrl+C del terminale,
        // che gestisce hexagon chiudendo in modo ordinato.
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // Gruppo di processi proprio: il Ctrl+C del terminale arriva solo a hexagon.
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|e| crate::lang::pick(format!("impossibile avviare Hexagon: {e}"), format!("cannot start Hexagon: {e}")))?;

    let mut stdin = child.stdin.take();
    let line = serde_json::to_string(job).map_err(|e| e.to_string())?;
    if let Some(input) = stdin.as_mut() {
        input.write_all(format!("{line}\n").as_bytes()).and_then(|_| input.flush()).map_err(|e| crate::lang::pick(format!("impossibile passare il compito a Hexagon: {e}"), format!("cannot pass the task to Hexagon: {e}")))?;
    }
    let out = child.stdout.take().map(|s| relay(s, false));
    let err = child.stderr.take().map(|s| relay(s, true));

    let code = loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            break status.code().unwrap_or(EXIT_ERROR);
        }
        if STOP.load(Ordering::SeqCst) {
            // Stdin chiuso = Hexagon termina i comandi avviati ed esce.
            drop(stdin.take());
            let deadline = Instant::now() + STOP_GRACE;
            while Instant::now() < deadline && matches!(child.try_wait(), Ok(None)) {
                std::thread::sleep(Duration::from_millis(50));
            }
            // Se non è uscito da solo si termina il suo gruppo: i processi di supporto della WebView non restano.
            #[cfg(unix)]
            if matches!(child.try_wait(), Ok(None)) {
                kill_process_group(child.id());
            }
            let _ = child.kill();
            let _ = child.wait();
            break EXIT_INTERRUPTED;
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    for t in [out, err].into_iter().flatten() {
        let _ = t.join();
    }
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().flush();
    Ok(code)
}

fn relay<R: Read + Send + 'static>(mut source: R, to_stderr: bool) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        loop {
            match source.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let _ = if to_stderr {
                        let mut e = std::io::stderr().lock();
                        e.write_all(&buf[..n]).and_then(|_| e.flush())
                    } else {
                        let mut o = std::io::stdout().lock();
                        o.write_all(&buf[..n]).and_then(|_| o.flush())
                    };
                }
            }
        }
    })
}

/// Windows: hexagon entra in un Job Object che, quando si chiude (uscita normale o processo
/// terminato a forza), termina tutti i processi avviati da lì: Hexagon, WebView2 e i comandi.
#[cfg(windows)]
fn contain_process_tree() {
    use windows_sys::Win32::System::Threading::GetCurrentProcess;
    let Some(job) = crate::process::Job::kill_on_close() else { return };
    // SAFETY: pseudo-handle del processo corrente, sempre valido.
    let process = unsafe { GetCurrentProcess() };
    // Se non riesce (job già imposto da chi ci avvia, senza annidamento) resta la chiusura ordinata.
    job.assign(process as _);
    // Il job resta aperto fino all'uscita del processo: è proprio la sua chiusura a terminare l'albero.
    std::mem::forget(job);
}

#[cfg(not(windows))]
fn contain_process_tree() {}

/// Ctrl+C, Ctrl+Break e chiusura della console: chiusura ordinata invece della terminazione immediata.
#[cfg(windows)]
fn install_stop_handler() {
    use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;
    unsafe extern "system" fn handler(_kind: u32) -> windows_sys::core::BOOL {
        STOP.store(true, Ordering::SeqCst);
        // Per la chiusura della finestra Windows termina il processo appena il gestore ritorna:
        // si aspetta qui che il ciclo principale finisca la chiusura ordinata.
        std::thread::sleep(STOP_GRACE + Duration::from_secs(1));
        1
    }
    // SAFETY: il gestore è una funzione statica valida per tutta la vita del processo.
    unsafe {
        SetConsoleCtrlHandler(Some(handler), 1);
    }
}

/// macOS e Linux: SIGINT (Ctrl+C), SIGTERM e SIGHUP (terminale chiuso) avviano la stessa chiusura ordinata
/// di Windows: il ciclo di `supervise` chiude lo stdin, aspetta e, se serve, termina il gruppo di processi.
/// Il gestore fa solo una scrittura atomica, l'unica cosa sicura in un gestore di segnali.
#[cfg(unix)]
fn install_stop_handler() {
    extern "C" fn handler(_signal: libc::c_int) {
        STOP.store(true, Ordering::SeqCst);
    }
    for signal in [libc::SIGINT, libc::SIGTERM, libc::SIGHUP] {
        // SAFETY: il gestore è una funzione statica valida per tutta la vita del processo.
        unsafe {
            libc::signal(signal, handler as extern "C" fn(libc::c_int) as libc::sighandler_t);
        }
    }
}

/// Termina Hexagon e tutto ciò che ha avviato nel suo gruppo (processi di supporto della WebView compresi).
/// `supervise` lo avvia come capogruppo (`process_group(0)`), quindi il gruppo ha il suo stesso pid.
#[cfg(unix)]
fn kill_process_group(pid: u32) {
    if pid == 0 || pid > i32::MAX as u32 {
        return;
    }
    // SAFETY: invia un segnale al gruppo; un gruppo che non esiste più dà solo un errore ignorato.
    unsafe {
        libc::kill(-(pid as i32), libc::SIGKILL);
    }
}

// ---------------------------------------------------------------------------
// hexagon-gui --headless: lato app
// ---------------------------------------------------------------------------

/// Compito ricevuto da hexagon; `None` nell'app normale.
pub struct HeadlessState {
    job: Mutex<Option<Job>>,
    started: AtomicBool,
}

impl HeadlessState {
    pub fn new(job: Option<Job>) -> Self {
        Self { job: Mutex::new(job), started: AtomicBool::new(false) }
    }

    fn active(&self) -> bool {
        self.started.load(Ordering::SeqCst)
    }
}

static INPUT: OnceLock<Mutex<Option<BufReader<std::io::Stdin>>>> = OnceLock::new();

/// Con `--headless` legge il compito dalla prima riga di stdin.
pub fn job_from_args() -> Option<Result<Job, String>> {
    if !std::env::args().skip(1).any(|a| a == "--headless") {
        return None;
    }
    let mut reader = BufReader::new(std::io::stdin());
    let mut line = String::new();
    let job = match reader.read_line(&mut line) {
        Ok(0) => Err("nessun compito ricevuto su stdin.".to_string()),
        Ok(_) => serde_json::from_str::<Job>(&line).map_err(|e| crate::lang::pick(format!("compito non valido: {e}"), format!("invalid task: {e}"))),
        Err(e) => Err(crate::lang::pick(format!("impossibile leggere il compito: {e}"), format!("cannot read the task: {e}"))),
    };
    let _ = INPUT.set(Mutex::new(Some(reader)));
    Some(job)
}

/// Termina comandi, server MCP e Go Live, poi esce con `code`.
fn shutdown(app: &AppHandle, code: i32) -> ! {
    app.state::<crate::cmd::CmdState>().kill_all();
    app.state::<crate::mcp::McpState>().stop_all();
    app.state::<crate::live::LiveState>().stop_all();
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().flush();
    close_stdio();
    std::process::exit(code)
}

/// Chiude stdout e stderr prima di uscire. WebView2 vive dentro questo processo e alla chiusura Chromium
/// scrive i suoi log su stderr (es. «Failed to unregister class Chrome_WidgetWin_0»): non devono arrivare
/// nell'output di hexagon, che uno script può leggere in cerca di errori.
#[cfg(windows)]
fn close_stdio() {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Console::{GetStdHandle, SetStdHandle, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE};
    for id in [STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        // SAFETY: l'output è già stato svuotato; dopo la chiusura le scritture falliscono senza effetti.
        unsafe {
            let h = GetStdHandle(id);
            SetStdHandle(id, std::ptr::null_mut());
            if !h.is_null() {
                CloseHandle(h);
            }
        }
    }
}

#[cfg(not(windows))]
fn close_stdio() {}

/// Finestra nascosta con una cartella WebView2 propria: non condivide il processo del browser con
/// un Hexagon aperto, che altrimenti verrebbe chiuso insieme al Job Object di hexagon.
pub fn open_window(app: &tauri::App, config: &tauri::utils::config::WindowConfig) -> tauri::Result<()> {
    // Una cartella WebView2 per ogni esecuzione: con una sola cartella comune, un'esecuzione che parte mentre
    // la precedente sta ancora chiudendo (o un'altra in parallelo) trova il profilo in uso
    // (0x800700AA, «La risorsa richiesta è in uso») e termina con 101.
    let root = app.path().app_local_data_dir()?.join("headless");
    clean_stale_profiles(&root, std::process::id());
    let data = root.join(std::process::id().to_string());
    tauri::WebviewWindowBuilder::from_config(app, config)?
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .data_directory(data)
        // Una finestra nascosta rallenta i timer: qui scandiscono timeout e attese fra i tentativi.
        .additional_browser_args(
            "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
             --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows",
        )
        .build()?;
    Ok(())
}

/// Cartelle WebView2 da cancellare: quelle di esecuzioni terminate (nome = pid di un processo che non c'è più)
/// e il profilo comune delle versioni precedenti. Quelle di esecuzioni ancora attive non si toccano.
fn stale_profiles(root: &Path, own: u32, alive: impl Fn(u32) -> bool) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(root) else { return Vec::new() };
    entries
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
        .filter(|e| match e.file_name().to_str().and_then(|n| n.parse::<u32>().ok()) {
            Some(pid) => pid != own && !alive(pid),
            // Profilo comune delle versioni fino alla 0.3.12 (headless/EBWebView).
            None => e.file_name() == "EBWebView",
        })
        .map(|e| e.path())
        .collect()
}

/// Cancella le cartelle rimaste. Un file ancora bloccato (processi WebView2 che stanno chiudendo) fa fallire
/// la cancellazione senza conseguenze: ci riprova l'esecuzione successiva.
fn clean_stale_profiles(root: &Path, own: u32) {
    for dir in stale_profiles(root, own, process_alive) {
        // Su alcune cartelle di WebView2 `remove_dir_all` rifiuta il percorso (errore 4395, «reparse point»)
        // anche se nessun file è in uso: si ripiega sulla cancellazione file per file.
        if std::fs::remove_dir_all(&dir).is_err() {
            remove_tree(&dir);
        }
    }
}

/// Cancellazione ricorsiva semplice: i collegamenti (simbolici o junction) si tolgono senza seguirli.
/// Gli errori sui singoli file si ignorano: ci riprova l'esecuzione successiva.
fn remove_tree(path: &Path) {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return };
    if meta.is_dir() && !meta.file_type().is_symlink() {
        if let Ok(entries) = std::fs::read_dir(path) {
            for entry in entries.flatten() {
                remove_tree(&entry.path());
            }
        }
        let _ = std::fs::remove_dir(path);
    } else if std::fs::remove_file(path).is_err() {
        let _ = std::fs::remove_dir(path);
    }
}

#[cfg(windows)]
fn process_alive(pid: u32) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: handle aperto e chiuso qui; nessun puntatore conservato.
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return false;
        }
        let mut code = 0u32;
        let ok = GetExitCodeProcess(h, &mut code) != 0;
        CloseHandle(h);
        ok && code == STILL_ACTIVE as u32
    }
}

/// macOS e Linux: `kill(pid, 0)` non invia nulla, dice solo se il processo esiste (EPERM = esiste, è di altri).
/// Nel dubbio si risponde «vivo»: meglio lasciare una cartella in più che toccarne una in uso.
#[cfg(unix)]
fn process_alive(pid: u32) -> bool {
    if pid == 0 || pid > i32::MAX as u32 {
        return true;
    }
    // SAFETY: segnale 0, nessun effetto sul processo.
    let result = unsafe { libc::kill(pid as i32, 0) };
    result == 0 || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
}

#[cfg(not(any(windows, unix)))]
fn process_alive(_pid: u32) -> bool {
    true
}

/// Sorveglia lo stdin (chiuso = interruzione) e l'avvio del frontend.
pub fn watch(app: AppHandle) {
    let input = INPUT.get().and_then(|m| m.lock().ok()?.take());
    let handle = app.clone();
    std::thread::spawn(move || {
        if let Some(mut reader) = input {
            let mut sink = Vec::new();
            let _ = reader.read_to_end(&mut sink);
        }
        let _ = writeln!(std::io::stderr(), "{}", crate::lang::tr("hexagon: interrotto.", "hexagon: interrupted."));
        shutdown(&handle, EXIT_INTERRUPTED);
    });
    std::thread::spawn(move || {
        std::thread::sleep(START_TIMEOUT);
        if !app.state::<HeadlessState>().active() {
            let _ = writeln!(std::io::stderr(), "{}", crate::lang::pick(format!("hexagon: l'interfaccia di Hexagon non è partita entro {} s (WebView2 disponibile?).", START_TIMEOUT.as_secs()), format!("hexagon: the Hexagon interface did not start within {} s (is WebView2 available?).", START_TIMEOUT.as_secs())));
            shutdown(&app, EXIT_ERROR);
        }
    });
}

/// Indirizzo dell'API di Telegram per le prove con il server finto (`HEXAGON_TELEGRAM_API`).
/// Solo nelle build di debug, come `HEXAGON_DATA_DIR`: nelle build di rilascio è sempre `None`.
#[tauri::command]
pub fn telegram_api_base() -> Option<String> {
    #[cfg(debug_assertions)]
    if let Some(url) = std::env::var("HEXAGON_TELEGRAM_API").ok().filter(|u| !u.is_empty()) {
        return Some(url);
    }
    None
}

/// Compito da eseguire senza interfaccia; `null` nell'app normale.
#[tauri::command]
pub fn cli_job(state: State<'_, HeadlessState>) -> Option<Job> {
    let job = state.job.lock().ok()?.clone();
    if job.is_some() {
        state.started.store(true, Ordering::SeqCst);
    }
    job
}

#[tauri::command]
pub fn cli_write(state: State<'_, HeadlessState>, stream: String, text: String) {
    if !state.active() {
        return;
    }
    let _ = if stream == "stderr" {
        let mut e = std::io::stderr().lock();
        e.write_all(text.as_bytes()).and_then(|_| e.flush())
    } else {
        let mut o = std::io::stdout().lock();
        o.write_all(text.as_bytes()).and_then(|_| o.flush())
    };
}

#[tauri::command]
pub fn cli_exit(app: AppHandle, state: State<'_, HeadlessState>, code: i32) {
    if state.active() {
        shutdown(&app, code);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn run(list: &[&str]) -> Result<Cli, String> {
        parse_args(&args(list))
    }

    #[test]
    fn prompt_come_testo_file_o_stdin() {
        assert_eq!(
            run(&["run", "scrivi i test", "--yes"]),
            Ok(Cli::Run { source: Source::Text("scrivi i test".into()), yes: true, max_turns: DEFAULT_MAX_TURNS })
        );
        assert_eq!(
            run(&["run", "--prompt-file", ".agent/current-prompt.md", "--yes"]),
            Ok(Cli::Run { source: Source::File(".agent/current-prompt.md".into()), yes: true, max_turns: DEFAULT_MAX_TURNS })
        );
        assert_eq!(
            run(&["run", "--stdin", "--max-turns=7"]),
            Ok(Cli::Run { source: Source::Stdin, yes: false, max_turns: 7 })
        );
        assert_eq!(
            run(&["run", "-y", "--", "--non è un'opzione"]),
            Ok(Cli::Run { source: Source::Text("--non è un'opzione".into()), yes: true, max_turns: DEFAULT_MAX_TURNS })
        );
    }

    #[test]
    fn rifiuta_gli_usi_scorretti() {
        for bad in [
            &[][..],
            &["exec", "x"],
            &["run"],
            &["run", "a", "b"],
            &["run", "a", "--stdin"],
            &["run", "--prompt-file"],
            &["run", "--prompt-file", "a", "--prompt-file", "b"],
            &["run", "a", "--max-turns", "0"],
            &["run", "a", "--max-turns", "1001"],
            &["run", "a", "--max-turns", "tanti"],
            &["run", "a", "--sconosciuta"],
        ] {
            assert!(run(bad).is_err(), "doveva fallire: {bad:?}");
        }
        assert_eq!(run(&["--help"]), Ok(Cli::Help));
        assert_eq!(run(&["run", "--help"]), Ok(Cli::Help));
    }

    #[test]
    fn telegram_messaggio_o_conferma() {
        assert_eq!(
            run(&["telegram", "Build completata"]),
            Ok(Cli::Telegram { source: Source::Text("Build completata".into()), ask: false, timeout: DEFAULT_ASK_TIMEOUT })
        );
        assert_eq!(
            run(&["telegram", "--stdin", "--ask", "--timeout", "30"]),
            Ok(Cli::Telegram { source: Source::Stdin, ask: true, timeout: 30 })
        );
        for bad in [
            &["telegram"][..],
            &["telegram", "a", "--yes"],
            &["telegram", "a", "--max-turns", "3"],
            &["telegram", "--prompt-file", "x.md"],
            &["telegram", "a", "--timeout", "30"],
            &["telegram", "a", "--ask", "--timeout", "0"],
            &["run", "a", "--ask"],
        ] {
            assert!(run(bad).is_err(), "doveva fallire: {bad:?}");
        }
        // Un compito nel formato precedente (senza «kind») resta un «run».
        let old: Job = serde_json::from_str(r#"{"prompt":"x","cwd":"C:\\p","yes":true,"maxTurns":3}"#).unwrap();
        assert_eq!(old.kind, Kind::Run);
    }

    #[test]
    fn decodifica_le_codifiche_dei_file() {
        assert_eq!(decode_prompt("città".as_bytes()), "città");
        assert_eq!(decode_prompt(&[0xEF, 0xBB, 0xBF, b'o', b'k']), "ok");
        let mut le = vec![0xFF, 0xFE];
        le.extend("città".encode_utf16().flat_map(|u| u.to_le_bytes()));
        assert_eq!(decode_prompt(&le), "città");
    }

    #[test]
    fn il_compito_passa_in_json() {
        let job = Job { prompt: "riga 1\nriga \"2\"".into(), cwd: r"C:\progetto".into(), yes: true, max_turns: 5, ask: false, timeout: 0, kind: Kind::Run };
        let line = serde_json::to_string(&job).unwrap();
        assert!(!line.contains('\n'));
        assert!(line.contains("\"maxTurns\":5"));
        assert_eq!(serde_json::from_str::<Job>(&line).unwrap(), job);
    }

    #[test]
    fn cartelle_webview_da_cancellare_solo_di_esecuzioni_finite() {
        let root = std::env::temp_dir().join(format!("hexagon-test-profili-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        for name in ["100", "200", "300", "EBWebView", "altro"] {
            std::fs::create_dir_all(root.join(name)).unwrap();
        }
        std::fs::write(root.join("400"), "file, non cartella").unwrap();
        // 100 è questa esecuzione, 200 è ancora attiva, 300 è finita.
        let mut found: Vec<String> = stale_profiles(&root, 100, |pid| pid == 200)
            .iter()
            .map(|p| p.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        found.sort();
        assert_eq!(found, ["300", "EBWebView"]);
        assert!(stale_profiles(&root.join("manca"), 1, |_| false).is_empty());
        // Ripiego file per file: toglie cartelle annidate e file.
        std::fs::create_dir_all(root.join("300/Default/Cache")).unwrap();
        std::fs::write(root.join("300/Default/Cache/data_0"), "x").unwrap();
        std::fs::write(root.join("300/Local State"), "{}").unwrap();
        remove_tree(&root.join("300"));
        assert!(!root.join("300").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn processo_attuale_vivo() {
        assert!(process_alive(std::process::id()));
    }
}
