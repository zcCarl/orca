//! Skip the Git for Windows outer launcher for a non-interactive Bash invocation.
//! The inner MSYS Bash still parses the entire script, startup files and arguments.
use std::env;
use std::io::{self, IsTerminal};
use std::path::{Path, PathBuf};
use std::process::{self, Command};

fn direct(launcher: &Path) -> Option<Command> {
    if io::stdin().is_terminal() || io::stdout().is_terminal() || io::stderr().is_terminal() {
        return None;
    }
    let arguments: Vec<_> = env::args_os().skip(1).collect();
    let (script, flags) = arguments.split_last()?;
    if script.is_empty() || !(flags == ["-c"] || flags == ["-lc"] || flags == ["-l", "-c"]) {
        return None;
    }
    if ["MSYSTEM", "EXEPATH", "PLINK_PROTOCOL", "MSYS2_PATH_TYPE"]
        .iter()
        .any(|k| env::var_os(k).is_some())
    {
        return None;
    }
    let bin = launcher.parent()?;
    let git = bin.parent()?;
    let mingw = git.join("mingw64/bin");
    let usr = git.join("usr/bin");
    let home = PathBuf::from(env::var_os("HOME").or_else(|| env::var_os("USERPROFILE"))?);
    let inner = usr.join("bash.exe");
    if !mingw.is_dir() || !home.is_absolute() || !inner.is_file() {
        return None;
    }
    let path = env::var_os("PATH")?;
    let dirs = [mingw, usr, home.join("bin")];
    let mut cmd = Command::new(inner);
    cmd.env("EXEPATH", bin)
        .env("MSYSTEM", "MINGW64")
        .env("PLINK_PROTOCOL", "ssh")
        .env(
            "PATH",
            env::join_paths(dirs.into_iter().chain(env::split_paths(&path))).ok()?,
        );
    Some(cmd)
}

fn run() -> io::Result<i32> {
    let path = env::var_os("ORCA_AGENT_GIT_BASH")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute() && p.ends_with("bin/bash.exe") && p.is_file())
        .ok_or_else(|| io::Error::other("Git Bash is unavailable"))?;
    let mut command = direct(&path).unwrap_or_else(|| Command::new(&path));
    #[cfg(windows)]
    if !io::stdin().is_terminal() && !io::stdout().is_terminal() && !io::stderr().is_terminal() {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    if env::var_os("ORCA_AGENT_GIT_BASH_PINNED").is_some() {
        command.env("CLAUDE_CODE_GIT_BASH_PATH", &path);
    } else {
        command.env_remove("CLAUDE_CODE_GIT_BASH_PATH");
    }
    let result = command
        .env_remove("ORCA_AGENT_GIT_BASH")
        .env_remove("ORCA_AGENT_GIT_BASH_PINNED")
        .args(env::args_os().skip(1))
        .status()?;
    Ok(result.code().unwrap_or(1))
}

fn main() {
    process::exit(run().unwrap_or_else(|err| {
        eprintln!("Orca Bash adapter: {err}");
        1
    }))
}
