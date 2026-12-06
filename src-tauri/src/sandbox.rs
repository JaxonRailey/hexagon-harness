use std::fs;
use std::path::{Component, Path, PathBuf};

fn outside(rel: &str) -> String {
    crate::lang::pick(format!("Percorso fuori dalla cartella consentita: {rel}"), format!("Path outside the allowed folder: {rel}"))
}

/// Risolve `rel` dentro `root` e rifiuta tutto ciò che esce dalla cartella:
/// percorsi assoluti, `..` oltre la radice, link simbolici che puntano fuori
/// e flussi alternativi NTFS (`file:flusso`).
pub fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let root = root
        .canonicalize()
        .map_err(|e| crate::lang::pick(format!("Cartella non valida ({}): {e}", root.display()), format!("Invalid folder ({}): {e}", root.display())))?;

    let mut clean = PathBuf::new();
    for comp in Path::new(rel.trim()).components() {
        match comp {
            Component::Normal(part) => {
                if part.to_string_lossy().contains(':') {
                    return Err(crate::lang::pick(format!("Percorso non consentito: {rel}"), format!("Path not allowed: {rel}")));
                }
                clean.push(part);
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if !clean.pop() {
                    return Err(outside(rel));
                }
            }
            Component::RootDir | Component::Prefix(_) => {
                return Err(crate::lang::pick(format!("Usa un percorso relativo alla cartella: {rel}"), format!("Use a path relative to the folder: {rel}")));
            }
        }
    }

    let full = root.join(&clean);

    // Risale fino all'antenato che esiste (anche come link rotto) e lo risolve:
    // così un link simbolico non può portare la scrittura fuori dalla cartella.
    let mut existing = full.as_path();
    while fs::symlink_metadata(existing).is_err() {
        existing = existing.parent().ok_or_else(|| outside(rel))?;
    }
    let real = existing.canonicalize().map_err(|_| outside(rel))?;
    if !real.starts_with(&root) {
        return Err(outside(rel));
    }
    let suffix = full.strip_prefix(existing).map_err(|_| outside(rel))?;
    // `join("")` aggiungerebbe un separatore finale ("file.txt\"), che su Windows
    // fa fallire exists(), letture e scritture sui file esistenti.
    Ok(if suffix.as_os_str().is_empty() { real } else { real.join(suffix) })
}

/// Percorso relativo con separatori `/`, per mostrarlo all'utente e al modello.
pub fn relative(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .unwrap_or(path)
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("sub")).unwrap();
        fs::write(dir.path().join("sub/a.txt"), "ciao").unwrap();
        dir
    }

    #[test]
    fn accetta_percorsi_interni() {
        let dir = setup();
        let root = dir.path().canonicalize().unwrap();
        assert_eq!(resolve(dir.path(), "sub/a.txt").unwrap(), root.join("sub").join("a.txt"));
        assert_eq!(resolve(dir.path(), "./sub/../sub/a.txt").unwrap(), root.join("sub").join("a.txt"));
        assert_eq!(resolve(dir.path(), "").unwrap(), root);
        assert_eq!(resolve(dir.path(), "nuova/cartella/f.md").unwrap(), root.join("nuova/cartella/f.md"));
    }

    #[test]
    fn i_file_esistenti_restano_file() {
        let dir = setup();
        fs::write(dir.path().join("config.json"), "{}").unwrap();
        for rel in ["config.json", "sub/a.txt"] {
            let path = resolve(dir.path(), rel).unwrap();
            assert!(path.is_file(), "{rel} non risulta un file: {}", path.display());
            assert!(!path.to_string_lossy().ends_with(['/', '\\']));
            assert!(fs::read_to_string(&path).is_ok());
        }
        assert!(resolve(dir.path(), "sub").unwrap().is_dir());
    }

    #[test]
    fn rifiuta_uscite() {
        let dir = setup();
        assert!(resolve(dir.path(), "..").is_err());
        assert!(resolve(dir.path(), "sub/../../x").is_err());
        assert!(resolve(dir.path(), "/etc/passwd").is_err());
        assert!(resolve(dir.path(), "a.txt:flusso").is_err());
        #[cfg(windows)]
        {
            assert!(resolve(dir.path(), "C:\\Windows").is_err());
            assert!(resolve(dir.path(), "C:x").is_err());
            assert!(resolve(dir.path(), "\\\\server\\share").is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn rifiuta_link_simbolici_esterni() {
        let dir = setup();
        let fuori = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(fuori.path(), dir.path().join("link")).unwrap();
        std::os::unix::fs::symlink(fuori.path().join("manca"), dir.path().join("rotto")).unwrap();
        assert!(resolve(dir.path(), "link/x.txt").is_err());
        assert!(resolve(dir.path(), "rotto").is_err());
    }

    #[test]
    fn percorso_relativo() {
        let dir = setup();
        let root = dir.path().canonicalize().unwrap();
        assert_eq!(relative(&root, &root.join("sub").join("a.txt")), "sub/a.txt");
    }
}
