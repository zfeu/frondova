#define WIN32_LEAN_AND_MEAN
#define UNICODE
#include <windows.h>

extern "C" __declspec(dllimport) BOOL __cdecl InstallerPresentWelcome(HWND window);
extern "C" __declspec(dllimport) HWND __cdecl InstallerShowFinish(HWND parent, BOOL dark, UINT dpi,
    DWORD controlHover, DWORD controlPressed, const WCHAR* doneText, const WCHAR* finishLabel,
    const WCHAR* runAppLabel);
extern "C" __declspec(dllimport) BOOL __cdecl InstallerFinishRunApp(HWND overlay);

static bool Above(HWND upper, HWND lower) {
    for (HWND current = GetWindow(lower, GW_HWNDPREV); current;
         current = GetWindow(current, GW_HWNDPREV)) {
        if (current == upper) return true;
    }
    return false;
}

static void Click(HWND window, int x, int y) {
    const LPARAM position = MAKELPARAM(x, y);
    SendMessageW(window, WM_LBUTTONDOWN, MK_LBUTTON, position);
    SendMessageW(window, WM_LBUTTONUP, 0, position);
}

int wmain() {
    HINSTANCE instance = GetModuleHandleW(nullptr);
    HWND installer = CreateWindowExW(0, L"STATIC", L"Installer", WS_POPUP,
                                     100, 100, 300, 300, nullptr, nullptr, instance, nullptr);
    HWND other = CreateWindowExW(0, L"STATIC", L"Other", WS_POPUP,
                                 120, 120, 300, 300, nullptr, nullptr, instance, nullptr);
    if (!installer || !other) return 1;
    ShowWindow(installer, SW_SHOW);
    ShowWindow(other, SW_SHOW);
    if (!Above(other, installer)) return 2;
    if (!InstallerPresentWelcome(installer)) return 3;
    if (!Above(installer, other)) return 4;
    if (GetWindowLongPtrW(installer, GWL_EXSTYLE) & WS_EX_TOPMOST) return 5;
    if (GetPropW(installer, L"FrondovaInstaller.Presented") != reinterpret_cast<HANDLE>(1)) return 6;
    // The finish page's launch choice defaults on and toggles by pointer and
    // keyboard; NSIS reads it only through the exported accessor.
    HWND finish = InstallerShowFinish(installer, FALSE, 96, 0xFFEEF0F2, 0xFFD4DBE9,
                                      L"Installed", L"Finish", L"Run test");
    if (!finish) return 7;
    if (!InstallerFinishRunApp(finish)) return 8;
    if (InstallerFinishRunApp(other) || InstallerFinishRunApp(nullptr)) return 9;
    Click(finish, 320, 304);
    if (InstallerFinishRunApp(finish)) return 10;
    // The label area toggles the row as well.
    Click(finish, 348, 304);
    if (!InstallerFinishRunApp(finish)) return 11;
    Click(finish, 320, 304);
    if (InstallerFinishRunApp(finish)) return 12;
    SendMessageW(finish, WM_KEYDOWN, VK_SPACE, 0);
    SendMessageW(finish, WM_KEYUP, VK_SPACE, 0);
    if (!InstallerFinishRunApp(finish)) return 13;
    DestroyWindow(finish);
    if (InstallerFinishRunApp(finish)) return 14;
    DestroyWindow(other);
    DestroyWindow(installer);
    return 0;
}
