//! Only the native, non-interactive Codex pipe launcher with an identical primary token.
use std::env;
use std::ffi::OsStr;
use std::mem::size_of;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use std::ptr::{null, null_mut};
use windows_sys::Wdk::System::Threading::{NtQueryInformationProcess, ProcessBasicInformation};
use windows_sys::Win32::Foundation::*;
use windows_sys::Win32::Security::Cryptography::{BCryptHash, BCRYPT_SHA256_ALG_HANDLE};
use windows_sys::Win32::Security::*;
use windows_sys::Win32::Storage::FileSystem::*;
use windows_sys::Win32::System::Console::*;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Threading::*;

pub fn owned(raw: HANDLE) -> Option<OwnedHandle> {
    if raw.is_null() || raw == INVALID_HANDLE_VALUE {
        return None;
    }
    Some(unsafe { OwnedHandle::from_raw_handle(raw) })
}

pub fn parent(process: HANDLE) -> Option<u32> {
    let mut info: PROCESS_BASIC_INFORMATION = unsafe { std::mem::zeroed() };
    unsafe {
        (NtQueryInformationProcess(
            process,
            ProcessBasicInformation,
            (&raw mut info).cast(),
            size_of::<PROCESS_BASIC_INFORMATION>() as u32,
            null_mut(),
        ) == 0)
            .then_some(info.InheritedFromUniqueProcessId as u32)
    }
}

fn token(process: HANDLE) -> Option<OwnedHandle> {
    let mut raw = null_mut();
    unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut raw) };
    owned(raw)
}

pub fn image(process: HANDLE) -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    let mut path = [0; 4096];
    let mut len = path.len() as u32;
    unsafe {
        (QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut len) != 0)
            .then(|| PathBuf::from(std::ffi::OsString::from_wide(&path[..len as usize])))
    }
}

#[derive(PartialEq)]
pub struct Identity {
    authentication: u64,
    elevation: u32,
    restrictions: u32,
}

fn identity(token: HANDLE) -> Option<(Identity, u64)> {
    let mut stats = TOKEN_STATISTICS::default();
    let mut len = 0;
    let field = |kind| {
        let mut value = 0u32;
        let mut len = 0;
        unsafe {
            (GetTokenInformation(token, kind, (&raw mut value).cast(), 4, &mut len) != 0)
                .then_some(value)
        }
    };
    if field(TokenIsAppContainer)? != 0
        || unsafe {
            IsTokenRestricted(token) != 0
                || GetTokenInformation(
                    token,
                    TokenStatistics,
                    (&raw mut stats).cast(),
                    size_of::<TOKEN_STATISTICS>() as u32,
                    &mut len,
                ) == 0
        }
    {
        return None;
    }
    let luid = |id: LUID| u64::from(id.LowPart) | ((id.HighPart as u64) << 32);
    Some((
        Identity {
            authentication: luid(stats.AuthenticationId),
            elevation: field(TokenElevationType)?,
            restrictions: field(TokenHasRestrictions)?,
        },
        luid(stats.TokenId),
    ))
}

// The native PowerShell bootstrap can toggle privileges already present in its inherited token.
// Compare the full token at creation, then require the same token object and logon at checkout.
pub fn verify_worker(process: HANDLE, expected: u64) -> Option<()> {
    let own = token(unsafe { GetCurrentProcess() })?;
    let other = token(process)?;
    let (identity_after, id) = identity(other.as_raw_handle())?;
    (id == expected && identity_after == identity(own.as_raw_handle())?.0).then_some(())
}

pub fn same_token(process: HANDLE) -> Option<u64> {
    #[link(name = "ntdll")]
    extern "system" {
        fn NtCompareTokens(first: HANDLE, second: HANDLE, equal: *mut u8) -> i32;
    }
    let own = token(unsafe { GetCurrentProcess() })?;
    let other = token(process)?;
    let (other_identity, id) = identity(other.as_raw_handle())?;
    let mut equal = 0;
    unsafe {
        (identity(own.as_raw_handle())?.0 == other_identity
            && NtCompareTokens(own.as_raw_handle(), other.as_raw_handle(), &mut equal) == 0
            && equal == 1)
            .then_some(id)
    }
}

pub fn peer(pid: u32, rights: u32) -> Option<OwnedHandle> {
    let process = owned(unsafe {
        OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE | rights,
            0,
            pid,
        )
    })?;
    same_token(process.as_raw_handle())?;
    Some(process)
}

pub fn adapter(pid: u32, rights: u32) -> Option<OwnedHandle> {
    let process = peer(pid, rights)?;
    (image(process.as_raw_handle())? == env::current_exe().ok()?).then_some(process)
}

pub fn codex(pid: u32) -> Option<OwnedHandle> {
    let process = peer(pid, 0)?;
    image(process.as_raw_handle())?
        .file_name()?
        .eq_ignore_ascii_case("codex.exe")
        .then_some(process)
}

pub const LIMITS: u32 = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;

pub fn eligible() -> Option<u32> {
    if env::var_os("CODEX_POWERSHELL_PATH")? != env::current_exe().ok()?.as_os_str() {
        return None;
    }
    env::var_os("CODEX_THREAD_ID")?;
    env::var_os("CODEX_SESSION_ID")?;
    env::var_os("CODEX_TOOL_CALL_ID")?;
    if [
        "CODEX_SANDBOX",
        "CODEX_SANDBOX_NETWORK_DISABLED",
        "CODEX_EXEC_SERVER_URL",
    ]
    .iter()
    .any(|name| env::var_os(name).is_some())
    {
        return None;
    }
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    let mut ui = JOBOBJECT_BASIC_UI_RESTRICTIONS::default();
    unsafe {
        let pid = parent(GetCurrentProcess())?;
        let q = QueryInformationJobObject(
            null_mut(),
            JobObjectExtendedLimitInformation,
            (&raw mut limits).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            null_mut(),
        );
        let u = QueryInformationJobObject(
            null_mut(),
            JobObjectBasicUIRestrictions,
            (&raw mut ui).cast(),
            size_of::<JOBOBJECT_BASIC_UI_RESTRICTIONS>() as u32,
            null_mut(),
        );
        if q == 0
            || u == 0
            || limits.BasicLimitInformation.LimitFlags != LIMITS
            || ui.UIRestrictionsClass != 0
            || GetFileType(GetStdHandle(STD_INPUT_HANDLE)) != FILE_TYPE_CHAR
            || GetFileType(GetStdHandle(STD_OUTPUT_HANDLE)) != FILE_TYPE_PIPE
            || GetFileType(GetStdHandle(STD_ERROR_HANDLE)) != FILE_TYPE_PIPE
        {
            return None;
        }
        codex(pid)?;
        Some(pid)
    }
}

pub fn isolate_handles() -> Option<()> {
    for id in [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
        if unsafe { SetHandleInformation(GetStdHandle(id), HANDLE_FLAG_INHERIT, 0) } == 0 {
            return None;
        }
    }
    Some(())
}

pub fn key(pid: u32) -> Option<String> {
    let mut entries: Vec<_> = env::vars_os()
        .filter(|(name, _)| !name.eq_ignore_ascii_case("CODEX_TOOL_CALL_ID"))
        .collect();
    entries.sort();
    let mut data = Vec::new();
    let mut push = |s: &OsStr| data.extend(s.encode_wide().chain([0]).flat_map(u16::to_le_bytes));
    push(env::current_dir().ok()?.as_os_str());
    push(env::current_exe().ok()?.as_os_str());
    for (name, value) in entries {
        push(&name);
        push(&value);
    }
    let mut digest = [0u8; 32];
    if unsafe {
        BCryptHash(
            BCRYPT_SHA256_ALG_HANDLE,
            null(),
            0,
            data.as_ptr(),
            data.len().try_into().ok()?,
            digest.as_mut_ptr(),
            32,
        )
    } != 0
    {
        return None;
    }
    let hash: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    Some(format!("orca-pwsh-v2-{pid}-{hash}"))
}
