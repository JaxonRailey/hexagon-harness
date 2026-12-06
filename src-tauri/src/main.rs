// Evita la finestra del terminale aggiuntiva su Windows nelle build di rilascio.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    hexagon_lib::run()
}
