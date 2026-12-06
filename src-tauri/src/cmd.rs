//! Comandi da terminale eseguiti nella cartella di lavoro (strumento run_command).
//! Ogni comando è approvato dall'utente nel frontend; qui si avvia il processo,
//! si inoltra l'output riga per riga e si comunica il codice di uscita.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use std::thread::JoinHandle;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::process::kill_tree;

/// Processi in esecuzione: id del comando → PID.
#[derive(Default)]
pub struct CmdState {
    procs: Mutex<HashMap<String, u32>>,
}

impl CmdState {
    pub fn kill_all(&self) {
        if let Ok(map) = self.procs.lock() {
            for pid in map.values() {
                kill_tree(*pid);
            }
        }
    }
}

#[derive(Clone, Serialize)]
struct CmdOutput {
    id: String,
    stream: &'static str,
    line: String,
}

#[derive(Clone, Serialize)]
struct CmdExit {
    id: String,
    code: Option<i32>,
}

fn forward<R: Read + Send + 'static>(app: AppHandle, id: String, stream: &'static str, source: R) -> JoinHandle<()> {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(source);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = crate::process::decode_output(&buf).trim_end_matches(['\r', '\n']).to_string();
                    let _ = app.emit("cmd-output", CmdOutput { id: id.clone(), stream, line });
                }
            }
        }
    })
}

#[tauri::command]
pub async fn cmd_run(app: AppHandle, state: State<'_, CmdState>, id: String, root: String, command: String) -> Result<(), String> {
    let cwd = PathBuf::from(&root)
        .canonicalize()
        .map_err(|e| crate::lang::pick(format!("Cartella non trovata ({root}): {e}"), format!("Folder not found ({root}): {e}")))?;
    // cmd.exe non accetta come cartella corrente i percorsi \\?\ restituiti da canonicalize.
    let cwd = PathBuf::from(cwd.to_string_lossy().trim_start_matches(r"\\?\").to_string());

    let mut cmd = crate::process::shell_line(&command);
    cmd.current_dir(&cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }

    let mut child = cmd.spawn().map_err(|e| crate::lang::pick(format!("Impossibile avviare il comando: {e}"), format!("Cannot start the command: {e}")))?;
    let pid = child.id();
    let stdout = child.stdout.take().ok_or("stdout non disponibile")?;
    let stderr = child.stderr.take().ok_or("stderr non disponibile")?;
    state.procs.lock().map_err(|e| e.to_string())?.insert(id.clone(), pid);

    let out = forward(app.clone(), id.clone(), "stdout", stdout);
    let err = forward(app.clone(), id.clone(), "stderr", stderr);
    std::thread::spawn(move || {
        let status = child.wait();
        let _ = out.join();
        let _ = err.join();
        if let Ok(mut map) = app.state::<CmdState>().procs.lock() {
            map.remove(&id);
        }
        let code = status.ok().and_then(|s| s.code());
        let _ = app.emit("cmd-exit", CmdExit { id, code });
    });
    Ok(())
}

#[tauri::command]
pub async fn cmd_kill(state: State<'_, CmdState>, id: String) -> Result<(), String> {
    let pid = state.procs.lock().map_err(|e| e.to_string())?.get(&id).copied();
    if let Some(pid) = pid {
        kill_tree(pid);
    }
    Ok(())
}
