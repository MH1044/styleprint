// Styleprint desktop shell: runs the bundled Express+SQLite server on the
// Node.js runtime the installer ships next to the app (a Tauri sidecar,
// fetched at build time by scripts/fetch-node.mjs), shows a startup page
// while it comes up, then points the window at it. No Rust reimplementation
// of app logic — the server is the app. That includes the sign-in with publik:
// the server decides when the app opens, and this shell only shows the publik
// page the server asks for, in a window of its own.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, RunEvent, Url, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};

/// The app's usual port. Keeping it fixed keeps the window's origin, and with
/// it the UI's saved settings, the same from one launch to the next.
const PREFERRED_PORT: u16 = 47821;
const STARTUP_TIMEOUT: Duration = Duration::from_secs(60);
const STDERR_TAIL_LINES: usize = 40;
/// Starts a line that is a message between this shell and its server, in
/// either direction (see server/src/shell.ts). Never printed: it can hold a
/// sign-in link.
const SHELL_MARK: &str = "@styleprint-shell ";
const PUBLIK_WINDOW: &str = "publik";

/// The running server, stopped when the app exits.
struct ServerProcess(Mutex<Option<Child>>);

/// What the shell needs to find and recognise the server it started.
struct ServerInfo {
    port: u16,
    instance: String,
    stderr_tail: Arc<Mutex<VecDeque<String>>>,
}

/// This end of the server's stdin. The thread that reads the server's output
/// holds it for as long as the server runs; once it is closed, the server exits.
type ServerStdin = Arc<Mutex<ChildStdin>>;

/// A publik page the server wants shown inside the app: the sign-in, or the plans.
#[derive(serde::Deserialize)]
struct PublikView {
    id: u64,
    url: String,
}

#[derive(serde::Deserialize)]
struct ServerMessage {
    show: PublikView,
}

impl ServerInfo {
    fn stderr_tail(&self) -> String {
        let tail = self.stderr_tail.lock().unwrap();
        tail.iter().cloned().collect::<Vec<_>>().join("\n")
    }
}

/// A failure to start, as shown on the startup page.
struct StartupError {
    message: String,
    details: String,
}

impl StartupError {
    fn new(message: impl Into<String>, details: impl Into<String>) -> Self {
        Self { message: message.into(), details: details.into() }
    }

    fn help() -> &'static str {
        if cfg!(target_os = "macos") {
            "If you've just installed Styleprint, macOS may have blocked part of the app. \
             Open System Settings, then Privacy & Security, and choose Open Anyway; or run \
             `xattr -cr /Applications/Styleprint.app` in Terminal. Then open Styleprint again."
        } else if cfg!(windows) {
            "If your antivirus removed or blocked node.exe in the Styleprint folder, restore it \
             or reinstall Styleprint, then open it again."
        } else {
            "Try closing Styleprint and opening it again."
        }
    }

    fn to_json(&self) -> String {
        serde_json::json!({ "message": self.message, "details": self.details, "help": Self::help() }).to_string()
    }
}

/// `resource_dir()` returns a Windows extended-length (`\\?\`-prefixed) path.
/// Node's own file APIs handle that fine, but its CLI entry-point resolver
/// does not — passing a `\\?\C:\...` path as the script argument makes it
/// mis-parse the drive letter and fail with EISDIR on "C:". Strip the prefix
/// for this one use; it's a no-op on non-Windows paths.
fn strip_verbatim_prefix(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    s.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(s)
}

/// The Node.js runtime bundled with the app. Tauri installs `externalBin`
/// sidecars next to the app's own executable, with the target triple
/// dropped from the name: Contents/MacOS/node inside the .app, node.exe
/// beside styleprint.exe on Windows.
fn bundled_node() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("could not locate the app executable: {e}"))?;
    let dir = exe.parent().ok_or("the app executable has no parent directory")?;
    let node = dir.join(if cfg!(windows) { "node.exe" } else { "node" });
    if node.exists() {
        Ok(node)
    } else {
        Err(format!("the bundled Node.js runtime is missing from {}", node.display()))
    }
}

fn server_entry(resource_dir: &Path) -> Result<PathBuf, String> {
    let entry = resource_dir.join("server").join("index.mjs");
    if entry.exists() {
        Ok(entry)
    } else {
        Err(format!("the bundled server is missing from {}", entry.display()))
    }
}

/// `node` on the bundled runtime, without a console window on Windows (the
/// app itself is a GUI program, so a console child would pop one up).
fn node_command(node: &Path) -> Command {
    #[allow(unused_mut)]
    let mut command = Command::new(node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn free_port() -> Result<u16, String> {
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|listener| listener.local_addr())
        .map(|addr| addr.port())
        .map_err(|e| format!("could not find a free local port: {e}"))
}

/// The usual port if it's free, otherwise any free one for this session.
fn choose_port() -> Result<u16, String> {
    if TcpListener::bind(("127.0.0.1", PREFERRED_PORT)).is_ok() {
        Ok(PREFERRED_PORT)
    } else {
        free_port()
    }
}

fn instance_token() -> String {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    format!("{:x}-{:x}", std::process::id(), nanos)
}

/// Starts the server on the bundled runtime, listening on 127.0.0.1 only.
/// Its stdin stays piped and open for as long as the app runs; the server
/// exits when that pipe closes (STYLEPRINT_EXIT_WITH_PARENT), so it can't
/// outlive the app even if the app is force-quit. `on_view` gets each publik
/// page the server asks for.
fn spawn_server(
    node: &Path,
    entry: &Path,
    port: u16,
    home: Option<&Path>,
    on_view: impl Fn(PublikView, &ServerStdin) + Send + 'static,
) -> Result<(Child, ServerInfo), String> {
    let instance = instance_token();
    let mut command = node_command(node);
    command
        .arg(strip_verbatim_prefix(entry))
        .env("PORT", port.to_string())
        .env("STYLEPRINT_HOST", "127.0.0.1")
        .env("STYLEPRINT_INSTANCE", &instance)
        .env("STYLEPRINT_EXIT_WITH_PARENT", "1")
        .env("STYLEPRINT_SHELL", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(home) = home {
        command.env("STYLEPRINT_HOME", home);
    }
    let mut child = command.spawn().map_err(|e| format!("could not run {}: {e}", node.display()))?;

    if let (Some(stdout), Some(stdin)) = (child.stdout.take(), child.stdin.take()) {
        let stdin: ServerStdin = Arc::new(Mutex::new(stdin));
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                match line.strip_prefix(SHELL_MARK) {
                    Some(message) => {
                        if let Ok(message) = serde_json::from_str::<ServerMessage>(message) {
                            on_view(message.show, &stdin);
                        }
                    }
                    None => println!("[server] {line}"),
                }
            }
        });
    }
    let stderr_tail = Arc::new(Mutex::new(VecDeque::new()));
    if let Some(stderr) = child.stderr.take() {
        let tail = Arc::clone(&stderr_tail);
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                eprintln!("[server] {line}");
                let mut tail = tail.lock().unwrap();
                if tail.len() == STDERR_TAIL_LINES {
                    tail.pop_front();
                }
                tail.push_back(line);
            }
        });
    }
    Ok((child, ServerInfo { port, instance, stderr_tail }))
}

/// A minimal HTTP/1.1 GET against the local server: (status, body).
fn http_get(port: u16, path: &str) -> std::io::Result<(u16, String)> {
    let mut stream = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_secs(2))?;
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    write!(stream, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n")?;
    let mut response = String::new();
    stream.read_to_string(&mut response)?;
    let status = response.split(' ').nth(1).and_then(|code| code.parse().ok()).unwrap_or(0);
    let body = response.split_once("\r\n\r\n").map(|(_, body)| body.to_string()).unwrap_or_default();
    Ok((status, body))
}

/// Waits until this server, and not anything else that happens to hold the
/// port, answers /health with the instance token it was started with.
fn wait_until_ready(child: &Mutex<Option<Child>>, server: &ServerInfo) -> Result<(), StartupError> {
    let deadline = Instant::now() + STARTUP_TIMEOUT;
    let expected = format!("\"instance\":\"{}\"", server.instance);
    loop {
        let exited = child.lock().unwrap().as_mut().and_then(|c| c.try_wait().ok().flatten());
        if let Some(status) = exited {
            // Let the stderr relay catch up with the last lines it printed.
            std::thread::sleep(Duration::from_millis(300));
            return Err(StartupError::new(
                format!("The Styleprint server stopped while starting ({status})."),
                server.stderr_tail(),
            ));
        }
        if let Ok((200, body)) = http_get(server.port, "/health") {
            if body.contains(&expected) {
                return Ok(());
            }
        }
        if Instant::now() > deadline {
            return Err(StartupError::new(
                format!("The Styleprint server did not start within {} seconds.", STARTUP_TIMEOUT.as_secs()),
                server.stderr_tail(),
            ));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// Resolves the bundled runtime and server, starts it, and hands the child to
/// app state so it's stopped on exit.
fn start_server(handle: &AppHandle) -> Result<ServerInfo, StartupError> {
    let resource_dir = handle
        .path()
        .resource_dir()
        .map_err(|e| StartupError::new("Styleprint could not find its own files.", e.to_string()))?;
    let entry = server_entry(&resource_dir).map_err(|e| StartupError::new("Styleprint's installation is incomplete.", e))?;
    let node = bundled_node().map_err(|e| StartupError::new("Styleprint's installation is incomplete.", e))?;
    let port = choose_port().map_err(|e| StartupError::new("Styleprint could not start its local server.", e))?;
    let app = handle.clone();
    let on_view = move |view: PublikView, stdin: &ServerStdin| {
        // Its own thread: it waits for the window to close, and the server's output must keep flowing.
        let (app, stdin) = (app.clone(), Arc::clone(stdin));
        std::thread::spawn(move || {
            let result = show_publik_page(&app, &view);
            let ended = serde_json::json!({ "ended": { "id": view.id, "result": result } });
            let _ = writeln!(stdin.lock().unwrap(), "{SHELL_MARK}{ended}");
        });
    };
    let (child, info) = spawn_server(&node, &entry, port, None, on_view)
        .map_err(|e| StartupError::new("Styleprint could not start its local server.", e))?;
    *handle.state::<ServerProcess>().0.lock().unwrap() = Some(child);
    Ok(info)
}

/// publik's sign-in or plans, in a window of its own over the main one: "done"
/// once its /embed/done page has loaded, "closed" when the person closes it.
/// The window keeps nothing (no cookies, no history) after it closes, opens no
/// other window or program, and like the main window has no access to this
/// shell: the app grants no capability to any window. Blocks until it ends, so
/// never call it from the main thread. What it returns does not open the app;
/// the server asks publik itself.
fn show_publik_page(app: &AppHandle, view: &PublikView) -> &'static str {
    if let Some(old) = app.get_webview_window(PUBLIK_WINDOW) {
        let _ = old.destroy();
        // Its label is free once the event loop has removed it.
        for _ in 0..50 {
            if app.get_webview_window(PUBLIK_WINDOW).is_none() {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
    let (Some(main), Ok(url)) = (app.get_webview_window("main"), Url::parse(&view.url)) else { return "closed" };
    let (ended, wait) = std::sync::mpsc::channel();
    let done = ended.clone();
    let window = WebviewWindowBuilder::new(app, PUBLIK_WINDOW, WebviewUrl::External(url))
        .title("Styleprint: publik")
        .inner_size(480.0, 720.0)
        .center()
        .incognito(true)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_navigation(|url| matches!(url.scheme(), "https" | "http" | "about" | "blob" | "data"))
        .on_page_load(move |window, page| {
            // After the page has loaded, so its own work (a payment's return) is over.
            if matches!(page.event(), PageLoadEvent::Finished) && page.url().path().starts_with("/embed/done") {
                let _ = done.send("done");
                let _ = window.close();
            }
        })
        .parent(&main)
        .and_then(|builder| builder.build());
    let window = match window {
        Ok(window) => window,
        Err(e) => {
            eprintln!("could not open publik's page: {e}");
            return "closed";
        }
    };
    window.on_window_event(move |event| {
        if let WindowEvent::Destroyed = event {
            let _ = ended.send("closed");
        }
    });
    wait.recv().unwrap_or("closed")
}

fn stop_server(handle: &AppHandle) {
    if let Some(state) = handle.try_state::<ServerProcess>() {
        if let Some(mut child) = state.0.lock().unwrap().take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn show_startup_error(window: &WebviewWindow, error: &StartupError) {
    let json = error.to_json();
    let _ = window.eval(&format!(
        "window.__STYLEPRINT_STARTUP_ERROR__ = {json}; if (window.showStartupError) window.showStartupError({json});"
    ));
}

/// Exports are saved to the Downloads folder (with "(1)" and so on rather
/// than overwriting), and the page is told where so it can say so. Without a
/// download handler, macOS's WebKit never downloads a file at all.
fn handle_download(saved_to: &Mutex<HashMap<String, PathBuf>>, webview: &Webview, event: DownloadEvent<'_>) -> bool {
    match event {
        DownloadEvent::Requested { url, destination } => {
            saved_to.lock().unwrap().insert(url.to_string(), destination.clone());
        }
        DownloadEvent::Finished { url, path, success } => {
            // macOS doesn't report the path on completion; it's the one chosen at the start.
            let requested = saved_to.lock().unwrap().remove(url.as_str());
            if let (true, Some(path)) = (success, path.or(requested)) {
                let detail = serde_json::json!({ "path": path.display().to_string() });
                let _ = webview.eval(format!(
                    "window.dispatchEvent(new CustomEvent('styleprint:downloaded', {{ detail: {detail} }}));"
                ));
            }
        }
        _ => {}
    }
    true
}

fn main() {
    // Builder check: `PUBLIK_SELF_TEST=1 styleprint.exe` runs the bundled
    // server's own self-test and exits, no window. See
    // https://publikhq.com/skills/setup.md step 6 — this proves the real,
    // built release artifact reaches publik, not a dev server or a script.
    if std::env::var_os("PUBLIK_SELF_TEST").is_some() {
        std::process::exit(run_self_test());
    }
    // Release check for an installed copy, run in CI against every installer:
    // `node scripts/check-installed.mjs styleprint.exe`, which sets
    // STYLEPRINT_SMOKE_TEST=1 and runs a stand-in for publik. No window.
    if std::env::var_os("STYLEPRINT_SMOKE_TEST").is_some() {
        std::process::exit(run_smoke_test());
    }

    let app = tauri::Builder::default()
        .setup(|app| {
            app.manage(ServerProcess(Mutex::new(None)));
            let handle = app.handle().clone();
            let downloads = Mutex::new(HashMap::new());
            let builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Styleprint")
                .inner_size(1200.0, 820.0)
                .min_inner_size(800.0, 600.0)
                .on_download(move |webview, event| handle_download(&downloads, &webview, event));

            match start_server(&handle) {
                Ok(server) => {
                    let window = builder.build()?;
                    std::thread::spawn(move || {
                        let state = handle.state::<ServerProcess>();
                        match wait_until_ready(&state.0, &server) {
                            Ok(()) => {
                                let url = format!("http://127.0.0.1:{}", server.port);
                                if let Ok(url) = tauri::Url::parse(&url) {
                                    let _ = window.navigate(url);
                                }
                            }
                            Err(error) => show_startup_error(&window, &error),
                        }
                    });
                }
                Err(error) => {
                    builder
                        .initialization_script(format!("window.__STYLEPRINT_STARTUP_ERROR__ = {};", error.to_json()))
                        .build()?;
                }
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Styleprint application");

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            stop_server(handle);
        }
    });
}

/// The resource directory, resolved the same way the real app does (so it
/// matches the macOS .app layout too, not just Windows), without starting the
/// event loop or opening a window.
fn resource_dir_without_window() -> Result<PathBuf, String> {
    let app = tauri::Builder::default()
        .build(tauri::generate_context!())
        .map_err(|e| format!("could not initialise the app context: {e}"))?;
    app.path().resource_dir().map_err(|e| format!("could not resolve the resource directory: {e}"))
}

/// Runs the bundled server with PUBLIK_SELF_TEST=1, passes its one line on,
/// and relays its exit code.
fn run_self_test() -> i32 {
    let output = resource_dir_without_window()
        .and_then(|dir| Ok((bundled_node()?, server_entry(&dir)?)))
        .and_then(|(node, entry)| {
            node_command(&node)
                .arg(strip_verbatim_prefix(&entry))
                .env("PUBLIK_SELF_TEST", "1")
                .stdin(Stdio::null())
                .output()
                .map_err(|e| format!("could not run {}: {e}", node.display()))
        });
    let (line, code) = match output {
        Ok(output) => {
            let line = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if line.is_empty() {
                let reason = String::from_utf8_lossy(&output.stderr).trim().to_string();
                (format!("publik self-test: failed: the server said nothing. {reason}"), 1)
            } else {
                (line, output.status.code().unwrap_or(1))
            }
        }
        Err(e) => (format!("publik self-test: failed: {e}"), 1),
    };
    print_to_caller(&line);
    code
}

/// Prints a line on stdout. A Windows GUI program started by name from
/// PowerShell or cmd gets no stdout at all, so there the line goes to the
/// console it was started from.
fn print_to_caller(line: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn AttachConsole(process_id: u32) -> i32;
        }
        const ATTACH_PARENT_PROCESS: u32 = u32::MAX;
        if std::io::stdout().as_raw_handle().is_null() {
            // SAFETY: a plain call with no pointers; it fails harmlessly when the caller has no console.
            unsafe { AttachConsole(ATTACH_PARENT_PROCESS) };
            if let Ok(mut console) = std::fs::OpenOptions::new().write(true).open("CONOUT$") {
                let _ = writeln!(console, "{line}");
                return;
            }
        }
    }
    println!("{line}");
}

fn run_smoke_test() -> i32 {
    match smoke_test() {
        Ok(runtime) => {
            println!("smoke test: ok (Node.js {runtime})");
            0
        }
        Err(e) => {
            eprintln!("smoke test: failed: {e}");
            1
        }
    }
}

/// Starts the bundled server on the bundled runtime exactly as a launch would,
/// but on a free port and a throwaway data folder, then checks that it
/// answers, holds everything back until publik says the computer is signed in,
/// then opens, can open its SQLite database (the one native module), and
/// serves the UI. It has to run against a stand-in for publik on this computer
/// whose wallet is signed in (scripts/check-installed.mjs starts one): the
/// gate is the real one, and a check must never sign a computer up for real.
fn smoke_test() -> Result<String, String> {
    let publik = std::env::var("PUBLIK_ORIGIN").unwrap_or_default();
    if !publik.starts_with("http://127.0.0.1:") {
        return Err("run it with `node scripts/check-installed.mjs <this program>`, which starts a stand-in for publik".into());
    }
    let resource_dir = resource_dir_without_window()?;
    let node = bundled_node()?;
    let entry = server_entry(&resource_dir)?;

    let output = node_command(&node)
        .args(["-p", "process.version + ' ' + process.platform + '-' + process.arch"])
        .output()
        .map_err(|e| format!("could not run {}: {e}", node.display()))?;
    if !output.status.success() {
        return Err(format!("the bundled Node.js failed to run: {}", String::from_utf8_lossy(&output.stderr)));
    }
    let runtime = String::from_utf8_lossy(&output.stdout).trim().to_string();
    println!("smoke test: bundled Node.js {runtime} at {}", node.display());

    let home = std::env::temp_dir().join(format!("styleprint-smoke-{}", std::process::id()));
    let port = free_port()?;
    let (child, info) = spawn_server(&node, &entry, port, Some(&home), |_, _| {})?;
    let child = Mutex::new(Some(child));

    let expect = |path: &str, what: &str, ok: &dyn Fn(&str) -> bool| -> Result<(), String> {
        match http_get(port, path) {
            Ok((200, body)) if ok(&body) => {
                println!("smoke test: {what} ok");
                Ok(())
            }
            Ok((status, body)) => Err(format!("{what}: GET {path} returned {status}: {}", body.chars().take(300).collect::<String>())),
            Err(e) => Err(format!("{what}: GET {path} failed: {e}")),
        }
    };
    let locked = || match http_get(port, "/api/profiles") {
        Ok((403, body)) if body.contains("sign_in_required") => match http_get(port, "/") {
            Ok((200, body)) if body.contains("/assets/gate-") => {
                println!("smoke test: locked before the sign-in ok");
                Ok(())
            }
            other => Err(format!("before the sign-in, GET / did not serve the gate: {other:?}")),
        },
        other => Err(format!("before the sign-in, GET /api/profiles was not refused: {other:?}")),
    };
    let opens = || {
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let last = http_get(port, "/api/gate");
            if matches!(&last, Ok((200, body)) if body.contains("\"open\":true")) {
                println!("smoke test: opens once signed in ok");
                return Ok(());
            }
            if Instant::now() > deadline {
                return Err(format!("the app did not open after the sign-in: {last:?}"));
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    };
    let result = wait_until_ready(&child, &info)
        .map_err(|e| format!("{}\n{}", e.message, e.details))
        .and_then(|()| locked())
        .and_then(|()| opens())
        .and_then(|()| expect("/api/profiles", "database", &|body| body.trim_start().starts_with('[')))
        .and_then(|()| expect("/", "web UI", &|body| body.contains("/assets/index-") && !body.contains("/assets/gate-")));

    if let Some(mut child) = child.lock().unwrap().take() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let _ = std::fs::remove_dir_all(&home);
    result.map(|()| runtime)
}
