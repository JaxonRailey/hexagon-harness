use super::{walk, Manifest, MAX_FILE, MAX_TOTAL};
use crate::{
    lang::tr,
    sandbox::{relative, resolve},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Difference {
    path: String,
    current: Option<String>,
    saved: Option<String>,
}

fn changed() -> String {
    tr(
        "File cambiati o non disponibili. Ripeti l'anteprima.",
        "Files changed or unavailable. Refresh the preview.",
    )
}

fn checked(root: &Path, path: &str) -> Result<PathBuf, String> {
    let file = resolve(root, path)?;
    if relative(root, &file) != path {
        return Err(changed());
    }
    Ok(file)
}

fn read(file: &Path) -> Result<Option<Vec<u8>>, String> {
    match fs::symlink_metadata(file) {
        Ok(m) if m.is_file() && m.len() <= MAX_FILE => {
            fs::read(file).map(Some).map_err(|e| e.to_string())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(changed()),
    }
}

fn hash(data: &Option<Vec<u8>>) -> Option<String> {
    data.as_ref()
        .map(|bytes| format!("{:x}", Sha256::digest(bytes)))
}

// Sostituzione atomica del singolo file, nella stessa cartella.
fn replace(file: &Path, bytes: Option<&[u8]>) -> Result<(), String> {
    let Some(bytes) = bytes else {
        return fs::remove_file(file).map_err(|e| e.to_string());
    };
    let dir = file.parent().ok_or_else(changed)?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    tmp.write_all(bytes).map_err(|e| e.to_string())?;
    if let Ok(m) = fs::metadata(file) {
        tmp.as_file()
            .set_permissions(m.permissions())
            .map_err(|e| e.to_string())?;
    }
    tmp.as_file().sync_all().map_err(|e| e.to_string())?;
    tmp.persist(file).map_err(|e| e.error.to_string())?;
    Ok(())
}

pub(super) fn files(
    root: &Path,
    src: &Path,
    selected: Option<Vec<Difference>>,
    partial: bool,
) -> Result<Vec<Difference>, String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let manifest: Manifest = serde_json::from_slice(
        &fs::read(resolve(src, "manifest.json")?).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    let saved: BTreeSet<_> = manifest.files.into_iter().collect();
    let mut all = Vec::new();
    walk(&root, &root, &mut all).map_err(|e| e.to_string())?;
    let mut excluded: HashSet<_> = manifest.skipped.into_iter().collect();
    let mut paths = saved.clone();
    for (name, size) in all {
        if size > MAX_FILE {
            excluded.insert(name);
        } else {
            paths.insert(name);
        }
    }
    let mut diff = Vec::new();
    let mut originals = Vec::new();
    let mut total = 0;
    let wanted = selected
        .as_ref()
        .map(|s| s.iter().map(|d| d.path.as_str()).collect::<HashSet<_>>());
    for path in paths {
        if excluded.contains(&path)
            || (partial && wanted.as_ref().is_some_and(|s| !s.contains(path.as_str())))
        {
            continue;
        }
        let target = checked(&root, &path)?;
        let current = read(&target)?;
        let previous = if saved.contains(&path) {
            Some(read(&checked(src, &format!("files/{path}"))?)?.ok_or_else(changed)?)
        } else {
            None
        };
        if current == previous {
            continue;
        }
        diff.push(Difference {
            path,
            current: hash(&current),
            saved: hash(&previous),
        });
        if selected.is_some() {
            total += current.as_ref().map_or(0, Vec::len) as u64;
            if total > MAX_TOTAL {
                return Err(tr("Selezione oltre 200 MB", "Selection exceeds 200 MB"));
            }
            originals.push((current, previous));
        }
    }
    let Some(mut selection) = selected else {
        return Ok(diff);
    };
    selection.sort_by(|a, b| a.path.cmp(&b.path));
    if selection != diff {
        return Err(changed());
    }

    for (i, d) in diff.iter().enumerate() {
        let apply = || {
            let file = checked(&root, &d.path)?;
            if read(&file)? != originals[i].0 {
                return Err(changed());
            }
            replace(&file, originals[i].1.as_deref())
        };
        if let Err(e) = apply() {
            let mut failed = false;
            for j in (0..i).rev() {
                let undo = || {
                    let file = checked(&root, &diff[j].path)?;
                    if read(&file)? != originals[j].1 {
                        return Err(changed());
                    }
                    replace(&file, originals[j].0.as_deref())
                };
                failed |= undo().is_err();
            }
            return Err(if failed {
                tr(
                    "Ripristino parziale. Controlla i file.",
                    "Partial restore. Check your files.",
                )
            } else {
                e
            });
        }
    }
    Ok(diff)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selective_restore_and_stale_preview() {
        let work = tempfile::tempdir().unwrap();
        let store = tempfile::tempdir().unwrap();
        let root = work.path();
        let src = store.path().canonicalize().unwrap();
        fs::write(root.join("a"), "original").unwrap();
        fs::write(root.join("b"), "lost").unwrap();
        super::super::create(root, &src).unwrap();
        fs::write(root.join("a"), "next").unwrap();
        fs::remove_file(root.join("b")).unwrap();
        fs::write(root.join("c"), "new").unwrap();
        fs::write(root.join("d"), "external").unwrap();
        let mut plan = files(root, &src, None, false).unwrap();
        assert_eq!(plan.len(), 4);
        plan.pop();
        fs::write(root.join("c"), "edited").unwrap();
        assert!(files(root, &src, Some(plan), true).is_err());
        assert_eq!(fs::read(root.join("a")).unwrap(), b"next");
        let mut fresh = files(root, &src, None, false).unwrap();
        fresh.pop();
        assert!(files(root, &src, Some(fresh.clone()), false).is_err());
        files(root, &src, Some(fresh), true).unwrap();
        assert_eq!(fs::read(root.join("a")).unwrap(), b"original");
        assert_eq!(fs::read(root.join("b")).unwrap(), b"lost");
        assert!(!root.join("c").exists());
        assert_eq!(fs::read(root.join("d")).unwrap(), b"external");
    }

    #[test]
    fn full_restore_rejects_files_added_after_preview() {
        let work = tempfile::tempdir().unwrap();
        let store = tempfile::tempdir().unwrap();
        let root = work.path();
        let src = store.path().canonicalize().unwrap();
        super::super::create(root, &src).unwrap();
        let plan = files(root, &src, None, false).unwrap();
        fs::write(root.join("external"), "save me").unwrap();
        assert!(files(root, &src, Some(plan), false).is_err());
        assert_eq!(fs::read(root.join("external")).unwrap(), b"save me");
    }
}
