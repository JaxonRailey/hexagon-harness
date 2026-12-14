mod backup;
mod cmd;
mod commands;
pub mod headless;
mod inspect;
mod lang;
mod live;
mod mcp;
mod process;
mod remote;
mod sandbox;
mod snapshot;
mod update;

use tauri::{Manager, RunEvent};

pub fn run() {
    // `hexagon-gui --headless`, avviato da hexagon: nessuna finestra visibile, compito da stdin.
    let job = match headless::job_from_args() {
        Some(Ok(job)) => Some(job),
        Some(Err(e)) => {
            eprintln!("hexagon: {e}");
            std::process::exit(headless::EXIT_ERROR);
        }
        None => None,
    };
    let mut context = tauri::generate_context!();
    let window = context.config().app.windows.first().cloned();
    if job.is_some() {
        context.config_mut().app.windows.clear();
    }
    let headless = job.is_some();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .manage(mcp::McpState::default())
        .manage(cmd::CmdState::default())
        .manage(live::LiveState::default())
        .manage(headless::HeadlessState::new(job))
        .setup(move |app| {
            if headless {
                if let Some(window) = &window {
                    headless::open_window(app, window)?;
                }
                headless::watch(app.handle().clone());
            }
            Ok(())
        })
        .on_window_event(remote::on_window_event)
        .invoke_handler(tauri::generate_handler![
            commands::set_lang,
            commands::data_dir,
            commands::open_data_dir,
            commands::open_config,
            commands::memory_open,
            commands::fs_list,
            commands::fs_read,
            commands::fs_write,
            commands::data_write_bytes,
            commands::fs_read_bytes,
            commands::fs_delete,
            commands::fs_search,
            commands::find_agents_md,
            commands::skill_install,
            mcp::mcp_start,
            mcp::mcp_send,
            mcp::mcp_stop,
            cmd::cmd_run,
            cmd::cmd_kill,
            live::live_start,
            live::live_stop,
            live::live_list,
            snapshot::snapshot_create,
            snapshot::checkpoint_files,
            snapshot::snapshot_restore,
            snapshot::snapshot_delete,
            inspect::page_inspect,
            remote::keep_awake,
            remote::set_close_to_tray,
            update::update_run,
            backup::backup_list,
            backup::backup_create,
            backup::backup_restore,
            backup::backup_open,
            update::update_manifest_override,
            update::update_configured,
            headless::cli_job,
            headless::cli_write,
            headless::cli_exit,
            headless::telegram_api_base,
        ])
        .build(context)
        .expect("errore durante l'avvio di Hexagon");

    app.run(|handle, event| {
        // Alla chiusura spegne i server MCP e i comandi ancora attivi.
        if let RunEvent::Exit = event {
            handle.state::<mcp::McpState>().stop_all();
            handle.state::<cmd::CmdState>().kill_all();
            handle.state::<live::LiveState>().stop_all();
            remote::keep_awake(false);
        }
    });
}
