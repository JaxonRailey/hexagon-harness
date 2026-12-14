//! Copie locali dei dati dell'app. Nessun percorso di ripristino arriva dalla WebView.
use crate::{commands::data_root, lang::tr, sandbox::resolve};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, RwLock, RwLockReadGuard};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

// Le normali scritture possono procedere in parallelo. Durante un cambio di versione
// o un ripristino restano sospese e, dopo il commit, non ripartono con dati obsoleti.
static WRITES: RwLock<bool> = RwLock::new(false);
static ROOT: Mutex<()> = Mutex::new(());

pub fn root_guard() -> MutexGuard<'static, ()> {
    ROOT.lock().unwrap_or_else(|e| e.into_inner())
}

fn busy() -> String {
    tr(
        "Operazione sui dati già in corso.",
        "Another data operation is in progress.",
    )
}

pub fn writing() -> Result<RwLockReadGuard<'static, bool>, String> {
    let guard = WRITES.read().map_err(|_| busy())?;
    if *guard {
        return Err(busy());
    }
    Ok(guard)
}

fn exclusive(restarting: bool, action: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    let mut guard = WRITES.write().map_err(|_| busy())?;
    if *guard {
        return Err(busy());
    }
    action()?;
    *guard = restarting;
    Ok(())
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct Backup {
    id: String,
    version: String,
    kind: String,
    bytes: u64,
    files: u64,
    digest: String,
}

fn invalid() -> String {
    tr(
        "Backup incompleto o modificato.",
        "Incomplete or modified backup.",
    )
}

fn error(e: io::Error) -> String {
    e.to_string()
}

fn plain(path: &Path) -> Result<fs::Metadata, String> {
    let meta = fs::symlink_metadata(path).map_err(error)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return Err(invalid());
        }
    }
    if !meta.is_dir() && !meta.is_file() {
        return Err(tr(
            "Link o file speciale nei dati. Copia interrotta.",
            "Link or special file in data. Copy stopped.",
        ));
    }
    Ok(meta)
}

fn location(root: &Path) -> Result<PathBuf, String> {
    let mut name = root.file_name().ok_or_else(invalid)?.to_owned();
    name.push("-backups");
    Ok(root.with_file_name(name))
}

fn folder(root: &Path) -> Result<PathBuf, String> {
    let dir = location(root)?;
    if !dir.try_exists().map_err(error)? {
        let builder = &mut fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.create(&dir).map_err(error)?;
    }
    if !plain(&dir)?.is_dir() {
        return Err(invalid());
    }
    dir.canonicalize().map_err(error)
}

fn valid_id(id: &str) -> bool {
    id.len() == 13 && id.bytes().all(|c| c.is_ascii_digit())
}

fn read_info(dir: &Path) -> Result<Backup, String> {
    if !plain(dir)?.is_dir() || !plain(&dir.join("manifest.json"))?.is_file() {
        return Err(invalid());
    }
    let info: Backup =
        serde_json::from_reader(File::open(dir.join("manifest.json")).map_err(error)?)
            .map_err(|_| invalid())?;
    if !valid_id(&info.id) {
        return Err(invalid());
    }
    Ok(info)
}

fn list(base: &Path) -> Result<Vec<Backup>, String> {
    let mut result = Vec::new();
    for entry in fs::read_dir(base).map_err(error)? {
        let entry = entry.map_err(error)?;
        let name = entry.file_name();
        let id = name.to_string_lossy();
        if !valid_id(&id) {
            continue;
        }
        if let Ok(info) = read_info(&entry.path()) {
            if info.id == id && plain(&entry.path().join("data")).is_ok_and(|m| m.is_dir()) {
                result.push(info);
            }
        }
    }
    result.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(result)
}

// Visita ordinata. Il digest include nomi, tipi, lunghezze e contenuti, anche per file binari.
// L'elenco dei percorsi viene sempre dal filesystem, mai da un manifesto importato.
#[derive(Default)]
struct Tree {
    hash: Sha256,
    bytes: u64,
    files: u64,
}

impl Tree {
    fn walk(&mut self, root: &Path, rel: &Path, dest: Option<&Path>) -> Result<(), String> {
        let from = root.join(rel);
        let mut entries = fs::read_dir(&from)
            .map_err(error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(error)?;
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            let path = rel.join(entry.file_name());
            let name = path.to_str().ok_or_else(invalid)?;
            let meta = plain(&entry.path())?;
            let src = resolve(root, name)?;
            if src != entry.path() {
                return Err(invalid());
            }
            let target = dest.map(|d| resolve(d, name)).transpose()?;
            self.hash.update([u8::from(meta.is_dir())]);
            self.hash.update((name.len() as u64).to_le_bytes());
            self.hash.update(name.as_bytes());
            if meta.is_dir() {
                if let Some(target) = &target {
                    fs::create_dir(target).map_err(error)?;
                }
                self.walk(root, &path, dest)?;
            } else {
                self.files += 1;
                self.bytes += meta.len();
                self.hash.update(meta.len().to_le_bytes());
                let mut file = File::open(src).map_err(error)?;
                if let Some(target) = target {
                    let mut out = File::create_new(target).map_err(error)?;
                    let mut buf = vec![0; 65536];
                    loop {
                        use std::io::Read;
                        let n = file.read(&mut buf).map_err(error)?;
                        if n == 0 {
                            break;
                        }
                        out.write_all(&buf[..n]).map_err(error)?;
                        self.hash.update(&buf[..n]);
                    }
                    out.set_permissions(meta.permissions()).map_err(error)?;
                    out.sync_all().map_err(error)?;
                } else {
                    io::copy(&mut file, &mut self.hash).map_err(error)?;
                }
            }
        }
        Ok(())
    }
}

fn scan(src: &Path, dest: Option<&Path>) -> Result<(String, u64, u64), String> {
    if !plain(src)?.is_dir() {
        return Err(invalid());
    }
    let src = src.canonicalize().map_err(error)?;
    let dest = dest.map(Path::canonicalize).transpose().map_err(error)?;
    let mut tree = Tree::default();
    tree.walk(&src, Path::new(""), dest.as_deref())?;
    Ok((
        format!("{:x}", tree.hash.finalize()),
        tree.bytes,
        tree.files,
    ))
}

fn verified_copy(src: &Path, dest: &Path) -> Result<(String, u64, u64), String> {
    fs::create_dir(dest).map_err(error)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dest, fs::Permissions::from_mode(0o700)).map_err(error)?;
    }
    let original = scan(src, Some(dest))?;
    if original != scan(dest, None)? {
        return Err(invalid());
    }
    Ok(original)
}

fn manifest(
    base: &Path,
    stage: &Path,
    version: &str,
    kind: &str,
    stats: (String, u64, u64),
) -> Result<PathBuf, String> {
    let mut now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| invalid())?
        .as_millis();
    while base.join(now.to_string()).try_exists().map_err(error)? {
        now += 1;
    }
    let id = now.to_string();
    let dest = base.join(&id);
    let (digest, bytes, files) = stats;
    let info = Backup {
        id,
        version: version.into(),
        kind: kind.into(),
        digest,
        bytes,
        files,
    };
    let mut file = File::create_new(stage.join("manifest.json")).map_err(error)?;
    serde_json::to_writer(&mut file, &info).map_err(|_| invalid())?;
    file.sync_all().map_err(error)?;
    if read_info(stage)? != info {
        return Err(invalid());
    }
    Ok(dest)
}

fn create(root: &Path, version: &str, kind: &str) -> Result<(), String> {
    let base = folder(root)?;
    let stage = tempfile::tempdir_in(&base).map_err(error)?;
    let stats = verified_copy(root, &stage.path().join("data"))?;
    let dest = manifest(&base, stage.path(), version, kind, stats)?;
    fs::rename(stage.path(), dest).map_err(error)
}

// Il cambio di cartella è l'unico tratto in cui la radice può essere assente.
// Un arresto fra le due rinomine deve recuperare la vecchia cartella prima di crearne una vuota.
pub fn recover_missing(root: &Path) -> Result<(), String> {
    if root.try_exists().map_err(error)? {
        return Ok(());
    }
    let base = location(root)?;
    if !base.try_exists().map_err(error)? {
        return Ok(());
    }
    plain(&base)?;
    let swap = base.join(".swap");
    if swap.try_exists().map_err(error)? {
        let info = read_info(&swap)?;
        let old = swap.join("data");
        if scan(&old, None)?.0 != info.digest {
            return Err(invalid());
        }
        fs::rename(old, root).map_err(error)?;
        fs::remove_file(swap.join("manifest.json")).map_err(error)?;
        fs::remove_dir(swap).map_err(error)?;
    }
    Ok(())
}

fn finish_swap(base: &Path) -> Result<(), String> {
    let swap = base.join(".swap");
    if !swap.try_exists().map_err(error)? {
        return Ok(());
    }
    let info = read_info(&swap)?;
    let dest = base.join(info.id);
    if dest.try_exists().map_err(error)? {
        return Err(invalid());
    }
    if swap.join("data").try_exists().map_err(error)? {
        fs::rename(swap, dest).map_err(error)
    } else {
        fs::remove_file(swap.join("manifest.json")).map_err(error)?;
        fs::remove_dir(swap).map_err(error)
    }
}

fn restore(root: &Path, id: &str, version: &str) -> Result<(), String> {
    if !valid_id(id) {
        return Err(invalid());
    }
    let base = folder(root)?;
    let selected = base.join(id);
    let info = read_info(&selected)?;
    if info.id != id {
        return Err(invalid());
    }
    let stage = tempfile::tempdir_in(&base).map_err(error)?;
    let ready = stage.path().join("data");
    let stats = verified_copy(&selected.join("data"), &ready)?;
    if stats != (info.digest, info.bytes, info.files) {
        return Err(invalid());
    }

    // L'originale diventa un backup ripristinabile, senza copiarlo o eliminarlo.
    let previous = tempfile::tempdir_in(&base).map_err(error)?;
    let current = scan(root, None)?;
    let _guard = root_guard();
    finish_swap(&base)?;
    manifest(&base, previous.path(), version, "restore", current)?;
    let swap = base.join(".swap");
    fs::rename(previous.path(), &swap).map_err(error)?;
    fs::rename(root, swap.join("data")).map_err(error)?;
    if let Err(e) = fs::rename(&ready, root) {
        recover_missing(root)?;
        return Err(error(e));
    }
    // Dopo il commit è essenziale riavviare. Se la rinomina fallisce si ritenta alla prossima lista.
    let _ = finish_swap(&base);
    Ok(())
}

pub fn before_update(
    app: &AppHandle,
    launch: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    backup_then_launch(
        &data_root(app)?,
        &app.package_info().version.to_string(),
        launch,
    )
}

fn backup_then_launch(
    root: &Path,
    version: &str,
    launch: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    exclusive(true, || {
        create(root, version, "update").map_err(|e| {
            format!(
                "{} {e}",
                tr(
                    "Backup non riuscito. Aggiornamento annullato.",
                    "Backup failed. Update cancelled."
                )
            )
        })?;
        launch()
    })
}

#[tauri::command]
pub async fn backup_list(app: AppHandle) -> Result<Vec<Backup>, String> {
    let root = data_root(&app)?;
    let _guard = root_guard();
    let base = folder(&root)?;
    finish_swap(&base)?;
    list(&base)
}

#[tauri::command]
pub async fn backup_create(app: AppHandle) -> Result<(), String> {
    exclusive(false, || {
        create(
            &data_root(&app)?,
            &app.package_info().version.to_string(),
            "manual",
        )
    })
}

#[tauri::command]
pub async fn backup_restore(app: AppHandle, id: String) -> Result<(), String> {
    exclusive(true, || {
        restore(
            &data_root(&app)?,
            &id,
            &app.package_info().version.to_string(),
        )
    })?;
    app.request_restart();
    Ok(())
}

#[tauri::command]
pub async fn backup_open(app: AppHandle) -> Result<(), String> {
    let dir = folder(&data_root(&app)?)?;
    app.opener()
        .open_path(
            dir.to_string_lossy().trim_start_matches(r"\\?\"),
            None::<&str>,
        )
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("Hexagon");
        fs::create_dir_all(root.join("chats")).unwrap();
        fs::create_dir_all(root.join("skills/empty")).unwrap();
        fs::write(root.join("chats/chat.json"), "prima").unwrap();
        fs::write(root.join("foto.bin"), [0, 255, 13]).unwrap();
        let base = folder(&root).unwrap();
        (tmp, root, base)
    }

    #[test]
    fn restore_keeps_both_versions() {
        let (_tmp, root, base) = setup();
        create(&root, "1.2.0", "update").unwrap();
        let saved = list(&base).unwrap().remove(0);
        assert_eq!((saved.files, saved.bytes), (2, 8));
        fs::write(root.join("chats/chat.json"), "dopo").unwrap();
        fs::write(root.join("extra"), "nuovo").unwrap();
        fs::remove_file(root.join("foto.bin")).unwrap();
        restore(&root, &saved.id, "1.3.0").unwrap();
        assert_eq!(fs::read(root.join("foto.bin")).unwrap(), [0, 255, 13]);
        assert_eq!(
            fs::read_to_string(root.join("chats/chat.json")).unwrap(),
            "prima"
        );
        assert!(!root.join("extra").exists());
        assert!(root.join("skills/empty").is_dir());
        let backups = list(&base).unwrap();
        assert_eq!(backups.len(), 2);
        let undo = backups.iter().find(|b| b.kind == "restore").unwrap();
        restore(&root, &undo.id, "1.3.0").unwrap();
        assert_eq!(fs::read_to_string(root.join("extra")).unwrap(), "nuovo");
        assert_eq!(
            fs::read_to_string(root.join("chats/chat.json")).unwrap(),
            "dopo"
        );
    }

    #[test]
    fn rejects_tampering_and_paths_before_swap() {
        let (_tmp, root, base) = setup();
        create(&root, "1", "manual").unwrap();
        let saved = list(&base).unwrap().remove(0);
        fs::write(base.join(&saved.id).join("data/foto.bin"), [0, 254, 13]).unwrap();
        assert!(restore(&root, &saved.id, "2").is_err());
        assert!(restore(&root, "../Hexagon", "2").is_err());
        assert_eq!(scan(&root, None).unwrap().0, saved.digest);
        assert_eq!(list(&base).unwrap().len(), 1);
    }

    #[test]
    fn interrupted_swap_recovers_before_initialization() {
        let (_tmp, root, base) = setup();
        let swap = base.join(".swap");
        fs::create_dir(&swap).unwrap();
        manifest(&base, &swap, "1", "restore", scan(&root, None).unwrap()).unwrap();
        fs::rename(&root, swap.join("data")).unwrap();
        recover_missing(&root).unwrap();
        assert!(root.join("chats/chat.json").is_file());
        assert!(!swap.exists());
    }

    #[test]
    fn invalid_destination_does_not_change_source() {
        let (_tmp, root, base) = setup();
        fs::remove_dir(&base).unwrap();
        fs::write(&base, "occupied").unwrap();
        assert!(backup_then_launch(&root, "1", || panic!("installer")).is_err());
        assert_eq!(fs::read_to_string(&base).unwrap(), "occupied");
        assert!(root.join("chats/chat.json").is_file());
    }

    #[test]
    fn installer_failure_keeps_backup_and_unlocks_writes() {
        let (_tmp, root, base) = setup();
        let result = backup_then_launch(&root, "1", || {
            let saved = list(&base).unwrap().remove(0);
            assert_eq!(saved.kind, "update");
            assert_eq!(saved.digest, scan(&root, None).unwrap().0);
            Err("launch".into())
        });
        assert_eq!(result, Err("launch".into()));
        assert!(writing().is_ok());
        assert_eq!(list(&base).unwrap().len(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_links() {
        let (_tmp, root, base) = setup();
        std::os::unix::fs::symlink(&base, root.join("link")).unwrap();
        assert!(create(&root, "1", "manual").is_err());
        assert!(list(&base).unwrap().is_empty());
    }
}
