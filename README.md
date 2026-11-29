# node-windows (`@node-ctypes/windows`)

[![npm version](https://img.shields.io/npm/v/@node-ctypes/windows.svg)](https://www.npmjs.com/package/@node-ctypes/windows)
[![npm downloads](https://img.shields.io/npm/dm/@node-ctypes/windows.svg)](https://www.npmjs.com/package/@node-ctypes/windows)
[![CI](https://github.com/dmazzella/node-windows/actions/workflows/ci.yml/badge.svg)](https://github.com/dmazzella/node-windows/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

**Typed Windows (Win32, COM, WinRT & Windows App SDK) projections and `.winmd` (ECMA-335) TypeScript code generator for Node.js**, powered by
[`@node-ctypes/comtypes`](https://www.npmjs.com/package/@node-ctypes/comtypes) and
[`node-ctypes`](https://www.npmjs.com/package/node-ctypes).
Think of it as **`windows-rs` / `PyWinRT` for Node.js** — pure TypeScript, zero C++ compilation.

- **Node.js 24+**, ESM, TypeScript declarations, domain-scoped entry points (`@node-ctypes/windows`, `/win32`, `/winrt`, `/ecma335`).
- **Zero-dependency `.winmd` reader & codegen (Win32 + WinRT)**: reads `C:\Windows\System32\WinMetadata\*.winmd`, Windows App SDK `.winmd` (`--winapp`), and Microsoft's official **`Windows.Win32.winmd`** (`fetch-win32` / `--win32` — P/Invoke functions, structs, unions, fixed arrays, constants, enums, and Win32 COM interfaces with MSVC `sret` struct returns) with `--only` tree-shaking.
- **Event-driven WinRT async, events, collections & WinUI 3**: `IAsyncAction`/`IAsyncOperation<T>` via free-threaded `CompletedHandler`, `AbortSignal`, `PropertyValue` boxing, `WinRTWeakRef`, `on<Event>()`, `WinRTVector`, `bootstrapWindowsAppRuntime()` (zero `Bootstrap.dll`), and COM aggregation (`composeWinRTClass`).

---

## Quick start

```sh
npm install @node-ctypes/windows
npx node-windows generate Windows.Media.Ocr Windows.Globalization Windows.Security.Credentials.UI --out src/winrt
```

```typescript
import { Language } from "./winrt/Windows.Globalization.ts";
import { OcrEngine } from "./winrt/Windows.Media.Ocr.ts";
import { UserConsentVerifier } from "./winrt/Windows.Security.Credentials.UI.ts";

// Event-driven WinRT async -> Promise
const availability = await UserConsentVerifier.checkAvailabilityAsync();
console.log("Windows Hello availability:", availability);

// Disposable WinRT classes (`IClosable::Close()` + `Release()`)
using lang = Language.createLanguage("en-US");
console.log(lang?.languageTag, lang?.displayName);

using engine = OcrEngine.tryCreateFromUserProfileLanguages();
console.log("OCR max dimension:", OcrEngine.maxImageDimension);
```

### Win32 (`Windows.Win32.winmd`) projections

```sh
# Download & cache Microsoft.Windows.SDK.Win32Metadata from NuGet (one-time)
npx node-windows fetch-win32

# Generate tree-shaken Win32 P/Invoke + struct + COM bindings
npx node-windows generate \
  Windows.Win32.Foundation \
  Windows.Win32.UI.WindowsAndMessaging \
  Windows.Win32.Graphics.Direct2D \
  --only Windows.Win32.Foundation:RECT,HWND \
  --only Windows.Win32.UI.WindowsAndMessaging:GetDesktopWindow,GetWindowRect \
  --only Windows.Win32.Graphics.Direct2D:D2D1CreateFactory,ID2D1Factory,ID2D1RenderTarget \
  --out src/win32
```

To build from source, see [Getting started](guides/getting-started.md#building-from-source).

## Supported platforms

| Operating system | x64 | ARM64 | Notes                                                                             |
| ---------------- | --- | ----- | --------------------------------------------------------------------------------- |
| Windows 10 / 11  | ✅  | ✅    | Full WinRT runtime, WinUI 3 (`bootstrapWindowsAppRuntime`) and `.winmd` codegen   |
| macOS / Linux    | ✅  | ✅    | `.winmd` parser, PIID calculator and TypeScript code generator run cross-platform |

Node.js 24 or later. Verified in Electron / mirror mode (`NODE_CTYPES_NO_EXTERNAL_BUFFERS=1`).

---

## Guides

- [Getting started](guides/getting-started.md) — installation, requirements, CLI quick start and entry points
- [WinRT code generation and WinMD metadata](guides/codegen-and-winmd.md) — ECMA-335 `.winmd` reader, PIID computation, tree-shaking (`--only`), `--winapp`, `--js` emit and type mappings
- [Win32 metadata and code generation](guides/win32-metadata.md) — `Windows.Win32.winmd` (`fetch-win32`), P/Invoke, structs/unions/fixed arrays, and Win32 COM interfaces with MSVC `sret`
- [Async, events and collections](guides/async-events-and-collections.md) — event-driven WinRT `Promise`s, `AbortSignal`, `on<Event>()` delegates, `WinRTVector`, `PropertyValue` boxing/unboxing, `WinRTWeakRef`, `IVectorView`, `IMapView`, `IReference` and byte arrays
- [WinUI 3 and Windows App SDK](guides/winui3-and-app-sdk.md) — `bootstrapWindowsAppRuntime()` (zero `Bootstrap.dll`), DPI awareness, Win32 message loop, COM aggregation (`composeWinRTClass`) and registration-free DLLs
- [Building, testing and internals](guides/contributing.md) — scripts, mirror-mode testing, demo regeneration, CI and release workflow

Release history: [CHANGELOG.md](CHANGELOG.md).

---

## Examples

Generate projections for all examples (`npm run examples:gen`), then run any example directly with `node examples/<group>/<name>/index.ts`; see the [index](examples/README.md).

- **Win32 (`examples/win32/`)**: [System Info](examples/win32/system-info/index.ts) (P/Invoke + structs + `.async`), [Direct2D + WIC PNG](examples/win32/direct2d-wic/index.ts) (high-level COM + MSVC `sret` + PNG), [COM UI Automation](examples/win32/uiautomation/index.ts) (`CUIAutomation8` CoClass, `BSTR`, `VARIANT`, `SAFEARRAY`)
- **WinRT (`examples/winrt/`)**: [Windows Hello](examples/winrt/windows-hello/index.ts), [OCR Image](examples/winrt/ocr-image/index.ts), [Toast Notification](examples/winrt/toast-notification/index.ts), [Bluetooth LE Scanner](examples/winrt/bluetooth-scan/index.ts)
- **WinUI 3 (`examples/winui3/`)**: [Hello WinUI 3](examples/winui3/hello/index.ts), [Async WinUI 3](examples/winui3/async/index.ts), [Controls Gallery](examples/winui3/gallery/index.ts)

---

## License

[MIT](LICENSE). See [NOTICE](NOTICE) for third-party specification references.
