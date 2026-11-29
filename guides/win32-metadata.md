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

1. `WIN32_METADATA_PATH` environment variable
2. Local cache (`%LOCALAPPDATA%\node-windows\win32metadata\<version>\Windows.Win32.winmd`)
3. NuGet global package cache (`~/.nuget/packages/microsoft.windows.sdk.win32metadata/<version>/Windows.Win32.winmd`)

## Exploring and generating Win32 bindings

```sh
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

Generated Win32 modules import from `@node-ctypes/windows/win32` (never loading `combase.dll` or the WinRT runtime) and share a single process-wide DLL cache via `loadWin32Dll()`.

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

| Win32 construct                            | Generated TypeScript & runtime behavior                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P/Invoke functions (`Apis`)                | Lazy `loadWin32Dll()` binding (`WinDLL`/`CDLL`), sync by default (`Fn(...)`) plus non-blocking `await Fn.async(...)` on the libuv threadpool (`FFIFunction.callAsync`), `use_last_error: true` when `[SetLastError]` is set; `FORCEINLINE` pseudo-DLL entries are filtered out                                                                                                                                                                             |
| Pointer parameters (`RECT*`, `GUID*`, ...) | Automatic `unwrapWin32Pointer()` — pass `Structure`, `Union`, or `GUID` instances directly (`GetWindowRect(hwnd, rect)`) as well as `Buffer`, `TypedArray`, `bigint`, or `null`                                                                                                                                                                                                                                                                            |
| `[SupportedArchitecture]`                  | Filtered to `x64`, `x86`, or `arm64` (defaults to `process.arch`; override with `--arch`)                                                                                                                                                                                                                                                                                                                                                                  |
| Structs, unions & fixed arrays             | `ctypes.Structure` / `ctypes.Union` with `_pack_`, nested unions (`INPUT`), `ExplicitLayout` offset-padded branches, and fixed arrays (`LOGFONTW.lfFaceName`)                                                                                                                                                                                                                                                                                              |
| Win32 COM interfaces                       | High-level `comtypes.COMInterface` + `COMMETHOD` extending `comtypes.IUnknown` / `IDispatch`: automatic `[out]`/`[retval]` unwrapping (including multi-out tuples and typed `InterfacePointer<T>`), `propget`/`propput` properties (`el.CurrentName`), `BSTR` auto-free, `VARIANT` & `SAFEARRAY` marshalling, `REFGUID`, plain-object struct inputs, and MSVC `sret` struct returns (`rt.GetSize()`, `brush.GetColor()`) via `@node-ctypes/comtypes` 0.4.0 |
| Win32 COM CoClasses                        | `comtypes.CoClass` descriptors (e.g. `CUIAutomation8`, `FileOpenDialog`, `ShellLink`) ready for `comtypes.CreateObject(CUIAutomation8, { interface: IUIAutomation })`                                                                                                                                                                                                                                                                                      |
| Constants & enums                          | Frozen const objects + TS types for enums; `comtypes.GUID`, `number`, `bigint`, and `string` constants                                                                                                                                                                                                                                                                                                                                                     |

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
