use std::env;
use std::fs::OpenOptions;
use std::io::Write;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::ptr::null_mut;
use std::time::{Duration, Instant};
use windows_sys::Win32::Storage::FileSystem::{SECURITY_ANONYMOUS, SECURITY_SQOS_PRESENT};
use windows_sys::Win32::System::Pipes::PeekNamedPipe;

pub const CHANNEL: &str = "ORCA_COMMAND_ROUTE_CHANNEL";

// A missing observer must never change execution, including in restricted jobs.
pub fn report(route: &str) -> Option<()> {
    let channel = env::var(CHANNEL).ok()?;
    if channel.len() != 32 || !channel.bytes().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let thread = env::var("CODEX_THREAD_ID").ok()?;
    let call = env::var("CODEX_TOOL_CALL_ID").ok()?;
    for id in [&thread, &call] {
        if id.is_empty() || id.len() > 512 || id.chars().any(char::is_control) {
            return None;
        }
    }
    let name = format!(r"\\.\pipe\orca-command-route-{channel}");
    let mut pipe = OpenOptions::new()
        .read(true)
        .write(true)
        .security_qos_flags(SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS)
        .open(name)
        .ok()?;
    pipe.write_all(format!("{thread}\t{call}\t{route}\n").as_bytes())
        .ok()?;
    // Give the observer a chance to record even an instant command before its completion event.
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(8) {
        let mut count = 0;
        if unsafe {
            PeekNamedPipe(
                pipe.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                &mut count,
                null_mut(),
            )
        } == 0
            || count > 0
        {
            break;
        }
        std::thread::yield_now();
    }
    Some(())
}
