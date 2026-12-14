use super::context;
use std::fs::File;
use std::io::{self, Read, Write};
use std::os::windows::io::{AsHandle, AsRawHandle, OwnedHandle};
use std::path::Path;
use std::process::{Child, Stdio};
use std::ptr::{null, null_mut};
use std::thread;
use std::time::Instant;
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Pipes::PeekNamedPipe;
use windows_sys::Win32::System::Threading::*;

// One command line keeps Write-Error from quoting the bootstrap. Locals die before dot-sourcing.
const BOOT: &str = concat!(
    "if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') { exit 1 }; ",
    ". (& { ",
    "$reader = [IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.Encoding]::UTF8); ",
    "$out = [Console]::OpenStandardOutput(); $out.WriteByte(82); ",
    "$id = $reader.ReadLine(); $size = $reader.ReadLine(); $text = $reader.ReadToEnd(); ",
    "if (!$id -or !$size -or $text.Length -ne [int]$size) { exit 1 }; ",
    "[Environment]::SetEnvironmentVariable('CODEX_TOOL_CALL_ID',$id); ",
    "try { $null = [scriptblock]::Create($text); ",
    // Explicit exit here would discard PowerShell's delayed Format-Table output.
    r#"$block = [scriptblock]::Create($text + "`nif (!`$?) { `$host.SetShouldExit(1) }") "#,
    "} catch { $out.WriteByte(69); exit 1 }; $out.WriteByte(71); $block })"
);

pub struct Slot {
    job: OwnedHandle,
    token_id: u64,
    child: Child,
    started: Instant,
    pub ready: bool,
}

impl Slot {
    pub fn start(shell: &Path) -> Option<Self> {
        let job = context::owned(unsafe { CreateJobObjectW(null(), null()) })?;
        set_limits(job.as_raw_handle(), context::LIMITS)?;
        let mut child = super::super::child(shell, shell)
            .env_remove("CODEX_TOOL_CALL_ID")
            .args(["-NoProfile", "-Command", BOOT])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .ok()?;
        if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } == 0 {
            let _ = child.kill();
            return None;
        }
        Some(Self {
            token_id: context::same_token(child.as_raw_handle())?,
            job,
            child,
            started: Instant::now(),
            ready: false,
        })
    }

    pub fn check(&mut self) -> Option<()> {
        if self.child.try_wait().ok()?.is_some() {
            return None;
        }
        if self.ready {
            return Some(());
        }
        let output = self.child.stdout.as_mut()?;
        let mut count = 0;
        if unsafe {
            PeekNamedPipe(
                output.as_raw_handle(),
                null_mut(),
                0,
                null_mut(),
                &mut count,
                null_mut(),
            )
        } == 0
            || self.started.elapsed().as_secs() > 12
        {
            return None;
        }
        if count != 0 {
            let mut marker = [0];
            output.read_exact(&mut marker).ok()?;
            if marker != *b"R" {
                return None;
            }
            self.ready = true;
        }
        Some(())
    }

    pub fn offer(&self) -> Option<[u8; 28]> {
        let mut data = [0; 28];
        data[20..].copy_from_slice(&self.token_id.to_le_bytes());
        let handles = [
            self.child.as_raw_handle(),
            self.job.as_raw_handle(),
            self.child.stdin.as_ref()?.as_raw_handle(),
            self.child.stdout.as_ref()?.as_raw_handle(),
            self.child.stderr.as_ref()?.as_raw_handle(),
        ];
        for (field, handle) in data.as_chunks_mut::<4>().0.iter_mut().zip(handles) {
            field.copy_from_slice(&(handle as u32).to_le_bytes());
        }
        Some(data)
    }
}

pub struct Lease {
    process: OwnedHandle,
    job: OwnedHandle,
    input: File,
    output: File,
    error: File,
}

fn set_limits(job: HANDLE, flags: u32) -> Option<()> {
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = flags;
    unsafe {
        (SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            std::mem::size_of_val(&limits) as u32,
        ) != 0)
            .then_some(())
    }
}

impl Lease {
    pub fn take(server: HANDLE, data: [u8; 28], shell: &Path) -> Option<Self> {
        let mut fields = data.as_chunks::<4>().0.iter();
        let mut copy = || {
            let handle = u32::from_le_bytes(*fields.next()?) as HANDLE;
            let mut local = null_mut();
            if unsafe {
                DuplicateHandle(
                    server,
                    handle,
                    GetCurrentProcess(),
                    &mut local,
                    0,
                    0,
                    DUPLICATE_SAME_ACCESS,
                )
            } == 0
            {
                return None;
            }
            context::owned(local)
        };
        let process = copy()?;
        let raw = process.as_raw_handle();
        if context::parent(raw)? != unsafe { GetProcessId(server) } || context::image(raw)? != shell
        {
            return None;
        }
        context::verify_worker(raw, u64::from_le_bytes(data[20..].try_into().ok()?))?;
        let job = copy()?;
        let mut member = 0;
        if unsafe { IsProcessInJob(raw, job.as_raw_handle(), &mut member) } == 0 || member == 0 {
            return None;
        }
        Some(Self {
            process,
            job,
            input: copy()?.into(),
            output: copy()?.into(),
            error: copy()?.into(),
        })
    }

    // Only an explicit parser refusal proves no dispatch. EOF and transport errors are terminal.
    pub fn run(self, script: &str, id: &str) -> io::Result<Option<i32>> {
        let Self {
            process,
            job,
            mut input,
            mut output,
            mut error,
        } = self;
        let mut stdout = File::from(io::stdout().as_handle().try_clone_to_owned()?);
        let mut stderr = File::from(io::stderr().as_handle().try_clone_to_owned()?);
        writeln!(input, "{id}\n{}", script.encode_utf16().count())?;
        input.write_all(script.as_bytes())?;
        drop(input);
        let mut marker = [0];
        output.read_exact(&mut marker)?;
        match marker[0] {
            b'E' => return Ok(None),
            b'G' => super::super::report("warm"),
            _ => return Err(io::Error::other("Invalid PowerShell response")),
        }
        let out = thread::spawn(move || io::copy(&mut output, &mut stdout));
        let err = thread::spawn(move || io::copy(&mut error, &mut stderr));
        let mut code = 0;
        unsafe {
            if WaitForSingleObject(process.as_raw_handle(), INFINITE) != WAIT_OBJECT_0
                || GetExitCodeProcess(process.as_raw_handle(), &mut code) == 0
            {
                return Err(io::Error::last_os_error());
            }
        }
        // Match Codex's normal-root-exit policy. A cancelled adapter never reaches this point.
        set_limits(job.as_raw_handle(), JOB_OBJECT_LIMIT_BREAKAWAY_OK)
            .ok_or_else(io::Error::last_os_error)?;
        for pump in [out, err] {
            pump.join()
                .map_err(|_| io::Error::other("PowerShell output relay failed"))??;
        }
        Ok(Some(code as i32))
    }
}
