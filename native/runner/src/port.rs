//! b13171 binds --port 0 *before* loading, but logs the assigned port
//! afterward. Look for the child's own listener to receive live load events.
//! If access is unavailable, wait for the child's private readiness message.
//! No connection is ever made to an endpoint chosen by a user or a model.

#[cfg(target_os = "linux")]
pub(super) fn listener(pid: u32) -> Option<u16> {
    use std::{collections::HashSet, fs};
    let sockets: HashSet<u64> = fs::read_dir(format!("/proc/{pid}/fd"))
        .ok()?
        .filter_map(|f| {
            let link = fs::read_link(f.ok()?.path()).ok()?;
            link.to_str()?
                .strip_prefix("socket:[")?
                .strip_suffix(']')?
                .parse()
                .ok()
        })
        .collect();
    if sockets.is_empty() {
        return None;
    }
    // /proc/PID/net/tcp lists the entire network namespace. Matching socket
    // inodes is essential: a listener in another application is never ours.
    fs::read_to_string(format!("/proc/{pid}/net/tcp"))
        .ok()?
        .lines()
        .find_map(|line| {
            let mut fields = line.split_ascii_whitespace();
            let port = fields.nth(1)?.strip_prefix("0100007F:")?;
            if fields.nth(1)? != "0A" || !sockets.contains(&fields.nth(5)?.parse::<u64>().ok()?) {
                return None;
            }
            u16::from_str_radix(port, 16).ok().filter(|p| *p > 0)
        })
}

#[cfg(windows)]
pub(super) fn listener(pid: u32) -> Option<u16> {
    use std::{mem, ptr};
    use windows_sys::Win32::{
        Foundation::{ERROR_INSUFFICIENT_BUFFER, NO_ERROR},
        NetworkManagement::IpHelper::{
            GetExtendedTcpTable, MIB_TCPROW_OWNER_PID, TCP_TABLE_OWNER_PID_LISTENER,
        },
        Networking::WinSock::AF_INET,
    };
    let mut bytes = 0;
    // SAFETY: The documented null-buffer call obtains the size, in bytes.
    let size = unsafe {
        GetExtendedTcpTable(
            ptr::null_mut(),
            &mut bytes,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if size != ERROR_INSUFFICIENT_BUFFER || !(4..=16 * 1024 * 1024).contains(&bytes) {
        return None;
    }
    let mut buffer = vec![0u32; bytes.div_ceil(4) as usize];
    // SAFETY: buffer has at least bytes bytes, aligned for Win32 DWORDs.
    let result = unsafe {
        GetExtendedTcpTable(
            buffer.as_mut_ptr().cast(),
            &mut bytes,
            0,
            AF_INET as u32,
            TCP_TABLE_OWNER_PID_LISTENER,
            0,
        )
    };
    if result != NO_ERROR {
        return None; // Table may have grown. The next poll will retry.
    }
    // MIB_TCPTABLE_OWNER_PID contains a DWORD count and rows of DWORDs.
    const WORDS: usize = mem::size_of::<MIB_TCPROW_OWNER_PID>() / 4;
    buffer[1..]
        .as_chunks::<WORDS>()
        .0
        .iter()
        .take(buffer[0] as usize)
        .find_map(|words| {
            // SAFETY: each complete chunk holds one POD record. Reading
            // unaligned avoids any assumption about alignment beyond the buffer.
            let row = unsafe { ptr::read_unaligned(words.as_ptr().cast::<MIB_TCPROW_OWNER_PID>()) };
            let port = u16::from_be(row.dwLocalPort as u16);
            (row.dwOwningPid == pid && row.dwLocalAddr.to_ne_bytes() == [127, 0, 0, 1] && port > 0)
                .then_some(port)
        })
}

#[cfg(not(any(windows, target_os = "linux")))]
pub(super) fn listener(_: u32) -> Option<u16> {
    None
}
