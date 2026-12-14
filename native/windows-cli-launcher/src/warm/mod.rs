//! The rendezvous only transfers unclaimed pipe handles. No command crosses the named pipe.
mod context;
mod worker;

use std::env;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};
use std::ptr::{null, null_mut};
use std::thread::sleep;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Pipes::*;
use windows_sys::Win32::System::Threading::*;
use worker::{Lease, Slot};

pub const SERVE: &str = "--orca-pwsh-reserve-v1";
const IDLE: Duration = Duration::from_secs(180);
const TRIM: Duration = Duration::from_secs(100);
const BURST: Duration = Duration::from_secs(2);
const MAX_DEPTH: usize = 4;
const SHARED_SPARES: usize = 6;
const MAX_SPARES: usize = 12;
const REFILL_GRACE: Duration = Duration::from_millis(75);

fn wide(name: &str) -> Vec<u16> {
    name.encode_utf16().chain([0]).collect()
}

// A burst can borrow more slots without raising the login-wide limit of 12 spare shells.
fn reserve(indices: impl Iterator<Item = usize>) -> Option<OwnedHandle> {
    for index in indices {
        let name = wide(&format!(r"Local\OrcaPowerShellSpare-{index}"));
        unsafe {
            let guard = context::owned(CreateMutexW(null(), 0, name.as_ptr()))?;
            if GetLastError() != ERROR_ALREADY_EXISTS {
                return Some(guard);
            }
        }
    }
    None
}

fn pipe_name(key: &str) -> String {
    format!(r"\\.\pipe\{key}")
}

fn receive<const N: usize>(pipe: &mut File, timeout: Duration) -> Option<[u8; N]> {
    let start = Instant::now();
    let mut count = 0;
    while start.elapsed() < timeout {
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
        {
            return None;
        }
        if count >= N as u32 {
            let mut data = [0; N];
            pipe.read_exact(&mut data).ok()?;
            return Some(data);
        }
        sleep(Duration::from_millis(1));
    }
    None
}

fn handoff(pipe: &mut File, slot: Slot, owner: u32) -> Option<()> {
    let mut pid = 0;
    if unsafe { GetNamedPipeClientProcessId(pipe.as_raw_handle(), &mut pid) } == 0 {
        return None;
    }
    let client = context::adapter(pid, 0)?;
    if context::parent(client.as_raw_handle())? != owner {
        return None;
    }
    pipe.write_all(&slot.offer()?).ok()?;
    if receive::<1>(pipe, Duration::from_millis(250))? != [1] {
        return None;
    }
    drop(slot);
    pipe.write_all(&[1]).ok()?;
    // DisconnectNamedPipe would discard the unread confirmation.
    let _ = receive::<1>(pipe, Duration::from_millis(80));
    Some(())
}

// The seeding command must have exited normally and Codex released kill-on-close.
fn released() -> bool {
    let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    unsafe {
        QueryInformationJobObject(
            null_mut(),
            JobObjectExtendedLimitInformation,
            (&raw mut info).cast(),
            std::mem::size_of_val(&info) as u32,
            null_mut(),
        ) != 0
            && info.BasicLimitInformation.LimitFlags == JOB_OBJECT_LIMIT_BREAKAWAY_OK
    }
}

pub fn serve(shell: &Path, owner: u32) -> Option<()> {
    let codex = context::codex(owner)?;
    let name = wide(&pipe_name(&context::key(owner)?));
    let raw = unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_NOWAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            128,
            128,
            0,
            null(),
        )
    };
    let mut pipe = File::from(context::owned(raw)?);
    // Reserve one slot per pool first, so busy clients cannot starve a new conversation.
    let _base = reserve((0..MAX_SPARES).rev())?;
    let mut extras = Vec::with_capacity(MAX_DEPTH - 1);
    let mut slots: Vec<Slot> = Vec::with_capacity(MAX_DEPTH);
    let mut refill = Instant::now();
    let mut depth = 2;
    let mut last = Instant::now();
    let mut available = false;
    while last.elapsed() < IDLE
        && unsafe { WaitForSingleObject(codex.as_raw_handle(), 0) } == WAIT_TIMEOUT
    {
        if last.elapsed() >= TRIM {
            depth = 1;
            slots.truncate(1);
            extras.clear();
        }
        while slots.len() < depth && (slots.is_empty() || Instant::now() >= refill) {
            if !slots.is_empty() {
                let Some(permit) = reserve(0..SHARED_SPARES) else {
                    refill = Instant::now() + Duration::from_secs(1);
                    break;
                };
                extras.push(permit);
            }
            slots.push(Slot::start(shell)?);
        }
        for slot in &mut slots {
            slot.check()?;
        }
        available = available || released();
        if unsafe {
            ConnectNamedPipe(raw, null_mut()) != 0 || GetLastError() == ERROR_PIPE_CONNECTED
        } {
            if available {
                depth = if last.elapsed() < BURST {
                    MAX_DEPTH
                } else {
                    depth.max(2)
                };
                let start = Instant::now();
                while !slots.is_empty()
                    && !slots.iter().any(|s| s.ready)
                    && start.elapsed() < REFILL_GRACE
                {
                    sleep(Duration::from_millis(3));
                    for slot in &mut slots {
                        slot.check()?;
                    }
                }
                if let Some(i) = slots.iter().position(|s| s.ready) {
                    let slot = slots.remove(i);
                    let _permit = extras.pop();
                    if handoff(&mut pipe, slot, owner).is_some() {
                        last = Instant::now();
                    }
                }
            }
            unsafe {
                DisconnectNamedPipe(raw);
            }
        }
        let delay = if last.elapsed() < BURST { 2 } else { 24 };
        sleep(Duration::from_millis(delay));
    }
    Some(())
}

fn acquire(shell: &Path, owner: u32, key: &str, wanted: bool) -> Option<Lease> {
    let name = pipe_name(key);
    let path = wide(&name);
    if unsafe { WaitNamedPipeW(path.as_ptr(), if wanted { 55 } else { 1 }) } == 0 {
        if unsafe { GetLastError() == ERROR_FILE_NOT_FOUND } {
            context::isolate_handles()?;
            Command::new(env::current_exe().ok()?)
                .args([SERVE, &owner.to_string()])
                .creation_flags(CREATE_NO_WINDOW)
                .env_remove("CODEX_TOOL_CALL_ID")
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .ok()?;
        }
        return None;
    }
    if !wanted {
        return None;
    }
    // Several callers may pass WaitNamedPipe together. Only retry before claiming a slot.
    let start = Instant::now();
    let mut pipe = loop {
        match OpenOptions::new()
            .read(true)
            .write(true)
            .security_qos_flags(SECURITY_SQOS_PRESENT | SECURITY_ANONYMOUS)
            .open(&name)
        {
            Ok(pipe) => break pipe,
            Err(err)
                if err.raw_os_error() == Some(ERROR_PIPE_BUSY as i32)
                    && start.elapsed() < REFILL_GRACE =>
            {
                sleep(Duration::from_millis(2));
            }
            _ => return None,
        }
    };
    let mut pid = 0;
    if unsafe { GetNamedPipeServerProcessId(pipe.as_raw_handle(), &mut pid) } == 0 {
        return None;
    }
    let server = context::adapter(pid, PROCESS_DUP_HANDLE)?;
    let data = receive(&mut pipe, REFILL_GRACE + Duration::from_millis(80))?;
    let lease = Lease::take(server.as_raw_handle(), data, shell)?;
    pipe.write_all(&[1]).ok()?;
    if receive::<1>(&mut pipe, Duration::from_millis(80))? != [1] {
        return None;
    }
    drop(pipe);
    Some(lease)
}

pub fn route(
    shell: &Path,
    script: &str,
    wanted: bool,
    fallback: &mut &'static str,
) -> Option<io::Result<i32>> {
    let owner = context::eligible()?;
    let key = context::key(owner)?;
    let id = env::var("CODEX_TOOL_CALL_ID").ok()?;
    if id.is_empty() || id.contains(['\r', '\n']) {
        return None;
    }
    *fallback = "cold";
    let lease = acquire(shell, owner, &key, wanted)?;
    *fallback = "incompatible";
    lease.run(script, &id).transpose()
}
