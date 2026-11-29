---
title: Guides
children:
  - ./getting-started.md
  - ./codegen-and-winmd.md
  - ./win32-metadata.md
  - ./async-events-and-collections.md
  - ./winui3-and-app-sdk.md
  - ./contributing.md
---

# Guides

- [Getting started](getting-started.md) — installation, requirements, CLI quick start and entry points
- [WinRT code generation and WinMD metadata](codegen-and-winmd.md) — ECMA-335 `.winmd` reader, PIID computation, tree-shaking (`--only`), `--winapp`, `--js` emit and type mappings
- [Win32 metadata and code generation](win32-metadata.md) — `Windows.Win32.winmd` (`fetch-win32`), P/Invoke, structs/unions/fixed arrays, and Win32 COM interfaces with MSVC `sret`
- [Async, events and collections](async-events-and-collections.md) — event-driven WinRT `Promise`s, `AbortSignal`, `on<Event>()` delegates, `WinRTVector`, `PropertyValue` boxing, `WinRTWeakRef`, `IVectorView`, `IMapView`, `IReference` and byte arrays
- [WinUI 3 and Windows App SDK](winui3-and-app-sdk.md) — `bootstrapWindowsAppRuntime()` (zero `Bootstrap.dll`), DPI awareness, Win32 message loop, COM aggregation (`composeWinRTClass`) and registration-free DLLs
- [Building, testing and internals](contributing.md) — scripts, mirror-mode testing, demo regeneration, CI and release workflow

The [examples](../examples/README.md) are runnable WinRT and WinUI 3 applications built on these APIs.
