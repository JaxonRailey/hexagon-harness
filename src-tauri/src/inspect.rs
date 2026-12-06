//! Strumento inspect_page: apre una pagina servita da Go Live in una finestra nascosta, raccoglie titolo,
//! testo, errori e avvisi della console e risorse non caricate, e (su Windows) cattura uno screenshot.
//! La pagina invia il rapporto al server Go Live con una POST e un codice monouso: la finestra non ha
//! accesso alle funzioni dell'app (non è nelle capability).

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, WebviewUrl, WebviewWindowBuilder};

use crate::live;

/// Script eseguito nella pagina prima dei suoi script. `__TOKEN__` e `__WAIT__` vengono sostituiti.
const COLLECTOR: &str = r#"
(() => {
  if (window.top !== window || window.__hexagonInspect) return;
  window.__hexagonInspect = true;
  const logs = [];
  const failed = [];
  const text = (v) => {
    if (v instanceof Error) return v.stack || String(v);
    if (typeof v === "object") { try { return JSON.stringify(v); } catch { return String(v); } }
    return String(v);
  };
  const add = (level, parts) => { if (logs.length < 200) logs.push({ level, text: parts.map(text).join(" ").slice(0, 2000) }); };
  for (const level of ["error", "warn", "info", "log"]) {
    const original = console[level];
    console[level] = (...args) => { add(level, args); original.apply(console, args); };
  }
  window.addEventListener("error", (e) => {
    const el = e.target;
    if (el && el !== window && (el.src || el.href)) failed.push(el.src || el.href);
    else add("error", [`${e.message} (${e.filename || "?"}:${e.lineno || 0}:${e.colno || 0})`]);
  }, true);
  window.addEventListener("unhandledrejection", (e) => add("error", ["Promise non gestita: ", e.reason]));
  const send = () => {
    for (const r of performance.getEntriesByType("resource")) {
      // La favicon la chiede il browser da solo: non è un errore della pagina.
      if (r.responseStatus >= 400 && !failed.includes(r.name) && !r.name.endsWith("/favicon.ico")) failed.push(`${r.name} (${r.responseStatus})`);
    }
    const report = {
      url: location.href,
      title: document.title,
      text: (document.body ? document.body.innerText : "").slice(0, 20000),
      logs,
      failed,
      viewport: [innerWidth, innerHeight],
      pageHeight: document.documentElement.scrollHeight,
    };
    fetch("/__hexagon/report/__TOKEN__", { method: "POST", body: JSON.stringify(report), keepalive: true }).catch(() => {});
  };
  window.addEventListener("load", () => setTimeout(send, __WAIT__));
})();
"#;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInspection {
    /// Rapporto JSON della pagina; None se la pagina non ha finito di caricarsi in tempo.
    report: Option<String>,
    /// PNG in base64.
    screenshot: Option<String>,
    screenshot_error: Option<String>,
}

#[tauri::command]
pub async fn page_inspect(app: AppHandle, url: String, wait_ms: u64, screenshot: bool) -> Result<PageInspection, String> {
    // Solo pagine del server Go Live locale.
    if !url.starts_with("http://127.0.0.1:") {
        return Err("Si possono ispezionare solo le pagine servite da Go Live".into());
    }
    let wait = wait_ms.min(10_000);
    let token = live::new_token();
    let rx = live::expect_report(&token);
    let script = COLLECTOR.replace("__TOKEN__", &token).replace("__WAIT__", &wait.to_string());
    let label = format!("inspector-{}", &token[..12]);
    let window = WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(url.parse().map_err(|e| crate::lang::pick(format!("URL non valido: {e}"), format!("Invalid URL: {e}")))?))
        .title("Hexagon – ispezione pagina")
        .initialization_script(&script)
        .inner_size(1280.0, 800.0)
        // Fuori dallo schermo e senza icona nella barra: deve disegnare la pagina (per lo screenshot)
        // senza disturbare l'utente.
        .position(-32000.0, -32000.0)
        .visible(true)
        .focused(false)
        .skip_taskbar(true)
        .decorations(false)
        .build()
        .map_err(|e| crate::lang::pick(format!("Impossibile aprire la pagina: {e}"), format!("Cannot open the page: {e}")))?;

    let report = tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_millis(wait + 20_000)).ok())
        .await
        .unwrap_or(None);
    live::forget_report(&token);

    let (shot, shot_error) = if screenshot && report.is_some() { capture(&window).await } else { (None, None) };
    let _ = window.destroy();
    Ok(PageInspection { report, screenshot: shot, screenshot_error: shot_error })
}

#[cfg(windows)]
async fn capture(window: &tauri::WebviewWindow) -> (Option<String>, Option<String>) {
    let (tx, rx) = std::sync::mpsc::channel();
    let sent = window.with_webview(move |webview| {
        let _ = tx.send(capture_png(&webview.controller()));
    });
    if let Err(e) = sent {
        return (None, Some(e.to_string()));
    }
    match tauri::async_runtime::spawn_blocking(move || rx.recv_timeout(Duration::from_secs(15))).await {
        Ok(Ok(Ok(png))) => (Some(base64(&png)), None),
        Ok(Ok(Err(e))) => (None, Some(e)),
        _ => (None, Some(crate::lang::tr("Screenshot non riuscito (tempo scaduto)", "Screenshot failed (timed out)"))),
    }
}

/// Cattura con WebView2 (`CapturePreview`) in un flusso in memoria. Gira sul thread principale.
#[cfg(windows)]
fn capture_png(controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller) -> Result<Vec<u8>, String> {
    use webview2_com::CapturePreviewCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG;
    use windows::Win32::System::Com::{IStream, STATFLAG_NONAME, STATSTG, STREAM_SEEK_SET};
    use windows::Win32::UI::Shell::SHCreateMemStream;

    unsafe {
        let core = controller.CoreWebView2().map_err(|e| e.to_string())?;
        let stream: IStream = SHCreateMemStream(None).ok_or("Memoria non disponibile per lo screenshot")?;
        let target = stream.clone();
        CapturePreviewCompletedHandler::wait_for_async_operation(
            Box::new(move |handler| {
                core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &target, &handler)
                    .map_err(webview2_com::Error::WindowsError)
            }),
            Box::new(|result| result),
        )
        .map_err(|e| crate::lang::pick(format!("Screenshot non riuscito: {e:?}"), format!("Screenshot failed: {e:?}")))?;

        let mut stat = STATSTG::default();
        stream.Stat(&mut stat, STATFLAG_NONAME).map_err(|e| e.to_string())?;
        stream.Seek(0, STREAM_SEEK_SET, None).map_err(|e| e.to_string())?;
        let mut png = vec![0u8; stat.cbSize as usize];
        let mut read = 0u32;
        stream.Read(png.as_mut_ptr().cast(), png.len() as u32, Some(&mut read)).ok().map_err(|e| e.to_string())?;
        png.truncate(read as usize);
        Ok(png)
    }
}

#[cfg(not(windows))]
async fn capture(_window: &tauri::WebviewWindow) -> (Option<String>, Option<String>) {
    (None, Some(crate::lang::tr("Lo screenshot della pagina per ora è disponibile solo su Windows", "The page screenshot is only available on Windows for now")))
}

/// Base64 standard, senza dipendenze.
pub fn base64(data: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
        out.push(ABC[(n >> 18) as usize & 63] as char);
        out.push(ABC[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 { ABC[(n >> 6) as usize & 63] as char } else { '=' });
        out.push(if chunk.len() > 2 { ABC[n as usize & 63] as char } else { '=' });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_standard() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"Hexagon!"), "SGV4YWdvbiE=");
    }

    #[test]
    fn lo_script_riceve_codice_e_attesa() {
        let s = COLLECTOR.replace("__TOKEN__", "abc").replace("__WAIT__", "1500");
        assert!(s.contains("/__hexagon/report/abc") && s.contains("setTimeout(send, 1500)"));
    }
}
