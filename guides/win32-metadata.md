---
title: Win32 metadata and code generation
---

# Win32 metadata and code generation

`@node-ctypes/windows` reads Microsoft's official **`Windows.Win32.winmd`** (from NuGet package `Microsoft.Windows.SDK.Win32Metadata`, the same ECMA-335 metadata powering `windows-rs` and `CsWin32`) and generates strictly-typed Win32 TypeScript projections: P/Invoke functions, structs, unions, fixed arrays, constants, enums, typedefs, and Win32 COM interfaces.

## Fetching `Windows.Win32.winmd`

Unlike WinRT system `.winmd` files (which ship in `C:\Windows\System32\WinMetadata`), `Windows.Win32.winmd` is published on NuGet. Download and cache it once with the CLI (pure Node.js `fetch` + `node:zlib`, cross-platform, zero external tools):

```sh
npx node-windows fetch-win32
```

By default `defaultWin32WinMdPath()` searches in order:

1. `WIN32_METADATA_PATH` or `NODE_WINDOWS_WIN32_WINMD` environment variable
2. Workspace-local `.cache/winmd/<version>/Windows.Win32.winmd`
3. Local cache (`%LOCALAPPDATA%\node-windows\win32metadata\<version>\Windows.Win32.winmd`)
4. NuGet global package cache (`~/.nuget/packages/microsoft.windows.sdk.win32metadata/<version>/Windows.Win32.winmd`)

## Exploring and generating Win32 bindings

```sh
# Search across all 200+ Win32 namespaces for functions, structs, constants, or COM interfaces
npx node-windows search LoadLibraryExW FreeLibrary --win32

# List Win32 namespaces
npx node-windows namespaces --win32 --filter Direct2D

# Inspect symbols in a namespace (auto-enables Win32 mode for Windows.Win32.*)
npx node-windows info Windows.Win32.System.Threading --filter GetCurrent

# Generate tree-shaken Win32 bindings with transitive dependency closure
npx node-windows generate \
  Windows.Win32.Foundation \
  Windows.Win32.UI.WindowsAndMessaging \
  Windows.Win32.Graphics.Direct2D \
  --only Windows.Win32.Foundation:RECT,HWND \
  --only Windows.Win32.UI.WindowsAndMessaging:GetSystemMetrics,GetDesktopWindow,GetWindowRect,SYSTEM_METRICS_INDEX \
  --only Windows.Win32.Graphics.Direct2D:D2D1CreateFactory,D2D1_FACTORY_TYPE,ID2D1Factory,ID2D1RenderTarget,ID2D1SolidColorBrush \
  --out src/win32
```

Generated Win32 modules import from `@node-ctypes/windows/win32` (never loading `combase.dll` or the WinRT runtime), share a single process-wide DLL cache via `loadWin32Dll()`, and automatically deduplicate shared cross-namespace types (such as `RECT` and `HWND` in `Windows.Win32.Foundation`) across sibling modules instead of inlining duplicate definitions (`transitiveSignatures: true` by default). You can also auto-discover all `Windows.Win32.*` imports from your source tree with `npx node-windows generate --scan src`.

## Programmatic API

```typescript
import { fetchWin32Metadata, generateWin32NamespaceModule, Win32MdStore } from "@node-ctypes/windows/win32";

const { path } = await fetchWin32Metadata();
const store = new Win32MdStore(path, "x64");
const tsSource = generateWin32NamespaceModule(store, "Windows.Win32.UI.WindowsAndMessaging", {
  includeTypes: {
    "Windows.Win32.UI.WindowsAndMessaging": ["GetSystemMetrics", "GetWindowRect", "SYSTEM_METRICS_INDEX"],
  },
});
```

## Key Win32 features

| Win32 construct                            | Generated TypeScript & runtime behavior                                                                                                                                                                                                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| P/Invoke functions (`Apis`)                | Lazy `loadWin32Dll()` binding (`WinDLL`/`CDLL`), sync by default (`Fn(...)`), non-blocking `await Fn.async(...)` on libuv threadpool (`callAsync`), and dedicated-thread `await Fn.callOn(executor, ...)` (`Executor` + `AbortSignal` + spin budget); `use_last_error: true` when `[SetLastError]` is set    |
| Callbacks / Delegates                      | Typed `WINFUNCTYPE` / `CFUNCTYPE` callback factories (`WNDENUMPROC`, `WNDPROC`, `WINEVENTPROC`, ...) passed directly to P/Invoke functions via automatic `unwrapWin32Pointer()`                                                                                                                              |
| Pointer parameters (`RECT*`, `GUID*`, ...) | Automatic `unwrapWin32Pointer()` — pass `Structure`, `Union`, `GUID`, or callback instances directly (`GetWindowRect(hwnd, rect)`, `EnumWindows(cb, 0n)`) as well as `Buffer`, `TypedArray`, `bigint`, or `null`                                                                                             |
| `[SupportedArchitecture]`                  | Filtered to `x64`, `x86`, or `arm64` (defaults to `process.arch`; override with `--arch`)                                                                                                                                                                                                                    |
| Structs, unions, bitfields & GC pinning    | `ctypes.Structure` / `Win32Structure` (`_pack_`, `[NativeBitfield]` bitfields, nested unions, `ExplicitLayout`, fixed arrays) with automatic V8 GC lifetime pinning (`keptObjects`) when assigning JS `string`s (including embedded `\0` filters), `Buffer`s, `TypedArray`s, or `WINFUNCTYPE` callbacks to pointer fields |
| `MAKEINTRESOURCE` & pseudo-handles         | `PWSTR`/`PCWSTR`/`PSTR`/`PCSTR` accept integer resource IDs (`LoadCursorW(null, IDC_ARROW)`) and `Buffer`s directly; handle parameters accept negative pseudo-handle constants (`DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4`, `HKEY_CURRENT_USER`, `INVALID_HANDLE_VALUE`) without manual unsigned casting              |
| Dedicated STA worker thread                | `createStaExecutor()` creates a background `ctypes.Executor` OS thread pre-initialized with `CoInitializeEx(..., COINIT_APARTMENTTHREADED)` ready for `GetOpenFileNameW.callOn(sta, ofn)` / Shell / CryptUI calls without blocking the main UI loop                                                                         |
| Win32 COM interfaces & servers             | High-level `comtypes.COMInterface` + `COMMETHOD` (`[out]`/`[retval]`, multi-out tuples, `propget`/`propput`, `BSTR`, `VARIANT`, `SAFEARRAY`, `REFGUID`, plain-object struct inputs, MSVC `sret` struct returns) plus `implementCOM()` / `implementWinRT()` helpers for implementing interfaces in TypeScript |
| Win32 COM CoClasses                        | `comtypes.CoClass` descriptors (e.g. `CUIAutomation8`, `FileOpenDialog`, `ShellLink`) ready for `comtypes.CreateObject(CUIAutomation8, { interface: IUIAutomation })`                                                                                                                                        |
| Constants, `PROPERTYKEY` & enums           | Frozen const objects + TS types for enums; `comtypes.GUID`, `Win32PropertyKey` (`{ fmtid, pid }` for all `PKEY_*` / `DEVPKEY_*`), `number`, `bigint`, and `string` constants                                                                                                                                 |

## High-level COM example (Direct2D, WIC, UI Automation)

Generated Win32 COM interfaces require no TypeLib and automatically unwrap `[out]`/`[retval]` parameters, `BSTR`, `VARIANT`, `SAFEARRAY`, and MSVC `sret` struct returns:

```typescript
import { comtypes } from "@node-ctypes/windows/win32";
import { CUIAutomation8, IUIAutomation, UIA_PROPERTY_ID } from "./win32/Windows.Win32.UI.Accessibility.ts";

using uia = await comtypes.CreateObject(CUIAutomation8, { interface: IUIAutomation });
using root = await uia.GetRootElement();
if (root) {
  console.log("Desktop:", root.CurrentName); // propget + BSTR auto-free
  console.log("Variant:", await root.GetCurrentPropertyValue(UIA_PROPERTY_ID.UIA_NamePropertyId));
  console.log("RuntimeId:", await root.GetRuntimeId()); // SAFEARRAY(VT_I4) -> number[]
}
```
