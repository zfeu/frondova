// Uninstall-time cleanup for the CLI command state. Installing the command
// publishes two durable facts outside the installation directory: one user
// PATH segment pointing at <install>\resources\runtime\cli\bin and an
// ownership key recording what was added. Both go stale the moment the
// installation directory is removed, so the uninstaller clears them here.
// Registry value kinds are preserved verbatim; oversized values and missing
// state are left alone, and no failure ever blocks the uninstall.
#pragma once
#include <windows.h>

namespace uninstall_command {

struct CleanResult {
    bool pathRemoved;
    bool keysRemoved;
    DWORD error;
};

// A PATH segment names the managed directory only after quotes and trailing
// separators are dropped; the ownership worker wrote the bare directory.
// Segments are ';' fields inside one contiguous value, so the comparison is
// length-bounded: a segment pointer is not null-terminated on its own.
inline bool EqualsDirectory(const wchar_t* segment, DWORD length, const wchar_t* directory) {
    DWORD start = 0;
    while (start < length && segment[start] == L'"') ++start;
    DWORD end = length;
    while (end > start && (segment[end - 1] == L'"' || segment[end - 1] == L'\\')) --end;
    const DWORD kept = end - start;
    if (kept >= MAX_PATH) return false;
    wchar_t candidate[MAX_PATH];
    CopyMemory(candidate, segment + start, kept * sizeof(WCHAR));
    candidate[kept] = L'\0';
    return _wcsicmp(candidate, directory) == 0;
}

inline CleanResult Clean(LPCWSTR installation) {
    CleanResult result{false, false, ERROR_SUCCESS};
    WCHAR managed[MAX_PATH];
    const DWORD installLength = lstrlenW(installation);
    if (installLength == 0 || installLength > MAX_PATH - 32) {
        result.error = ERROR_INVALID_NAME;
        return result;
    }
    lstrcpynW(managed, installation, MAX_PATH);
    DWORD managedLength = installLength;
    while (managedLength > 0 && managed[managedLength - 1] == L'\\') --managedLength;
    lstrcpynW(managed + managedLength, L"\\resources\\runtime\\cli\\bin", MAX_PATH - managedLength);
    managedLength += static_cast<DWORD>(lstrlenW(managed + managedLength));

    HKEY environment = nullptr;
    if (RegOpenKeyExW(HKEY_CURRENT_USER, L"Environment", 0, KEY_QUERY_VALUE | KEY_SET_VALUE, &environment) == ERROR_SUCCESS) {
        DWORD type = 0;
        DWORD bytes = 0;
        // Two-pass read keeps REG_SZ and REG_EXPAND_SZ verbatim (no expansion)
        // and rewrites the value only when a segment actually matched.
        if (RegQueryValueExW(environment, L"Path", nullptr, &type, nullptr, &bytes) == ERROR_SUCCESS
            && bytes >= sizeof(WCHAR) && bytes <= 65536) {
            BYTE* data = static_cast<BYTE*>(HeapAlloc(GetProcessHeap(), 0, bytes));
            // One extra WCHAR of headroom for the rebuilt list: a value whose trailing
            // NUL is carried inside the last copied segment makes the post-loop
            // terminator land exactly on the allocation's end otherwise.
            BYTE* kept = static_cast<BYTE*>(HeapAlloc(GetProcessHeap(), 0, bytes + sizeof(WCHAR)));
            if (data != nullptr && kept != nullptr
                && RegQueryValueExW(environment, L"Path", nullptr, &type, data, &bytes) == ERROR_SUCCESS) {
                const wchar_t* value = reinterpret_cast<const wchar_t*>(data);
                wchar_t* survivors = reinterpret_cast<wchar_t*>(kept);
                const DWORD characters = bytes / sizeof(WCHAR);
                DWORD survivorLength = 0;
                DWORD dropped = 0;
                DWORD start = 0;
                for (DWORD index = 0; index <= characters; ++index) {
                    if (index == characters || value[index] == L';') {
                        const wchar_t* segment = value + start;
                        const DWORD segmentLength = index - start;
                        if (segmentLength > 0 && EqualsDirectory(segment, segmentLength, managed)) {
                            ++dropped;
                        } else if (segmentLength > 0) {
                            if (survivorLength > 0) survivors[survivorLength++] = L';';
                            if (survivorLength + segmentLength < 65536 / sizeof(WCHAR)) {
                                CopyMemory(survivors + survivorLength, segment, segmentLength * sizeof(WCHAR));
                                survivorLength += segmentLength;
                                survivors[survivorLength] = L'\0';
                            }
                        }
                        start = index + 1;
                    }
                }
                if (dropped > 0) {
                    result.pathRemoved = true;
                    if (survivorLength == 0) {
                        const LSTATUS deleted = RegDeleteValueW(environment, L"Path");
                        if (deleted != ERROR_SUCCESS) result.error = deleted;
                    } else {
                        const LSTATUS rewritten = RegSetValueExW(environment, L"Path", 0, type,
                                                                 kept, survivorLength * sizeof(WCHAR));
                        if (rewritten != ERROR_SUCCESS) result.error = rewritten;
                    }
                }
            }
            if (data != nullptr) HeapFree(GetProcessHeap(), 0, data);
            if (kept != nullptr) HeapFree(GetProcessHeap(), 0, kept);
        }
        RegCloseKey(environment);
    } else {
        // No writable Environment key is unexpected; record why PATH survived.
        result.error = GetLastError();
    }

    // The ownership keys die unconditionally: the current name plus the
    // pre-rename upstream name left behind by versions installed before the
    // registry identity moved to the product namespace.
    const LSTATUS currentKey = RegDeleteTreeW(HKEY_CURRENT_USER, L"Software\\Frondova\\Command");
    const LSTATUS legacyKey = RegDeleteTreeW(HKEY_CURRENT_USER, L"Software\\DeepSeekHarness\\Command");
    result.keysRemoved = (currentKey == ERROR_SUCCESS || currentKey == ERROR_FILE_NOT_FOUND)
        && (legacyKey == ERROR_SUCCESS || legacyKey == ERROR_FILE_NOT_FOUND);

    if (result.pathRemoved) {
        // Mirror the worker's environment broadcast so running shells see the removal.
        DWORD_PTR reply = 0;
        SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, 0,
                            reinterpret_cast<LPARAM>(L"Environment"), SMTO_ABORTIFHUNG, 2000, &reply);
    }
    return result;
}

}
