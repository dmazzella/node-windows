# Changelog

All notable changes to `@node-ctypes/windows` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.2] - 2026-12-22

### Changed

- Updated `node-ctypes` dependency to `^2.19.0` and `@node-ctypes/comtypes` dependency to `^0.4.2`.

## [0.1.1] - 2026-12-14

### Changed

- Updated `node-ctypes` dependency to `^2.18.2` and `@node-ctypes/comtypes` dependency to `^0.4.1`.

## [0.1.0] - 2026-12-03

### Added

- **Unified Windows projection & `.winmd` code generator (`@node-ctypes/windows`)**:
  - Domain-oriented modular architecture (`src/ecma335/`, `src/win32/`, `src/winrt/`, `src/cli/`) with subpath exports (`@node-ctypes/windows`, `/win32`, `/winrt`, `/ecma335`, `/metadata`, `/codegen`) and CLI `node-windows`.
  - Built on `node-ctypes@^2.16.0` and `@node-ctypes/comtypes@^0.4.0`.
- **Win32 `.winmd` (`Microsoft.Windows.SDK.Win32Metadata` / `Windows.Win32.winmd`) reader, code generator & CLI**:
  - Extended `Ecma335File` with `ClassLayout`, `FieldLayout`, `ModuleRef`, `ImplMap`, `NestedClass`, `BlobReader` numeric readers, `SigType.fixedArray` (exact C fixed-array sizes), and `SigType.fnPtr`.
  - Added `Win32MdStore`, `defaultWin32WinMdPath()`, `defaultWin32Arch()`, `Win32ArchFlag`, and pure-Node `fetchWin32Metadata()` (NuGet fetch + `node:zlib` ZIP extraction, zero external tools) supporting architecture-aware filtering (`x64` / `x86` / `arm64`), `Apis` P/Invoke functions (`SetLastError`, calling conventions, filtering out `FORCEINLINE`), `[NativeTypedef]` wrappers, sequential/explicit structs & unions, `[NativeBitfield]` struct bitfields (`DCB`), nested structs/unions, fixed arrays, constants (`GUID`, `PROPERTYKEY`/`DEVPROPKEY`, strings, numbers, bigints), enums, typed callbacks/delegates (`WINFUNCTYPE`/`CFUNCTYPE`), COM CoClasses (`CUIAutomation8`, `FileOpenDialog`, `ShellLink`, ...), and Win32 COM interfaces with `[RetVal]` / `[ComOutPtr]` / `[NativeArrayInfo]` / `[MemorySize]` parameter metadata.
  - Added `generateWin32NamespaceModule()`, `writeWin32NamespaceModules()`, `loadWin32Dll()`, `unwrapWin32Pointer()`, and `implementCOM()` emitting lazy Win32 P/Invoke functions with sync (`Fn(...)`), libuv threadpool (`await Fn.async(...)`), and dedicated `Executor` (`await Fn.callOn(target, ...)`) entry points, typed `WINFUNCTYPE`/`CFUNCTYPE` callbacks, **high-level COM interfaces** (`comtypes.COMMETHOD` with `[out]`/`[retval]` unwrapping, `propget`/`propput` accessors, `BSTR`, `VARIANT`, `SAFEARRAY`, `REFGUID`, `lazy()` interface pointers, `CoClass` descriptors, and MSVC `sret` struct returns via `@node-ctypes/comtypes@0.4.0`), plus `--only` transitive dependency closure.
  - Added `node-windows fetch-win32` and `--win32` / `--arch <x64|x86|arm64>` CLI support (auto-enabled for `Windows.Win32.*` targets).
- **WinRT & Windows App SDK runtime and code generator**:
  - Zero-dependency ECMA-335 `.winmd` reader (`WinMdStore`), WinRT UUIDv5 PIID calculator (`computePiid`), TypeScript code generator (`--winapp`, `--only`, `--js`), event-driven WinRT async/events/collections (`WinRTVector`, `readMapView`, `readReference`), native ES6 subclassing for composable WinRT classes (`createWinRTAggregate` / `prepareWinRTSubclass`), and `bootstrapWindowsAppRuntime()` (Windows 11 Dynamic Dependencies without `Bootstrap.dll`).
  - **WinRT `PropertyValue` boxing & unboxing**: `PropertyType`, `IPropertyValue`, `IPropertyValueStatics`, `boxValue()`, `unboxValue()`, `getPropertyType()`, `dateToWinRTDateTime()`, `winRTDateTimeToDate()`, and all 17 typed `box*` helpers.
  - **WinRT weak references**: `WinRTWeakRef`, `WinRTObject.asWeak()`, and `WinRTObject.tryAsWeak()` built on `@node-ctypes/comtypes` 0.4.0's `IWeakReference` / `IWeakReferenceSource`.
  - **Cooperative `AbortSignal` cancellation & `IRestrictedErrorInfo`**: `signal?: AbortSignal` on all `awaitWinRT*` helpers, `GetResults()`-first rich error propagation, and Free-Threaded Marshaler (`enableFreeThreadedMarshaler()`) on agile WinRT delegates.
  - **Custom WinRT interface implementation (`implementWinRT()`, `TrustLevel`)**: implement `IInspectable`-based WinRT interfaces in TypeScript with automatic `GetIids`, `GetRuntimeClassName`, `GetTrustLevel`, `IAgileObject`, Free-Threaded Marshaler, and `IWeakReferenceSource`.
  - **Win32 DPI & message-pump helpers** (`enablePerMonitorDpiAwareness`, `getWindowDpiScale`, `pumpWin32Messages`, `waitAndPumpWin32Messages`, `startWin32MessageLoop`).
- **Documentation & examples**:
  - Modular guides, TypeDoc site, and 10 runnable TypeScript examples organized under `examples/win32/`, `examples/winrt/`, and `examples/winui3/` with `npm run examples:gen`.
