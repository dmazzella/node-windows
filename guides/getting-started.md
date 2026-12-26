---
title: Getting started
---

# Getting started

## Installation

```sh
npm install @node-ctypes/windows
```

`@node-ctypes/windows` is a pure TypeScript / ESM package powered by [`@node-ctypes/comtypes`](https://www.npmjs.com/package/@node-ctypes/comtypes) and [`node-ctypes`](https://www.npmjs.com/package/node-ctypes) — no C++ compiler or Windows SDK installation is required.

## Requirements

- **Node.js 24+** (ESM, with native Node.js 24+ `require(esm)` CommonJS support across all entry points).
- **Windows 10 / 11** (x64 or ARM64) at runtime (`combase.dll`, `ole32.dll`, and `C:\Windows\System32\WinMetadata\*.winmd`).
- The ECMA-335 `.winmd` reader, PIID calculator and TypeScript code generator are pure JavaScript and also run on macOS and Linux (pass `--winmd <path>` to generate projections in cross-platform CI).

## Generating your first projection

Use the `node-windows` CLI to inspect available namespaces and emit strictly-typed TypeScript modules directly from the `.winmd` files already installed on Windows:

```sh
# Discover WinRT namespaces
npx node-windows namespaces --filter Media

# Inspect types, interfaces and IIDs in a namespace
npx node-windows info Windows.Media.Ocr

# Generate TypeScript projections explicitly
npx node-windows generate Windows.Media.Ocr Windows.Globalization Windows.Graphics.Imaging Windows.Storage.Streams --out src/winrt

# Or scan your project's source files to auto-discover all imported WinRT & Win32 symbols
npx node-windows generate --scan src

# Or emit compiled .js + .d.ts directly via fast isolatedDeclarations transpilation (only typescript required)
npx node-windows generate Windows.Media.Ocr Windows.Globalization --out src/winrt --js
```

Then import and use the generated WinRT classes:

```typescript
import { Language } from "./winrt/Windows.Globalization.ts";
import { OcrEngine } from "./winrt/Windows.Media.Ocr.ts";
import { UserConsentVerifier } from "./winrt/Windows.Security.Credentials.UI.ts";

// Event-driven IAsyncOperation<T> -> Promise<T>
const availability = await UserConsentVerifier.checkAvailabilityAsync();
console.log("Windows Hello availability:", availability);

// Disposable WinRT runtime classes (`IClosable::Close()` + `Release()`)
using lang = Language.createLanguage("en-US");
console.log(lang?.languageTag, lang?.displayName);

using engine = OcrEngine.tryCreateFromUserProfileLanguages();
console.log("OCR max dimension:", OcrEngine.maxImageDimension);
```

## Entry points

| Subpath                         | Exports                                                                                                                                                                                                                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@node-ctypes/windows`          | Full WinRT + Win32 runtime (`WinRTObject`, `Win32Structure`, `HSTRING`, `roInitialize`, `activateInstance`, `getActivationFactory`, async/event/collection/boxing helpers, `bootstrapWindowsAppRuntime`, `composeWinRTClass`, `createStaExecutor`, PIID helpers), metadata, codegen, plus re-exported `ctypes` and `comtypes` |
| `@node-ctypes/windows/win32`    | Scoped Win32 runtime (`loadWin32Dll`, `Win32Structure`, `Win32Union`, `unwrapWin32*`, `implementCOM`, `createStaExecutor`, message loop & DPI helpers), `Win32MdStore`, `fetchWin32Metadata`, and Win32 codegen |
| `@node-ctypes/windows/winrt`    | Scoped WinRT + Windows App SDK runtime, PIID calculator, `WinMdStore`, and WinRT codegen |
| `@node-ctypes/windows/ecma335`  | Pure-TS ECMA-335 PE/CLI binary `.winmd` reader (`Ecma335File`, `BlobReader`, `TableId`, `ElementType`, signature decoders, and table row types) |
| `@node-ctypes/windows/metadata` | Zero-dependency ECMA-335 + WinRT + Win32 metadata readers (`Ecma335File`, `WinMdStore`, `Win32MdStore`, `defaultWinMdPaths`, `defaultWin32WinMdPath`, `fetchWin32Metadata`) |
| `@node-ctypes/windows/codegen`  | Programmatic TypeScript generators for WinRT (`generateNamespaceModule`, `writeNamespaceModules`), Win32 (`generateWin32NamespaceModule`, `writeWin32NamespaceModules`), and project import scanning (`scanProjectImports`) |

Re-exporting `ctypes` and `comtypes` from `@node-ctypes/windows` ensures generated projections always share a single `COMPointer` / `Structure` identity across monorepos and linked packages.

## Building from source

```sh
npm install
npm run build
npm test
```

See [Building, testing and internals](contributing.md) for mirror-mode tests, demos and docs generation.
