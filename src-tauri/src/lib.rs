#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::Command;
use std::time::Duration;
use std::thread;
use std::sync::{Mutex, OnceLock};
use std::fs;
use std::path::PathBuf;
use serde_json::Value;
use tauri::{include_image, AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Size, WindowEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri_plugin_deep_link::DeepLinkExt;

mod storage;
mod uri_launch;

#[cfg(target_os = "windows")]
mod win_priority {
    use std::collections::{HashMap, HashSet};
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetCurrentProcessId, OpenProcess, SetPriorityClass, HIGH_PRIORITY_CLASS,
        PROCESS_SET_INFORMATION,
    };

    // 提前到创建 WebView 之前。保持 HIGH，给输入、磁盘和桌面合成器留出调度机会。
    pub fn boost_main() {
        use windows_sys::Win32::System::Threading::{
            GetCurrentThread, ProcessPowerThrottling, SetProcessInformation, SetThreadPriority,
            PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
            PROCESS_POWER_THROTTLING_STATE, THREAD_PRIORITY_HIGHEST,
        };
        unsafe {
            SetPriorityClass(GetCurrentProcess(), HIGH_PRIORITY_CLASS);
            SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST);
            let throttling = PROCESS_POWER_THROTTLING_STATE {
                Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
                ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
                StateMask: 0,
            };
            SetProcessInformation(
                GetCurrentProcess(), ProcessPowerThrottling,
                &throttling as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
            );
        }
    }

    pub fn boost_tree() {
        unsafe {
            SetPriorityClass(GetCurrentProcess(), HIGH_PRIORITY_CLASS);
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE {
                return;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut parents: HashMap<u32, u32> = HashMap::new();
            let mut names: HashMap<u32, String> = HashMap::new();
            if Process32FirstW(snapshot, &mut entry) != 0 {
                loop {
                    parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
                    names.insert(
                        entry.th32ProcessID,
                        String::from_utf16_lossy(&entry.szExeFile)
                            .trim_end_matches('\0')
                            .to_ascii_lowercase(),
                    );
                    if Process32NextW(snapshot, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snapshot);
            let root = GetCurrentProcessId();
            let mut queue = vec![root];
            let mut seen: HashSet<u32> = HashSet::from([root]);
            let mut index = 0;
            while index < queue.len() {
                let parent = queue[index];
                index += 1;
                for (&pid, &ppid) in parents.iter() {
                    if ppid == parent && seen.insert(pid) {
                        queue.push(pid);
                    }
                }
            }
            for pid in queue.into_iter().skip(1) {
                let Some(name) = names.get(&pid) else { continue };
                if name != "msedgewebview2.exe" {
                    continue;
                }
                let handle = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
                if !handle.is_null() {
                    SetPriorityClass(handle, HIGH_PRIORITY_CLASS);
                    CloseHandle(handle);
                }
            }
        }
    }
}


use uri_launch::{UriLaunch, WindowMode};

fn http_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    if let Some(client) = CLIENT.get() { return Ok(client); }
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|error| error.to_string())?;
    let _ = CLIENT.set(client);
    CLIENT.get().ok_or_else(|| "network client unavailable".to_string())
}

#[derive(Default)]
struct PendingUris(Mutex<Vec<String>>);

#[derive(Default)]
struct MainWindowMode(Mutex<WindowPresentation>);

#[derive(Clone, Copy, Default)]
struct WindowPresentation {
    mode: Option<WindowMode>,
    restore_bounds: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>,
}

fn is_homework_manage_uri(_uri: &str) -> bool {
    // TODO: 暂时禁用悬浮作业板（窗口出现约 1 秒后消失，后续再修）
    false
}

/// Independent floating homework manager window (works with or without main visible).
fn open_homework_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("homework") {
        let _ = window.unminimize();
        let _ = window.show();
        let visible = window.is_visible().unwrap_or(false);
        if visible {
            let _ = window.set_focus();
            app.emit("cytime:homework-manage", "reveal").ok();
            return;
        }
        // Zombie / hidden handle: destroy and recreate so second URI works.
        let _ = window.destroy();
    }
    // Always boot from SPA entry; frontend routes by window label "homework".
    let url = WebviewUrl::App("index.html".into());
    let result = WebviewWindowBuilder::new(app, "homework", url)
        .title("CyTime 作业管理")
        .inner_size(440.0, 640.0)
        .min_inner_size(360.0, 420.0)
        .resizable(true)
        .decorations(true)
        .shadow(true)
        .center()
        .always_on_top(true)
        .focused(true)
        .build();
    match result {
        Ok(window) => {
            app.emit("cytime:homework-manage", "opened").ok();
            let _ = window.set_focus();
        }
        Err(error) => {
            eprintln!("failed to open homework window: {error}");
            // Label may be stale — try once more after destroy.
            if let Some(old) = app.get_webview_window("homework") { let _ = old.destroy(); }
            let retry = WebviewWindowBuilder::new(app, "homework", WebviewUrl::App("index.html".into()))
                .title("CyTime 作业管理")
                .inner_size(440.0, 640.0)
                .min_inner_size(360.0, 420.0)
                .resizable(true)
                .decorations(true)
                .shadow(true)
                .center()
                .always_on_top(true)
                .focused(true)
                .build();
            if let Err(retry_error) = retry {
                eprintln!("homework window retry failed: {retry_error}");
            } else {
                app.emit("cytime:homework-manage", "opened").ok();
            }
        }
    }
}


fn storage_path(app: &AppHandle) -> Result<PathBuf, String> {
    let executable_dir = std::env::current_exe().ok().and_then(|path| path.parent().map(PathBuf::from)).map(|path| path.join("data").join("cytime-data.json"));
    let app_data = app.path().app_data_dir().map_err(|error| error.to_string())?.join("cytime-data.json");
    if let Some(path) = executable_dir {
        if let Some(parent) = path.parent() {
            if fs::create_dir_all(parent).is_ok() {
                let writable = if path.exists() { fs::OpenOptions::new().append(true).open(&path).is_ok() } else {
                    let probe = parent.join(".cytime-write-test");
                    let result = fs::write(&probe, b"ok").is_ok();
                    let _ = fs::remove_file(probe);
                    result
                };
                if writable {
                return Ok(path);
                }
            }
        }
    }
    if let Some(parent) = app_data.parent() { fs::create_dir_all(parent).map_err(|error| error.to_string())?; }
    Ok(app_data)
}

fn write_json_file(path: &PathBuf, value: &Value) -> Result<(), String> {
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, serde_json::to_vec_pretty(value).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    fs::rename(&temporary, path).map_err(|error| error.to_string())
}

#[tauri::command]
fn application_platform() -> &'static str {
    "tauri"
}

#[tauri::command]
fn desktop_startup_args() -> Vec<String> {
    std::env::args().skip(1).collect()
}

#[tauri::command]
fn desktop_pending_uris(state: tauri::State<'_, PendingUris>) -> Vec<String> {
    state.0.lock().map(|mut pending| std::mem::take(&mut *pending)).unwrap_or_default()
}

static STORAGE_LOCK: Mutex<()> = Mutex::new(());

fn read_storage_inner(app: &AppHandle) -> Result<Value, String> {
    let path = storage_path(app)?;
    if !path.exists() { return Ok(Value::Object(serde_json::Map::new())); }
    serde_json::from_slice(&fs::read(path).map_err(|error| error.to_string())?).map_err(|error| error.to_string())
}

#[tauri::command]
async fn storage_read_all(app: AppHandle) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = STORAGE_LOCK.lock().map_err(|error| error.to_string())?;
        read_storage_inner(&app)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn storage_write(app: AppHandle, key: String, value: Value) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = STORAGE_LOCK.lock().map_err(|error| error.to_string())?;
        let path = storage_path(&app)?;
        let mut all = read_storage_inner(&app)?;
        all.as_object_mut().ok_or_else(|| "storage is not an object".to_string())?.insert(key, value);
        write_json_file(&path, &all)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
async fn storage_apply(app: AppHandle, values: Value, remove_keys: Vec<String>, clear: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = STORAGE_LOCK.lock().map_err(|error| error.to_string())?;
        let path = storage_path(&app)?;
        let all = read_storage_inner(&app)?;
        let next = storage::apply_changes(&all, &values, &remove_keys, clear)?;
        write_json_file(&path, &next)
    }).await.map_err(|error| error.to_string())?
}

#[tauri::command]
fn desktop_write_file(path: String, content: String) -> Result<(), String> {
    fs::write(path, content).map_err(|error| error.to_string())
}

#[tauri::command]
async fn desktop_check_update() -> Result<Value, String> {
    let mirrors = [
        "https://gh.昔涟.cn/repos/Cyrene2008/CyTime/releases/latest",
        "https://v4.gh-proxy.com/repos/Cyrene2008/CyTime/releases/latest",
        "https://api.github.com/repos/Cyrene2008/CyTime/releases/latest",
    ];
    let mut last_error = String::new();
    for url in mirrors {
        match desktop_fetch_json(url.to_string()).await {
            Ok(value) => return Ok(value),
            Err(error) => last_error = error,
        }
    }
    Err(last_error)
}

#[tauri::command]
async fn desktop_download_update(url: String) -> Result<(), String> {
    let parsed = reqwest::Url::parse(&url).map_err(|error| error.to_string())?;
    let host = parsed.host_str().unwrap_or_default();
    let allowed = parsed.scheme() == "https" && (
        host == "github.com"
            || host.ends_with(".gh-proxy.com")
            || host.ends_with(".昔涟.cn")
    );
    if !allowed {
        return Err("更新地址不受支持".to_string());
    }
    let response = http_client()?
        .get(parsed)
        .timeout(Duration::from_secs(180))
        .send()
        .await
        .map_err(|error| error.to_string())?
        .error_for_status()
        .map_err(|error| format!("下载安装包失败：HTTP {status}", status = error.status().map(|value| value.as_u16()).unwrap_or(0)))?;
    let content_type = response.headers().get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if content_type.contains("text/html") {
        return Err("下载到的是网页而不是安装包，请打开 Release 页面手动下载".to_string());
    }
    let bytes = response.bytes().await.map_err(|error| error.to_string())?;
    if bytes.len() < 64 || bytes[0] != b'M' || bytes[1] != b'Z' {
        return Err("下载文件无效，不是可执行的 Windows 安装包".to_string());
    }
    let path = std::env::temp_dir().join("CyTime-update.exe");
    let _ = fs::remove_file(&path);
    fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Command::new(&path).spawn().map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
fn desktop_set_uri_registration(app: AppHandle, enabled: bool) -> Result<bool, String> {
    if enabled { app.deep_link().register("cytime").map_err(|error| error.to_string())?; }
    else { app.deep_link().unregister("cytime").map_err(|error| error.to_string())?; }
    Ok(enabled)
}

fn main_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    app.get_webview_window("main").ok_or_else(|| "main window unavailable".to_string())
}

fn apply_window_mode(app: &AppHandle, window: &WebviewWindow, mode: WindowMode) -> Result<(), String> {
    let state = app.state::<MainWindowMode>();
    let previous = *state.0.lock().map_err(|error| error.to_string())?;
    let mut restore_bounds = None;
    match mode {
        WindowMode::Mini => {
            let _ = window.set_focusable(false);
            // 始终保留自己的标题栏：系统标题栏会和多出来的自定义标题栏叠成两条。
            let _ = window.set_decorations(false);
            window.set_resizable(false).map_err(|error| error.to_string())?;
            window.set_min_size(Some(Size::Logical(LogicalSize::new(960.0, 720.0)))).map_err(|error| error.to_string())?;
            window.set_max_size(Some(Size::Logical(LogicalSize::new(960.0, 720.0)))).map_err(|error| error.to_string())?;
            window.set_fullscreen(false).map_err(|error| error.to_string())?;
            window.unmaximize().map_err(|error| error.to_string())?;
            window.set_size(Size::Logical(LogicalSize::new(960.0, 720.0))).map_err(|error| error.to_string())?;
            window.center().ok();
            // Mini stays above other windows but must not steal keyboard focus (touch desks).
            let _ = window.set_always_on_top(true);
        }
        WindowMode::Normal => {
            let _ = window.set_always_on_top(false);
            let _ = window.set_decorations(false);
            let _ = window.set_focusable(true);
            window.set_resizable(true).map_err(|error| error.to_string())?;
            window.set_min_size(Some(Size::Logical(LogicalSize::new(1280.0, 720.0)))).map_err(|error| error.to_string())?;
            window.set_max_size(None::<Size>).map_err(|error| error.to_string())?;
            window.set_fullscreen(false).map_err(|error| error.to_string())?;
            window.unmaximize().map_err(|error| error.to_string())?;
            window.set_size(Size::Logical(LogicalSize::new(1600.0, 1000.0))).map_err(|error| error.to_string())?;
            window.center().ok();
        }
        WindowMode::Max => {
            let _ = window.set_always_on_top(false);
            let _ = window.set_decorations(false);
            let _ = window.set_focusable(true);
            window.set_resizable(true).map_err(|error| error.to_string())?;
            window.set_min_size(Some(Size::Logical(LogicalSize::new(1280.0, 720.0)))).map_err(|error| error.to_string())?;
            window.set_max_size(None::<Size>).map_err(|error| error.to_string())?;
            window.set_fullscreen(false).map_err(|error| error.to_string())?;
            let minimized = window.is_minimized().unwrap_or(false);
            if !minimized && window.is_visible().map_err(|error| error.to_string())? {
                window.maximize().map_err(|error| error.to_string())?;
            } else if !minimized && !window.is_maximized().unwrap_or(false) {
                // Tao on Windows calls ShowWindow(SW_MAXIMIZE), even on a hidden window.
                // Layout against the monitor's work area now, and maximize when we reveal it.
                if let Some(monitor) = window.current_monitor().ok().flatten().or_else(|| window.primary_monitor().ok().flatten()) {
                    restore_bounds = previous.restore_bounds.or_else(|| Some((window.outer_position().ok()?, window.inner_size().ok()?)));
                    window.set_position(monitor.work_area().position).map_err(|error| error.to_string())?;
                    window.set_size(monitor.work_area().size).map_err(|error| error.to_string())?;
                }
            }
        }
        WindowMode::Full => {
            let _ = window.set_always_on_top(false);
            let _ = window.set_focusable(true);
            // 已经在全屏时重复请求必须完全幂等：unmaximize + set_fullscreen
            // 会把窗口拉出全屏再塞回去，导致错位和标题栏状态错乱。
            if window.is_fullscreen().unwrap_or(false) {
                let _ = window.set_decorations(false);
                *state.0.lock().map_err(|error| error.to_string())? =
                    WindowPresentation { mode: Some(mode), restore_bounds: None };
                return Ok(());
            }
            window.set_resizable(true).map_err(|error| error.to_string())?;
            window.set_min_size(Some(Size::Logical(LogicalSize::new(1280.0, 720.0)))).map_err(|error| error.to_string())?;
            window.set_max_size(None::<Size>).map_err(|error| error.to_string())?;
            let _ = window.set_decorations(false);
            window.unmaximize().map_err(|error| error.to_string())?;
            if let Err(error) = window.set_fullscreen(true) {
                let _ = window.set_decorations(false);
                return Err(error.to_string());
            }
        }
    }
    *state.0.lock().map_err(|error| error.to_string())? = WindowPresentation { mode: Some(mode), restore_bounds };
    Ok(())
}

fn reveal_main_window(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    let state = app.state::<MainWindowMode>();
    let (mode, restore_bounds) = {
        let mut presentation = state.0.lock().map_err(|error| error.to_string())?;
        (presentation.mode, presentation.restore_bounds.take())
    };
    if let Some((position, size)) = restore_bounds {
        // Keep the actual restore bounds when a staged maximized window is unmaximized later.
        let _ = window.set_position(position);
        let _ = window.set_size(size);
    }
    if window.is_minimized().unwrap_or(false) {
        window.unminimize().map_err(|error| error.to_string())?;
    }
    if mode == Some(WindowMode::Max) && !window.is_maximized().unwrap_or(false) {
        window.maximize().map_err(|error| error.to_string())?;
    }
    window.show().map_err(|error| error.to_string())?;
    let _ = window.emit("cytime:main-shown", ());
    // Late-created WebView2 renderers may have missed the initial boost window.
    #[cfg(windows)]
    std::thread::spawn(win_priority::boost_tree);
    if mode != Some(WindowMode::Mini) {
        // Windows can refuse the foreground request during login. The window
        // is already shown, so this must not cancel the first animation.
        let _ = window.set_focus();
    }
    Ok(())
}

fn handle_activation<'a>(app: &AppHandle, arguments: impl IntoIterator<Item = &'a str>) {
    let mut auto_start = false;
    let mut uris = Vec::new();
    for argument in arguments {
        if argument.starts_with("cytime://") {
            uris.push(argument);
        } else if argument == "--cyrene-auto-start" {
            auto_start = true;
        }
    }
    if uris.is_empty() {
        if !auto_start {
            let _ = main_window(app).and_then(|window| reveal_main_window(app, &window));
        }
        return;
    }

    // Queue links while the main WebView is starting. Live listeners receive the same raw URL.
    let state = app.state::<PendingUris>();
    if let Ok(mut pending) = state.0.lock() {
        pending.extend(uris.iter().map(|uri| (*uri).to_owned()));
    }
    if uris.iter().any(|uri| is_homework_manage_uri(uri)) { open_homework_window(app); }
    for uri in uris {
        let _ = app.emit("cytime:open-url", uri);
    }
}

#[tauri::command]
fn desktop_window_mode(app: AppHandle, mode: String, reveal: Option<bool>) -> Result<(), String> {
    let mode = WindowMode::parse(&mode).ok_or_else(|| "unknown window mode".to_string())?;
    let window = main_window(&app)?;
    apply_window_mode(&app, &window, mode)?;
    if reveal.unwrap_or(true) { reveal_main_window(&app, &window)?; }
    Ok(())
}

#[tauri::command]
async fn desktop_prepare_uri(app: AppHandle, uri: String, fallback_mode: Option<String>) -> Result<UriLaunch, String> {
    let launch = UriLaunch::parse(uri, fallback_mode.as_deref())?;
    let Some(mode) = launch.mode else { return Ok(launch) };
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let main_app = app.clone();
    // Setters dispatch window work asynchronously when called off the main thread.
    // Resolve the command only after the mode has been applied to the native window.
    app.run_on_main_thread(move || {
        let result = main_window(&main_app).and_then(|window| apply_window_mode(&main_app, &window, mode));
        let _ = sender.try_send(result);
    }).map_err(|error| error.to_string())?;
    receiver.recv().await.ok_or_else(|| "main window preparation interrupted".to_string())??;
    Ok(launch)
}

#[cfg(windows)]
fn scheduled_task_command(executable: &std::path::Path, hidden: bool) -> String {
    if hidden {
        format!("\"{}\" --cyrene-auto-start", executable.display())
    } else {
        format!("\"{}\"", executable.display())
    }
}

#[cfg(windows)]
fn run_scheduled_task(arguments: &[&str], elevated: bool) -> Result<bool, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    if elevated {
        let argument_list = arguments.iter().map(|argument| format!("'{}'", argument.replace('`', "``").replace('\'', "''"))).collect::<Vec<_>>().join(",");
        let script = format!("$p=Start-Process -FilePath 'schtasks.exe' -ArgumentList @({argument_list}) -Verb RunAs -Wait -PassThru; exit $p.ExitCode");
        return Ok(Command::new("powershell").creation_flags(CREATE_NO_WINDOW).args(["-NoProfile", "-NonInteractive", "-Command", &script]).status().map_err(|error| error.to_string())?.success());
    }
    Ok(Command::new("schtasks").creation_flags(CREATE_NO_WINDOW).args(arguments).status().map_err(|error| error.to_string())?.success())
}

#[cfg(windows)]
fn registry_startup_command(command: &str, enabled: bool) -> Result<bool, String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let output = if enabled {
        Command::new("reg").creation_flags(CREATE_NO_WINDOW).args([
            "add",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            "CyTime",
            "/t",
            "REG_SZ",
            "/d",
            command,
            "/f",
        ]).output()
    } else {
        Command::new("reg").creation_flags(CREATE_NO_WINDOW).args([
            "delete",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            "CyTime",
            "/f",
        ]).output()
    };
    let output = output.map_err(|error| error.to_string())?;
    // 关闭时值可能本来就不存在，不能因此报错。
    Ok(output.status.success() || !enabled)
}

#[tauri::command]
fn desktop_set_autostart(enabled: bool, hidden: Option<bool>) -> Result<bool, String> {
    #[cfg(windows)]
    {
        let task_name = "CyTime 昔时时钟";
        let silent = hidden.unwrap_or(true);
        let executable = std::env::current_exe().map_err(|error| error.to_string())?;
        let command = scheduled_task_command(&executable, silent);
        if enabled {
            // 1) 先创建普通任务，绝大多数情况不需要 UAC；
            // 2) 失败（如残留的 HIGHEST 任务）再请求管理员；
            // 3) 仍然失败就回退到 HKCU\Run，保证没有管理员权限也能开机启动。
            let _ = registry_startup_command(&command, false);
            let limited = ["/Create", "/TN", task_name, "/SC", "ONLOGON", "/RL", "LIMITED", "/F", "/TR", command.as_str()];
            if run_scheduled_task(&limited, false).unwrap_or(false) {
                return Ok(true);
            }
            let highest = ["/Create", "/TN", task_name, "/SC", "ONLOGON", "/RL", "HIGHEST", "/F", "/TR", command.as_str()];
            if run_scheduled_task(&highest, true).unwrap_or(false) {
                return Ok(true);
            }
            if registry_startup_command(&command, true).unwrap_or(false) {
                return Ok(true);
            }
            return Err("创建普通任务、请求管理员权限和写入启动项都失败".to_string());
        }
        if run_scheduled_task(&["/Delete", "/TN", task_name, "/F"], false).unwrap_or(false) {
            // 常规删除成功
        } else {
            let _ = run_scheduled_task(&["/Delete", "/TN", task_name, "/F"], true);
        }
        let _ = registry_startup_command(&command, false);
        Ok(false)
    }
    #[cfg(not(windows))]
    {
        let _ = enabled;
        let _ = hidden;
        Err("autostart is currently implemented for Windows only".to_string())
    }
}

#[tauri::command]
async fn desktop_fetch_json(url: String) -> Result<Value, String> {
    let parsed = reqwest::Url::parse(&url).map_err(|error| error.to_string())?;
    let allowed_hosts = [
        "weatherapi.market.xiaomi.com",
        "worldtimeapi.org",
        "timeapi.io",
        "time.cyrene.hk",
        "api.cyrene.hk",
        "quote.cyrene.hk",
        "time.昔涟.cn",
        "api.昔涟.cn",
        "quote.昔涟.cn",
        "ipwho.is",
        "ipapi.co",
        "api.bigdatacloud.net",
        "gh.昔涟.cn",
        "v4.gh-proxy.com",
        "api.github.com",
    ];
    if parsed.scheme() != "https" || !parsed.host_str().is_some_and(|host| allowed_hosts.contains(&host)) {
        return Err("network host is not allowed".to_string());
    }
    let response = http_client()?
        .get(parsed)
        .send()
        .await
        .map_err(|error| error.to_string())?
        .error_for_status()
        .map_err(|error| error.to_string())?;
    response.json::<Value>().await.map_err(|error| error.to_string())
}

#[tauri::command]
async fn desktop_fetch_network_time() -> Result<i64, String> {
    let value = desktop_fetch_json("https://worldtimeapi.org/api/timezone/Etc/UTC".to_string()).await?;
    value.get("unixtime").and_then(Value::as_i64).map(|seconds| seconds * 1000).ok_or_else(|| "time service returned no unix time".to_string())
}

#[tauri::command]
fn desktop_window_action(app: AppHandle, action: String) -> Result<(), String> {
    if action == "close-homework" {
        if let Some(homework) = app.get_webview_window("homework") { let _ = homework.close(); }
        return Ok(());
    }
    let window = main_window(&app)?;
    match action.as_str() {
        "minimize" => window.minimize(),
        // 自绘标题栏的拖动交给原生窗口：Tauri 的 data-tauri-drag-region 只认鼠标事件，
        // 触屏一体机上按在标题栏上拖不动，这里由前端 pointerdown 统一驱动。
        "drag" => window.start_dragging(),
        "maximize" => {
            let mode = if window.is_maximized().map_err(|error| error.to_string())? {
                window.unmaximize().map_err(|error| error.to_string())?;
                WindowMode::Normal
            } else {
                window.maximize().map_err(|error| error.to_string())?;
                WindowMode::Max
            };
            *app.state::<MainWindowMode>().0.lock().map_err(|error| error.to_string())? = WindowPresentation { mode: Some(mode), restore_bounds: None };
            return Ok(());
        }
        "close" | "hide" => window.hide(),
        "show" => return reveal_main_window(&app, &window),
        _ => return Err("unknown window action".to_string()),
    }.map_err(|error| error.to_string())
}

#[tauri::command]
fn desktop_open_homework(app: AppHandle) -> Result<(), String> {
    open_homework_window(&app);
    Ok(())
}

#[cfg(windows)]
fn clear_stale_webview_cache() {
    let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") else { return };
    let root = std::path::PathBuf::from(local_app_data).join("hk.cyrene.cytime");
    let marker = root.join("webview-build.txt");
    let current = env!("CYTIME_BUILD_ID");
    if std::fs::read_to_string(&marker).map(|value| value.trim() == current).unwrap_or(false) {
        return;
    }
    for name in ["Cache", "Code Cache", "GPUCache", "Service Worker", "DawnGraphiteCache", "DawnWebGPUCache", "Session Storage"] {
        let _ = std::fs::remove_dir_all(root.join("EBWebView").join("Default").join(name));
    }
    let _ = std::fs::create_dir_all(&root);
    let _ = std::fs::write(&marker, current);
}

#[cfg(not(windows))]
fn clear_stale_webview_cache() {}

#[cfg(test)]
mod network_tests {
    #[test]
    fn requests_reuse_the_same_network_client() {
        assert!(std::ptr::eq(super::http_client().unwrap(), super::http_client().unwrap()));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let activation_listener = match TcpListener::bind("127.0.0.1:39268") {
        Ok(listener) => Some(listener),
        Err(_) => {
            if let Ok(mut stream) = TcpStream::connect("127.0.0.1:39268") {
                let payload = std::env::args().skip(1).collect::<Vec<_>>().join("\n");
                let _ = stream.write_all(payload.as_bytes());
            }
            return;
        }
    };
    #[cfg(windows)]
    win_priority::boost_main();
    clear_stale_webview_cache();
    tauri::Builder::default()
        .manage(PendingUris::default())
        .manage(MainWindowMode::default())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            handle_activation(app, argv.iter().map(String::as_str));
        }))
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![application_platform, desktop_startup_args, desktop_pending_uris, desktop_prepare_uri, storage_read_all, storage_write, storage_apply, desktop_write_file, desktop_check_update, desktop_download_update, desktop_set_uri_registration, desktop_window_mode, desktop_set_autostart, desktop_fetch_json, desktop_fetch_network_time, desktop_window_action, desktop_open_homework])
        .setup(move |app| {
            #[cfg(target_os = "windows")]
            {
                std::thread::spawn(|| {
                    win_priority::boost_tree();
                    for _ in 0..20 {
                        std::thread::sleep(std::time::Duration::from_millis(1500));
                        win_priority::boost_tree();
                    }
                });
            }

            if let Some(listener) = activation_listener {
                let activation_app = app.handle().clone();
                thread::spawn(move || loop {
                    if let Ok((mut stream, _)) = listener.accept() {
                        let mut payload = String::new();
                        let _ = stream.read_to_string(&mut payload);
                        let main_app = activation_app.clone();
                        let _ = activation_app.run_on_main_thread(move || handle_activation(&main_app, payload.lines()));
                    }
                });
            }
            // Cold start with cytime://homework/manage on argv
            let startup_uris: Vec<String> = std::env::args().filter(|argument| argument.starts_with("cytime://")).collect();
            if startup_uris.iter().any(|argument| is_homework_manage_uri(argument)) {
                open_homework_window(app.handle());
            }
            if let Some(window) = app.get_webview_window("main") {
                window.set_title("CyTime 昔时时钟").ok();
                // The web app shows the main window once it has applied the startup mode.
                let show = MenuItem::with_id(app, "show", "恢复窗口", true, None::<&str>)?;
                let quit = MenuItem::with_id(app, "quit", "退出 CyTime", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&show, &quit])?;
                TrayIconBuilder::new().icon(include_image!("icons/icon.png")).menu(&menu).on_menu_event(|app, event| {
                    if event.id() == "quit" { app.exit(0); }
                    if event.id() == "show" {
                        let _ = main_window(app).and_then(|window| reveal_main_window(app, &window));
                    }
                }).build(app)?;
                let close_handle = window.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event { api.prevent_close(); close_handle.hide().ok(); }
                });
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running CyTime");
}
