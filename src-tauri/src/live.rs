//! Go Live: piccolo server web locale che serve i file della cartella di lavoro, come Live Server di VS Code.
//! Solo libreria standard, solo 127.0.0.1, solo GET/HEAD. Ogni percorso passa da `sandbox::resolve`,
//! quindi niente `..`, percorsi assoluti o link simbolici che escono dalla cartella.

use std::collections::HashMap;
use std::fs;
use std::io::{self, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde::Serialize;
use tauri::State;

use crate::sandbox;

/// Porte provate in ordine, come Live Server (5500 e successive).
const FIRST_PORT: u16 = 5500;
const LAST_PORT: u16 = 5599;
const MAX_HEAD: usize = 16 * 1024;
/// Rapporti delle pagine ispezionate dall'AI (strumento inspect_page): arrivano con una POST
/// su questo percorso, con un codice monouso.
const REPORT_PATH: &str = "/__hexagon/report/";
const MAX_REPORT: usize = 4 * 1024 * 1024;

fn reports() -> &'static Mutex<HashMap<String, Sender<String>>> {
    static REPORTS: OnceLock<Mutex<HashMap<String, Sender<String>>>> = OnceLock::new();
    REPORTS.get_or_init(Default::default)
}

/// Codice monouso difficile da indovinare (tempo, contatore e indirizzo di un oggetto sullo stack).
pub fn new_token() -> String {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let local = 0u8;
    let mix = nanos ^ ((COUNTER.fetch_add(1, Ordering::Relaxed) as u128) << 64) ^ (&local as *const u8 as u128).rotate_left(17);
    format!("{mix:032x}")
}

/// Prepara la ricezione del rapporto con questo codice.
pub fn expect_report(token: &str) -> Receiver<String> {
    let (tx, rx) = channel();
    if let Ok(mut map) = reports().lock() {
        map.insert(token.to_string(), tx);
    }
    rx
}

pub fn forget_report(token: &str) {
    if let Ok(mut map) = reports().lock() {
        map.remove(token);
    }
}

struct Live {
    port: u16,
    stop: Arc<AtomicBool>,
}

/// Server attivi: cartella (come la indica il frontend) → porta.
#[derive(Default)]
pub struct LiveState {
    servers: Mutex<HashMap<String, Live>>,
}

impl LiveState {
    pub fn stop_all(&self) {
        if let Ok(mut map) = self.servers.lock() {
            for (_, live) in map.drain() {
                live.stop.store(true, Ordering::Relaxed);
            }
        }
    }
}

#[derive(Serialize)]
pub struct LiveInfo {
    root: String,
    port: u16,
}

#[tauri::command]
pub fn live_start(state: State<'_, LiveState>, root: String) -> Result<u16, String> {
    let mut map = state.servers.lock().map_err(|e| e.to_string())?;
    if let Some(live) = map.get(&root) {
        return Ok(live.port);
    }
    let dir = PathBuf::from(&root)
        .canonicalize()
        .map_err(|e| crate::lang::pick(format!("Cartella non trovata ({root}): {e}"), format!("Folder not found ({root}): {e}")))?;
    if !dir.is_dir() {
        return Err(crate::lang::pick(format!("Non è una cartella: {root}"), format!("Not a folder: {root}")));
    }
    let (port, stop) = serve(dir, FIRST_PORT, LAST_PORT)?;
    map.insert(root, Live { port, stop });
    Ok(port)
}

#[tauri::command]
pub fn live_stop(state: State<'_, LiveState>, root: String) -> Result<(), String> {
    if let Some(live) = state.servers.lock().map_err(|e| e.to_string())?.remove(&root) {
        live.stop.store(true, Ordering::Relaxed);
    }
    Ok(())
}

#[tauri::command]
pub fn live_list(state: State<'_, LiveState>) -> Result<Vec<LiveInfo>, String> {
    let map = state.servers.lock().map_err(|e| e.to_string())?;
    Ok(map.iter().map(|(root, live)| LiveInfo { root: root.clone(), port: live.port }).collect())
}

/// Avvia il server sulla prima porta libera fra `from` e `to`; il flag restituito lo ferma.
pub fn serve(dir: PathBuf, from: u16, to: u16) -> Result<(u16, Arc<AtomicBool>), String> {
    let (listener, port) = (from..=to)
        .find_map(|p| TcpListener::bind(("127.0.0.1", p)).ok().map(|l| (l, p)))
        .ok_or_else(|| format!("Nessuna porta libera fra {from} e {to}."))?;
    // Non bloccante, così il ciclo può controllare il flag di arresto.
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    thread::spawn(move || {
        while !flag.load(Ordering::Relaxed) {
            match listener.accept() {
                Ok((stream, _)) => {
                    let root = dir.clone();
                    thread::spawn(move || {
                        let _ = handle(stream, &root);
                    });
                }
                Err(_) => thread::sleep(Duration::from_millis(50)),
            }
        }
        // Uscendo dal ciclo il listener si chiude e la porta torna libera.
    });
    Ok((port, stop))
}

fn handle(mut stream: TcpStream, root: &Path) -> io::Result<()> {
    // Su Windows la connessione eredita la modalità non bloccante del listener.
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    stream.set_write_timeout(Some(Duration::from_secs(30)))?;

    let (head, mut body) = read_head(&mut stream)?;
    let mut parts = head.lines().next().unwrap_or("").split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");
    let head_only = method == "HEAD";
    if !local_host(&head) {
        let body = page("Accesso negato", "Go Live risponde solo a localhost.");
        return respond(&mut stream, 403, "text/html; charset=utf-8", &body, head_only, &[]);
    }
    if method == "POST" {
        if let Some(token) = target.strip_prefix(REPORT_PATH) {
            let length = head
                .lines()
                .find_map(|l| l.split_once(':').filter(|(k, _)| k.trim().eq_ignore_ascii_case("content-length")))
                .and_then(|(_, v)| v.trim().parse::<usize>().ok())
                .unwrap_or(0)
                .min(MAX_REPORT);
            while body.len() < length {
                let mut chunk = vec![0u8; (length - body.len()).min(64 * 1024)];
                let n = stream.read(&mut chunk)?;
                if n == 0 {
                    break;
                }
                body.extend_from_slice(&chunk[..n]);
            }
            let sender = reports().lock().ok().and_then(|mut map| map.remove(token));
            if let Some(tx) = sender {
                let _ = tx.send(String::from_utf8_lossy(&body).into_owned());
            }
            return respond(&mut stream, 204, "text/plain; charset=utf-8", b"", false, &[]);
        }
    }
    if method != "GET" && !head_only {
        let body = page("Metodo non consentito", "Go Live accetta solo richieste GET.");
        return respond(&mut stream, 405, "text/html; charset=utf-8", &body, false, &[]);
    }

    let Some(rel) = request_path(target) else {
        return not_found(&mut stream, head_only);
    };
    let Ok(path) = sandbox::resolve(root, &rel) else {
        return not_found(&mut stream, head_only);
    };
    // Di nuovo sul percorso reale: con i nomi corti di Windows `.git` è raggiungibile anche come `GIT~1`.
    if hidden(&sandbox::relative(root, &path)) {
        return not_found(&mut stream, head_only);
    }
    if path.is_dir() {
        // Senza "/" finale i link relativi della pagina punterebbero alla cartella sopra.
        if !rel.is_empty() && !target.split(['?', '#']).next().unwrap_or("").ends_with('/') {
            let location = format!("/{}/", encode_path(&rel));
            return respond(&mut stream, 301, "text/plain; charset=utf-8", b"", head_only, &[("Location", &location)]);
        }
        let index = path.join("index.html");
        if index.is_file() {
            return send_file(&mut stream, &index, head_only);
        }
        let body = listing(&path, &rel)?;
        return respond(&mut stream, 200, "text/html; charset=utf-8", &body, head_only, &[]);
    }
    if path.is_file() {
        return send_file(&mut stream, &path, head_only);
    }
    not_found(&mut stream, head_only)
}

/// L'header Host deve indicare questo computer: un sito il cui nome viene fatto puntare a 127.0.0.1
/// (DNS rebinding) arriva qui con il proprio nome, e non deve leggere la cartella.
fn local_host(head: &str) -> bool {
    let mut hosts = head
        .lines()
        .skip(1)
        .filter_map(|l| l.split_once(':'))
        .filter(|(k, _)| k.trim().eq_ignore_ascii_case("host"))
        .map(|(_, v)| v.trim());
    let (Some(host), None) = (hosts.next(), hosts.next()) else { return false };
    let name = match host.rsplit_once(':') {
        Some((name, port)) if port.parse::<u16>().is_ok() => name,
        _ => host,
    };
    name == "127.0.0.1" || name.eq_ignore_ascii_case("localhost")
}

/// Un segmento inizia con "." (es. `.git`, `.env`).
fn hidden(rel: &str) -> bool {
    rel.split(['/', '\\']).any(|seg| seg.starts_with('.') && seg != "." && seg != "..")
}

/// Intestazioni della richiesta e primi byte del corpo già letti.
fn read_head(stream: &mut TcpStream) -> io::Result<(String, Vec<u8>)> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 2048];
    let end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i + 4;
        }
        if buf.len() >= MAX_HEAD {
            break buf.len();
        }
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            break buf.len();
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let body = buf.split_off(end);
    Ok((String::from_utf8_lossy(&buf).into_owned(), body))
}

/// Percorso relativo richiesto, senza query né frammento e decodificato. `None` per i file nascosti
/// (segmenti che iniziano con ".", es. `.git`, `.env`) e per le codifiche non valide.
pub fn request_path(target: &str) -> Option<String> {
    let raw = target.split(['?', '#']).next().unwrap_or("");
    let decoded = percent_decode(raw)?;
    let rel = decoded.trim_start_matches('/').to_string();
    if hidden(&rel) || rel.contains('\0') {
        return None;
    }
    Some(rel)
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// Codifica un percorso per un URL, lasciando i separatori "/".
fn encode_path(path: &str) -> String {
    path.split(['/', '\\']).map(encode_segment).collect::<Vec<_>>().join("/")
}

fn encode_segment(seg: &str) -> String {
    seg.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

pub fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

/// Tipo del contenuto dall'estensione del file.
pub fn mime(path: &Path) -> &'static str {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "txt" | "md" => "text/plain; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "csv" => "text/csv; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "wasm" => "application/wasm",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    }
}

/// Elenco dei file di una cartella senza index.html (cartelle prima, file nascosti esclusi).
fn listing(dir: &Path, rel: &str) -> io::Result<Vec<u8>> {
    let mut entries: Vec<(bool, String)> = fs::read_dir(dir)?
        .filter_map(|e| e.ok())
        .map(|e| (e.path().is_dir(), e.file_name().to_string_lossy().into_owned()))
        .filter(|(_, name)| !name.starts_with('.'))
        .collect();
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    let title = format!("/{}", rel.replace('\\', "/"));
    let mut items = String::new();
    if !rel.is_empty() {
        items.push_str("<li><a href=\"../\">../</a></li>");
    }
    for (is_dir, name) in &entries {
        let slash = if *is_dir { "/" } else { "" };
        items.push_str(&format!(
            "<li><a href=\"{}{slash}\">{}{slash}</a></li>",
            escape_html(&encode_segment(name)),
            escape_html(name)
        ));
    }
    Ok(page(&escape_html(&title), &format!("<ul>{items}</ul>")))
}

fn page(title: &str, body: &str) -> Vec<u8> {
    format!(
        "<!doctype html><html lang=\"it\"><head><meta charset=\"utf-8\"><title>{title}</title>\
         <style>body{{font-family:system-ui,sans-serif;margin:2rem;line-height:1.6}}a{{text-decoration:none}}</style>\
         </head><body><h1>{title}</h1>{body}</body></html>"
    )
    .into_bytes()
}

fn not_found(stream: &mut TcpStream, head_only: bool) -> io::Result<()> {
    let body = page("File non trovato", "Il file richiesto non esiste nella cartella servita da Go Live.");
    respond(stream, 404, "text/html; charset=utf-8", &body, head_only, &[])
}

fn send_file(stream: &mut TcpStream, path: &Path, head_only: bool) -> io::Result<()> {
    match fs::read(path) {
        Ok(data) => respond(stream, 200, mime(path), &data, head_only, &[]),
        Err(_) => not_found(stream, head_only),
    }
}

fn respond(stream: &mut TcpStream, status: u16, ctype: &str, body: &[u8], head_only: bool, extra: &[(&str, &str)]) -> io::Result<()> {
    let reason = match status {
        200 => "OK",
        204 => "No Content",
        301 => "Moved Permanently",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "Error",
    };
    let mut head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n",
        body.len()
    );
    for (name, value) in extra {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes())?;
    if !head_only {
        stream.write_all(body)?;
    }
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodifica_i_percorsi_e_nasconde_i_file_nascosti() {
        assert_eq!(request_path("/").as_deref(), Some(""));
        assert_eq!(request_path("/css/app.css?v=2#x").as_deref(), Some("css/app.css"));
        assert_eq!(request_path("/le%20mie%20foto/caff%C3%A8.png").as_deref(), Some("le mie foto/caffè.png"));
        assert_eq!(request_path("/.git/config"), None);
        assert_eq!(request_path("/sub/.env"), None);
        assert_eq!(request_path("/%2e%2e/segreto").as_deref(), Some("../segreto"));
        assert_eq!(request_path("/x%zz"), None);
        assert_eq!(request_path("/a%00b"), None);
    }

    #[test]
    fn tipi_ed_escape() {
        assert_eq!(mime(Path::new("index.HTML")), "text/html; charset=utf-8");
        assert_eq!(mime(Path::new("app.mjs")), "text/javascript; charset=utf-8");
        assert_eq!(mime(Path::new("font.woff2")), "font/woff2");
        assert_eq!(mime(Path::new("archivio.zip")), "application/octet-stream");
        assert_eq!(escape_html("<a href=\"x\">&'"), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;");
        assert_eq!(encode_path("le mie/caffè.png"), "le%20mie/caff%C3%A8.png");
    }

    /// Richiesta HTTP grezza: (codice, intestazioni, corpo).
    fn get(port: u16, request: &str) -> (u16, String, String) {
        let mut s = TcpStream::connect(("127.0.0.1", port)).unwrap();
        s.write_all(request.as_bytes()).unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).unwrap();
        let (head, body) = out.split_once("\r\n\r\n").unwrap_or((&out, ""));
        let code = head.split_whitespace().nth(1).unwrap_or("0").parse().unwrap_or(0);
        (code, head.to_string(), body.to_string())
    }

    #[test]
    fn serve_la_cartella_senza_uscirne() {
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().join("sito");
        fs::create_dir_all(root.join("css")).unwrap();
        fs::create_dir_all(root.join("docs")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::write(root.join("index.html"), "<h1>Ciao</h1>").unwrap();
        fs::write(root.join("css/app.css"), "body{}").unwrap();
        fs::write(root.join("docs/nota & idee.txt"), "nota").unwrap();
        fs::write(root.join(".git/config"), "segreto").unwrap();
        fs::write(parent.path().join("fuori.txt"), "fuori").unwrap();

        let (port, stop) = serve(root.canonicalize().unwrap(), 5600, 5699).unwrap();
        let req = |path: &str| get(port, &format!("GET {path} HTTP/1.1\r\nHost: localhost\r\n\r\n"));

        let (code, head, body) = req("/");
        assert_eq!((code, body.as_str()), (200, "<h1>Ciao</h1>"));
        assert!(head.contains("Content-Type: text/html"));

        let (code, head, body) = req("/css/app.css");
        assert_eq!((code, body.as_str()), (200, "body{}"));
        assert!(head.contains("text/css"));

        // Cartella senza "/" finale: rimanda alla versione con "/", poi mostra l'elenco con escape.
        let (code, head, _) = req("/docs");
        assert_eq!(code, 301);
        assert!(head.contains("Location: /docs/"));
        let (code, _, body) = req("/docs/");
        assert_eq!(code, 200);
        assert!(body.contains(">nota &amp; idee.txt<") && body.contains("href=\"nota%20%26%20idee.txt\""));

        for path in ["/../fuori.txt", "/%2e%2e/fuori.txt", "/.git/config", "/manca.html"] {
            assert_eq!(req(path).0, 404, "{path}");
        }
        assert_eq!(get(port, "POST / HTTP/1.1\r\nHost: localhost\r\n\r\n").0, 405);

        // Nome corto di Windows di .git (dove il disco li crea): stesso rifiuto del nome vero.
        assert_eq!(req("/GIT~1/config").0, 404);
        // DNS rebinding: un Host che non è questo computer, assente o doppio non riceve nulla.
        for host in ["Host: evil.example\r\n", "Host: 127.0.0.1.evil.example:80\r\n", "Host: localhost\r\nHost: evil.example\r\n", ""] {
            let (code, _, body) = get(port, &format!("GET / HTTP/1.1\r\n{host}\r\n"));
            assert_eq!(code, 403, "{host}");
            assert!(!body.contains("Ciao"));
        }
        assert_eq!(get(port, &format!("GET / HTTP/1.1\r\nhost: 127.0.0.1:{port}\r\n\r\n")).0, 200);

        // Rapporto di una pagina ispezionata: arriva solo a chi aspetta quel codice.
        let token = new_token();
        let rx = expect_report(&token);
        let body = r#"{"title":"Ciao"}"#;
        let post = format!("POST {REPORT_PATH}{token} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: {}\r\n\r\n{body}", body.len());
        assert_eq!(get(port, &post).0, 204);
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).unwrap(), body);
        assert_eq!(get(port, &format!("POST {REPORT_PATH}sconosciuto HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n{{}}")).0, 204);
        assert_ne!(new_token(), new_token());
        let (code, _, body) = get(port, "HEAD /css/app.css HTTP/1.1\r\nHost: localhost\r\n\r\n");
        assert_eq!((code, body.as_str()), (200, ""));

        // Una seconda istanza prende la porta successiva; fermato il server, la porta si libera.
        let (port2, stop2) = serve(root.canonicalize().unwrap(), port, 5699).unwrap();
        assert!(port2 > port);
        stop2.store(true, Ordering::Relaxed);
        stop.store(true, Ordering::Relaxed);
        thread::sleep(Duration::from_millis(300));
        assert!(TcpListener::bind(("127.0.0.1", port)).is_ok());
    }
}
