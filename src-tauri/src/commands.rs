use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

use crate::sandbox::{relative, resolve};

/// Dimensione massima di un file leggibile come testo.
const MAX_READ: u64 = 2 * 1024 * 1024;
/// Numero massimo di voci restituite da un elenco ricorsivo.
const MAX_ENTRIES: usize = 5000;
/// Cartelle saltate negli elenchi ricorsivi e nelle ricerche.
pub(crate) const IGNORED_DIRS: &[&str] = &[".git", "node_modules", "target", ".venv", "__pycache__", "dist", "build"];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    path: String,
    is_dir: bool,
    size: u64,
}

#[derive(Serialize)]
pub struct SearchHit {
    path: String,
    line: usize,
    text: String,
}

#[derive(Serialize)]
pub struct AgentsFile {
    path: String,
    content: String,
}

/// Cartella dati dell'app: `%APPDATA%\Hexagon` su Windows,
/// `~/Library/Application Support/Hexagon` su macOS, `~/.local/share/Hexagon` su Linux.
/// I dati del vecchio nome (`Harness`) vengono spostati la prima volta.
pub(crate) fn data_root(app: &AppHandle) -> Result<PathBuf, String> {
    let _guard = crate::backup::root_guard();
    // Solo nelle build di debug: cartella dati separata per le prove, senza toccare quella vera.
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("HEXAGON_DATA_DIR").filter(|d| !d.is_empty()) {
        let dir = PathBuf::from(dir);
        crate::backup::recover_missing(&dir)?;
        fs::create_dir_all(&dir).map_err(|e| format!("Impossibile creare {}: {e}", dir.display()))?;
        return Ok(dir);
    }
    let base = app.path().data_dir().map_err(|e| e.to_string())?;
    let dir = base.join("Hexagon");
    crate::backup::recover_missing(&dir)?;
    let old = base.join("Harness");
    if !dir.exists() && old.is_dir() {
        let _ = fs::rename(&old, &dir);
    }
    fs::create_dir_all(&dir).map_err(|e| format!("Impossibile creare {}: {e}", dir.display()))?;
    Ok(dir)
}

/// `root` assente indica la cartella dati dell'app; altrimenti è la cartella di lavoro.
fn root_of(app: &AppHandle, root: Option<String>) -> Result<PathBuf, String> {
    let dir = match root {
        Some(r) if !r.is_empty() => PathBuf::from(r),
        _ => data_root(app)?,
    };
    dir.canonicalize()
        .map_err(|e| crate::lang::pick(format!("Cartella non trovata ({}): {e}", dir.display()), format!("Folder not found ({}): {e}", dir.display())))
}

fn ignored(name: &str) -> bool {
    IGNORED_DIRS.contains(&name)
}

fn read_text(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > MAX_READ {
        return Err(crate::lang::pick(format!("File troppo grande ({} KB, massimo {} KB)", meta.len() / 1024, MAX_READ / 1024), format!("File too large ({} KB, maximum {} KB)", meta.len() / 1024, MAX_READ / 1024)));
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    let text = String::from_utf8(bytes).map_err(|_| crate::lang::tr("Il file non è testo (UTF-8)", "The file is not text (UTF-8)"))?;
    // Il BOM UTF-8 (frequente nei file creati su Windows) non fa parte del contenuto.
    Ok(text.strip_prefix('\u{FEFF}').map(str::to_string).unwrap_or(text))
}

fn walk(root: &Path, dir: &Path, recursive: bool, out: &mut Vec<Entry>) -> Result<(), String> {
    let mut items: Vec<_> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .collect();
    items.sort_by_key(|e| e.file_name());
    for item in items {
        if out.len() >= MAX_ENTRIES {
            break;
        }
        let Ok(meta) = item.metadata() else { continue };
        let name = item.file_name().to_string_lossy().into_owned();
        let path = item.path();
        out.push(Entry {
            name: name.clone(),
            path: relative(root, &path),
            is_dir: meta.is_dir(),
            size: if meta.is_dir() { 0 } else { meta.len() },
        });
        // I link simbolici non vengono seguiti negli elenchi ricorsivi; le sottocartelle
        // illeggibili (permessi) vengono saltate senza far fallire tutto l'elenco.
        if recursive && meta.is_dir() && !item.file_type().map(|t| t.is_symlink()).unwrap_or(true) && !ignored(&name) {
            let _ = walk(root, &path, true, out);
        }
    }
    Ok(())
}

/// config.json contiene la chiave API: su macOS e Linux lo legge solo l'utente.
#[cfg(unix)]
fn restrict_to_user(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
}

/// Su Windows %APPDATA% è già riservato all'utente.
#[cfg(not(unix))]
fn restrict_to_user(_path: &Path) {}

fn copy_dir(src: &Path, dest: &Path) -> Result<(), String> {
    fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    for item in fs::read_dir(src).map_err(|e| e.to_string())? {
        let item = item.map_err(|e| e.to_string())?;
        let kind = item.file_type().map_err(|e| e.to_string())?;
        let target = dest.join(item.file_name());
        if kind.is_symlink() {
            continue;
        } else if kind.is_dir() {
            copy_dir(&item.path(), &target)?;
        } else {
            fs::copy(item.path(), &target).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn data_dir(app: AppHandle) -> Result<String, String> {
    Ok(data_root(&app)?.to_string_lossy().into_owned())
}

/// Apre nel file manager la cartella dati o una sua sottocartella (es. una knowledge).
#[tauri::command]
pub async fn open_data_dir(app: AppHandle, path: Option<String>) -> Result<(), String> {
    let _guard = crate::backup::writing()?;
    let root = data_root(&app)?;
    let dir = resolve(&root, path.as_deref().unwrap_or(""))?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let dir = PathBuf::from(dir.to_string_lossy().trim_start_matches(r"\\?\"));
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

/// Apre config.json con il programma predefinito. Solo questo file, come per MEMORY.md.
#[tauri::command]
pub async fn open_config(app: AppHandle) -> Result<(), String> {
    let file = resolve(&data_root(&app)?, "config.json")?;
    if !file.exists() {
        return Err(crate::lang::tr("config.json non esiste ancora", "config.json does not exist yet"));
    }
    open_text_file(&app, &file)
}

/// Apre un file di testo con il programma predefinito. Se non ce n'è uno, su Windows usa il Blocco note;
/// come ultima possibilità mostra il file nel file manager.
fn open_text_file(app: &AppHandle, file: &Path) -> Result<(), String> {
    let file = PathBuf::from(file.to_string_lossy().trim_start_matches(r"\\?\"));
    if app.opener().open_path(file.to_string_lossy(), None::<&str>).is_ok() {
        return Ok(());
    }
    #[cfg(windows)]
    if std::process::Command::new("notepad.exe").arg(&file).spawn().is_ok() {
        return Ok(());
    }
    app.opener().reveal_item_in_dir(file).map_err(|e| e.to_string())
}

/// Apre MEMORY.md (cartella di lavoro o, senza `root`, cartella dati) con il programma predefinito,
/// oppure lo mostra in Esplora file (`reveal`). Solo questo file: il percorso non arriva dal modello.
#[tauri::command]
pub async fn memory_open(app: AppHandle, root: Option<String>, reveal: bool) -> Result<(), String> {
    let root = root_of(&app, root)?;
    let file = resolve(&root, "MEMORY.md")?;
    let clean = |p: &Path| PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\"));
    if reveal {
        // File non ancora creato: si mostra la cartella.
        let target = if file.exists() { clean(&file) } else { clean(&root) };
        return app.opener().reveal_item_in_dir(target).map_err(|e| e.to_string());
    }
    if !file.exists() {
        return Err(crate::lang::tr("MEMORY.md non esiste ancora", "MEMORY.md does not exist yet"));
    }
    open_text_file(&app, &file)
}

#[tauri::command]
pub async fn fs_list(app: AppHandle, root: Option<String>, path: String, recursive: bool) -> Result<Vec<Entry>, String> {
    let root = root_of(&app, root)?;
    let dir = resolve(&root, &path)?;
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    walk(&root, &dir, recursive, &mut out)?;
    Ok(out)
}

/// Restituisce `None` se il file non esiste.
#[tauri::command]
pub async fn fs_read(app: AppHandle, root: Option<String>, path: String) -> Result<Option<String>, String> {
    let root = root_of(&app, root)?;
    let file = resolve(&root, &path)?;
    if !file.exists() {
        return Ok(None);
    }
    if file.is_dir() {
        return Err(crate::lang::pick(format!("«{path}» è una cartella"), format!("\"{path}\" is a folder")));
    }
    read_text(&file).map(Some)
}

/// Massimo letto come binario (immagini allegate o restituite dagli strumenti).
const MAX_BYTES: u64 = 20 * 1024 * 1024;

/// Legge un file binario e lo restituisce così com'è (immagini).
#[tauri::command]
pub async fn fs_read_bytes(app: AppHandle, root: Option<String>, path: String) -> Result<tauri::ipc::Response, String> {
    let root = root_of(&app, root)?;
    let file = resolve(&root, &path)?;
    let meta = fs::metadata(&file).map_err(|_| crate::lang::pick(format!("File non trovato: {path}"), format!("File not found: {path}")))?;
    if meta.is_dir() {
        return Err(crate::lang::pick(format!("«{path}» è una cartella"), format!("\"{path}\" is a folder")));
    }
    if meta.len() > MAX_BYTES {
        return Err(crate::lang::pick(format!("«{path}» è troppo grande ({} MB, massimo 20 MB)", meta.len() / 1024 / 1024), format!("\"{path}\" is too large ({} MB, maximum 20 MB)", meta.len() / 1024 / 1024)));
    }
    Ok(tauri::ipc::Response::new(fs::read(&file).map_err(|e| e.to_string())?))
}

/// Scrive in modo atomico: prima un file temporaneo, poi la sostituzione.
#[tauri::command]
pub async fn fs_write(app: AppHandle, root: Option<String>, path: String, content: String) -> Result<(), String> {
    let _guard = crate::backup::writing()?;
    let is_config = root.as_deref().unwrap_or("").is_empty()
        && (path == "config.json" || path.starts_with("config.backup-"));
    let root = root_of(&app, root)?;
    let file = resolve(&root, &path)?;
    if file == root || file.is_dir() {
        return Err(crate::lang::pick(format!("«{path}» è una cartella"), format!("\"{path}\" is a folder")));
    }
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut tmp = file.clone().into_os_string();
    tmp.push(".harness-tmp");
    let tmp = PathBuf::from(tmp);
    fs::write(&tmp, content).map_err(|e| e.to_string())?;
    if is_config {
        restrict_to_user(&tmp);
    }
    fs::rename(&tmp, &file).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

/// Decodifica un percorso passato in un header (che ammette solo ASCII) con encodeURIComponent.
fn percent_decode(s: &str) -> Result<String, String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).map_err(|e| e.to_string())?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| crate::lang::tr("Percorso non valido", "Invalid path"))?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| crate::lang::tr("Percorso non valido", "Invalid path"))
}

/// Salva un file binario nella cartella dati (usato per i file originali della knowledge).
/// Il contenuto arriva come corpo grezzo della richiesta, il percorso nell'header `path`.
#[tauri::command]
pub async fn data_write_bytes(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let _guard = crate::backup::writing()?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(crate::lang::tr("Contenuto del file non valido", "Invalid file content"));
    };
    let encoded = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .ok_or("Percorso mancante")?;
    let path = percent_decode(encoded)?;
    let root = data_root(&app)?.canonicalize().map_err(|e| e.to_string())?;
    let file = resolve(&root, &path)?;
    if file == root || file.is_dir() {
        return Err(crate::lang::pick(format!("«{path}» è una cartella"), format!("\"{path}\" is a folder")));
    }
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&file, bytes).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn fs_delete(app: AppHandle, root: Option<String>, path: String) -> Result<(), String> {
    let _guard = crate::backup::writing()?;
    let root = root_of(&app, root)?;
    let target = resolve(&root, &path)?;
    if target == root {
        return Err(crate::lang::tr("Non è possibile eliminare la cartella principale", "The main folder cannot be deleted"));
    }
    if !target.exists() {
        return Ok(());
    }
    if target.is_dir() {
        fs::remove_dir_all(&target).map_err(|e| e.to_string())
    } else {
        fs::remove_file(&target).map_err(|e| e.to_string())
    }
}

/// Cerca un testo (senza distinguere maiuscole) nei file di testo della cartella.
#[tauri::command]
pub async fn fs_search(app: AppHandle, root: Option<String>, query: String, limit: usize) -> Result<Vec<SearchHit>, String> {
    let root = root_of(&app, root)?;
    let needle = query.to_lowercase();
    if needle.trim().is_empty() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    walk(&root, &root, true, &mut entries)?;
    let mut hits = Vec::new();
    for entry in entries.iter().filter(|e| !e.is_dir && e.size <= 1024 * 1024) {
        let Ok(text) = fs::read_to_string(root.join(&entry.path)) else { continue };
        for (i, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(&needle) {
                let text: String = line.trim().chars().take(240).collect();
                hits.push(SearchHit { path: entry.path.clone(), line: i + 1, text });
                if hits.len() >= limit {
                    return Ok(hits);
                }
            }
        }
    }
    Ok(hits)
}

/// Raccoglie i file AGENTS.md dalla cartella di lavoro verso la radice del disco.
/// L'ordine va dal più lontano al più vicino: l'ultimo ha la precedenza.
#[tauri::command]
pub async fn find_agents_md(root: String) -> Result<Vec<AgentsFile>, String> {
    let start = PathBuf::from(&root)
        .canonicalize()
        .map_err(|e| crate::lang::pick(format!("Cartella non trovata ({root}): {e}"), format!("Folder not found ({root}): {e}")))?;
    let mut found = Vec::new();
    let mut dir = Some(start.as_path());
    while let Some(d) = dir {
        let file = d.join("AGENTS.md");
        if file.is_file() {
            if let Ok(content) = read_text(&file) {
                let path = file.to_string_lossy().trim_start_matches(r"\\?\").to_string();
                found.push(AgentsFile { path, content });
            }
        }
        dir = d.parent();
    }
    found.reverse();
    Ok(found)
}

/// Copia una skill (cartella con SKILL.md) dentro `skills/` della cartella dati.
#[tauri::command]
pub async fn skill_install(app: AppHandle, src: String) -> Result<String, String> {
    let _guard = crate::backup::writing()?;
    let skills = data_root(&app)?.join("skills");
    install_skill(Path::new(&src), &skills)
}

/// La versione già installata si sostituisce solo a copia riuscita. La cartella scelta può stare dentro
/// `skills/`, anche essere la skill installata: eliminare prima la destinazione cancellerebbe l'originale.
fn install_skill(src: &Path, skills: &Path) -> Result<String, String> {
    let src = src.canonicalize().map_err(|e| crate::lang::pick(format!("Cartella non trovata: {e}"), format!("Folder not found: {e}")))?;
    if !src.join("SKILL.md").is_file() {
        return Err(crate::lang::tr("La cartella non contiene un file SKILL.md", "The folder does not contain a SKILL.md file"));
    }
    let name = src
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or("Nome della cartella non valido")?;
    fs::create_dir_all(skills).map_err(|e| e.to_string())?;
    let skills = skills.canonicalize().map_err(|e| e.to_string())?;
    let dest = resolve(&skills, &name)?;
    if src == dest {
        return Ok(name);
    }
    // La copia finirebbe dentro ciò che sta copiando, senza mai terminare.
    if skills.starts_with(&src) {
        return Err(crate::lang::tr("La cartella contiene quella delle skill: scegli solo la cartella della skill.", "The folder contains the skills folder: choose only the skill's folder."));
    }
    // Fuori da `skills/`, così una copia a metà non compare fra le skill.
    let staging = skills.with_file_name(".skill-install");
    let backup = skills.with_file_name(".skill-backup");
    for old in [&staging, &backup] {
        if old.exists() {
            fs::remove_dir_all(old).map_err(|e| e.to_string())?;
        }
    }
    if let Err(e) = copy_dir(&src, &staging) {
        let _ = fs::remove_dir_all(&staging);
        return Err(e);
    }
    let replacing = dest.exists();
    if replacing {
        if let Err(e) = fs::rename(&dest, &backup) {
            let _ = fs::remove_dir_all(&staging);
            return Err(crate::lang::pick(format!("Impossibile sostituire la skill installata: {e}"), format!("Cannot replace the installed skill: {e}")));
        }
    }
    if let Err(e) = fs::rename(&staging, &dest) {
        if replacing {
            let _ = fs::rename(&backup, &dest);
        }
        let _ = fs::remove_dir_all(&staging);
        return Err(e.to_string());
    }
    let _ = fs::remove_dir_all(&backup);
    Ok(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skill(dir: &Path, text: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("SKILL.md"), text).unwrap();
    }

    fn read(dir: &Path) -> String {
        fs::read_to_string(dir.join("SKILL.md")).unwrap()
    }

    #[test]
    fn installa_e_sostituisce_una_skill() {
        let tmp = tempfile::tempdir().unwrap();
        let (src, skills) = (tmp.path().join("origine/prova"), tmp.path().join("dati/skills"));
        skill(&src, "uno");
        fs::write(src.join("vecchio.txt"), "x").unwrap();
        assert_eq!(install_skill(&src, &skills).unwrap(), "prova");
        fs::remove_file(src.join("vecchio.txt")).unwrap();
        skill(&src, "due");
        install_skill(&src, &skills).unwrap();
        assert_eq!(read(&skills.join("prova")), "due");
        assert!(!skills.join("prova/vecchio.txt").exists());
        assert_eq!(fs::read_dir(tmp.path().join("dati")).unwrap().count(), 1);
    }

    #[test]
    fn reinstallare_la_skill_da_se_stessa_non_la_cancella() {
        let tmp = tempfile::tempdir().unwrap();
        let skills = tmp.path().join("skills");
        skill(&skills.join("prova"), "uno");
        assert_eq!(install_skill(&skills.join("prova"), &skills).unwrap(), "prova");
        assert_eq!(read(&skills.join("prova")), "uno");
    }

    #[test]
    fn installa_da_una_sottocartella_della_skill_installata() {
        let tmp = tempfile::tempdir().unwrap();
        let skills = tmp.path().join("skills");
        skill(&skills.join("prova"), "fuori");
        skill(&skills.join("prova/prova"), "dentro");
        install_skill(&skills.join("prova/prova"), &skills).unwrap();
        assert_eq!(read(&skills.join("prova")), "dentro");
    }

    #[test]
    fn rifiuta_una_cartella_che_contiene_le_skill() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("dati");
        skill(&src, "uno");
        assert!(install_skill(&src, &src.join("skills")).is_err());
        assert_eq!(read(&src), "uno");
    }
}

/// Lingua scelta nell'interfaccia ("it" o "en"): i messaggi di Rust la seguono.
#[tauri::command]
pub fn set_lang(lang: String) {
    crate::lang::set(&lang);
}
