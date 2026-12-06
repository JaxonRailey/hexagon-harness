//! Avvio di processi esterni con lo stesso ambiente di un terminale.

use std::process::{Child, Command};

/// Programma con argomenti (server MCP).
#[cfg(windows)]
pub fn program(command: &str, args: &[String]) -> Command {
    use std::os::windows::process::CommandExt;
    // `cmd /C` trova npx.cmd, uvx.exe e simili come farebbe il terminale.
    let mut cmd = Command::new("cmd");
    cmd.arg("/C").arg(command).args(args);
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[cfg(not(windows))]
pub fn program(command: &str, args: &[String]) -> Command {
    // Le app avviate dal Finder o dal menu hanno un PATH ridotto:
    // la shell di login carica quello dell'utente (Homebrew, nvm, ecc.).
    use std::os::unix::process::CommandExt;
    let mut cmd = Command::new(login_shell());
    cmd.arg("-lc").arg("exec \"$0\" \"$@\"").arg(command).args(args);
    // Un gruppo suo, per chiuderlo con tutti i figli (vedi Tree).
    cmd.process_group(0);
    cmd
}

/// Riga di comando completa, interpretata dalla shell (strumento run_command).
#[cfg(windows)]
pub fn shell_line(line: &str) -> Command {
    use std::os::windows::process::CommandExt;
    let mut cmd = Command::new("cmd");
    // raw_arg evita che le virgolette dell'utente vengano raddoppiate.
    cmd.arg("/D").arg("/S").arg("/C").raw_arg(format!("\"{line}\""));
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

#[cfg(not(windows))]
pub fn shell_line(line: &str) -> Command {
    let mut cmd = Command::new(login_shell());
    cmd.arg("-lc").arg(line);
    cmd
}

/// Un processo avviato e tutti i suoi discendenti: `cmd /C npx …` avvia node, che va chiuso con lui.
/// Su Windows ogni albero ha un suo Job Object, che si chiude da sé anche se Hexagon termina all'improvviso.
pub struct Tree {
    pid: u32,
    #[cfg(windows)]
    job: Option<Job>,
}

impl Tree {
    /// Va chiamata subito dopo l'avvio; fuori da Windows il comando deve avere un suo gruppo di processi.
    pub fn attach(child: &Child) -> Self {
        Tree {
            pid: child.id(),
            #[cfg(windows)]
            job: {
                use std::os::windows::io::AsRawHandle;
                Job::kill_on_close().filter(|job| job.assign(child.as_raw_handle()))
            },
        }
    }

    /// Termina l'albero. Va chiamata prima di `wait` sul processo principale.
    pub fn kill(&mut self) {
        #[cfg(windows)]
        if self.job.take().is_some() {
            // La chiusura del job termina tutti i suoi processi.
            return;
        }
        kill_tree(self.pid);
    }
}

/// Termina il processo e i suoi figli (es. `npm test` avvia node).
pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let _ = Command::new("taskkill")
            .args(["/T", "/F", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .status();
    }
    #[cfg(not(windows))]
    {
        // Il processo è avviato in un proprio gruppo: si termina tutto il gruppo.
        // "--" è necessario: senza, il kill di procps (Ubuntu 22.04) può leggere "-1234" come opzione
        // e terminare tutti i processi dell'utente.
        let _ = Command::new("kill").args(["-TERM", "--", &format!("-{pid}")]).status();
    }
}

/// Job Object che alla chiusura dell'handle termina tutti i processi che contiene.
#[cfg(windows)]
pub struct Job(windows_sys::Win32::Foundation::HANDLE);

// SAFETY: l'handle di un job si può usare e chiudere da qualsiasi thread.
#[cfg(windows)]
unsafe impl Send for Job {}

#[cfg(windows)]
impl Job {
    pub fn kill_on_close() -> Option<Job> {
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        // SAFETY: chiamate Win32 con argomenti validi; l'handle viene chiuso una sola volta, da `Drop`.
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return None;
            }
            let job = Job(handle);
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const core::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            (ok != 0).then_some(job)
        }
    }

    /// `process` è un handle di processo valido. false se Windows non lo accetta nel job.
    pub fn assign(&self, process: std::os::windows::io::RawHandle) -> bool {
        // SAFETY: il job è aperto finché esiste `self`.
        unsafe { windows_sys::Win32::System::JobObjects::AssignProcessToJobObject(self.0, process as _) != 0 }
    }
}

#[cfg(windows)]
impl Drop for Job {
    fn drop(&mut self) {
        // SAFETY: handle valido, di proprietà di `self`.
        unsafe {
            windows_sys::Win32::Foundation::CloseHandle(self.0);
        }
    }
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Testo dell'output di un processo. Su Windows i comandi interni di cmd e molti
/// programmi scrivono nella code page OEM (es. 850): se non è UTF-8 valido si converte da lì.
#[cfg(windows)]
pub fn decode_output(bytes: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }
    use windows_sys::Win32::Globalization::{MultiByteToWideChar, CP_OEMCP};
    let len = i32::try_from(bytes.len()).unwrap_or(i32::MAX);
    // SAFETY: i puntatori e le lunghezze passati descrivono buffer validi e della dimensione indicata.
    unsafe {
        let needed = MultiByteToWideChar(CP_OEMCP, 0, bytes.as_ptr(), len, std::ptr::null_mut(), 0);
        if needed <= 0 {
            return String::from_utf8_lossy(bytes).into_owned();
        }
        let mut wide = vec![0u16; needed as usize];
        MultiByteToWideChar(CP_OEMCP, 0, bytes.as_ptr(), len, wide.as_mut_ptr(), needed);
        String::from_utf16_lossy(&wide)
    }
}

#[cfg(not(windows))]
pub fn decode_output(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

#[cfg(not(windows))]
fn login_shell() -> String {
    std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn esegue_una_riga_nella_cartella_indicata() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("prova.txt"), "x").unwrap();
        let listing = if cfg!(windows) { "dir /b" } else { "ls" };
        let out = shell_line(&format!("echo \"città\" && {listing}"))
            .current_dir(dir.path())
            .output()
            .unwrap();
        let text = decode_output(&out.stdout);
        assert!(out.status.success());
        assert!(text.contains("città"), "output: {text}");
        assert!(text.contains("prova.txt"), "output: {text}");
    }

    #[test]
    fn restituisce_il_codice_di_uscita() {
        let out = shell_line("exit 3").output().unwrap();
        assert_eq!(out.status.code(), Some(3));
    }
}
