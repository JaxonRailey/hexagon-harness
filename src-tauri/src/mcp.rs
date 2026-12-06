//! Processi dei server MCP con trasporto stdio.
//! Il protocollo JSON-RPC è gestito dal frontend: qui si avviano i processi,
//! si inoltrano le righe di stdout come eventi e si scrive su stdin.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::process::Tree;

struct Server {
    child: Child,
    tree: Tree,
    stdin: ChildStdin,
}

impl Server {
    fn spawn(mut cmd: Command) -> std::io::Result<Server> {
        let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
        let tree = Tree::attach(&child);
        let stdin = child.stdin.take().expect("stdin richiesto");
        Ok(Server { child, tree, stdin })
    }

    fn stop(mut self) {
        self.tree.kill();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[derive(Default)]
pub struct McpState {
    servers: Mutex<HashMap<String, Server>>,
}

impl McpState {
    fn stop(&self, id: &str) {
        let server = self.servers.lock().ok().and_then(|mut map| map.remove(id));
        if let Some(server) = server {
            server.stop();
        }
    }

    pub fn stop_all(&self) {
        if let Ok(mut map) = self.servers.lock() {
            for (_, server) in map.drain() {
                server.stop();
            }
        }
    }
}

#[derive(Clone, Serialize)]
struct McpLine {
    id: String,
    line: String,
}

#[derive(Clone, Serialize)]
struct McpExit {
    id: String,
}

#[tauri::command]
pub async fn mcp_start(
    app: AppHandle,
    state: State<'_, McpState>,
    id: String,
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
    cwd: Option<String>,
) -> Result<(), String> {
    state.stop(&id);

    let mut cmd = crate::process::program(&command, &args);
    cmd.envs(&env);
    if let Some(dir) = cwd.filter(|d| !d.is_empty()) {
        cmd.current_dir(dir);
    }

    let mut server = Server::spawn(cmd).map_err(|e| crate::lang::pick(format!("Impossibile avviare «{command}»: {e}"), format!("Cannot start \"{command}\": {e}")))?;
    let stdout = server.child.stdout.take().ok_or("stdout non disponibile")?;
    let stderr = server.child.stderr.take().ok_or("stderr non disponibile")?;

    let out_app = app.clone();
    let out_id = id.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if !line.trim().is_empty() {
                let _ = out_app.emit("mcp-line", McpLine { id: out_id.clone(), line });
            }
        }
        let _ = out_app.emit("mcp-exit", McpExit { id: out_id });
    });

    let err_app = app.clone();
    let err_id = id.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines() {
            let Ok(line) = line else { break };
            let _ = err_app.emit("mcp-stderr", McpLine { id: err_id.clone(), line });
        }
    });

    state
        .servers
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id, server);
    Ok(())
}

#[tauri::command]
pub async fn mcp_send(state: State<'_, McpState>, id: String, message: String) -> Result<(), String> {
    let mut map = state.servers.lock().map_err(|e| e.to_string())?;
    let server = map.get_mut(&id).ok_or("Server MCP non attivo")?;
    server
        .stdin
        .write_all(format!("{message}\n").as_bytes())
        .and_then(|_| server.stdin.flush())
        .map_err(|e| crate::lang::pick(format!("Scrittura verso il server MCP fallita: {e}"), format!("Writing to the MCP server failed: {e}")))
}

#[tauri::command]
pub async fn mcp_stop(state: State<'_, McpState>, id: String) -> Result<(), String> {
    state.stop(&id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::time::Duration;

    #[test]
    fn la_fermata_chiude_anche_i_processi_figli() {
        // Un programma lanciato dalla shell che ne avvia un altro, come `npx` con node.
        let (command, args): (&str, &[&str]) = if cfg!(windows) {
            ("cmd", &["/C", "ping", "-n", "30", "127.0.0.1"])
        } else {
            ("sh", &["-c", "echo pronto; sleep 30; true"])
        };
        let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
        let mut server = Server::spawn(crate::process::program(command, &args)).unwrap();
        let mut out = BufReader::new(server.child.stdout.take().unwrap());
        // La prima riga arriva dal nipote, che quindi è partito.
        let mut first = Vec::new();
        out.read_until(b'\n', &mut first).unwrap();
        server.stop();
        // L'uscita si chiude solo quando nessun discendente la tiene più aperta.
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tx.send(out.read_to_end(&mut Vec::new()).is_ok());
        });
        assert!(rx.recv_timeout(Duration::from_secs(10)).is_ok(), "un processo figlio è rimasto acceso");
    }
}
