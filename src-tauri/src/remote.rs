//! Uso da remoto (bot Telegram): PC sveglio e finestra che si chiude nell'area di notifica.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Runtime, Window, WindowEvent};

const TRAY_ID: &str = "hexagon";
static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(false);

/// Impedisce la sospensione del sistema (lo schermo può spegnersi) finché `on` resta true.
#[tauri::command]
pub fn keep_awake(on: bool) {
    power::set(on);
}

/// Con `on` chiudere la finestra principale la nasconde e compare l'icona nell'area di notifica.
#[tauri::command]
pub fn set_close_to_tray<R: Runtime>(app: AppHandle<R>, on: bool) -> Result<(), String> {
    CLOSE_TO_TRAY.store(on, Ordering::SeqCst);
    if !on {
        app.remove_tray_by_id(TRAY_ID);
        show_main(&app);
        return Ok(());
    }
    if app.tray_by_id(TRAY_ID).is_some() {
        return Ok(());
    }
    let open = MenuItem::with_id(&app, "open", "Apri Hexagon", true, None::<&str>).map_err(|e| e.to_string())?;
    let quit = MenuItem::with_id(&app, "quit", "Esci", true, None::<&str>).map_err(|e| e.to_string())?;
    let menu = Menu::with_items(&app, &[&open, &quit]).map_err(|e| e.to_string())?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Hexagon – collegato a Telegram")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(&app).map_err(|e| e.to_string())?;
    Ok(())
}

/// Da collegare a `on_window_event`: con il controllo remoto attivo la chiusura nasconde la finestra.
pub fn on_window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) {
    if let WindowEvent::CloseRequested { api, .. } = event {
        if window.label() == "main" && CLOSE_TO_TRAY.load(Ordering::SeqCst) {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}

fn show_main<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[cfg(windows)]
mod power {
    use std::sync::{mpsc, Mutex};

    #[link(name = "kernel32")]
    extern "system" {
        fn SetThreadExecutionState(flags: u32) -> u32;
    }
    const ES_CONTINUOUS: u32 = 0x8000_0000;
    const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;

    /// Lo stato vale per il thread che lo imposta: un thread dedicato lo tiene finché serve.
    static HOLD: Mutex<Option<mpsc::Sender<()>>> = Mutex::new(None);

    pub fn set(on: bool) {
        let mut hold = HOLD.lock().unwrap_or_else(|e| e.into_inner());
        if on == hold.is_some() {
            return;
        }
        if on {
            let (tx, rx) = mpsc::channel::<()>();
            std::thread::spawn(move || {
                unsafe { SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED) };
                // Si sblocca quando il mittente viene eliminato (on = false o chiusura dell'app).
                let _ = rx.recv();
                unsafe { SetThreadExecutionState(ES_CONTINUOUS) };
            });
            *hold = Some(tx);
        } else {
            *hold = None;
        }
    }
}

/// macOS e Linux: un processo figlio che tiene sveglio il sistema finché serve. Niente dipendenze nuove.
/// Il figlio termina anche se Hexagon si chiude di colpo (controlla che il nostro pid esista ancora).
#[cfg(not(windows))]
mod power {
    use std::process::{Child, Command, Stdio};
    use std::sync::Mutex;

    static HOLD: Mutex<Option<Child>> = Mutex::new(None);

    #[cfg(target_os = "macos")]
    fn spawn(pid: &str) -> std::io::Result<Child> {
        // -i: niente sospensione per inattività; -w: finisce quando finisce il processo indicato.
        Command::new("caffeinate").args(["-i", "-w", pid]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()
    }

    #[cfg(not(target_os = "macos"))]
    fn spawn(pid: &str) -> std::io::Result<Child> {
        // systemd-inhibit blocca sospensione e inattività finché il comando che gli passiamo è in esecuzione.
        let wait = format!("while kill -0 {pid} 2>/dev/null && kill -0 $PPID 2>/dev/null; do sleep 5; done");
        Command::new("systemd-inhibit")
            .args(["--what=idle:sleep", "--who=Hexagon", "--why=Controllo remoto da Telegram", "--mode=block", "sh", "-c", &wait])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
    }

    pub fn set(on: bool) {
        let mut hold = HOLD.lock().unwrap_or_else(|e| e.into_inner());
        // Se il figlio è già finito (comando assente o errore) si riprova alla prossima richiesta.
        if let Some(child) = hold.as_mut() {
            if matches!(child.try_wait(), Ok(Some(_))) {
                *hold = None;
            }
        }
        if on == hold.is_some() {
            return;
        }
        if on {
            // Se il comando non esiste (sistema senza systemd) semplicemente non si tiene sveglio.
            *hold = spawn(&std::process::id().to_string()).ok();
        } else if let Some(mut child) = hold.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}
