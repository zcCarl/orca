//! Per-launch PowerShell adapter. The CLI still owns approval, sandbox, job and all three handles.
//! Never install in PATH. Codex's CODEX_POWERSHELL_PATH requires the basename pwsh.exe.
use std::env;
use std::ffi::OsString;
use std::io::{self, IsTerminal, Write};
use std::path::{Path, PathBuf};
use std::process::{self, Command};

mod content;
#[cfg(windows)]
mod receipt;
#[cfg(windows)]
mod warm;

fn report(_route: &str) {
    #[cfg(windows)]
    receipt::report(_route);
}

const CODEX: &str = "try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n";
const DSH: &str = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [System.Text.UTF8Encoding]::new($false); ";

#[cfg(windows)]
fn documents() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    #[link(name = "shell32")]
    extern "system" {
        fn SHGetFolderPathW(
            hwnd: usize,
            folder: i32,
            token: usize,
            flags: u32,
            path: *mut u16,
        ) -> i32;
    }
    let mut path = [0u16; 260];
    // CSIDL_PERSONAL respects OneDrive and redirected profiles. The API writes MAX_PATH units.
    if unsafe { SHGetFolderPathW(0, 5, 0, 0, path.as_mut_ptr()) } != 0 {
        return None;
    }
    let end = path.iter().position(|c| *c == 0)?;
    Some(PathBuf::from(OsString::from_wide(&path[..end])))
}

#[cfg(not(windows))]
fn documents() -> Option<PathBuf> {
    None
}

fn profile_free(shell: &Path) -> Option<()> {
    let user = documents()?.join("PowerShell");
    for dir in [shell.parent()?, user.as_path()] {
        for name in ["profile.ps1", "Microsoft.PowerShell_profile.ps1"] {
            if dir.join(name).try_exists().ok()? {
                return None;
            }
        }
    }
    Some(())
}

fn script<'a>(shell: &Path, args: &'a [OsString]) -> Option<&'a str> {
    let (last, flags) = args.split_last()?;
    let command = last.to_str()?;
    if flags == ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command"] {
        return Some(command.strip_prefix(DSH).unwrap_or(command));
    }
    if flags == ["-NoProfile", "-NonInteractive", "-Command"] {
        return Some(command);
    }
    if flags == ["-Command"] {
        profile_free(shell)?;
    } else if flags != ["-NoProfile", "-Command"] {
        return None;
    }
    Some(command.strip_prefix(CODEX).unwrap_or(command))
}

// Only complete literal tokens. Never re-quote a script or partially execute a pipeline.
fn literals(mut input: &str) -> Option<Vec<&str>> {
    let mut result = Vec::new();
    while !input.is_empty() {
        input = input.trim_start_matches([' ', '\t']);
        if input.is_empty() {
            break;
        }
        let word = if input.starts_with(['\'', '"']) {
            if result.is_empty() {
                return None;
            }
            let quote = input.chars().next()?;
            let (word, tail) = input[1..].split_once(quote)?;
            if (!tail.is_empty() && !tail.starts_with([' ', '\t']))
                || word.contains('\x1b')
                || word.contains(['\r', '\n', '"', '‘', '’', '‚', '‛', '“', '”', '„'])
                || (quote == '"' && word.contains(['$', char::from(96)]))
            {
                return None;
            }
            input = tail;
            word
        } else {
            let (word, tail) = input.split_at(input.find([' ', '\t']).unwrap_or(input.len()));
            if !word
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_./\\:=+*?".contains(&b))
                || word.starts_with(['+', '='])
            {
                return None;
            }
            input = tail;
            word
        };
        if word.is_empty() || matches!(word, "--%" | "-") {
            return None;
        }
        result.push(word);
    }
    Some(result)
}

// Resolve only on the command's own ordered PATH. Ambiguous extensions go back to PowerShell.
fn executable(name: &str) -> Option<PathBuf> {
    let extensions = env::var("PATHEXT").ok()?.to_ascii_lowercase();
    if !extensions.split(';').any(|item| item == ".exe") {
        return None;
    }
    for dir in env::split_paths(&env::var_os("PATH")?) {
        if !dir.is_absolute() {
            return None;
        }
        for ext in std::iter::once(".ps1").chain(extensions.split(';')) {
            if !ext.starts_with('.') || !ext[1..].bytes().all(|b| b.is_ascii_alphanumeric()) {
                return None;
            }
            let path = dir.join(format!("{name}{ext}"));
            if path.try_exists().ok()? {
                return (ext == ".exe" && path.is_file()).then_some(path);
            }
        }
    }
    None
}

enum Route<'a> {
    External(PathBuf, Vec<&'a str>),
    Output(&'a str),
    Exit(i32),
    Read(content::Read<'a>),
}

struct Plan<'a> {
    background: bool,
    route: Route<'a>,
}

fn background_body(input: &str) -> Option<&str> {
    let trim = |c| matches!(c, ' ' | '\t');
    let (key, value) = input.split_once('=')?;
    if !key
        .trim_matches(trim)
        .eq_ignore_ascii_case("$env:ORCA_BACKGROUND_LAUNCH")
    {
        return None;
    }
    let (value, body) = value.split_once([';', '\n'])?;
    if !matches!(
        value.trim_end_matches('\r').trim_matches(trim),
        "1" | "'1'" | "\"1\""
    ) {
        return None;
    }
    Some(body.trim_start_matches([' ', '\t', '\r', '\n']))
}

fn plan(input: &str) -> Option<Plan<'_>> {
    let input = input.trim_matches([' ', '\t', '\r', '\n']);
    let body = background_body(input);
    let script = body.unwrap_or(input);
    let route = if script
        .split_ascii_whitespace()
        .next()?
        .eq_ignore_ascii_case("Get-Content")
    {
        Route::Read(content::parse(script)?)
    } else {
        route(script)?
    };
    Some(Plan {
        background: body.is_some(),
        route,
    })
}

fn route(script: &str) -> Option<Route<'_>> {
    let words = literals(script)?;
    let (first, args) = words.split_first()?;
    match first.to_ascii_lowercase().as_str() {
        "git" | "rg" | "fd" | "node" | "python" | "python3" | "cargo" | "rustc" | "go"
        | "dotnet" | "cmake" | "ninja"
            if !args.is_empty() =>
        {
            Some(Route::External(executable(first)?, args.to_vec()))
        }
        "echo" | "write-output"
            if args.len() == 1
                && !args[0].starts_with(['-', '~', '.'])
                && !args[0].starts_with(|c: char| c.is_ascii_digit()) =>
        {
            Some(Route::Output(args[0]))
        }
        "exit" if args.len() == 1 && script.split_whitespace().nth(1) == Some(args[0]) => {
            let code = args[0].parse::<u8>().ok()?;
            (code.to_string() == args[0]).then_some(Route::Exit(i32::from(code)))
        }
        _ => None,
    }
}

fn child(path: &Path, shell: &Path) -> Command {
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    cmd.env_remove(receipt::CHANNEL);
    #[cfg(windows)]
    if !interactive() {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    if let Ok(adapter) = env::current_exe() {
        for key in ["CODEX_POWERSHELL_PATH", "SHELL", "ComSpec"] {
            if env::var_os(key).as_deref() == Some(adapter.as_os_str()) {
                if key == "ComSpec"
                    || (key == "SHELL" && env::var_os("ORCA_AGENT_PS_PINNED").is_some())
                {
                    cmd.env_remove("ORCA_AGENT_PS_PINNED");
                    cmd.env(key, shell);
                } else {
                    cmd.env_remove(key);
                }
            }
        }
    }
    cmd
}

fn interactive() -> bool {
    io::stdin().is_terminal() || io::stdout().is_terminal() || io::stderr().is_terminal()
}

#[cfg(windows)]
fn warm_compatible(input: &str) -> bool {
    let lower = input.to_ascii_lowercase();
    ![
        "$myinvocation",
        "${myinvocation",
        "$pscommandpath",
        "$psscriptroot",
        "get-history",
        "get-pscallstack",
        "get-commandlineargs",
        "::commandline",
        "#requires",
        "set-psdebug",
        "set-psbreakpoint",
        "start-process",
        "start-job",
    ]
    .iter()
    .any(|key| lower.contains(key))
        && !lower.split_ascii_whitespace().any(|word| word == "using")
        && !input.trim_end().ends_with(char::from(96))
}

fn run() -> io::Result<i32> {
    let shell = Path::new(r"C:\Program Files\PowerShell\7\pwsh.exe");
    let args: Vec<_> = env::args_os().skip(1).collect();
    #[cfg(windows)]
    if args.len() == 2 && args[0] == warm::SERVE {
        let result = args[1]
            .to_str()
            .and_then(|s| s.parse().ok())
            .and_then(|pid| warm::serve(shell, pid));
        return Ok(i32::from(result.is_none()));
    }
    let input = if interactive() {
        None
    } else {
        script(shell, &args)
    };
    let fast = input.and_then(plan);
    let background = fast.as_ref().is_some_and(|p| p.background);
    let route = fast.map(|p| p.route);
    let prepared = match &route {
        Some(Route::Read(read)) => read.prepare(),
        _ => None,
    };
    let mut fallback = "incompatible";
    #[cfg(windows)]
    if let (Some(body), Some(command)) = (input, args.last().and_then(|a| a.to_str())) {
        if command.starts_with(CODEX) && warm_compatible(body) {
            let needs_shell = matches!(route, None | Some(Route::Read(_))) && prepared.is_none();
            if let Some(result) = warm::route(shell, command, needs_shell, &mut fallback) {
                return result;
            }
        }
    }
    let native = || {
        let mut process = child(shell, shell).args(&args).spawn()?;
        report(fallback);
        Ok(process.wait()?.code().unwrap_or(1))
    };
    match route {
        Some(Route::External(path, argv)) => {
            let mut command = child(&path, shell);
            if background {
                command.env("ORCA_BACKGROUND_LAUNCH", "1");
            }
            let mut process = command.args(argv).spawn()?;
            report("direct");
            // pwsh -Command reports $? for a final external command, not $LASTEXITCODE.
            Ok(i32::from(!process.wait()?.success()))
        }
        Some(Route::Output(text)) => {
            write!(io::stdout().lock(), "{text}\r\n")?;
            report("direct");
            Ok(0)
        }
        Some(Route::Exit(code)) => {
            report("direct");
            Ok(code)
        }
        Some(Route::Read(_)) => {
            let Some(bytes) = prepared else {
                return native();
            };
            io::stdout().lock().write_all(&bytes)?;
            report("read");
            Ok(0)
        }
        None => native(),
    }
}

fn main() {
    process::exit(run().unwrap_or_else(|err| {
        eprintln!("Orca PowerShell adapter: {err}");
        1
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_prefix_never_consumes_an_unparsed_suffix() {
        let prefixed = "$env:ORCA_BACKGROUND_LAUNCH='1'\r\n";
        let accepted = plan(&format!("{prefixed}exit 7"))
            .is_some_and(|p| p.background && matches!(p.route, Route::Exit(7)));
        assert!(accepted);
        for input in [
            "$env:ORCA_BACKGROUND_LAUNCH='0'; exit 7",
            "$env:ORCA_BACKGROUND_LAUNCH=$other; exit 7",
            "$env:ORCA_BACKGROUND_LAUNCH='1'; exit 7; exit 2",
            "$env:ORCA_BACKGROUND_LAUNCH=1\nGet-Content a.txt\nGet-Location",
            "$env:ORCA_BACKGROUND_LAUNCH=1; Get-Content a.txt | Select-Object -First 1; exit 7",
        ] {
            assert!(plan(input).is_none(), "{input}");
        }
    }

    #[test]
    fn does_not_consume_script_syntax_as_literal_arguments() {
        assert_eq!(
            literals(r#"rg -n 'a b|\w+' "c:\two words" "#).unwrap(),
            ["rg", "-n", r"a b|\w+", r"c:\two words"]
        );
        for input in [
            "rg a; exit 2",
            "git status | cat",
            "rg $env:HOME",
            "rg x >y",
            "rg --% a",
            "git status\nexit 7",
            "rg 'a''b'",
            "rg a,b",
            "rg x && echo done",
            "rg @args",
            "echo $(exit 7)",
            "rg \"$(pwd)\"",
            "echo 'a’ ; exit 1; ‘b'",
        ] {
            assert_eq!(literals(input), None, "{input}");
        }
    }
}
