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

#[cfg(not(windows))]
mod power {
    // Su macOS e Linux per ora non si impedisce la sospensione.
    pub fn set(_on: bool) {}
}
