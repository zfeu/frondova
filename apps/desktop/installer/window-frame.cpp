// Keeps the DWM frame and shadow while the NSIS page owns the entire client area.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#define UNICODE
#include <windows.h>
#include <tlhelp32.h>
#include <objidl.h>
#include <commctrl.h>
#include <dwmapi.h>
#include <gdiplus.h>
#include <new>
#include <algorithm>
static HRESULT ApplyInstallerDwmFrame(HWND window) {
    // DWM retains native transitions; WM_NCCALCSIZE removes the visible caption.
    SetWindowLongW(window, GWL_STYLE, GetWindowLongW(window, GWL_STYLE) | WS_THICKFRAME | WS_CAPTION);
    const DWMNCRENDERINGPOLICY policy = DWMNCRP_ENABLED;
    HRESULT result = DwmSetWindowAttribute(window, DWMWA_NCRENDERING_POLICY, &policy, sizeof(policy));
    if (FAILED(result)) return result;
    const DWORD rounded = 2;
    // Windows 10 does not support the Windows 11 corner preference.
    DwmSetWindowAttribute(window, 33, &rounded, sizeof(rounded));
    const MARGINS margins = {1, 1, 1, 1};
    result = DwmExtendFrameIntoClientArea(window, &margins);
    SetWindowPos(window, nullptr, 0, 0, 0, 0,
                 SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
    return result;
}

#include "restart-banner.h"
#include "restart-status.h"
#include "progress.h"
#include "extract.h"
#include "extract-report.h"
#include "directory-report.h"
#include "uninstall-data.h"
#include "uninstall-command.h"

using namespace Gdiplus;

// Unique comctl32 subclass id for every helper-installed subclass. The host
// (NSIS) subclasses its own dialogs with id 1; reusing 1 made SetWindowSubclass
// fail with ERROR_ALREADY_EXISTS on the uninstaller's page dialogs (proven
// 2026-11-18). Distinct ids let our chain entries coexist with the host's.
static constexpr UINT_PTR kSubclassId = 0x46524F4E; // 'FRON'

// The brand name is CJK in every locale, so the UI family must always carry Han
// glyphs. NSIS calls this during GUI init, before the first page is created; the
// Japanese UI font is preferred there because Microsoft YaHei UI is optional on
// Japanese Windows while Yu Gothic UI always ships with the system.
static WCHAR g_uiFontFamily[LF_FACESIZE] = L"Microsoft YaHei UI";

// The folder name appended to a picked browse destination so the install always
// lands in a dedicated directory instead of the raw picked root.
static WCHAR g_productFolder[64] = L"";

extern "C" __declspec(dllexport) void __cdecl InstallerSetProductFolder(const WCHAR* folder) {
    lstrcpynW(g_productFolder, folder ? folder : L"", ARRAYSIZE(g_productFolder));
}

extern "C" __declspec(dllexport) void __cdecl InstallerSetUiLanguage(UINT language) {
    const WORD primary = static_cast<WORD>(language & 0x3ffu); // LANGID primary language
    lstrcpynW(g_uiFontFamily, primary == 0x11 ? L"Yu Gothic UI" : L"Microsoft YaHei UI", LF_FACESIZE);
}

// Page rendering follows the accessibility settings the user already chose:
// high contrast replaces the brand palette with system colours, and the reduced
// motion setting removes transitions instead of merely shortening them.
struct SystemPreferences {
    bool highContrast;
    bool animations;
};

static SystemPreferences ReadSystemPreferences() {
    SystemPreferences preferences{false, true};
    HIGHCONTRASTW contrast = {};
    contrast.cbSize = sizeof(contrast);
    if (SystemParametersInfoW(SPI_GETHIGHCONTRAST, sizeof(contrast), &contrast, 0)) {
        preferences.highContrast = (contrast.dwFlags & HCF_HIGHCONTRASTON) != 0;
    }
    BOOL animations = TRUE;
    if (SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, &animations, 0)) {
        preferences.animations = animations != FALSE;
    }
    return preferences;
}

static Color SystemArgb(int index) {
    const COLORREF color = GetSysColor(index);
    return Color(255, GetRValue(color), GetGValue(color), GetBValue(color));
}

// Landscape page geometry in device-independent pixels; every painted page uses
// these values only. theme.nsh mirrors the window size so NSIS sizes the frame.
// Vertical grid (all pages share it; bottom line 368 / margin 48):
//   caption 0..40 | brand 56..195 | choice row 224..244 (uninstall welcome /
//   installer validation status, centered) | row / done text 264..304 | finish
//   text 264..284 -> finish choice 304..324 (16px apart) | primary button
//   324..368 | progress bar 280..288, caption 296..320 (whole physical
//   pixels at 125% scaling: 280x1.25=350, 296x1.25=370 exact).
namespace layout {
constexpr int Width = 640;
constexpr int Height = 416;
constexpr int CaptionHeight = 40;
constexpr int CaptionZone = 96;
// The control column (row, primary button, progress) is a centered 480px
// band, not the full window width, so the row and button no longer span
// edge to edge.
constexpr int ContentX = 80;
constexpr int ContentWidth = 480;
constexpr int BrandTop = 56;
constexpr REAL BrandScale = 80.0f / 686.0f; // fern outer units -> DIP (glyph is 686 units tall)
constexpr int BrandGlyphBottom = static_cast<int>(686.0f * BrandScale);
constexpr int NameGap = 12;
constexpr int NameSize = 24;
constexpr int LatinGap = 12;
constexpr int LatinSize = 11;
constexpr int KeepDataY = 224; // uninstall welcome: data-retention choice above the row
constexpr int RowY = 264;
constexpr int RowHeight = 40;
constexpr int RowDiameter = 10;
// One 16px rhythm rules the location row's gaps: row edge -> 16 -> location
// label (measured per locale at paint time) -> 16 -> path field -> 16 ->
// browse button -> 16 -> row edge. The field's left edge and width live on
// the page (page.editX/editWidth) because the label width varies by locale.
constexpr int RowInset = 16;
constexpr int BrowseWidth = 88;
constexpr int BrowseHeight = 28;
constexpr int BrowseX = ContentX + ContentWidth - RowInset - BrowseWidth;
constexpr int BrowseY = RowY + (RowHeight - BrowseHeight) / 2;
// The path field's left edge and width are per-page (page.editX/editWidth):
// the in-row label is measured at its own text width per locale, then the
// field starts 16px after it and runs to 16px before the browse button.
// Validation feedback overlays the choice-row slot above the location row,
// mirroring the uninstaller's keep-data choice, so the row-button gap stays
// a tight 20px with no hidden reserved slot in between.
constexpr int StatusY = 224;
constexpr int StatusHeight = 18;
constexpr int ButtonY = RowY + RowHeight + 20;
constexpr int ButtonHeight = 44;
constexpr int KeepDataHeight = 20;
// Finish / uninstall-done pagespace: the checkbox row leaves 16px of air
// above the primary button (it hugged the button at 10px) and sits 20px
// below the done text, a deliberate rhythm (text -> 20px -> choice -> 16px
// -> button) instead of the old 12px/10px squeeze.
constexpr int FinishCheckY = ButtonY - 16 - KeepDataHeight;
// The done text sits higher than the location row band (the acceptance pass
// read it as hugging the checkbox/button cluster; 236 restores air between
// the brand block and the text).
constexpr int FinishTextY = 236;
constexpr int CheckboxSize = 16;
constexpr int ButtonDiameter = 12;
constexpr int ButtonFont = 15;
constexpr int FieldFont = 15;
constexpr int BodyFont = 13;
// The progress band sits on whole physical pixels at 125% scaling: y 280 and
// height 8 map to 350..360 device pixels (280x1.25=350, exact), whereas the
// previous 279 landed on 348.75 and anti-aliasing blurred the whole bar into
// a foggy band whose round caps read as square. Caption offset keeps the
// same discipline (296x1.25=370) and widens the bar-to-caption gap to 8px.
constexpr int ProgressY = 280;
constexpr int ProgressHeight = 8;
constexpr int ProgressCaptionGap = 16; // caption top = ProgressY + this
}

// Theme palette shared by the vector brand and the two branded pages.
struct BrandTheme {
    bool dark;
    bool highContrast;
    ARGB controlHover;
    ARGB controlPressed;
    ARGB primary;
    ARGB primaryHover;
    ARGB primaryPressed;
    COLORREF ink;
    COLORREF muted;
    COLORREF buttonText;
};

static void AddRoundRect(GraphicsPath& path, REAL x, REAL y, REAL width, REAL height, REAL diameter) {
    path.AddArc(x, y, diameter, diameter, 180, 90);
    path.AddArc(x + width - diameter, y, diameter, diameter, 270, 90);
    path.AddArc(x + width - diameter, y + height - diameter, diameter, diameter, 0, 90);
    path.AddArc(x, y + height - diameter, diameter, diameter, 90, 90);
    path.CloseFigure();
}

static void DrawUiText(Graphics& owner, HDC dc, UINT dpi, const WCHAR* text, int length,
                       REAL x, REAL y, REAL w, REAL h, REAL size, INT style,
                       const StringFormat* format, Brush* brush, REAL charExtra = 0.0f);
static REAL MeasureUiText(HDC dc, UINT dpi, const WCHAR* text, REAL size, INT style);
static void DrawBrandBlock(Graphics& graphics, HDC dc, UINT dpi,
                           const BrandTheme& theme, REAL cx, REAL top);

// Returns whether the UTF-8 report was saved; failure still presents the original error unless silent.
extern "C" __declspec(dllexport) int __cdecl InstallerReportDirectoryFailure(
    HWND parent, DWORD error, LPCWSTR source, LPCWSTR destination, DWORD restoreError, LPCWSTR backup,
    LPCWSTR log, LPCWSTR reportPath, int show, LPCWSTR title, LPCWSTR heading, LPCWSTR hint, LPCWSTR copy,
    LPCWSTR expand, LPCWSTR collapse, LPCWSTR savedFormat, LPCWSTR unsaved, LPCWSTR copied) {
    try {
        const std::wstring report = directory_report::Compose(error, source, destination, restoreError, backup, extract_report::ReadOutput(log));
        const bool saved = extract_report::WriteUtf8(reportPath, report);
        if (show) {
            std::wstring footer = saved ? savedFormat : unsaved;
            const auto placeholder = footer.find(L"%s");
            if (saved && placeholder != std::wstring::npos) footer.replace(placeholder, 2, reportPath);
            const extract_report::DialogStrings strings{title, heading, copy, expand, collapse, footer.c_str(), copied};
            const std::wstring content = directory_report::Content(error, hint, restoreError, backup);
            extract_report::Show(parent, content, extract_report::BoundedExcerpt(extract_report::Lines(extract_report::Trim(report))), report, strings);
        }
        return saved ? 1 : 0;
    } catch (const std::bad_alloc&) {
        if (show) MessageBoxW(parent, hint, heading, MB_OK | MB_ICONEXCLAMATION);
        return 0;
    }
}

// Saves the extraction failure report and, unless silent, presents its headline with a copy action.
// Returns 1 when the report file was written and 0 otherwise; the dialog outcome never fails the caller.
extern "C" __declspec(dllexport) int __cdecl InstallerReportExtractFailure(
    HWND parent, int code, LPCWSTR archive, LPCWSTR destination, LPCWSTR log, LPCWSTR reportPath, int show,
    LPCWSTR title, LPCWSTR heading, LPCWSTR hint, LPCWSTR copy, LPCWSTR expand, LPCWSTR collapse, LPCWSTR savedFormat, LPCWSTR unsaved, LPCWSTR copied) {
    try {
        const std::wstring output = extract_report::ReadOutput(log);
        const std::wstring report = extract_report::Compose(code, archive, destination, output,
            extract_report::Timestamp(), extract_report::WindowsVersion());
        const bool saved = extract_report::WriteUtf8(reportPath, report);
        if (show) {
            std::wstring footer = saved ? savedFormat : unsaved;
            const auto placeholder = footer.find(L"%s");
            if (saved && placeholder != std::wstring::npos) footer.replace(placeholder, 2, reportPath);
            const extract_report::DialogStrings strings{title, heading, copy, expand, collapse, footer.c_str(), copied};
            const std::wstring content = extract_report::Headline(code, output, archive) + L"\r\n\r\n" + hint;
            extract_report::Show(parent, content, extract_report::Excerpt(report), report, strings);
        }
        return saved ? 1 : 0;
    } catch (const std::bad_alloc&) {
        return 0;
    }
}

// Returns a Win32 error code; no cleanup request may traverse a linked root or touch the protected root.
extern "C" __declspec(dllexport) DWORD __cdecl UninstallRemoveData(LPCWSTR path, LPCWSTR installation, LPCWSTR protectedRoot) {
    const DWORD result = uninstall_data::Remove(path, installation, protectedRoot);
    {
        HANDLE file = OpenInstallerDebugLog();
        if (file != INVALID_HANDLE_VALUE) {
            WCHAR line[1024];
            wsprintfW(line, L"rmdata ret=%u len=%u path=%s inst=%s\r\n", result,
                      static_cast<UINT>(lstrlenW(path)), path, installation);
            DWORD written = 0;
            WriteFile(file, line, lstrlenW(line) * 2, &written, nullptr);
            CloseHandle(file);
        }
    }
    return result;
}

// Returns a Win32 error code; only ordinary empty directories strictly below the stop directory are removed.
extern "C" __declspec(dllexport) DWORD __cdecl UninstallRemoveEmptyParents(LPCWSTR path, LPCWSTR stop) {
    return uninstall_data::RemoveEmptyParents(path, stop);
}

// Clears the CLI command state (the managed user PATH entry and the ownership
// registry keys, including the pre-rename upstream name) that outlives the
// installation directory. Never fails: the outcome lands in the debug journal.
extern "C" __declspec(dllexport) void __cdecl UninstallCleanCommandState(LPCWSTR installation) {
    const uninstall_command::CleanResult outcome = uninstall_command::Clean(installation);
    HANDLE file = OpenInstallerDebugLog();
    if (file != INVALID_HANDLE_VALUE) {
        WCHAR line[1024];
        wsprintfW(line, L"rmcmd path=%d keys=%d err=%lu inst=%s\r\n",
                  outcome.pathRemoved ? 1 : 0, outcome.keysRemoved ? 1 : 0, outcome.error, installation);
        DWORD written = 0;
        WriteFile(file, line, lstrlenW(line) * 2, &written, nullptr);
        CloseHandle(file);
    }
}

// Match the affected executable, not another user's or directory's same-named application.
// Returns 0 while running, 1 when absent, and -1 if the process list cannot be read.
extern "C" __declspec(dllexport) int __cdecl InstallerFindProcess(LPCWSTR executable) {
    WCHAR target[32768];
    DWORD length = GetLongPathNameW(executable, target, ARRAYSIZE(target));
    LPCWSTR expected = length > 0 && length < ARRAYSIZE(target) ? target : executable;
    LPCWSTR filename = wcsrchr(expected, L'\\');
    filename = filename ? filename + 1 : expected;
    HANDLE snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snapshot == INVALID_HANDLE_VALUE) return -1;
    PROCESSENTRY32W entry = {};
    entry.dwSize = sizeof(entry);
    int result = 1;
    BOOL present = Process32FirstW(snapshot, &entry);
    while (present) {
        if (_wcsicmp(entry.szExeFile, filename) == 0) {
            HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, entry.th32ProcessID);
            if (process) {
                WCHAR path[32768];
                DWORD count = ARRAYSIZE(path);
                if (QueryFullProcessImageNameW(process, 0, path, &count) && _wcsicmp(path, expected) == 0) result = 0;
                CloseHandle(process);
                if (result == 0) break;
            }
        }
        present = Process32NextW(snapshot, &entry);
    }
    if (!present && GetLastError() != ERROR_NO_MORE_FILES) result = -1;
    CloseHandle(snapshot);
    return result;
}

struct ProgressPage {
    InstallProgress progress{GetTickCount64()};
    bool dark;
    bool highContrast;
    bool animations;
    bool advanced;
    UINT dpi;
    ULONG_PTR gdiplus;
    Bitmap* buffer;
    HDC bufferDc;
    HBITMAP bufferBitmap;
    HGDIOBJ previousBitmap;
    UINT pressedCommand;
    UINT hoveredCommand;
    ARGB controlHover;
    ARGB controlPressed;
    WCHAR captions[5][128];

    ~ProgressPage() {
        delete buffer;
        if (previousBitmap) SelectObject(bufferDc, previousBitmap);
        if (bufferBitmap) DeleteObject(bufferBitmap);
        if (bufferDc) DeleteDC(bufferDc);
        if (gdiplus) GdiplusShutdown(gdiplus);
    }
};

// NSIS shows its page after MUI's SHOW callback; keep its controls off screen.
static LRESULT CALLBACK HiddenPageProc(HWND window, UINT message, WPARAM wparam,
                                      LPARAM lparam, UINT_PTR id, DWORD_PTR) {
    if (message == WM_WINDOWPOSCHANGING) {
        auto* position = reinterpret_cast<WINDOWPOS*>(lparam);
        position->flags = (position->flags & ~SWP_SHOWWINDOW) | SWP_HIDEWINDOW;
    }
    if (message == WM_NCDESTROY) RemoveWindowSubclass(window, HiddenPageProc, id);
    return DefSubclassProc(window, message, wparam, lparam);
}

static void FillProgress(Graphics& graphics, Brush& brush, REAL width) {
    if (width <= 0) return;
    const REAL x = static_cast<REAL>(layout::ContentX);
    const REAL y = static_cast<REAL>(layout::ProgressY);
    const REAL h = static_cast<REAL>(layout::ProgressHeight);
    // A capsule drawn as two whole-circle end caps plus a body rectangle,
    // filled independently: connected arc segments visibly deform at the
    // seams while the width is just past the bar height, while separate
    // primitive fills are seam-free at every width.
    // A fill thinner than one cap reads as a stray vertical bar while the
    // ease-in crawls through the first pixels; clamp the visible fill to a
    // full round cap so the bar starts as a round dot and grows from there.
    if (width < h) width = h;
    graphics.FillEllipse(&brush, x, y, h, h);
    graphics.FillEllipse(&brush, x + width - h, y, h, h);
    graphics.FillRectangle(&brush, x + h / 2, y, width - h, h);
}

static UINT CaptionCommand(const ProgressPage& page, LPARAM position) {
    const int x = static_cast<short>(LOWORD(position));
    const int y = static_cast<short>(HIWORD(position));
    if (y < 0 || y >= MulDiv(layout::CaptionHeight, page.dpi, 96)
        || x < MulDiv(layout::Width - layout::CaptionZone, page.dpi, 96)
        || x >= MulDiv(layout::Width, page.dpi, 96)) return 0;
    return x >= MulDiv(layout::Width - layout::CaptionZone / 2, page.dpi, 96) ? SC_CLOSE : SC_MINIMIZE;
}

static void PaintCaptionButtons(Graphics& graphics, const ProgressPage& page) {
    SolidBrush background(page.highContrast ? SystemArgb(COLOR_WINDOW)
        : page.dark ? Color(255, 21, 21, 23) : Color(255, 255, 255, 255));
    graphics.FillRectangle(&background, layout::Width - layout::CaptionZone, 0,
                           layout::CaptionZone, layout::CaptionHeight);
    SolidBrush ink(page.highContrast ? SystemArgb(COLOR_WINDOWTEXT)
        : page.dark ? Color(255, 255, 255, 255) : Color(255, 15, 17, 21));
    StringFormat centered;
    centered.SetAlignment(StringAlignmentCenter);
    centered.SetLineAlignment(StringAlignmentCenter);
    for (UINT command : {SC_MINIMIZE, SC_CLOSE}) {
        const int x = command == SC_MINIMIZE
            ? layout::Width - layout::CaptionZone : layout::Width - layout::CaptionZone / 2;
        if (page.hoveredCommand == command && (!page.pressedCommand || page.pressedCommand == command)) {
            const bool pressed = page.pressedCommand == command;
            SolidBrush fill(page.highContrast ? SystemArgb(COLOR_HIGHLIGHT)
                : Color(pressed ? page.controlPressed : page.controlHover));
            GraphicsPath path;
            AddRoundRect(path, static_cast<REAL>(x + 6), 6.0f, 32.0f, 28.0f, 10.0f);
            graphics.FillPath(&fill, &path);
        }
        DrawUiText(graphics, page.bufferDc, page.dpi, command == SC_MINIMIZE ? L"\x2212" : L"\x00d7", -1,
                   static_cast<REAL>(x), 6.0f, 44.0f, 28.0f, 16.0f, FontStyleRegular, &centered, &ink);
    }
}

static void InvalidateCaptionButtons(HWND window, const ProgressPage& page) {
    RECT bounds{MulDiv(layout::Width - layout::CaptionZone, page.dpi, 96), 0,
                MulDiv(layout::Width, page.dpi, 96), MulDiv(layout::CaptionHeight, page.dpi, 96)};
    InvalidateRect(window, &bounds, FALSE);
}

static LRESULT CALLBACK ProgressProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    auto* page = reinterpret_cast<ProgressPage*>(GetWindowLongPtrW(window, GWLP_USERDATA));
    if (message == WM_CREATE) {
        page = static_cast<ProgressPage*>(reinterpret_cast<CREATESTRUCTW*>(lparam)->lpCreateParams);
        SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(page));
        SetTimer(window, 1, 16, nullptr);
    }
    if (message == WM_ERASEBKGND) return 1;
    if (message == WM_TIMER) {
        // The one-shot auto-advance click (NSIS auto-close / a posted IDOK) races
        // the overlay's own creation and the install section's tail, and can be
        // swallowed, leaving the branded page waiting forever. Success is
        // authorized only by the NSIS-side section end setting the Succeeded
        // property (timers never authorize it); this timer delivers the page
        // transition and retries until the finish page's create acknowledges it,
        // so a click swallowed mid-section is simply sent again.
        if (page && !page->advanced
            && GetPropW(GetParent(window), L"FrondovaInstaller.Succeeded")
            && !GetPropW(GetParent(window), L"FrondovaInstaller.FinishStarted")) {
            SendMessageW(GetParent(window), WM_COMMAND, MAKELONG(IDOK, BN_CLICKED), 0);
            if (GetPropW(GetParent(window), L"FrondovaInstaller.FinishStarted")) page->advanced = true;
        }
        InvalidateRect(window, nullptr, FALSE);
        return 0;
    }
    if (message == WM_MOUSEMOVE && page) {
        TRACKMOUSEEVENT tracking{sizeof(tracking), TME_LEAVE, window, 0};
        TrackMouseEvent(&tracking);
        const UINT hovered = CaptionCommand(*page, lparam);
        if (page->hoveredCommand != hovered) {
            page->hoveredCommand = hovered;
            InvalidateCaptionButtons(window, *page);
        }
        return 0;
    }
    if (message == WM_MOUSELEAVE && page) {
        page->hoveredCommand = 0;
        InvalidateCaptionButtons(window, *page);
        return 0;
    }
    if (message == WM_LBUTTONDOWN && page) {
        const int x = static_cast<short>(LOWORD(lparam));
        const int y = static_cast<short>(HIWORD(lparam));
        page->pressedCommand = CaptionCommand(*page, lparam);
        if (page->pressedCommand) {
            page->hoveredCommand = page->pressedCommand;
            SetCapture(window);
            InvalidateCaptionButtons(window, *page);
        }
        else if (x >= 0 && x < MulDiv(layout::Width - layout::CaptionZone, page->dpi, 96)
                 && y >= 0 && y < MulDiv(layout::CaptionHeight, page->dpi, 96)) {
            HWND parent = GetParent(window);
            ReleaseCapture(); SendMessageW(parent, WM_NCLBUTTONDOWN, HTCAPTION, 0);
        }
        return 0;
    }
    if (message == WM_LBUTTONUP && page) {
        const UINT command = page->pressedCommand;
        page->pressedCommand = 0;
        page->hoveredCommand = CaptionCommand(*page, lparam);
        InvalidateCaptionButtons(window, *page);
        const bool activate = command && GetCapture() == window && CaptionCommand(*page, lparam) == command;
        if (GetCapture() == window) ReleaseCapture();
        if (activate) {
            if (command == SC_CLOSE) PostMessageW(GetParent(window), WM_CLOSE, 0, 0);
            else ShowWindow(GetParent(window), SW_MINIMIZE);
        }
        return 0;
    }
    if ((message == WM_CAPTURECHANGED || message == WM_CANCELMODE) && page) {
        page->pressedCommand = 0;
        InvalidateCaptionButtons(window, *page);
        if (message == WM_CANCELMODE && GetCapture() == window) ReleaseCapture();
        return 0;
    }
    if ((message == WM_PAINT || message == WM_PRINTCLIENT) && page) {
        PAINTSTRUCT paint = {};
        const bool printing = message == WM_PRINTCLIENT;
        HDC dc = printing ? reinterpret_cast<HDC>(wparam) : BeginPaint(window, &paint);
        if (printing) GetClientRect(window, &paint.rcPaint);
        {
            Graphics graphics(page->buffer);
            graphics.ScaleTransform(page->dpi / 96.0f, page->dpi / 96.0f);
            graphics.SetSmoothingMode(SmoothingModeAntiAlias);
            graphics.SetPixelOffsetMode(PixelOffsetModeHalf);
            graphics.SetTextRenderingHint(TextRenderingHintAntiAliasGridFit);
            PaintCaptionButtons(graphics, *page);
            SolidBrush background(page->highContrast ? SystemArgb(COLOR_WINDOW)
                : page->dark ? Color(255, 21, 21, 23) : Color(255, 255, 255, 255));
            graphics.FillRectangle(&background, layout::ContentX - 16, layout::ProgressY - 28,
                                   layout::ContentWidth + 32, 88);
            const int stage = static_cast<int>(reinterpret_cast<INT_PTR>(GetPropW(GetParent(window), L"FrondovaInstaller.Stage")));
            const double fraction = reinterpret_cast<UINT_PTR>(GetPropW(GetParent(window), L"FrondovaInstaller.ExtractProgress")) / 100.0;
            page->progress.Advance(stage, fraction, GetTickCount64());
            // Reduced motion: report the reached state instead of easing towards it.
            if (!page->animations) page->progress.value = page->progress.target;
            const int percent = static_cast<int>(page->progress.value);
            SolidBrush track(page->highContrast ? SystemArgb(COLOR_WINDOW)
                : page->dark ? Color(255, 58, 59, 64) : Color(255, 228, 231, 235));
            SolidBrush ink(page->highContrast ? SystemArgb(COLOR_WINDOWTEXT)
                : page->dark ? Color(255, 255, 255, 255) : Color(255, 15, 17, 21));
            if (page->highContrast) {
                Pen outline(SystemArgb(COLOR_WINDOWTEXT), 1.0f);
                const REAL y = static_cast<REAL>(layout::ProgressY) + 0.5f;
                graphics.DrawRectangle(&outline, static_cast<REAL>(layout::ContentX), y,
                                       static_cast<REAL>(layout::ContentWidth) - 1.0f,
                                       static_cast<REAL>(layout::ProgressHeight) - 1.0f);
            }
            FillProgress(graphics, track, static_cast<REAL>(layout::ContentWidth));
            FillProgress(graphics, ink, static_cast<REAL>(layout::ContentWidth) * static_cast<REAL>(page->progress.value) / 100);
            StringFormat centered;
            centered.SetAlignment(StringAlignmentCenter);
            centered.SetLineAlignment(StringAlignmentCenter);
            WCHAR caption[160];
            wsprintfW(caption, page->captions[page->progress.CaptionStage()], percent);
            SetWindowTextW(window, caption);
            DrawUiText(graphics, page->bufferDc, page->dpi, caption, -1,
                       static_cast<REAL>(layout::ContentX), static_cast<REAL>(layout::ProgressY + layout::ProgressCaptionGap),
                       static_cast<REAL>(layout::ContentWidth), 24.0f,
                       static_cast<REAL>(layout::BodyFont), FontStyleRegular, &centered, &ink);
        }
        BitBlt(dc, paint.rcPaint.left, paint.rcPaint.top,
               paint.rcPaint.right - paint.rcPaint.left, paint.rcPaint.bottom - paint.rcPaint.top,
               page->bufferDc, paint.rcPaint.left, paint.rcPaint.top, SRCCOPY);
        if (!printing) EndPaint(window, &paint);
        if (page->progress.value == 100) SetPropW(GetParent(window), L"FrondovaInstaller.CompletedPercent", reinterpret_cast<HANDLE>(100));
        return 0;
    }
    if (message == WM_NCDESTROY && page) {
        KillTimer(window, 1);
        delete page;
    }
    return DefWindowProcW(window, message, wparam, lparam);
}

// Runs on the NSIS UI thread; the stock installation section runs on its worker.
// Caption colors are opaque ARGB from NSIS; failure preserves the stock page's visibility.
// A zero DPI fails closed here, unlike the welcome overlay's 96 clamp: NSIS sized
// the frame from the same value, so zero means the whole geometry is broken and a
// painted overlay could not be seen anyway - a clear error beats a blank window.

// Diagnostic stage code for the progress overlay; same facility as the welcome
// overlay's fail log ("pfail <step> src=<source handle>", step 0 = success).
static volatile int g_progressFail = 0;

extern "C" __declspec(dllexport) int __cdecl InstallerProgressFailCode() {
    return g_progressFail;
}

static void ProgressFailLog(int code, HWND source) {
    g_progressFail = code;
    HANDLE file = OpenInstallerDebugLog();
    if (file != INVALID_HANDLE_VALUE) {
        WCHAR line[72];
        wsprintfW(line, L"pfail %d src=%u\r\n", code, static_cast<UINT>(reinterpret_cast<UINT_PTR>(source) & 0xFFFFFFFFu));
        DWORD written = 0;
        WriteFile(file, line, lstrlenW(line) * 2, &written, nullptr);
        CloseHandle(file);
    }
}

// The uninstall section runs on NSIS's worker thread while window creation,
// destruction and subclassing are bound to the owning thread (measured
// 2026-11-18: the section thread differs from the UI thread). The branded
// progress overlay for the uninstaller is therefore prepared here, on the UI
// thread, and the welcome overlay's own timer performs the swap when the
// worker signals FrondovaInstaller.UnProgressGo.
struct UnProgressStaging {
    HWND parent;
    BOOL dark;
    UINT dpi;
    ARGB controlHover;
    ARGB controlPressed;
    WCHAR captions[5][128];
};

static UnProgressStaging g_unProgressStaging = {};

extern "C" __declspec(dllexport) void __cdecl InstallerStageUnProgress(HWND parent,
        BOOL dark, UINT dpi, ARGB controlHover, ARGB controlPressed, const WCHAR* preparing,
        const WCHAR* extracting, const WCHAR* copying, const WCHAR* registering, const WCHAR* cleaning) {
    g_unProgressStaging.parent = parent;
    g_unProgressStaging.dark = dark;
    g_unProgressStaging.dpi = (dpi == 0 || dpi > 480) ? 96 : dpi;
    g_unProgressStaging.controlHover = controlHover;
    g_unProgressStaging.controlPressed = controlPressed;
    const WCHAR* captions[] = {preparing, extracting, copying, registering, cleaning};
    for (int i = 0; i < 5; ++i) lstrcpynW(g_unProgressStaging.captions[i], captions[i], 128);
}

// Shared page construction for both callers. A null source means the caller
// could not pass the stock progress control across threads; the #32770 child
// dialog hosting control 1004 is resolved here on the creating thread.
static HWND CreateProgressPage(HWND parent, HWND source, BOOL dark, UINT dpi, ARGB controlHover,
        ARGB controlPressed, const WCHAR* preparing, const WCHAR* extracting, const WCHAR* copying,
        const WCHAR* registering, const WCHAR* cleaning) {
    ProgressFailLog(1, source);
    if (dpi == 0 || dpi > 480) { ProgressFailLog(2, source); return nullptr; }
    if (!source) {
        for (HWND candidate = FindWindowExW(parent, nullptr, L"#32770", nullptr);
             candidate && !source; candidate = FindWindowExW(parent, candidate, L"#32770", nullptr)) {
            source = GetDlgItem(candidate, 1004);
        }
        if (!source) { ProgressFailLog(10, nullptr); return nullptr; }
    }
    HINSTANCE module = GetModuleHandleW(nullptr);
    WNDCLASSW type = {};
    type.lpfnWndProc = ProgressProc;
    type.hInstance = module;
    type.lpszClassName = L"FrondovaInstallerProgress";
    type.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    RegisterClassW(&type);
    auto* page = new (std::nothrow) ProgressPage{};
    if (!page) { ProgressFailLog(3, source); return nullptr; }
    GdiplusStartupInput startup;
    if (GdiplusStartup(&page->gdiplus, &startup, nullptr) != Ok) { ProgressFailLog(4, source); delete page; return nullptr; }
    page->dark = dark != FALSE;
    page->dpi = dpi;
    page->controlHover = controlHover;
    page->controlPressed = controlPressed;
    const SystemPreferences preferences = ReadSystemPreferences();
    page->highContrast = preferences.highContrast;
    page->animations = preferences.animations;
    const WCHAR* captions[] = {preparing, extracting, copying, registering, cleaning};
    for (int i = 0; i < 5; ++i) lstrcpynW(page->captions[i], captions[i], 128);
    const int width = MulDiv(layout::Width, dpi, 96);
    const int height = MulDiv(layout::Height, dpi, 96);
    BITMAPINFO info = {};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    void* pixels = nullptr;
    page->bufferDc = CreateCompatibleDC(nullptr);
    page->bufferBitmap = CreateDIBSection(nullptr, &info, DIB_RGB_COLORS, &pixels, nullptr, 0);
    if (!page->bufferDc || !page->bufferBitmap) { ProgressFailLog(5, source); delete page; return nullptr; }
    page->previousBitmap = SelectObject(page->bufferDc, page->bufferBitmap);
    if (!page->previousBitmap) { ProgressFailLog(6, source); delete page; return nullptr; }
    // Opaque pixels are shared by GDI+ drawing and the window's GDI blit.
    page->buffer = new Bitmap(width, height, width * 4, PixelFormat32bppRGB, static_cast<BYTE*>(pixels));
    if (!page->buffer || page->buffer->GetLastStatus() != Ok) { ProgressFailLog(7, source); delete page; return nullptr; }
    {
        // Static artwork stays in the buffer for this page's lifetime.
        Graphics graphics(page->buffer);
        graphics.ScaleTransform(dpi / 96.0f, dpi / 96.0f);
        graphics.Clear(page->highContrast ? SystemArgb(COLOR_WINDOW)
            : page->dark ? Color(255, 21, 21, 23) : Color(255, 255, 255, 255));
        graphics.SetSmoothingMode(SmoothingModeAntiAlias);
        graphics.SetPixelOffsetMode(PixelOffsetModeHalf);
        graphics.SetTextRenderingHint(TextRenderingHintAntiAliasGridFit);
        BrandTheme theme{};
        theme.dark = page->dark;
        theme.highContrast = page->highContrast;
        theme.controlHover = controlHover;
        theme.controlPressed = controlPressed;
        theme.primary = page->dark ? 0xFFF9FAFB : 0xFF0F1115;
        theme.primaryHover = page->dark ? 0xFFE9ECF2 : 0xFF2D3135;
        theme.primaryPressed = page->dark ? 0xFFD4DBE9 : 0xFF000000;
        theme.ink = page->dark ? RGB(249, 250, 251) : RGB(15, 17, 21);
        theme.muted = page->highContrast ? GetSysColor(COLOR_GRAYTEXT)
            : page->dark ? RGB(151, 157, 166) : RGB(97, 102, 107);
        theme.buttonText = page->dark ? RGB(15, 17, 21) : RGB(255, 255, 255);
        DrawBrandBlock(graphics, page->bufferDc, page->dpi, theme, layout::Width / 2.0f, layout::BrandTop);
        PaintCaptionButtons(graphics, *page);
    }
    HWND window = CreateWindowExW(0, type.lpszClassName, L"", WS_CHILD,
        0, 0, width, height, parent, nullptr, module, page);
    if (!window) { ProgressFailLog(8, source); delete page; return nullptr; }
    // Keep the stock page available until the replacement is fully constructed.
    HWND stockPage = GetParent(source);
    if (!SetWindowSubclass(stockPage, HiddenPageProc, kSubclassId, 0)) {
        HANDLE file = OpenInstallerDebugLog();
        if (file != INVALID_HANDLE_VALUE) {
            WCHAR line[128];
            WCHAR cls[64];
            GetClassNameW(stockPage, cls, ARRAYSIZE(cls));
            const DWORD current = GetCurrentThreadId();
            const DWORD owner = GetWindowThreadProcessId(stockPage, nullptr);
            wsprintfW(line, L"pfail9 stock=%u cls=%s ctrl=%u ok=%u cur=%u wnd=%u\r\n",
                      static_cast<UINT>(reinterpret_cast<UINT_PTR>(stockPage) & 0xFFFFFFFFu),
                      cls, static_cast<UINT>(GetDlgCtrlID(stockPage)), static_cast<UINT>(IsWindow(stockPage)),
                      static_cast<UINT>(current), static_cast<UINT>(owner));
            DWORD written = 0;
            WriteFile(file, line, lstrlenW(line) * 2, &written, nullptr);
            CloseHandle(file);
        }
        ProgressFailLog(9, source); DestroyWindow(window); return nullptr;
    }
    ShowWindow(stockPage, SW_HIDE);
    ShowWindow(window, SW_SHOW);
    // The finish page needs this handle to run the closing animation; the
    // uninstaller's caller lives on the worker thread, so the window is handed
    // back through a parent property instead of the NSIS stack.
    SetPropW(parent, L"FrondovaInstaller.ProgressWindow", window);
    ProgressFailLog(0, source);
    return window;
}

extern "C" __declspec(dllexport) HWND __cdecl InstallerShowProgress(HWND parent, HWND source,
        BOOL dark, UINT dpi, ARGB controlHover, ARGB controlPressed, const WCHAR* preparing, const WCHAR* extracting,
        const WCHAR* copying, const WCHAR* registering, const WCHAR* cleaning) {
    return CreateProgressPage(parent, source, dark, dpi, controlHover, controlPressed,
                              preparing, extracting, copying, registering, cleaning);
}

// NSIS has already reported success. Pump the UI for the bounded final animation,
// including a painted 100% frame, before constructing the interactive finish page.
extern "C" __declspec(dllexport) BOOL __cdecl InstallerFinishProgress(HWND window) {
    auto* page = reinterpret_cast<ProgressPage*>(GetWindowLongPtrW(window, GWLP_USERDATA));
    if (!page) return FALSE;
    const ULONGLONG started = GetTickCount64();
    SetPropW(GetParent(window), L"FrondovaInstaller.Succeeded", reinterpret_cast<HANDLE>(1));
    page->progress.Complete(started);
    // The reduced motion setting skips the closing sweep, not the final frame.
    const ULONGLONG budget = page->animations ? 750 : 0;
    while (IsWindow(window) && GetTickCount64() - started < budget) {
        MSG message;
        if (PeekMessageW(&message, nullptr, 0, 0, PM_REMOVE)) {
            if (message.message == WM_QUIT) { PostQuitMessage(static_cast<int>(message.wParam)); return FALSE; }
            TranslateMessage(&message);
            DispatchMessageW(&message);
        } else {
            MsgWaitForMultipleObjectsEx(0, nullptr, 16, QS_ALLINPUT, MWMO_INPUTAVAILABLE);
        }
    }
    if (!IsWindow(window)) return FALSE;
    InvalidateRect(window, nullptr, FALSE);
    UpdateWindow(window);
    return TRUE;
}

static LRESULT CALLBACK FrameProc(HWND window, UINT message, WPARAM wparam,
                                 LPARAM lparam, UINT_PTR id, DWORD_PTR) {
    if (message == WM_NCCALCSIZE && wparam) return 0;
    // The uninstaller sets this before its first page: stock NSIS page dialogs
    // must never become visible under the painted overlay. The page is created
    // when NSIS leaves the branded welcome page, which is later than GUI init;
    // hiding it after the overlay swap (a 120 ms timer) let its green progress
    // bar paint over the branded page for a few frames (proven 2026-11-18).
    // WM_PARENTNOTIFY arrives while the page dialog is being created, so hiding
    // and subclassing here keeps every later ShowWindow from exposing it.
    if (message == WM_PARENTNOTIFY && LOWORD(wparam) == WM_CREATE
        && GetPropW(window, L"FrondovaInstaller.HideStockPages") != nullptr) {
        HWND child = reinterpret_cast<HWND>(lparam);
        WCHAR type[16] = {};
        if (child && GetClassNameW(child, type, ARRAYSIZE(type)) && lstrcmpW(type, L"#32770") == 0) {
            SetWindowSubclass(child, HiddenPageProc, kSubclassId, 0);
            ShowWindow(child, SW_HIDE);
        }
    }
    // Activation must not repaint the standard frame over the custom client area.
    if (message == WM_NCACTIVATE) return DefSubclassProc(window, message, wparam, -1);
    if (message == WM_NCHITTEST) {
        const LRESULT hit = DefSubclassProc(window, message, wparam, lparam);
        // The installer has a fixed size; its page provides the drag area.
        return hit >= HTLEFT && hit <= HTBOTTOMRIGHT ? HTCLIENT : hit;
    }
    if (message == WM_NCDESTROY) RemoveWindowSubclass(window, FrameProc, id);
    return DefSubclassProc(window, message, wparam, lparam);
}

extern "C" __declspec(dllexport) HRESULT __cdecl InstallerApplyFrame(HWND window) {
    // NSIS may release its DLL reference before the window receives WM_NCDESTROY.
    HMODULE module = nullptr;
    if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_PIN | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
                           reinterpret_cast<LPCWSTR>(&FrameProc), &module)) return E_FAIL;
    if (!SetWindowSubclass(window, FrameProc, kSubclassId, 0)) return E_FAIL;
    const int stockControls[] = {1, 2, 3, 1028, 1256, 1034, 1035, 1036, 1037, 1038, 1039};
    for (int id : stockControls) {
        HWND child = GetDlgItem(window, id);
        if (child) {
            if (!SetWindowSubclass(child, HiddenPageProc, kSubclassId, 0)) return E_FAIL;
            ShowWindow(child, SW_HIDE);
        }
    }
    return ApplyInstallerDwmFrame(window);
}

// Present the first interactive page after resource preparation without keeping the installer topmost.
extern "C" __declspec(dllexport) BOOL __cdecl InstallerPresentWelcome(HWND window) {
    if (!IsWindowVisible(window)) return FALSE;
    if (!SetWindowPos(window, HWND_TOP, 0, 0, 0, 0,
                      SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE)) return FALSE;
    if (GetForegroundWindow() != window) {
        FLASHWINFO flash = {sizeof(flash), window, FLASHW_TRAY | FLASHW_TIMERNOFG, 0, 0};
        FlashWindowEx(&flash);
    }
    SetPropW(window, L"FrondovaInstaller.Presented", reinterpret_cast<HANDLE>(1));
    // NSIS may have handed focus to its hidden default button while showing.
    // Focus the overlay itself (primary action); entering the path field is a
    // deliberate user action, and its caret must not greet a first-time viewer.
    const HWND overlay = FindWindowExW(window, nullptr, L"FrondovaInstallerWelcome", nullptr);
    if (overlay) {
        SetFocus(overlay);
        InvalidateRect(overlay, nullptr, FALSE);
    }
    return TRUE;
}

// ---------------------------------------------------------------------------
// Brand vector block + native welcome/finish overlays (2026-11-16 unification).
// The welcome, uninstall-welcome, and finish pages render entirely through this
// DLL: the brand is drawn as vectors at native resolution (never a pre-raster
// GDI-stretched bitmap) and no NSIS erase pass can bury a control. The NSIS
// side keeps only hidden state controls (path edit, status) and the page flow.
// The page state lives in a process-lifetime instance (no heap allocation: the
// NSIS process heap proved hostile to the nothrow new in this context).
// Fern geometry mirrors the product BrandMark: five fronds around a stem in
// outer units (inner x1.4), hub at (0,0), span y -462..+224.
// ---------------------------------------------------------------------------

enum { UnCommandBrowse = 1, UnCommandInstall = 2, UnCommandKeepData = 3, UnCommandRunApp = 4 };

struct WelcomePage {
    bool dark;
    bool highContrast;
    bool uninstaller;
    bool finishPage;
    bool keepData;
    bool runApp;
    bool hasFocus;
    bool focusCues;
    bool pathDirty; // the 120ms tick repaints only when the mirrored path changed
    REAL editX;     // path-field left edge (label width is measured per locale)
    REAL editWidth; // path-field width down to the 16px gap before browse
    UINT dpi;
    ULONG_PTR gdiplus;
    BrandTheme theme;
    HDC bufferDc;
    HBITMAP bufferBitmap;
    HGDIOBJ previousBitmap;
    Bitmap* buffer;
    HWND window;
    HWND editMirror;
    HWND statusMirror;
    HWND editChild;
    HBRUSH editBrush;
    HFONT unSmallFont;
    WCHAR locationLabel[64];
    WCHAR browseLabel[64];
    WCHAR chooseLabel[64];
    WCHAR actionLabel[64];
    WCHAR keepDataLabel[128];
    WCHAR runAppLabel[128];
    WCHAR pathText[512];
    WCHAR statusText[512];
    UINT pressedCommand;
    UINT hoveredCommand;
    UINT focusCommand;
};

static WelcomePage g_welcomePage;
static volatile int g_welcomeFail = 0;

static void WelcomeFailLog(int code) {
    g_welcomeFail = code;
    HANDLE file = OpenInstallerDebugLog();
    if (file != INVALID_HANDLE_VALUE) {
        WCHAR line[64];
        wsprintfW(line, L"fail %d\r\n", code);
        DWORD written = 0;
        WriteFile(file, line, lstrlenW(line) * 2, &written, nullptr);
        CloseHandle(file);
    }
}

 // diagnostic stage code (volatile: the optimizer must not sink these stores past their failure branches)

extern "C" __declspec(dllexport) int __cdecl InstallerWelcomeFailCode() {
    return g_welcomeFail;
}

static void WelcomePageCleanup(WelcomePage& page) {
    delete page.buffer;
    page.buffer = nullptr;
    if (page.previousBitmap) SelectObject(page.bufferDc, page.previousBitmap);
    page.previousBitmap = nullptr;
    if (page.bufferBitmap) DeleteObject(page.bufferBitmap);
    page.bufferBitmap = nullptr;
    if (page.bufferDc) DeleteDC(page.bufferDc);
    page.bufferDc = nullptr;
    if (page.gdiplus) GdiplusShutdown(page.gdiplus);
    page.gdiplus = 0;
    if (page.editBrush) { DeleteObject(page.editBrush); page.editBrush = nullptr; }
    if (page.unSmallFont) { DeleteObject(page.unSmallFont); page.unSmallFont = nullptr; }
    page.editChild = nullptr;
    page.editMirror = nullptr;
    page.statusMirror = nullptr;
    page.window = nullptr;
    page.finishPage = false;
    page.keepData = false;
    page.runApp = false;
    page.hasFocus = false;
    page.focusCues = false;
    page.statusText[0] = L'\0';
    page.pathText[0] = L'\0';
    page.keepDataLabel[0] = L'\0';
    page.runAppLabel[0] = L'\0';
    page.chooseLabel[0] = L'\0';
    page.pressedCommand = 0;
    page.hoveredCommand = 0;
    page.focusCommand = 0;
}

static bool PrepareWelcomeBuffers(WelcomePage& page) {
    WelcomeFailLog(2);
    GdiplusStartupInput startup;
    if (GdiplusStartup(&page.gdiplus, &startup, nullptr) != Ok) { WelcomeFailLog(20); return false; }
    const int width = MulDiv(layout::Width, page.dpi, 96);
    const int height = MulDiv(layout::Height, page.dpi, 96);
    BITMAPINFO info = {};
    info.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
    info.bmiHeader.biWidth = width;
    info.bmiHeader.biHeight = -height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    void* pixels = nullptr;
    g_welcomeFail = 3;
    page.bufferDc = CreateCompatibleDC(nullptr);
    page.bufferBitmap = CreateDIBSection(nullptr, &info, DIB_RGB_COLORS, &pixels, nullptr, 0);
    if (!page.bufferDc || !page.bufferBitmap) { WelcomeFailLog(30); return false; }
    g_welcomeFail = 4;
    page.previousBitmap = SelectObject(page.bufferDc, page.bufferBitmap);
    if (!page.previousBitmap) { WelcomeFailLog(40); return false; }
    g_welcomeFail = 5;
    page.buffer = new Bitmap(width, height, width * 4, PixelFormat32bppRGB, static_cast<BYTE*>(pixels));
    if (!page.buffer || page.buffer->GetLastStatus() != Ok) { WelcomeFailLog(50); return false; }
    {
        Graphics graphics(page.buffer);
        graphics.ScaleTransform(page.dpi / 96.0f, page.dpi / 96.0f);
        graphics.Clear(page.dark ? Color(255, 21, 21, 23) : Color(255, 255, 255, 255));
    }
    return true;
}

static HFONT CreateUiFont(UINT dpi, REAL size, INT style) {
    int pixels = static_cast<int>(size * dpi / 96.0f + 0.5f);
    if (pixels < 1) pixels = 1;
    return CreateFontW(-pixels, 0, 0, 0, (style & FontStyleBold) ? FW_BOLD : FW_NORMAL,
                       0, 0, 0, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                       CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_DONTCARE, g_uiFontFamily);
}

static REAL MeasureUiText(HDC dc, UINT dpi, const WCHAR* text, REAL size, INT style) {
    if (!dc) return 0;
    HFONT font = CreateUiFont(dpi, size, style);
    HGDIOBJ previous = SelectObject(dc, font);
    SIZE extent{};
    GetTextExtentPoint32W(dc, text, static_cast<int>(wcslen(text)), &extent);
    SelectObject(dc, previous);
    DeleteObject(font);
    return extent.cx * 96.0f / dpi;
}

// Native GDI ClearType: honours the system ClearType tuner (RGB/BGR, gamma) and
// avoids the coloured fringes GDI+ produces on thin stems at 125%/150%.
static void DrawUiText(Graphics& owner, HDC dc, UINT dpi, const WCHAR* text, int length,
                       REAL x, REAL y, REAL w, REAL h, REAL size, INT style,
                       const StringFormat* format, Brush* brush, REAL charExtra) {
    if (!dc || !text) return;
    owner.Flush();
    const REAL scale = dpi / 96.0f;
    int dx = static_cast<int>(x * scale + 0.5f);
    const int dy = static_cast<int>(y * scale + 0.5f);
    const int dw = static_cast<int>(w * scale + 0.5f);
    const int dh = static_cast<int>(h * scale + 0.5f);
    UINT flags = DT_SINGLELINE | DT_VCENTER | DT_NOPREFIX;
    if (format) {
        if (format->GetAlignment() == StringAlignmentCenter) flags |= DT_CENTER;
        else if (format->GetAlignment() == StringAlignmentFar) flags |= DT_RIGHT;
        if (format->GetTrimming() != StringTrimmingNone) flags |= DT_END_ELLIPSIS;
    }
    HFONT font = CreateUiFont(dpi, size, style);
    HGDIOBJ previous = SelectObject(dc, font);
    SetBkMode(dc, TRANSPARENT);
    Color color;
    static_cast<SolidBrush*>(brush)->GetColor(&color);
    SetTextColor(dc, RGB(color.GetR(), color.GetG(), color.GetB()));
    const int extra = static_cast<int>(charExtra * scale + 0.5f);
    if (extra) {
        SetTextCharacterExtra(dc, extra);
        // DrawText centres using the base advance width, so the trailing tracking
        // added after every glyph pushes the visible block to the right.
        if ((flags & DT_CENTER) && length > 0) {
            dx -= static_cast<int>((length - 1) * extra / 2.0 + 0.5);
        }
    }
    RECT rect{dx, dy, dx + dw, dy + dh};
    DrawTextW(dc, text, length, &rect, flags);
    if (extra) SetTextCharacterExtra(dc, 0);
    SelectObject(dc, previous);
    DeleteObject(font);
}

static void DrawBrandBlock(Graphics& graphics, HDC dc, UINT dpi,
                           const BrandTheme& theme, REAL cx, REAL top) {
    const Color ink = theme.highContrast ? SystemArgb(COLOR_WINDOWTEXT)
        : theme.dark ? Color(255, 249, 250, 251) : Color(255, 15, 17, 21);
    const REAL k = layout::BrandScale; // outer units -> DIP; glyph box is 624 x 686 units
    // Keep the caller's DPI transform: drawing the glyph uses a local translate/scale only.
    const GraphicsState state = graphics.Save();
    graphics.TranslateTransform(cx, top + 462.0f * k);
    graphics.ScaleTransform(k, k);
    graphics.SetSmoothingMode(SmoothingModeAntiAlias);
    SolidBrush brush(ink);
    {
        GraphicsPath stem;
        AddRoundRect(stem, -21.0f, -165.0f, 42.0f, 389.0f, 42.0f);
        graphics.FillPath(&brush, &stem);
    }
    struct FrondShape { REAL c1x, c1y, c2x, c2y, tipy, angle; REAL opacity; };
    const FrondShape fronds[] = {
        {-61.6f, -117.6f, -70.0f, -266.0f, -400.4f, -68, 0.62f},
        {-64.4f, -128.8f, -75.6f, -285.6f, -434.0f, -34, 0.82f},
        {-67.2f, -137.2f, -78.4f, -302.4f, -462.0f, 0, 1.0f},
        {-64.4f, -128.8f, -75.6f, -285.6f, -434.0f, 34, 0.82f},
        {-61.6f, -117.6f, -70.0f, -266.0f, -400.4f, 68, 0.62f},
    };
    for (const FrondShape& frond : fronds) {
        GraphicsPath path;
        path.AddBezier(0.0f, 0.0f, frond.c1x, frond.c1y, frond.c2x, frond.c2y, 0.0f, frond.tipy);
        path.AddBezier(0.0f, frond.tipy, -frond.c2x, frond.c2y, -frond.c1x, frond.c1y, 0.0f, 0.0f);
        path.CloseFigure();
        graphics.RotateTransform(frond.angle);
        SolidBrush frondBrush(Color(static_cast<BYTE>(255 * frond.opacity),
                                    ink.GetR(), ink.GetG(), ink.GetB()));
        graphics.FillPath(&frondBrush, &path);
        graphics.RotateTransform(-frond.angle);
    }
    graphics.Restore(state);
    StringFormat alignedNear;
    alignedNear.SetAlignment(StringAlignmentNear);
    SolidBrush nameBrush(ink);
    const REAL nameY = top + layout::BrandGlyphBottom + layout::NameGap;
    const REAL nameWidth = MeasureUiText(dc, dpi, L"\x5143\x591a\x53f6", layout::NameSize, FontStyleBold);
    DrawUiText(graphics, dc, dpi, L"\x5143\x591a\x53f6", -1,
               cx - nameWidth / 2, nameY, nameWidth + 8.0f, layout::NameSize + 16.0f,
               static_cast<REAL>(layout::NameSize), FontStyleBold, &alignedNear, &nameBrush);
    SolidBrush latinBrush(Color(255, GetRValue(theme.muted), GetGValue(theme.muted), GetBValue(theme.muted)));
    const REAL latinY = nameY + layout::NameSize + layout::LatinGap;
    const REAL latinSpacing = layout::LatinSize * 0.22f;
    const WCHAR latin[] = L"FRONDOVA";
    REAL latinWidth = -latinSpacing;
    for (const WCHAR* ch = latin; *ch; ++ch) {
        const WCHAR glyph[2] = {*ch, 0};
        latinWidth += MeasureUiText(dc, dpi, glyph, layout::LatinSize, FontStyleBold) + latinSpacing;
    }
    REAL pen = cx - latinWidth / 2;
    for (const WCHAR* ch = latin; *ch; ++ch) {
        const WCHAR glyph[2] = {*ch, 0};
        const REAL glyphWidth = MeasureUiText(dc, dpi, glyph, layout::LatinSize, FontStyleBold) + latinSpacing;
        DrawUiText(graphics, dc, dpi, glyph, 1, pen, latinY, glyphWidth + 4.0f,
                   layout::LatinSize + 10.0f, static_cast<REAL>(layout::LatinSize),
                   FontStyleBold, &alignedNear, &latinBrush);
        pen += glyphWidth;
    }
}

// High contrast replaces brand colours with the user's system scheme; the brand
// pages keep their own palette only when the system scheme is a normal one.
static bool WelcomeHasFocus(HWND window) {
    const HWND focus = GetFocus();
    return focus == window || (focus != nullptr && IsChild(window, focus));
}

static Color WelcomeBackground(const WelcomePage& page) {
    if (page.highContrast) return SystemArgb(COLOR_WINDOW);
    return page.dark ? Color(255, 21, 21, 23) : Color(255, 255, 255, 255);
}

static Color WelcomeInk(const WelcomePage& page) {
    if (page.highContrast) return SystemArgb(COLOR_WINDOWTEXT);
    return page.dark ? Color(255, 249, 250, 251) : Color(255, 15, 17, 21);
}

static Color WelcomeMuted(const WelcomePage& page) {
    if (page.highContrast) return SystemArgb(COLOR_GRAYTEXT);
    return Color(255, GetRValue(page.theme.muted), GetGValue(page.theme.muted), GetBValue(page.theme.muted));
}

// A 2px system-highlight ring marks keyboard focus on every interactive element.
static void DrawFocusRing(Graphics& graphics, const WelcomePage& page,
                          REAL x, REAL y, REAL w, REAL h, REAL radius) {
    if (!page.hasFocus || !page.focusCues) return;
    GraphicsPath path;
    AddRoundRect(path, x + 2.0f, y + 2.0f, w - 4.0f, h - 4.0f, std::max(2.0f, radius - 2.0f));
    Pen pen(SystemArgb(COLOR_HIGHLIGHT), 2.0f);
    pen.SetAlignment(PenAlignmentInset);
    pen.SetLineJoin(LineJoinRound);
    graphics.DrawPath(&pen, &path);
}

static REAL CheckboxLabelWidth(const WelcomePage& page, const WCHAR* label) {
    return MeasureUiText(page.bufferDc, page.dpi, label, layout::BodyFont, FontStyleRegular);
}

// Choice rows are horizontally centered in the window.
static int CheckboxRowX(const WelcomePage& page, const WCHAR* label) {
    const int rowWidth = static_cast<int>(layout::CheckboxSize + 10.0f + CheckboxLabelWidth(page, label) + 0.5f);
    return (layout::Width - rowWidth) / 2;
}

static int CheckboxRowHitWidth(const WelcomePage& page, const WCHAR* label) {
    return static_cast<int>(16.0f + layout::CheckboxSize + 8.0f + CheckboxLabelWidth(page, label));
}

static RECT WelcomeScaledRect(const WelcomePage& page, int x, int y, int w, int h) {
    RECT r;
    r.left = MulDiv(x, page.dpi, 96);
    r.top = MulDiv(y, page.dpi, 96);
    r.right = r.left + MulDiv(w, page.dpi, 96);
    r.bottom = r.top + MulDiv(h, page.dpi, 96);
    return r;
}

static UINT WelcomeHitTest(const WelcomePage& page, LPARAM position) {
    const int x = static_cast<short>(LOWORD(position));
    const int y = static_cast<short>(HIWORD(position));
    const RECT install = WelcomeScaledRect(page, layout::ContentX, layout::ButtonY,
                                           layout::ContentWidth, layout::ButtonHeight);
    if (x >= install.left && x < install.right && y >= install.top && y < install.bottom) return UnCommandInstall;
    if (page.finishPage) {
        if (page.runAppLabel[0] != L'\0') {
            const int width = CheckboxRowHitWidth(page, page.runAppLabel);
            const int rowX = CheckboxRowX(page, page.runAppLabel);
            const RECT run = WelcomeScaledRect(page, rowX - 6, layout::FinishCheckY - 4,
                                               width, layout::KeepDataHeight + 8);
            if (x >= run.left && x < run.right && y >= run.top && y < run.bottom) return UnCommandRunApp;
        }
        return 0;
    }
    if (page.uninstaller) {
        // The whole label toggles the choice, not just the 16px box.
        const int width = CheckboxRowHitWidth(page, page.keepDataLabel);
        const int rowX = CheckboxRowX(page, page.keepDataLabel);
        const RECT keep = WelcomeScaledRect(page, rowX - 6, layout::KeepDataY - 4,
                                            width, layout::KeepDataHeight + 8);
        if (x >= keep.left && x < keep.right && y >= keep.top && y < keep.bottom) return UnCommandKeepData;
        return 0;
    }
    const RECT browse = WelcomeScaledRect(page, layout::BrowseX, layout::BrowseY,
                                          layout::BrowseWidth, layout::BrowseHeight);
    if (x >= browse.left && x < browse.right && y >= browse.top && y < browse.bottom) return UnCommandBrowse;
    return 0;
}

// Coordinates are DIPs: the page paints through a DPI-scaled Graphics.
static void DrawFolderIcon(Graphics& graphics, REAL x, REAL y, REAL size, const Color& color) {
    const REAL right = x + size - 1.0f, bottom = y + size - 2.0f;
    GraphicsPath folder;
    folder.AddLine(x + 1.0f, y + 5.0f, x + 1.0f, y + 3.0f);
    folder.AddLine(x + 1.0f, y + 3.0f, x + 6.0f, y + 3.0f);
    folder.AddLine(x + 6.0f, y + 3.0f, x + 8.0f, y + 5.0f);
    folder.AddLine(x + 8.0f, y + 5.0f, right, y + 5.0f);
    folder.AddLine(right, y + 5.0f, right, bottom);
    folder.AddLine(right, bottom, x + 1.0f, bottom);
    folder.CloseFigure();
    Pen pen(color, 1.15f);
    pen.SetLineJoin(LineJoinRound);
    pen.SetStartCap(LineCapRound);
    pen.SetEndCap(LineCapRound);
    graphics.DrawPath(&pen, &folder);
}

// Shared choice row for the uninstaller's data retention and the finish page's
// launch action; horizontally centered in the window.
static void DrawCheckboxRow(Graphics& graphics, const WelcomePage& page, const WCHAR* label,
                            bool checked, int y, UINT command) {
    const Color ink = WelcomeInk(page);
    const REAL boxX = static_cast<REAL>(CheckboxRowX(page, label));
    const REAL boxY = static_cast<REAL>(y) + 2.0f;
    const REAL box = static_cast<REAL>(layout::CheckboxSize);
    GraphicsPath boxPath;
    AddRoundRect(boxPath, boxX, boxY, box, box, 4.0f);
    const Color checkedColor = page.highContrast ? SystemArgb(COLOR_HIGHLIGHT)
        : page.dark ? Color(0xFFF9FAFB) : Color(0xFF0F1115);
    SolidBrush fill(checked ? checkedColor : WelcomeBackground(page));
    graphics.FillPath(&fill, &boxPath);
    Pen frame(page.highContrast ? SystemArgb(COLOR_WINDOWTEXT)
                                : (page.dark ? Color(72, 255, 255, 255) : Color(72, 0, 0, 0)), 1.0f);
    graphics.DrawPath(&frame, &boxPath);
    if (checked) {
        Pen tick(page.highContrast ? SystemArgb(COLOR_HIGHLIGHTTEXT)
                                   : (page.dark ? Color(255, 21, 21, 23) : Color(255, 255, 255, 255)), 1.9f);
        tick.SetStartCap(LineCapRound);
        tick.SetEndCap(LineCapRound);
        graphics.DrawLine(&tick, boxX + 3.6f, boxY + 8.4f, boxX + 6.6f, boxY + 11.6f);
        graphics.DrawLine(&tick, boxX + 6.6f, boxY + 11.6f, boxX + 12.4f, boxY + 4.4f);
    }
    StringFormat left;
    left.SetAlignment(StringAlignmentNear);
    left.SetLineAlignment(StringAlignmentCenter);
    SolidBrush labelBrush(ink);
    DrawUiText(graphics, page.bufferDc, page.dpi, label, -1,
               boxX + box + 10.0f, static_cast<REAL>(y),
               static_cast<REAL>(layout::ContentWidth), static_cast<REAL>(layout::KeepDataHeight),
               static_cast<REAL>(layout::BodyFont), FontStyleRegular, &left, &labelBrush);
    if (page.hasFocus && page.focusCues && page.focusCommand == command) {
        DrawFocusRing(graphics, page, boxX - 3.0f, static_cast<REAL>(y) - 3.0f,
                      box + 10.0f + CheckboxLabelWidth(page, label) + 6.0f,
                      static_cast<REAL>(layout::KeepDataHeight) + 6.0f, 7.0f);
    }
}

static void PaintButton(Graphics& graphics, const WelcomePage& page,
                        REAL x, REAL y, REAL w, REAL h, UINT command,
                        const WCHAR* text, REAL fontPixels, REAL diameter, bool secondary,
                        bool folder = false) {
    ARGB fill = page.theme.primary;
    ARGB border = 0;
    COLORREF textColor = page.theme.buttonText;
    if (page.highContrast) {
        // High-contrast themes disable hover tinting; the focus ring carries state.
        const COLORREF face = GetSysColor(secondary ? COLOR_BTNFACE : COLOR_HIGHLIGHT);
        fill = (0xFFu << 24) | (GetRValue(face) << 16) | (GetGValue(face) << 8) | GetBValue(face);
        if (secondary) {
            const COLORREF edge = GetSysColor(COLOR_WINDOWTEXT);
            border = (0xFFu << 24) | (GetRValue(edge) << 16) | (GetGValue(edge) << 8) | GetBValue(edge);
            textColor = GetSysColor(COLOR_BTNTEXT);
        } else {
            textColor = GetSysColor(COLOR_HIGHLIGHTTEXT);
        }
    } else if (secondary) {
        const bool hovered = page.hoveredCommand == command;
        const bool pressed = hovered && page.pressedCommand == command;
        if (page.dark) {
            fill = pressed ? 0xFF37383C : (hovered ? 0xFF353638 : 0xFF2C2C2E);
            border = 0x29FFFFFF;
        } else {
            fill = pressed ? 0xFFE3E6EA : (hovered ? 0xFFEDEFF2 : 0xFFFFFFFF);
            border = 0x1F000000;
        }
        textColor = page.theme.ink;
    } else if (page.hoveredCommand == command) {
        fill = page.pressedCommand == command ? page.theme.primaryPressed : page.theme.primaryHover;
    }
    GraphicsPath path;
    AddRoundRect(path, x, y, w, h, diameter);
    SolidBrush solid(fill);
    graphics.FillPath(&solid, &path);
    if (border) {
        Pen pen(Color(border), 1.0f);
        graphics.DrawPath(&pen, &path);
    }
    StringFormat centered;
    centered.SetAlignment(StringAlignmentCenter);
    centered.SetLineAlignment(StringAlignmentCenter);
    const Color inkColor(255, GetRValue(textColor), GetGValue(textColor), GetBValue(textColor));
    SolidBrush ink(inkColor);
    if (folder) {
        const REAL measured = MeasureUiText(page.bufferDc, page.dpi, text, fontPixels,
                                             secondary ? FontStyleRegular : FontStyleBold);
        const REAL icon = 16.0f, gap = 6.0f;
        const REAL group = icon + gap + measured;
        if (group + 12.0f <= w) {
            const REAL start = x + (w - group) / 2.0f;
            DrawFolderIcon(graphics, start, y + (h - icon) / 2.0f, icon, inkColor);
            StringFormat lead;
            lead.SetAlignment(StringAlignmentNear);
            lead.SetLineAlignment(StringAlignmentCenter);
            DrawUiText(graphics, page.bufferDc, page.dpi, text, -1,
                       start + icon + gap, y, w - (start + icon + gap - x), h, fontPixels,
                       secondary ? FontStyleRegular : FontStyleBold, &lead, &ink);
            if (page.focusCommand == command) DrawFocusRing(graphics, page, x, y, w, h, diameter);
            return;
        }
    }
    DrawUiText(graphics, page.bufferDc, page.dpi, text, -1, x, y, w, h, fontPixels,
               secondary ? FontStyleRegular : FontStyleBold, &centered, &ink);
    if (page.focusCommand == command) DrawFocusRing(graphics, page, x, y, w, h, diameter);
}

static void PaintWelcomeClient(Graphics& graphics, WelcomePage& page) {
    page.hasFocus = WelcomeHasFocus(page.window) && GetActiveWindow() != nullptr;
    if (page.statusMirror) {
        WCHAR current[512];
        GetWindowTextW(page.statusMirror, current, ARRAYSIZE(current));
        lstrcpynW(page.statusText, current, ARRAYSIZE(page.statusText));
    }
    const Color background = WelcomeBackground(page);
    const Color ink = WelcomeInk(page);
    const Color muted = WelcomeMuted(page);
    graphics.Clear(background);
    DrawBrandBlock(graphics, page.bufferDc, page.dpi, page.theme, layout::Width / 2.0f, layout::BrandTop);
    StringFormat centered;
    centered.SetAlignment(StringAlignmentCenter);
    centered.SetLineAlignment(StringAlignmentCenter);
    SolidBrush inkBrush(ink);
    if (page.finishPage) {
        // Finish page: brand + done text + launch choice + finish button.
        if (page.statusText[0] != L'\0') {
            SolidBrush doneBrush(muted);
            DrawUiText(graphics, page.bufferDc, page.dpi, page.statusText, -1,
                       static_cast<REAL>(layout::ContentX), static_cast<REAL>(layout::FinishTextY),
                       static_cast<REAL>(layout::ContentWidth), static_cast<REAL>(layout::StatusHeight),
                       static_cast<REAL>(layout::BodyFont), FontStyleRegular, &centered, &doneBrush);
        }
        if (page.runAppLabel[0] != L'\0') {
            DrawCheckboxRow(graphics, page, page.runAppLabel, page.runApp,
                            layout::FinishCheckY, UnCommandRunApp);
        }
        PaintButton(graphics, page, layout::ContentX, layout::ButtonY,
                    layout::ContentWidth, layout::ButtonHeight, UnCommandInstall,
                    page.actionLabel, static_cast<REAL>(layout::ButtonFont),
                    static_cast<REAL>(layout::ButtonDiameter), false);
        return;
    }
    const bool failed = page.statusText[0] != L'\0';
    const Color errorColor = page.highContrast ? SystemArgb(COLOR_HIGHLIGHT)
        : page.dark ? Color(255, 248, 113, 113) : Color(255, 220, 38, 38);
    GraphicsPath row;
    AddRoundRect(row, layout::ContentX, layout::RowY, layout::ContentWidth, layout::RowHeight,
                 layout::RowDiameter);
    SolidBrush rowFill(page.highContrast ? SystemArgb(COLOR_WINDOW)
        : page.dark ? Color(255, 35, 35, 36) : Color(255, 245, 246, 247));
    graphics.FillPath(&rowFill, &row);
    Pen border(failed ? errorColor
                      : (page.highContrast ? SystemArgb(COLOR_WINDOWTEXT)
                         : page.dark ? Color(31, 255, 255, 255) : Color(26, 0, 0, 0)), 1.0f);
    graphics.DrawPath(&border, &row);
    if (!page.uninstaller && page.hasFocus && page.focusCues && page.focusCommand == 0) {
        // Ring the path field only, so the browse button keeps its own outline;
        // the ring ends 12px before the browse button, matching the path-to-button gap.
        const REAL fieldWidth = static_cast<REAL>(layout::BrowseX - 12) - page.editX;
        DrawFocusRing(graphics, page, page.editX, layout::RowY,
                      fieldWidth, layout::RowHeight, layout::RowDiameter);
    }
    StringFormat left;
    left.SetAlignment(StringAlignmentNear);
    left.SetLineAlignment(StringAlignmentCenter);
    {
        // The location label sits inside the row, sized to its own text with a
        // 16px gap before the path field (same rhythm as field-to-browse).
        SolidBrush mutedBrush(muted);
        DrawUiText(graphics, page.bufferDc, page.dpi, page.locationLabel, -1,
                   static_cast<REAL>(layout::ContentX + layout::RowInset), static_cast<REAL>(layout::RowY),
                   page.editX - 16.0f - static_cast<REAL>(layout::ContentX + layout::RowInset),
                   static_cast<REAL>(layout::RowHeight),
                   static_cast<REAL>(layout::FieldFont), FontStyleRegular, &left, &mutedBrush);
    }
    if (page.uninstaller) {
        const REAL pathX = page.editX;
        const REAL pathW = static_cast<REAL>(layout::ContentX + layout::ContentWidth - layout::RowInset) - pathX;
        StringFormat trimmed;
        trimmed.SetAlignment(StringAlignmentNear);
        trimmed.SetLineAlignment(StringAlignmentCenter);
        trimmed.SetTrimming(StringTrimmingEllipsisPath);
        DrawUiText(graphics, page.bufferDc, page.dpi, page.pathText, -1,
                   pathX, static_cast<REAL>(layout::RowY), pathW, static_cast<REAL>(layout::RowHeight),
                   static_cast<REAL>(layout::FieldFont), FontStyleRegular, &trimmed, &inkBrush);
        DrawCheckboxRow(graphics, page, page.keepDataLabel, page.keepData,
                        layout::KeepDataY, UnCommandKeepData);
    } else {
        PaintButton(graphics, page, layout::BrowseX, layout::BrowseY,
                    layout::BrowseWidth, layout::BrowseHeight, UnCommandBrowse,
                    page.browseLabel, static_cast<REAL>(layout::BodyFont), 10.0f, true, true);
    }
    PaintButton(graphics, page, layout::ContentX, layout::ButtonY,
                layout::ContentWidth, layout::ButtonHeight, UnCommandInstall,
                page.actionLabel, static_cast<REAL>(layout::ButtonFont),
                static_cast<REAL>(layout::ButtonDiameter), false);
    if (failed) {
        // Validation feedback sits above the primary button so nothing follows it.
        SolidBrush errorBrush(errorColor);
        DrawUiText(graphics, page.bufferDc, page.dpi, page.statusText, -1,
                   static_cast<REAL>(layout::ContentX), static_cast<REAL>(layout::StatusY),
                   static_cast<REAL>(layout::ContentWidth), static_cast<REAL>(layout::StatusHeight),
                   static_cast<REAL>(layout::BodyFont), FontStyleRegular, &centered, &errorBrush);
    }
}

static void PaintCaptionChrome(Graphics& graphics, const WelcomePage& page) {
    SolidBrush background(WelcomeBackground(page));
    graphics.FillRectangle(&background, layout::Width - layout::CaptionZone, 0,
                           layout::CaptionZone, layout::CaptionHeight);
    SolidBrush ink(WelcomeInk(page));
    StringFormat centered;
    centered.SetAlignment(StringAlignmentCenter);
    centered.SetLineAlignment(StringAlignmentCenter);
    for (UINT command : {SC_MINIMIZE, SC_CLOSE}) {
        const int x = command == SC_MINIMIZE
            ? layout::Width - layout::CaptionZone : layout::Width - layout::CaptionZone / 2;
        const UINT state = command + 10;
        const bool focused = page.hasFocus && page.focusCues && page.focusCommand == state;
        if (page.hoveredCommand == state && (!page.pressedCommand || page.pressedCommand == state)) {
            const bool pressed = page.pressedCommand == state;
            SolidBrush fill(page.highContrast ? SystemArgb(COLOR_HIGHLIGHT)
                : Color(pressed ? page.theme.controlPressed : page.theme.controlHover));
            GraphicsPath path;
            AddRoundRect(path, static_cast<REAL>(x + 6), 6.0f, 32.0f, 28.0f, 10.0f);
            graphics.FillPath(&fill, &path);
        }
        SolidBrush glyph(page.highContrast && page.hoveredCommand == state
            ? SystemArgb(COLOR_HIGHLIGHTTEXT) : WelcomeInk(page));
        DrawUiText(graphics, page.bufferDc, page.dpi, command == SC_MINIMIZE ? L"\x2212" : L"\x00d7", -1,
                   static_cast<REAL>(x), 6.0f, 44.0f, 28.0f, 16.0f, FontStyleRegular, &centered, &glyph);
        if (focused) {
            GraphicsPath ring;
            AddRoundRect(ring, static_cast<REAL>(x + 7), 7.0f, 30.0f, 26.0f, 9.0f);
            Pen pen(SystemArgb(COLOR_HIGHLIGHT), 2.0f);
            pen.SetAlignment(PenAlignmentInset);
            graphics.DrawPath(&pen, &ring);
        }
    }
}

static UINT ChromeHitTest(const WelcomePage& page, LPARAM position) {
    const int x = static_cast<short>(LOWORD(position));
    const int y = static_cast<short>(HIWORD(position));
    if (y < 0 || y >= MulDiv(layout::CaptionHeight, page.dpi, 96)
        || x < MulDiv(layout::Width - layout::CaptionZone, page.dpi, 96)
        || x >= MulDiv(layout::Width, page.dpi, 96)) return 0;
    return (x >= MulDiv(layout::Width - layout::CaptionZone / 2, page.dpi, 96) ? SC_CLOSE : SC_MINIMIZE) + 10;
}

static void InvalidateWelcomeButtons(HWND window, const WelcomePage& page) {
    RECT buttons = WelcomeScaledRect(page, layout::ContentX, layout::ButtonY,
                                     layout::ContentWidth, layout::ButtonHeight);
    if (!page.finishPage) {
        RECT row = WelcomeScaledRect(page, layout::ContentX, layout::RowY,
                                     layout::ContentWidth, layout::RowHeight);
        UnionRect(&buttons, &buttons, &row);
    }
    if (!page.uninstaller && !page.finishPage) {
        RECT browse = WelcomeScaledRect(page, layout::BrowseX, layout::BrowseY,
                                        layout::BrowseWidth, layout::BrowseHeight);
        UnionRect(&buttons, &buttons, &browse);
        RECT status = WelcomeScaledRect(page, layout::ContentX, layout::StatusY,
                                        layout::ContentWidth, layout::StatusHeight);
        UnionRect(&buttons, &buttons, &status);
    } else if (page.uninstaller && !page.finishPage) {
        RECT keep = WelcomeScaledRect(page, layout::ContentX, layout::KeepDataY - 4,
                                      layout::ContentWidth, layout::KeepDataHeight + 8);
        UnionRect(&buttons, &buttons, &keep);
    } else if (page.finishPage && page.runAppLabel[0] != L'\0') {
        RECT run = WelcomeScaledRect(page, layout::ContentX, layout::FinishCheckY - 4,
                                     layout::ContentWidth, layout::KeepDataHeight + 8);
        UnionRect(&buttons, &buttons, &run);
    }
    RECT chrome{MulDiv(layout::Width - layout::CaptionZone, page.dpi, 96), 0,
                MulDiv(layout::Width, page.dpi, 96), MulDiv(layout::CaptionHeight, page.dpi, 96)};
    UnionRect(&buttons, &buttons, &chrome);
    InvalidateRect(window, &buttons, FALSE);
}

// Tab order: the path row (installer only), the browse and data choices, the
// launch choice (finish page) and the primary action, then the caption buttons.
static int WelcomeFocusOrder(const WelcomePage& page, UINT* order, int capacity) {
    int count = 0;
    if (!page.finishPage) {
        if (page.uninstaller) {
            if (count < capacity) order[count++] = UnCommandKeepData;
        } else {
            if (count < capacity) order[count++] = 0; // path row (the real edit child)
            if (count < capacity) order[count++] = UnCommandBrowse;
        }
    } else if (page.runAppLabel[0] != L'\0') {
        if (count < capacity) order[count++] = UnCommandRunApp;
    }
    if (count < capacity) order[count++] = UnCommandInstall;
    if (count < capacity) order[count++] = SC_MINIMIZE + 10;
    if (count < capacity) order[count++] = SC_CLOSE + 10;
    return count;
}

static void MoveWelcomeFocus(WelcomePage& page, HWND window, bool backward) {
    UINT order[5];
    const int count = WelcomeFocusOrder(page, order, 5);
    if (count == 0) return;
    int index = -1;
    for (int i = 0; i < count; ++i) {
        if (order[i] == page.focusCommand) index = i;
    }
    if (index < 0) index = backward ? 0 : count - 1;
    index = (index + (backward ? count - 1 : 1)) % count;
    page.focusCommand = order[index];
    if (page.focusCommand == 0 && page.editChild) SetFocus(page.editChild);
    else SetFocus(window);
    InvalidateRect(window, nullptr, FALSE);
}

// Windows does not notify the page when the field text arrives through WM_SETTEXT
// (automation, browse round-trips, IME commits), so the engine-owned control is
// synchronised from the visible field instead of from EN_CHANGE notifications.
// NSIS validates and renders the status line against that control.
static void SyncWelcomePath(WelcomePage& page) {
    if (!page.editMirror || !page.editChild) return;
    WCHAR field[512];
    GetWindowTextW(page.editChild, field, ARRAYSIZE(field));
    if (lstrcmpW(field, page.pathText) == 0) return;
    lstrcpynW(page.pathText, field, ARRAYSIZE(page.pathText));
    SetWindowTextW(page.editMirror, field);
    page.pathDirty = true;
}

static void ActivateWelcomeCommand(WelcomePage& page, HWND window, UINT command) {
    switch (command) {
    case SC_CLOSE + 10:
        PostMessageW(GetParent(window), WM_CLOSE, 0, 0);
        return;
    case SC_MINIMIZE + 10:
        ShowWindow(GetParent(window), SW_MINIMIZE);
        return;
    case UnCommandKeepData:
        page.keepData = !page.keepData;
        InvalidateWelcomeButtons(window, page);
        return;
    case UnCommandRunApp:
        page.runApp = !page.runApp;
        InvalidateWelcomeButtons(window, page);
        return;
    case UnCommandBrowse: {
        const HRESULT coInit = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
        BROWSEINFOW browse = {};
        WCHAR display[32768];
        browse.hwndOwner = GetParent(window);
        browse.pszDisplayName = display;
        browse.lpszTitle = page.chooseLabel[0] != L'\0' ? page.chooseLabel : page.locationLabel;
        browse.ulFlags = BIF_RETURNONLYFSDIRS | BIF_NEWDIALOGSTYLE;
        const LPITEMIDLIST pidl = SHBrowseForFolderW(&browse);
        if (pidl) {
            WCHAR picked[32768];
            if (SHGetPathFromIDListW(pidl, picked)) {
                // The picked folder is a parent; the product keeps its own
                // dedicated directory under it (matches the default install
                // path and keeps the destination requirement meaningful).
                if (g_productFolder[0] != L'\0') {
                    const size_t used = lstrlenW(picked);
                    if (used + 1 + lstrlenW(g_productFolder) + 1 < ARRAYSIZE(picked)) {
                        if (used > 0 && picked[used - 1] != L'\\') lstrcatW(picked, L"\\");
                        lstrcatW(picked, g_productFolder);
                    }
                }
                lstrcpynW(page.pathText, picked, ARRAYSIZE(page.pathText));
                if (page.editChild) SetWindowTextW(page.editChild, picked);
                if (page.editMirror) SetWindowTextW(page.editMirror, picked);
            }
            CoTaskMemFree(pidl);
        }
        // CoUninitialize balances a taken reference: S_OK/S_FALSE took one;
        // RPC_E_CHANGED_MODE failed without one and must not be balanced.
        if (SUCCEEDED(coInit)) CoUninitialize();
        // The dialog owns focus while open; return it to the page with the
        // primary action as the active element - the browse button that was
        // just used must not stay armed for the next Enter (which would
        // reopen the dialog), and the field caret stays hidden until the
        // user deliberately enters the field.
        page.focusCommand = UnCommandInstall;
        SetFocus(window);
        InvalidateRect(window, nullptr, FALSE);
        return;
    }
    case UnCommandInstall:
        // Validation reads the engine control, so the last field edit must be
        // mirrored before the page asks NSIS to run its leave callback.
        SyncWelcomePath(page);
        // The stock Next button owns the page transition; its click notification
        // runs the same leave callback (validation, preflight, launch) as a native
        // page, including when the button is hidden but still enabled.
        SendMessageW(GetParent(window), WM_COMMAND, MAKELONG(IDOK, BN_CLICKED), 0);
        return;
    default:
        return;
    }
}

// Shared key handling for the overlay and its edit child. Returns true when the
// key was consumed, so the caller can stop the message.
static bool HandleWelcomeKey(WelcomePage& page, HWND window, WPARAM key) {
    switch (key) {
    case VK_TAB:
        page.focusCues = true;
        MoveWelcomeFocus(page, window, (GetKeyState(VK_SHIFT) & 0x8000) != 0);
        return true;
    case VK_RETURN:
        page.focusCues = true;
        ActivateWelcomeCommand(page, window, page.focusCommand != 0 ? page.focusCommand : UnCommandInstall);
        return true;
    case VK_SPACE:
        if (page.focusCommand == 0) return false;
        page.focusCues = true;
        ActivateWelcomeCommand(page, window, page.focusCommand);
        return true;
    case VK_ESCAPE:
        PostMessageW(GetParent(window), WM_CLOSE, 0, 0);
        return true;
    default:
        return false;
    }
}

// The path edit keeps typing, selection and clipboard behaviour, but Tab, Enter
// and Escape belong to the page instead of NSIS's hidden dialog buttons.
static LRESULT CALLBACK WelcomeEditProc(HWND edit, UINT message, WPARAM wparam, LPARAM lparam,
                                        UINT_PTR id, DWORD_PTR) {
    auto* page = reinterpret_cast<WelcomePage*>(
        GetWindowLongPtrW(GetParent(edit), GWLP_USERDATA));
    if (message == WM_GETDLGCODE) return DLGC_WANTALLKEYS;
    if (message == WM_KEYDOWN && page && HandleWelcomeKey(*page, GetParent(edit), wparam)) return 0;
    if ((message == WM_SETFOCUS || message == WM_KILLFOCUS) && page) {
        // Gaining the edit means the path row is the focused element; losing it
        // must keep whatever the page just moved focus to.
        if (message == WM_SETFOCUS) page->focusCommand = 0;
        InvalidateRect(GetParent(edit), nullptr, FALSE);
    }
    if (message == WM_NCDESTROY) RemoveWindowSubclass(edit, WelcomeEditProc, id);
    return DefSubclassProc(edit, message, wparam, lparam);
}

static LRESULT CALLBACK WelcomeProc(HWND window, UINT message, WPARAM wparam, LPARAM lparam) {
    WelcomePage* page = reinterpret_cast<WelcomePage*>(GetWindowLongPtrW(window, GWLP_USERDATA));
    if (message == WM_CREATE) {
        page = static_cast<WelcomePage*>(reinterpret_cast<CREATESTRUCTW*>(lparam)->lpCreateParams);
        SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(page));
        SetTimer(window, 1, 120, nullptr);
    }
    if (message == WM_ERASEBKGND) return 1;
    if (message == WM_GETDLGCODE) return DLGC_WANTALLKEYS;
    if (message == WM_SETFOCUS || message == WM_KILLFOCUS || message == WM_ACTIVATE) {
        // The ring is derived from GetFocus() at paint time; only the repaint is
        // requested here, so no stale focus state can survive an app switch.
        InvalidateRect(window, nullptr, FALSE);
        return 0;
    }
    if (message == WM_TIMER && page) {
        if (page->uninstaller && !page->finishPage && g_unProgressStaging.parent
            && GetPropW(GetParent(window), L"FrondovaInstaller.UnProgressGo") != nullptr) {
            // The uninstall section signalled the swap from NSIS's worker thread;
            // perform it here on the UI thread (window calls are thread-bound).
            HWND parent = GetParent(window);
            KillTimer(window, 1);
            RemovePropW(parent, L"FrondovaInstaller.UnProgressGo");
            DestroyWindow(window);
            CreateProgressPage(parent, nullptr, g_unProgressStaging.dark, g_unProgressStaging.dpi,
                               g_unProgressStaging.controlHover, g_unProgressStaging.controlPressed,
                               g_unProgressStaging.captions[0], g_unProgressStaging.captions[1],
                               g_unProgressStaging.captions[2], g_unProgressStaging.captions[3],
                               g_unProgressStaging.captions[4]);
            return 0;
        }
        SyncWelcomePath(*page);
        // Repaint only when the mirrored path actually changed; a blanket
        // invalidate every tick repainted the whole client (8x/second) and
        // read as the path row flickering (2026-11-19).
        if (page->pathDirty) {
            page->pathDirty = false;
            InvalidateRect(window, nullptr, FALSE);
        }
        return 0;
    }
    if (message == WM_KEYDOWN && page) {
        if (HandleWelcomeKey(*page, window, wparam)) return 0;
    }
    if (message == WM_CTLCOLOREDIT && page) {
        SetBkMode(reinterpret_cast<HDC>(wparam), TRANSPARENT);
        SetTextColor(reinterpret_cast<HDC>(wparam),
                     page->dark ? RGB(249, 250, 251) : RGB(15, 17, 21));
        SetBkColor(reinterpret_cast<HDC>(wparam),
                   page->dark ? RGB(35, 35, 36) : RGB(245, 246, 247));
        return reinterpret_cast<LRESULT>(page->editBrush);
    }
    if (message == WM_MOUSEMOVE && page) {
        TRACKMOUSEEVENT tracking{sizeof(tracking), TME_LEAVE, window, 0};
        TrackMouseEvent(&tracking);
        UINT hovered = ChromeHitTest(*page, lparam);
        if (!hovered) hovered = WelcomeHitTest(*page, lparam);
        if (page->hoveredCommand != hovered) {
            page->hoveredCommand = hovered;
            InvalidateWelcomeButtons(window, *page);
        }
        return 0;
    }
    if (message == WM_MOUSELEAVE && page) {
        page->hoveredCommand = 0;
        InvalidateWelcomeButtons(window, *page);
        return 0;
    }
    if (message == WM_LBUTTONDOWN && page) {
        // Pointer input hides keyboard focus cues, as every native control does.
        page->focusCues = false;
        UINT command = ChromeHitTest(*page, lparam);
        if (!command) command = WelcomeHitTest(*page, lparam);
        page->pressedCommand = command;
        if (command) {
            page->hoveredCommand = command;
            page->focusCommand = command;
            SetFocus(window);
            SetCapture(window);
            InvalidateWelcomeButtons(window, *page);
        } else {
            const int x = static_cast<short>(LOWORD(lparam));
            const int y = static_cast<short>(HIWORD(lparam));
            bool focusedRow = false;
            if (!page->uninstaller && page->editChild) {
                const RECT row = WelcomeScaledRect(*page, layout::ContentX, layout::RowY,
                                                   layout::ContentWidth, layout::RowHeight);
                if (x >= row.left && x < row.right && y >= row.top && y < row.bottom) {
                    SetFocus(page->editChild);
                    focusedRow = true;
                }
            }
            if (!focusedRow && x >= 0 && x < MulDiv(layout::Width - layout::CaptionZone, page->dpi, 96)
                && y >= 0 && y < MulDiv(layout::CaptionHeight, page->dpi, 96)) {
                HWND parent = GetParent(window);
                ReleaseCapture();
                SendMessageW(parent, WM_NCLBUTTONDOWN, HTCAPTION, 0);
            }
        }
        return 0;
    }
    if (message == WM_LBUTTONUP && page) {
        const UINT command = page->pressedCommand;
        page->pressedCommand = 0;
        page->hoveredCommand = ChromeHitTest(*page, lparam);
        if (!page->hoveredCommand) page->hoveredCommand = WelcomeHitTest(*page, lparam);
        InvalidateWelcomeButtons(window, *page);
        const bool activate = command && GetCapture() == window
            && (ChromeHitTest(*page, lparam) == command || WelcomeHitTest(*page, lparam) == command);
        if (GetCapture() == window) ReleaseCapture();
        if (activate) ActivateWelcomeCommand(*page, window, command);
        return 0;
    }
    if ((message == WM_CAPTURECHANGED || message == WM_CANCELMODE) && page) {
        page->pressedCommand = 0;
        InvalidateWelcomeButtons(window, *page);
        if (message == WM_CANCELMODE && GetCapture() == window) ReleaseCapture();
        return 0;
    }
    if ((message == WM_PAINT || message == WM_PRINTCLIENT) && page) {
        PAINTSTRUCT paint = {};
        const bool printing = message == WM_PRINTCLIENT;
        HDC dc = printing ? reinterpret_cast<HDC>(wparam) : BeginPaint(window, &paint);
        if (printing) GetClientRect(window, &paint.rcPaint);
        {
            Graphics graphics(page->buffer);
            graphics.ScaleTransform(page->dpi / 96.0f, page->dpi / 96.0f);
            graphics.SetSmoothingMode(SmoothingModeAntiAlias);
            graphics.SetPixelOffsetMode(PixelOffsetModeHalf);
            graphics.SetTextRenderingHint(TextRenderingHintAntiAliasGridFit);
            PaintWelcomeClient(graphics, *page);
            PaintCaptionChrome(graphics, *page);
        }
        BitBlt(dc, paint.rcPaint.left, paint.rcPaint.top,
               paint.rcPaint.right - paint.rcPaint.left, paint.rcPaint.bottom - paint.rcPaint.top,
               page->bufferDc, paint.rcPaint.left, paint.rcPaint.top, SRCCOPY);
        if (!printing) EndPaint(window, &paint);
        return 0;
    }
    if (message == WM_NCDESTROY && page) {
        KillTimer(window, 1);
        WelcomePageCleanup(*page);
    }
    return DefWindowProcW(window, message, wparam, lparam);
}

// Shared overlay construction for the three branded pages. editMirror stays
// null for the read-only uninstaller; statusMirror feeds the status line,
// keepDataLabel only exists on the uninstaller and runAppLabel only on the
// installer's finish page.
static HWND ShowWelcomeOverlay(HWND parent, HWND editMirror, HWND statusMirror, bool uninstaller, bool finish,
                               bool dark, UINT dpi, ARGB controlHover, ARGB controlPressed,
                               const WCHAR* locationLabel, const WCHAR* browseLabel,
                               const WCHAR* chooseLabel, const WCHAR* actionLabel,
                               const WCHAR* keepDataLabel, const WCHAR* runAppLabel,
                               const WCHAR* pathText) {
    HINSTANCE module = GetModuleHandleW(nullptr);
    static const WCHAR className[] = L"FrondovaInstallerWelcome";
    WNDCLASSW type = {};
    type.lpfnWndProc = WelcomeProc;
    type.hInstance = module;
    type.lpszClassName = className;
    type.hCursor = LoadCursorW(nullptr, IDC_ARROW);
    RegisterClassW(&type);
    WelcomePage& page = g_welcomePage;
    // A page function can re-enter while the previous overlay is still alive:
    // a validation Abort re-shows the welcome page, a failed launch re-shows
    // the finish page. Destroy the stale instance first so one process ever
    // keeps a single overlay and a single 120 ms sync timer; WM_NCDESTROY
    // releases the shared state before the explicit cleanup below.
    if (page.window && IsWindow(page.window)) DestroyWindow(page.window);
    WelcomePageCleanup(page);
    WelcomeFailLog(15);
    const SystemPreferences preferences = ReadSystemPreferences();
    page.dark = dark;
    page.highContrast = preferences.highContrast;
    page.uninstaller = uninstaller;
    page.finishPage = finish;
    // Keeping data is the safe default: an uninstall must not destroy a session
    // the user did not explicitly ask to remove. Launching is the conventional
    // finish-page default; the checkbox only makes that choice visible.
    page.keepData = true;
    page.runApp = true;
    page.dpi = dpi;
    page.theme.dark = dark;
    page.theme.highContrast = preferences.highContrast;
    page.theme.controlHover = controlHover;
    page.theme.controlPressed = controlPressed;
    page.theme.primary = dark ? 0xFFF9FAFB : 0xFF0F1115;
    page.theme.primaryHover = dark ? 0xFFE9ECF2 : 0xFF2D3135;
    page.theme.primaryPressed = dark ? 0xFFD4DBE9 : 0xFF000000;
    page.theme.ink = dark ? RGB(249, 250, 251) : RGB(15, 17, 21);
    page.theme.muted = preferences.highContrast ? GetSysColor(COLOR_GRAYTEXT)
        : dark ? RGB(151, 157, 166) : RGB(97, 102, 107);
    page.theme.buttonText = dark ? RGB(15, 17, 21) : RGB(249, 250, 251);
    page.editMirror = editMirror;
    page.statusMirror = statusMirror;
    if (dpi == 0 || dpi > 480) { WelcomeFailLog(90); dpi = 96; }
    page.dpi = dpi;
    WelcomeFailLog(90 + static_cast<int>(dpi));
    lstrcpynW(page.locationLabel, locationLabel, ARRAYSIZE(page.locationLabel));
    lstrcpynW(page.browseLabel, browseLabel, ARRAYSIZE(page.browseLabel));
    lstrcpynW(page.chooseLabel, chooseLabel ? chooseLabel : L"", ARRAYSIZE(page.chooseLabel));
    lstrcpynW(page.actionLabel, actionLabel, ARRAYSIZE(page.actionLabel));
    lstrcpynW(page.keepDataLabel, keepDataLabel ? keepDataLabel : L"", ARRAYSIZE(page.keepDataLabel));
    lstrcpynW(page.runAppLabel, runAppLabel ? runAppLabel : L"", ARRAYSIZE(page.runAppLabel));
    lstrcpynW(page.pathText, pathText, ARRAYSIZE(page.pathText));
    WelcomeFailLog(16);
    if (!PrepareWelcomeBuffers(page)) { WelcomePageCleanup(page); return nullptr; }
    WelcomeFailLog(0);
    page.editBrush = CreateSolidBrush(
        preferences.highContrast ? GetSysColor(COLOR_WINDOW)
            : page.dark ? RGB(35, 35, 36) : RGB(245, 246, 247));
    // The in-row location label returns, sized to its own text: label | 16px |
    // path field | 16px | browse button | 16px | row edge. Measuring per
    // locale keeps that rhythm identical in zh/en/fr/ja/ru instead of a fixed
    // label slot that overflowed and clipped.
    {
        const REAL labelWidth = MeasureUiText(page.bufferDc, page.dpi, page.locationLabel,
                                              static_cast<REAL>(layout::FieldFont), FontStyleRegular);
        page.editX = static_cast<REAL>(layout::ContentX + layout::RowInset) + labelWidth + 16.0f;
        const REAL maxEditX = static_cast<REAL>(layout::BrowseX - 16);
        if (page.editX > maxEditX) page.editX = maxEditX;
        page.editWidth = maxEditX - page.editX;
    }
    page.unSmallFont = CreateFontW(-MulDiv(layout::FieldFont, dpi, 96), 0, 0, 0, FW_NORMAL, 0, 0, 0, 1, 0, 0,
                                   4, 0, g_uiFontFamily);
    // WS_CLIPCHILDREN keeps the whole-client BitBlt from painting over the
    // EDIT child each frame; without it the child was covered and redrawn
    // every repaint, which read as the path row flickering (2026-11-19).
    HWND window = CreateWindowExW(0, className, L"", WS_CHILD | WS_CLIPCHILDREN,
        0, 0, MulDiv(layout::Width, dpi, 96), MulDiv(layout::Height, dpi, 96), parent, nullptr, module, &page);
    if (!window) { WelcomePageCleanup(page); return nullptr; }
    page.window = window;
    if (!page.uninstaller && !page.finishPage) {
        // The overlay edit keeps keyboard input; its EN_CHANGE mirrors to NSIS.
        const RECT field = WelcomeScaledRect(page, static_cast<int>(page.editX),
                                             layout::RowY + (layout::RowHeight - 22) / 2,
                                             static_cast<int>(page.editWidth), 22);
        page.editChild = CreateWindowExW(0, L"EDIT", pathText,
            WS_CHILD | WS_VISIBLE | ES_LEFT | ES_AUTOHSCROLL, field.left, field.top, field.right - field.left, field.bottom - field.top,
            window, nullptr, module, nullptr);
        SendMessageW(page.editChild, WM_SETFONT, reinterpret_cast<WPARAM>(page.unSmallFont), 0);
        SendMessageW(page.editChild, EM_SETLIMITTEXT, 180, 0);
        SetWindowSubclass(page.editChild, WelcomeEditProc, kSubclassId, 0);
    }
    // Test automation and support tooling read the current page from the parent:
    // 1 welcome, 2 uninstall welcome, 3 finish.
    SetPropW(parent, L"FrondovaInstaller.Page",
             reinterpret_cast<HANDLE>(finish ? 3 : uninstaller ? 2 : 1));
    // The stock NSIS page stays available until the overlay is fully up, then it
    // is pinned hidden so a late engine repaint cannot flash through the overlay.
    // The stock page is the child dialog NSIS creates per page: the installer's
    // welcome page is the nsDialogs parent of the mirror edit; pages without an
    // edit mirror must find it by class (GetDlgItem(parent, 1018) returns the
    // page-host Static, not the dialog - proven 2026-11-18).
    HWND stockPage = editMirror ? GetParent(editMirror)
                                : FindWindowExW(parent, nullptr, L"#32770", nullptr);
    {
        // Diagnose the stock-page subclass: a conflicting id-1 subclass from the
        // host (NSIS) would fail here with ERROR_ALREADY_EXISTS (183).
        HANDLE file = OpenInstallerDebugLog();
        if (file != INVALID_HANDLE_VALUE) {
            const BOOL ok = stockPage ? SetWindowSubclass(stockPage, HiddenPageProc, kSubclassId, 0) : FALSE;
            WCHAR line[120];
            wsprintfW(line, L"wstock stock=%u ok=%u err=%u\r\n",
                      static_cast<UINT>(reinterpret_cast<UINT_PTR>(stockPage) & 0xFFFFFFFFu),
                      static_cast<UINT>(ok), static_cast<UINT>(GetLastError()));
            DWORD written = 0;
            WriteFile(file, line, lstrlenW(line) * 2, &written, nullptr);
            CloseHandle(file);
            if (ok) ShowWindow(stockPage, SW_HIDE);
        }
    }
    ShowWindow(window, SW_SHOW);
    // Initial keyboard focus: the primary action, so Enter always advances the
    // page. The path field keeps its caret cursor hidden until the user enters
    // it (pointer click or Tab); a caret blinking inside the field on first
    // show read as a stray vertical bar next to the path.
    page.focusCommand = UnCommandInstall;
    SetFocus(window);
    InvalidateRect(window, nullptr, FALSE);
    return window;
}

extern "C" __declspec(dllexport) HWND __cdecl InstallerShowWelcome(HWND parent, HWND editMirror,
        HWND statusMirror, BOOL dark, UINT dpi, ARGB controlHover, ARGB controlPressed,
        const WCHAR* locationLabel, const WCHAR* browseLabel, const WCHAR* chooseLabel,
        const WCHAR* installLabel, const WCHAR* initialPath) {
    return ShowWelcomeOverlay(parent, editMirror, statusMirror, false, false, dark != FALSE, dpi,
                              controlHover, controlPressed, locationLabel, browseLabel, chooseLabel,
                              installLabel, L"", L"", initialPath);
}

extern "C" __declspec(dllexport) HWND __cdecl InstallerShowUnWelcome(HWND parent,
        BOOL dark, UINT dpi, ARGB controlHover, ARGB controlPressed,
        const WCHAR* locationLabel, const WCHAR* uninstallLabel, const WCHAR* keepDataLabel,
        const WCHAR* installDir) {
    return ShowWelcomeOverlay(parent, nullptr, nullptr, true, false, dark != FALSE, dpi,
                              controlHover, controlPressed, locationLabel, L"", L"",
                              uninstallLabel, keepDataLabel, L"", installDir);
}

// Reads the data-retention choice before the uninstaller page is destroyed.
extern "C" __declspec(dllexport) BOOL __cdecl InstallerUninstallKeepData(HWND overlay) {
    BOOL result;
    if (!overlay) result = TRUE;
    else if (overlay != g_welcomePage.window) result = TRUE;
    else result = g_welcomePage.keepData ? TRUE : FALSE;
    {
        HANDLE file = OpenInstallerDebugLog();
        if (file != INVALID_HANDLE_VALUE) {
            WCHAR line[160];
            wsprintfW(line, L"keepdata overlay=%u win=%u match=%u keep=%u result=%u\r\n",
                      static_cast<UINT>(reinterpret_cast<UINT_PTR>(overlay) & 0xFFFFFFFFu),
                      static_cast<UINT>(reinterpret_cast<UINT_PTR>(g_welcomePage.window) & 0xFFFFFFFFu),
                      static_cast<UINT>(overlay && overlay == g_welcomePage.window),
                      static_cast<UINT>(g_welcomePage.keepData), static_cast<UINT>(result));
            DWORD written = 0;
            WriteFile(file, line, lstrlenW(line) * 2, &written, nullptr);
            CloseHandle(file);
        }
    }
    return result;
}

// NSIS may hand focus to a hidden stock button while showing the page; the
// overlay takes it back so Tab, Enter and Escape reach the branded controls.
// Focus goes to the page (primary action), never straight into the path field:
// the field's caret would read as a stray vertical bar until first interaction.
extern "C" __declspec(dllexport) void __cdecl InstallerFocusPage(HWND overlay) {
    if (!overlay || overlay != g_welcomePage.window || !IsWindow(overlay)) return;
    g_welcomePage.focusCommand = UnCommandInstall;
    SetFocus(overlay);
    InvalidateRect(overlay, nullptr, FALSE);
}

extern "C" __declspec(dllexport) HWND __cdecl InstallerShowFinish(HWND parent,
        BOOL dark, UINT dpi, ARGB controlHover, ARGB controlPressed,
        const WCHAR* doneText, const WCHAR* finishLabel, const WCHAR* runAppLabel) {
    HWND overlay = ShowWelcomeOverlay(parent, nullptr, nullptr, false, true, dark != FALSE, dpi,
                                      controlHover, controlPressed, L"", L"", L"", finishLabel,
                                      L"", runAppLabel, L"");
    if (!overlay) return nullptr;
    lstrcpynW(g_welcomePage.statusText, doneText, ARRAYSIZE(g_welcomePage.statusText));
    return overlay;
}

// Reads the branded finish page's launch choice before the page is destroyed.
// A missing or foreign overlay is no authorization to start the application.
extern "C" __declspec(dllexport) BOOL __cdecl InstallerFinishRunApp(HWND overlay) {
    if (!overlay || overlay != g_welcomePage.window || !g_welcomePage.finishPage) return FALSE;
    return g_welcomePage.runApp ? TRUE : FALSE;
}

extern "C" __declspec(dllexport) void __cdecl InstallerCloseOverlay(HWND overlay) {
    if (IsWindow(overlay)) DestroyWindow(overlay);
}
