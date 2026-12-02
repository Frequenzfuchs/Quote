// Verhindert unter Windows ein zusätzliches Konsolenfenster im Release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    quote_lib::run()
}
