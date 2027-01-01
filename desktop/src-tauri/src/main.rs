// Prevents additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewWindow, WindowEvent};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;
use url::Url;

const HUB_PORT: &str = "18765";
const FOCUS_PREFIX: &str = "[HUB_FOCUS] ";

struct SidecarState {
    child: Mutex<Option<CommandChild>>,
    default_archive_dir: PathBuf,
}

fn focus_main_window(app: &AppHandle, target_url: Option<&str>) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        if let Some(raw) = target_url {
            if raw.starts_with(&format!("http://127.0.0.1:{HUB_PORT}/")) {
                if let Ok(parsed) = Url::parse(raw) {
                    let _ = win.navigate(parsed);
                }
            }
        }
    }
}

fn resolve_default_archive_dir(app: &AppHandle) -> PathBuf {
    if let Ok(dl) = app.path().download_dir() {
        return dl.join("MediaManifestHub");
    }
    if let Ok(home) = app.path().home_dir() {
        return home.join("MediaManifestHub");
    }
    PathBuf::from("MediaManifestHub")
}

fn spawn_hub_sidecar(app: &AppHandle, archive_dir: &PathBuf) -> Option<CommandChild> {
    let app_data = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| archive_dir.join(".hub_config"));
    let bin_dir = app_data.join("bin");
    let config_file = app_data.join("config.json");

    let _ = std::fs::create_dir_all(archive_dir);
    let _ = std::fs::create_dir_all(&bin_dir);

    let args = vec![
        "--no-open".to_string(),
        "--desktop".to_string(),
        "--port".to_string(),
        HUB_PORT.to_string(),
        "--data-dir".to_string(),
        archive_dir.to_string_lossy().to_string(),
        "--bin-dir".to_string(),
        bin_dir.to_string_lossy().to_string(),
        "--config".to_string(),
        config_file.to_string_lossy().to_string(),
    ];

    let spawn_result = app
        .shell()
        .sidecar("media-manifest-hub-sidecar")
        .ok()
        .and_then(|cmd| cmd.args(args.clone()).spawn().ok());

    let (mut rx, child) = match spawn_result {
        Some(pair) => pair,
        None => {
            // Dev fallback: run python downloader/hub_sidecar.py directly if sidecar binary isn't built yet
            let mut dev_args = vec!["../downloader/hub_sidecar.py".to_string()];
            dev_args.extend(args);
            match app.shell().command("python").args(dev_args).spawn() {
                Ok(pair) => pair,
                Err(err) => {
                    eprintln!("[Desktop] Failed to start Hub sidecar: {err}");
                    return None;
                }
            }
        }
    };

    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            if let CommandEvent::Stdout(bytes) = event {
                let line = String::from_utf8_lossy(&bytes);
                for segment in line.lines() {
                    let trimmed = segment.trim();
                    if let Some(url) = trimmed.strip_prefix(FOCUS_PREFIX) {
                        focus_main_window(&handle, Some(url.trim()));
                    }
                }
            }
        }
    });

    Some(child)
}

fn shutdown_sidecar(app: &AppHandle) {
    if let Some(state) = app.try_state::<SidecarState>() {
        if let Ok(mut guard) = state.child.lock() {
            if let Some(child) = guard.take() {
                let _ = child.kill();
            }
        }
    }
}

fn open_folder_native(path: &PathBuf) {
    let _ = std::fs::create_dir_all(path);
    #[cfg(target_os = "windows")]
    {
        let _ = std::process::Command::new("explorer").arg(path).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let _ = std::process::Command::new("open").arg(path).spawn();
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = std::process::Command::new("xdg-open").arg(path).spawn();
    }
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open_item = MenuItem::with_id(app, "open_hub", "Open Media Manifest Hub", true, None::<&str>)?;
    let folder_item = MenuItem::with_id(app, "open_folder", "Open Archive Folder", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &folder_item, &quit_item])?;

    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("Media Manifest Hub")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open_hub" => focus_main_window(app, None),
            "open_folder" => {
                if let Some(st) = app.try_state::<SidecarState>() {
                    open_folder_native(&st.default_archive_dir);
                }
            }
            "quit" => {
                shutdown_sidecar(app);
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                focus_main_window(tray.app_handle(), None);
            }
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder.build(app)?;
    Ok(())
}

fn handle_window_event(window: &WebviewWindow, event: &WindowEvent) {
    // Keep background downloads alive in system tray when user closes the window
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        let _ = window.hide();
    }
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            focus_main_window(app, None);
        }))
        .setup(|app| {
            let handle = app.handle();
            let default_archive_dir = resolve_default_archive_dir(handle);
            let child = spawn_hub_sidecar(handle, &default_archive_dir);
            app.manage(SidecarState {
                child: Mutex::new(child),
                default_archive_dir,
            });
            setup_tray(handle)?;
            Ok(())
        })
        .on_window_event(handle_window_event)
        .build(tauri::generate_context!())
        .expect("error while building Media Manifest Hub desktop app");

    app.run(|app_handle, event| {
        if let RunEvent::ExitRequested { .. } | RunEvent::Exit = event {
            shutdown_sidecar(app_handle);
        }
    });
}
