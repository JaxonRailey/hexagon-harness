//! Lingua dei messaggi di Rust (errori mostrati all'utente, aiuto della riga di comando): italiano o inglese.
//! L'interfaccia comunica la propria scelta con `set_lang`; senza, vale la lingua del dispositivo
//! (italiano se il dispositivo è in italiano, inglese altrimenti). Nei test è italiano; HEXAGON_LANG=it|en la forza nei test e nelle build di debug.

use std::sync::atomic::{AtomicU8, Ordering};

/// 0 = dal dispositivo, 1 = italiano, 2 = inglese.
static CHOSEN: AtomicU8 = AtomicU8::new(0);

pub fn set(lang: &str) {
    CHOSEN.store(match lang { "it" => 1, "en" => 2, _ => 0 }, Ordering::Relaxed);
}

#[cfg(windows)]
fn device_is_italian() -> bool {
    let mut buf = [0u16; 85];
    // SAFETY: il buffer è lungo LOCALE_NAME_MAX_LENGTH (85) e la funzione scrive al massimo quella lunghezza.
    let n = unsafe { windows_sys::Win32::Globalization::GetUserDefaultLocaleName(buf.as_mut_ptr(), buf.len() as i32) };
    n > 0 && String::from_utf16_lossy(&buf[..(n as usize).saturating_sub(1)]).to_lowercase().starts_with("it")
}

#[cfg(not(windows))]
fn device_is_italian() -> bool {
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .iter()
        .filter_map(|k| std::env::var(k).ok())
        .find(|v| !v.is_empty())
        .is_some_and(|v| v.to_lowercase().starts_with("it"))
}

pub fn italian() -> bool {
    // HEXAGON_LANG=it|en vale nei test e nelle build di debug (per provare le due lingue); mai in quelle di rilascio.
    if cfg!(any(test, debug_assertions)) {
        match std::env::var("HEXAGON_LANG") {
            Ok(v) => return v != "en",
            Err(_) if cfg!(test) => return true,
            Err(_) => {}
        }
    }
    match CHOSEN.load(Ordering::Relaxed) {
        1 => true,
        2 => false,
        _ => device_is_italian(),
    }
}

/// Il testo nella lingua attiva.
pub fn tr(it: &str, en: &str) -> String {
    (if italian() { it } else { en }).to_string()
}

/// Come `tr`, per messaggi già composti con `format!`.
pub fn pick(it: String, en: String) -> String {
    if italian() { it } else { en }
}
