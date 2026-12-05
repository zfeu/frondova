// Shared open for the installer debug journal. The journal explains one failed
// run; once it grows past 1 MiB the next writer starts a fresh page instead of
// letting unbounded installs accumulate diagnostics forever.
#pragma once
#include <windows.h>

inline HANDLE OpenInstallerDebugLog() {
    WCHAR logPath[MAX_PATH];
    // A truncated TEMP path would overflow the fixed buffer on concat; skip the
    // journal rather than write past its end - the journal explains one failed
    // run and is never a reason to misbehave. Suffix = 28 chars + NUL = 29.
    const DWORD tempLength = GetTempPathW(MAX_PATH, logPath);
    if (tempLength == 0 || tempLength + 29 > MAX_PATH) return INVALID_HANDLE_VALUE;
    lstrcatW(logPath, L"frondova-installer-debug.log");
    HANDLE probe = CreateFileW(logPath, FILE_READ_ATTRIBUTES,
                               FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING, 0, nullptr);
    if (probe != INVALID_HANDLE_VALUE) {
        LARGE_INTEGER size;
        const bool oversized = GetFileSizeEx(probe, &size) && size.QuadPart > 1024 * 1024;
        CloseHandle(probe);
        if (oversized) DeleteFileW(logPath);
    }
    return CreateFileW(logPath, FILE_APPEND_DATA, FILE_SHARE_READ, nullptr, OPEN_ALWAYS, 0, nullptr);
}
