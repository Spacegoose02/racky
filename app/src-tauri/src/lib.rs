//! Racky app shell. The UI is the Racky web app (../web/dist); it talks to the user's Racky
//! server with an API token and keeps an offline copy of notes in the webview's IndexedDB.
//! Desktop extras: tray icon, Ctrl+Alt+N quick note from anywhere, one window, remembers its size.

use tauri::{AppHandle, Emitter, Manager};

/// Bring the main window to the front.
#[cfg(desktop)]
fn show(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        #[cfg(desktop)]
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Show the window and open the quick capture box.
#[cfg(desktop)]
fn quick_note(app: &AppHandle) {
    show(app);
    let _ = app.emit("quick-note", ());
}

#[cfg(desktop)]
fn tray(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

    let open = MenuItem::with_id(app, "open", "Open Racky", true, None::<&str>)?;
    let note = MenuItem::with_id(app, "note", "Quick note\tCtrl+Alt+N", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &note, &sep, &quit])?;

    TrayIconBuilder::with_id("racky")
        .icon(app.default_window_icon().cloned().expect("app icon"))
        .tooltip("Racky")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id.as_ref() {
            "open" => show(app),
            "note" => quick_note(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|t, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                show(t.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default();

    #[cfg(desktop)]
    {
        use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};
        let hotkey = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN);
        builder = builder
            // A second launch just focuses the running app.
            .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show(app)))
            .plugin(tauri_plugin_window_state::Builder::default().build())
            .plugin(
                tauri_plugin_global_shortcut::Builder::new()
                    .with_handler(move |app, sc, ev| {
                        if sc == &hotkey && ev.state() == ShortcutState::Pressed {
                            quick_note(app);
                        }
                    })
                    .build(),
            );
    }

    builder
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            #[cfg(desktop)]
            {
                use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut};
                tray(app)?;
                // Another app may already own the hotkey; Racky still works without it.
                let hotkey = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN);
                if let Err(e) = app.global_shortcut().register(hotkey) {
                    eprintln!("racky: couldn't register Ctrl+Alt+N: {e}");
                }
            }
            #[cfg(mobile)]
            let _ = app;
            Ok(())
        })
        .on_window_event(|window, event| {
            // Closing the window keeps Racky in the tray (quit from the tray menu).
            #[cfg(desktop)]
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
            #[cfg(mobile)]
            let _ = (window, event);
        })
        .run(tauri::generate_context!())
        .expect("error while running Racky");
}
