# node-windows (`@node-ctypes/windows`)

[![npm version](https://img.shields.io/npm/v/@node-ctypes/windows.svg)](https://www.npmjs.com/package/@node-ctypes/windows)
[![npm downloads](https://img.shields.io/npm/dm/@node-ctypes/windows.svg)](https://www.npmjs.com/package/@node-ctypes/windows)
[![CI](https://github.com/dmazzella/node-windows/actions/workflows/ci.yml/badge.svg)](https://github.com/dmazzella/node-windows/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

**Typed Windows (Win32, COM, WinRT & Windows App SDK) projections and `.winmd` (ECMA-335) TypeScript code generator for Node.js**, powered by
[`@node-ctypes/comtypes`](https://www.npmjs.com/package/@node-ctypes/comtypes) and
[`node-ctypes`](https://www.npmjs.com/package/node-ctypes).
Think of it as **`windows-rs` / `PyWinRT` for Node.js** — pure TypeScript, zero C++ compilation.

- **Node.js 24+**, ESM (with native `require(esm)` CommonJS support), `--isolatedDeclarations`-compliant TypeScript output, and domain-scoped entry points (`@node-ctypes/windows`, `/win32`, `/winrt`, `/ecma335`, `/metadata`, `/codegen`).
- **Zero-dependency `.winmd` reader, zero-config `--scan`, symbol search & tree-shakeable codegen (Win32 + WinRT)**: reads `C:\Windows\System32\WinMetadata\*.winmd`, Windows App SDK `.winmd` (`--winapp`), and Microsoft's official **`Windows.Win32.winmd`** (`fetch-win32` / `--win32` — P/Invoke functions, structs, unions, fixed arrays, constants, enums, and Win32 COM interfaces with MSVC `sret` struct returns), with zero-config project import scanning (`npx node-windows generate --scan src`), cross-namespace `npx node-windows search`, smart transitive `--only` filtering, Win32 sibling type deduplication, full **cross-namespace WinRT/WinUI 3 class inheritance** (`Button extends ButtonBase extends ContentControl extends Control extends FrameworkElement extends UIElement extends DependencyObject` + `instanceof` via `[Symbol.hasInstance]`), fast single-pass `--js` (`.js` + `.d.ts`) emit, and `/* @__PURE__ */` annotations for bundler dead-code elimination.
- **Ergonomic WinRT async, events, collections, auto-boxing & WinUI 3**: `IAsyncAction`/`IAsyncOperation<T>` via free-threaded `CompletedHandler` with trailing `{ timeoutMs, signal }` (`WinRTAsyncCallOptions`), `Object` (`IInspectable*`) and `IReference<T>` (`Nullable<T>`) auto-boxing (`btn.content = "Click me"`), `PropertyValue` boxing (`boxValue`, `boxCustomReference`), `WinRTWeakRef`, `on<Event>()` & void/value-returning `createWinRTDelegate`, direct collection methods (`WinRTVector`, `WinRTMap`, `for...of`), `WinRTStruct`, `bootstrapWindowsAppRuntime()` (zero `Bootstrap.dll`), and full COM aggregation for both public and protected `[Composable]` classes (`class App extends Application`, `class CustomPanel extends Panel { override measureOverride(sz) { ... } }`, `composeWinRTClass`).
- **Memory-safe Win32 FFI & dedicated STA worker threads**: `Win32Structure` and `Win32Union` with automatic V8 GC pointer/string/callback lifetime pinning (`keptObjects`), `MAKEINTRESOURCE` integer atoms & negative pseudo-handle ergonomics (`DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2`, `INVALID_HANDLE_VALUE`), sync / `.async(...)` / `.callOn(executor, ...)` P/Invoke, and `createStaExecutor()` for non-blocking COM STA / Shell calls.

---

## Quick start

```sh
npm install @node-ctypes/windows
npx node-windows search OcrEngine UserConsentVerifier
npx node-windows generate Windows.Media.Ocr Windows.Globalization Windows.Security.Credentials.UI --out src/winrt
# Or auto-discover all WinRT & Win32 imports directly from your project's source files:
npx node-windows generate --scan src
```

```typescript
import { Language } from "./winrt/Windows.Globalization.ts";
import { OcrEngine } from "./winrt/Windows.Media.Ocr.ts";
import { UserConsentVerifier } from "./winrt/Windows.Security.Credentials.UI.ts";

// Event-driven WinRT async -> Promise (with optional { timeoutMs, signal })
const availability = await UserConsentVerifier.checkAvailabilityAsync({ timeoutMs: 5000 });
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

# Search across 200+ Win32 namespaces for functions, structs, constants, or COM interfaces
npx node-windows search GetWindowRect ID2D1Factory --win32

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
- [WinRT code generation and WinMD metadata](guides/codegen-and-winmd.md) — ECMA-335 `.winmd` reader, PIID computation, symbol `search`, class inheritance, tree-shaking (`--only` & `/* @__PURE__ */`), `--winapp`, `--js` emit and type mappings
- [Win32 metadata and code generation](guides/win32-metadata.md) — `Windows.Win32.winmd` (`fetch-win32`), P/Invoke, `Win32Structure` GC lifetime pinning, `MAKEINTRESOURCE` & pseudo-handles, `createStaExecutor()`, and Win32 COM interfaces with MSVC `sret`
- [Async, events and collections](guides/async-events-and-collections.md) — event-driven WinRT `Promise`s (`WinRTAsyncCallOptions`), `on<Event>()` & `createWinRTDelegate`, `WinRTVector` & `WinRTMap`, `Object` & `IReference` auto-boxing, `PropertyValue`, `WinRTWeakRef`, and byte arrays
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
