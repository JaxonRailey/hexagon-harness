//! hexagon: riga di comando di Hexagon (vedi `headless.rs`); l'app con l'interfaccia è hexagon-gui.
//! Programma da console, così cmd e PowerShell ne aspettano la fine e ne leggono output e codice di uscita.

fn main() {
    std::process::exit(hexagon_lib::headless::cli_main())
}
