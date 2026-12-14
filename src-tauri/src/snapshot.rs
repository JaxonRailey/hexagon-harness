//! Istantanee della cartella di lavoro prese prima dei comandi da terminale, per poterne annullare gli effetti.
//! Si copiano i file (escluse le cartelle pesanti come node_modules e i file oltre 5 MB) nella cartella dati
//! dell'app: `snapshots/<chat>/<id>/files/…` più un `manifest.json` con l'elenco.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::commands::{data_root, IGNORED_DIRS};
use crate::sandbox::{relative, resolve};
mod checkpoint;

/// File più grandi non si copiano (e al ripristino restano come sono).
const MAX_FILE: u64 = 5 * 1024 * 1024;
/// Oltre questo totale l'istantanea non si prende: il comando non sarà annullabile.
const MAX_TOTAL: u64 = 200 * 1024 * 1024;

#[derive(Serialize, Deserialize, Default)]
struct Manifest {
    /// File copiati, con percorso relativo.
    files: Vec<String>,
    /// File troppo grandi: non copiati, non toccati al ripristino.
    skipped: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotInfo {
    complete: bool,
    files: usize,
    bytes: u64,
    skipped: usize,
}

#[derive(Serialize, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    /// File riportati al contenuto dell'istantanea (modificati o eliminati dopo).
    pub restored: Vec<String>,
    /// File creati dopo l'istantanea, da eliminare.
    pub deleted: Vec<String>,
}

fn safe_id(id: &str) -> Result<&str, String> {
    if !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(id)
    } else {
        Err(crate::lang::pick(format!("Identificativo non valido: {id}"), format!("Invalid identifier: {id}")))
    }
}

fn snapshot_dir(app: &AppHandle, chat: &str, id: &str) -> Result<PathBuf, String> {
    Ok(data_root(app)?.join("snapshots").join(safe_id(chat)?).join(safe_id(id)?))
}

/// Tutti i file della cartella (relativi), escluse le cartelle ignorate e i link simbolici.
fn walk(root: &Path, dir: &Path, out: &mut Vec<(String, u64)>) -> std::io::Result<()> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let path = entry.path();
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if entry.metadata()?.file_attributes() & 0x400 != 0 { continue; }
        }
        if kind.is_symlink() {
            continue;
        }
        if kind.is_dir() {
            if !IGNORED_DIRS.contains(&entry.file_name().to_string_lossy().as_ref()) {
                walk(root, &path, out)?;
            }
        } else if kind.is_file() {
            out.push((relative(root, &path), entry.metadata()?.len()));
        }
    }
    Ok(())
}

/// Copia la cartella `root` in `dest`. Se supera il limite non lascia nulla e restituisce `complete: false`.
pub fn create(root: &Path, dest: &Path) -> Result<SnapshotInfo, String> {
    let root = root.canonicalize().map_err(|e| crate::lang::pick(format!("Cartella non trovata: {e}"), format!("Folder not found: {e}")))?;
    let mut all = Vec::new();
    walk(&root, &root, &mut all).map_err(|e| e.to_string())?;
    let mut manifest = Manifest::default();
    let mut bytes = 0u64;
    for (rel, size) in &all {
        if *size > MAX_FILE {
            manifest.skipped.push(rel.clone());
            continue;
        }
        bytes += size;
        if bytes > MAX_TOTAL {
            let _ = fs::remove_dir_all(dest);
            return Ok(SnapshotInfo { complete: false, files: 0, bytes, skipped: manifest.skipped.len() });
        }
        let source = resolve(&root, rel)?;
        if relative(&root, &source) != *rel {
            return Err(crate::lang::tr("Percorso ambiguo", "Ambiguous path"));
        }
        let target = dest.join("files").join(rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::copy(source, &target).map_err(|e| crate::lang::pick(format!("Copia di {rel} non riuscita: {e}"), format!("Copying {rel} failed: {e}")))?;
        manifest.files.push(rel.clone());
    }
    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    let json = serde_json::to_string(&manifest).map_err(|e| e.to_string())?;
    fs::write(dest.join("manifest.json"), json).map_err(|e| e.to_string())?;
    Ok(SnapshotInfo { complete: true, files: manifest.files.len(), bytes, skipped: manifest.skipped.len() })
}

/// Riporta `root` allo stato dell'istantanea. Con `dry_run` calcola solo cosa cambierebbe.
pub fn restore(root: &Path, src: &Path, dry_run: bool) -> Result<RestoreReport, String> {
    let root = root.canonicalize().map_err(|e| crate::lang::pick(format!("Cartella non trovata: {e}"), format!("Folder not found: {e}")))?;
    let text = fs::read_to_string(src.join("manifest.json")).map_err(|_| crate::lang::tr("Istantanea non trovata", "Snapshot not found"))?;
    let manifest: Manifest = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    let mut report = RestoreReport::default();

    for rel in &manifest.files {
        let saved = src.join("files").join(rel);
        let target = resolve(&root, rel)?;
        let same = fs::read(&target).ok() == fs::read(&saved).ok();
        if same {
            continue;
        }
        report.restored.push(rel.clone());
        if !dry_run {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::copy(&saved, &target).map_err(|e| crate::lang::pick(format!("Ripristino di {rel} non riuscito: {e}"), format!("Restoring {rel} failed: {e}")))?;
        }
    }

    let mut now = Vec::new();
    walk(&root, &root, &mut now).map_err(|e| e.to_string())?;
    for (rel, _) in now {
        if manifest.files.contains(&rel) || manifest.skipped.contains(&rel) {
            continue;
        }
        report.deleted.push(rel.clone());
        if !dry_run {
            fs::remove_file(resolve(&root, &rel)?).map_err(|e| crate::lang::pick(format!("Eliminazione di {rel} non riuscita: {e}"), format!("Deleting {rel} failed: {e}")))?;
        }
    }
    report.restored.sort();
    report.deleted.sort();
    Ok(report)
}

#[tauri::command]
pub async fn checkpoint_files(
    app: AppHandle, root: String, chat: String, id: String,
    selected: Option<Vec<checkpoint::Difference>>, partial: bool,
) -> Result<Vec<checkpoint::Difference>, String> {
    let _guard = crate::backup::writing()?;
    let src = snapshot_dir(&app, &chat, &id)?.canonicalize().map_err(|e| e.to_string())?;
    checkpoint::files(Path::new(&root), &src, selected, partial)
}

#[tauri::command]
pub async fn snapshot_create(app: AppHandle, root: String, chat: String, id: String) -> Result<SnapshotInfo, String> {
    let _guard = crate::backup::writing()?;
    let dest = snapshot_dir(&app, &chat, &id)?;
    if data_root(&app)?.canonicalize().map_err(|e| e.to_string())?.starts_with(Path::new(&root).canonicalize().map_err(|e| e.to_string())?) {
        return Err(crate::lang::tr("La cartella include i dati di Hexagon.", "The folder includes Hexagon data."));
    }
    create(Path::new(&root), &dest)
}

#[tauri::command]
pub async fn snapshot_restore(app: AppHandle, root: String, chat: String, id: String, dry_run: bool) -> Result<RestoreReport, String> {
    let _guard = crate::backup::writing()?;
    let src = snapshot_dir(&app, &chat, &id)?;
    restore(Path::new(&root), &src, dry_run)
}

#[tauri::command]
pub async fn snapshot_delete(app: AppHandle, chat: String, id: String) -> Result<(), String> {
    let _guard = crate::backup::writing()?;
    let dir = snapshot_dir(&app, &chat, &id)?;
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ripristina_modifiche_eliminazioni_e_file_nuovi() {
        let work = tempfile::tempdir().unwrap();
        let store = tempfile::tempdir().unwrap();
        let root = work.path();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("node_modules/pacchetto")).unwrap();
        fs::write(root.join("src/a.txt"), "uno").unwrap();
        fs::write(root.join("b.txt"), "due").unwrap();
        fs::write(root.join("node_modules/pacchetto/index.js"), "x").unwrap();
        let dest = store.path().join("snap");

        let info = create(root, &dest).unwrap();
        assert!(info.complete);
        assert_eq!(info.files, 2, "node_modules escluso");

        // Quello che potrebbe fare un comando: modifica, elimina, crea (anche in node_modules).
        fs::write(root.join("src/a.txt"), "cambiato").unwrap();
        fs::remove_file(root.join("b.txt")).unwrap();
        fs::write(root.join("src/nuovo.txt"), "nuovo").unwrap();
        fs::write(root.join("node_modules/pacchetto/altro.js"), "y").unwrap();

        let plan = restore(root, &dest, true).unwrap();
        assert_eq!(plan.restored, vec!["b.txt", "src/a.txt"]);
        assert_eq!(plan.deleted, vec!["src/nuovo.txt"]);
        assert_eq!(fs::read_to_string(root.join("src/a.txt")).unwrap(), "cambiato", "la prova non cambia nulla");

        restore(root, &dest, false).unwrap();
        assert_eq!(fs::read_to_string(root.join("src/a.txt")).unwrap(), "uno");
        assert_eq!(fs::read_to_string(root.join("b.txt")).unwrap(), "due");
        assert!(!root.join("src/nuovo.txt").exists());
        assert!(root.join("node_modules/pacchetto/altro.js").exists(), "le cartelle escluse non si toccano");
        assert_eq!(restore(root, &dest, true).unwrap(), RestoreReport::default());
    }

    #[test]
    fn i_file_grandi_non_si_copiano_e_non_si_eliminano() {
        let work = tempfile::tempdir().unwrap();
        let store = tempfile::tempdir().unwrap();
        let root = work.path();
        fs::write(root.join("grande.bin"), vec![0u8; (MAX_FILE + 1) as usize]).unwrap();
        let dest = store.path().join("snap");
        let info = create(root, &dest).unwrap();
        assert_eq!(info.files, 0);
        assert!(restore(root, &dest, true).unwrap().deleted.is_empty());
    }

    #[test]
    fn rifiuta_identificativi_strani() {
        assert!(safe_id("abc-123_x").is_ok());
        assert!(safe_id("../fuori").is_err());
        assert!(safe_id("").is_err());
    }
}
