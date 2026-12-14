//! Aggiornamenti: avvia l'installer scaricato dall'interfaccia, solo se firma e hash sono quelli giusti.
//! La verifica si ripete qui (oltre che nel frontend): un installer non firmato non parte mai.

use base64::Engine;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use sha2::{Digest, Sha256};
use tauri::AppHandle;

/// Chiave pubblica (base64, 32 byte) scritta da `npm run release:keygen`; vuota = aggiornamenti spenti.
const PUBLIC_KEY: &str = include_str!("../../update-key.pub");

/// Indirizzo del manifesto da usare al posto di quello pubblico (prove in locale).
/// La firma resta obbligatoria, quindi un indirizzo diverso non permette di installare altro.
#[tauri::command]
pub fn update_manifest_override() -> Option<String> {
    std::env::var("HEXAGON_UPDATE_URL").ok().filter(|v| !v.is_empty())
}

/// true se la chiave degli aggiornamenti è configurata.
#[tauri::command]
pub fn update_configured() -> bool {
    !PUBLIC_KEY.trim().is_empty()
}

/// Riceve i byte dell'installer (corpo della richiesta) con versione, hash e firma nelle intestazioni.
#[tauri::command]
pub async fn update_run(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(crate::lang::tr("Contenuto dell'aggiornamento non valido", "Invalid update content"));
    };
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
    let version = header("version").ok_or("Versione mancante")?;
    let sha = header("sha256").ok_or("Hash mancante")?.to_lowercase();
    let signature = header("signature").ok_or("Firma mancante")?;

    let current = app.package_info().version.to_string();
    if !newer(&version, &current) {
        return Err(crate::lang::pick(format!("La versione {version} non è più nuova di quella installata ({current})."), format!("Version {version} is not newer than the installed one ({current}).")));
    }
    verify(bytes, &version, &sha, &signature)?;

    let file = std::env::temp_dir().join(format!("Hexagon-update-{}.exe", safe(&version)));
    crate::backup::before_update(&app, || {
        std::fs::write(&file, bytes).map_err(|e| e.to_string())?;
        launch(&file)
    })?;
    // L'installer aspetta che Hexagon si chiuda; a fine installazione lo riapre (/R).
    app.exit(0);
    Ok(())
}

fn verify(bytes: &[u8], version: &str, sha: &str, signature: &str) -> Result<(), String> {
    let invalid = || "Aggiornamento non valido: firma o file non corrispondono.".to_string();
    let b64 = base64::engine::general_purpose::STANDARD;
    let key: [u8; 32] = b64.decode(PUBLIC_KEY.trim()).ok().and_then(|k| k.try_into().ok()).ok_or("Aggiornamenti non configurati")?;
    let key = VerifyingKey::from_bytes(&key).map_err(|_| crate::lang::tr("Chiave degli aggiornamenti non valida", "Invalid update key"))?;
    let actual: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    if actual != sha {
        return Err(invalid());
    }
    let sig: [u8; 64] = b64.decode(signature).ok().and_then(|s| s.try_into().ok()).ok_or_else(invalid)?;
    let message = format!("hexagon-update\n{version}\n{sha}");
    key.verify(message.as_bytes(), &Signature::from_bytes(&sig)).map_err(|_| invalid())
}

/// "0.10.0" > "0.9.3": confronto numerico, suffissi ignorati.
fn newer(candidate: &str, current: &str) -> bool {
    let parts = |v: &str| -> Vec<u64> {
        v.trim_start_matches('v').split(['-', '+']).next().unwrap_or("").split('.').map(|n| n.parse().unwrap_or(0)).collect()
    };
    let (a, b) = (parts(candidate), parts(current));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (a.get(i).copied().unwrap_or(0), b.get(i).copied().unwrap_or(0));
        if x != y {
            return x > y;
        }
    }
    false
}

/// Solo cifre, punti e trattini nel nome del file temporaneo.
fn safe(version: &str) -> String {
    version.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '-').collect()
}

#[cfg(windows)]
fn launch(file: &std::path::Path) -> Result<(), String> {
    // Opzioni dell'installer NSIS di Tauri: /P passiva (solo avanzamento), /UPDATE aggiornamento, /R riapre l'app.
    std::process::Command::new(file)
        .args(["/P", "/UPDATE", "/R"])
        .spawn()
        .map(|_| ())
        .map_err(|e| crate::lang::pick(format!("Avvio dell'installer non riuscito: {e}"), format!("Starting the installer failed: {e}")))
}

#[cfg(not(windows))]
fn launch(_file: &std::path::Path) -> Result<(), String> {
    Err("Aggiornamento automatico disponibile solo su Windows.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versions() {
        assert!(newer("0.10.0", "0.9.9"));
        assert!(newer("1.0.0", "0.99.0"));
        assert!(!newer("0.2.0", "0.2.0"));
        assert!(!newer("0.1.9", "0.2.0"));
        assert!(newer("v0.2.1", "0.2.0"));
    }

    #[test]
    fn safe_names() {
        assert_eq!(safe("0.2.0/../x"), "0.2.0..x");
    }

    #[test]
    fn rejects_without_key_or_bad_hash() {
        // Con la chiave non configurata o un hash diverso non si installa nulla.
        assert!(verify(b"dati", "0.2.0", &"0".repeat(64), "AAAA").is_err());
    }
}
