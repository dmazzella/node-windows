---
title: Examples
---

# Examples

Runnable TypeScript examples built on `@node-ctypes/windows`, grouped by domain (`win32/`, `winrt/`, `winui3/`). Every example keeps its generated bindings in a local `generated/` subfolder (auto-discovered directly from source imports via `node-windows generate --scan`) and runs directly with Node.js 24+:

```sh
npm run build
npx node-windows fetch-win32      # one-time download for examples/win32/*
npm run examples:gen              # scan & regenerate all examples (or pass `win32`, `winrt`, `winui3`, or `<group>/<name>`)
```

You can also scan and generate any single example directly with zero namespace lists:

```sh
npx node-windows generate --scan examples/winui3/hello --winapp
```

## Win32 (P/Invoke & COM via `Windows.Win32.winmd`)

Requires `npx node-windows fetch-win32` once; imports only `@node-ctypes/windows/win32`.

| Example                                           | Run                                         | What it demonstrates                                                                                                                               |
| ------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| [System Info](win32/system-info/index.ts)         | `node examples/win32/system-info/index.ts`  | Lazy P/Invoke + structs (`MEMORYSTATUSEX`, `RECT`, `GetComputerNameExW`) with sync & `.async` calls                                                |
| [Direct2D + WIC PNG](win32/direct2d-wic/index.ts) | `node examples/win32/direct2d-wic/index.ts` | High-level Win32 COM (`ID2D1Factory`, `ID2D1RenderTarget`, `IWICImagingFactory`, `IWICBitmapEncoder`) with MSVC `sret` struct returns & PNG export |
| [COM UI Automation](win32/uiautomation/index.ts)  | `node examples/win32/uiautomation/index.ts` | High-level Win32 COM (`CUIAutomation8` CoClass, `propget` `BSTR`, `VARIANT`, `SAFEARRAY`, `RECT`) generated purely from `Windows.Win32.winmd`      |

## WinRT (System `C:\Windows\System32\WinMetadata`)

Zero external runtime dependencies — runs on any Windows 10 / 11 machine.

| Example                                                 | Run                                                     | What it demonstrates                                                                                         |
| ------------------------------------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [Windows Hello](winrt/windows-hello/index.ts)           | `node examples/winrt/windows-hello/index.ts [--verify]` | `UserConsentVerifier` biometric / PIN availability check and interactive verification prompt                 |
| [OCR Image](winrt/ocr-image/index.ts)                   | `node examples/winrt/ocr-image/index.ts <image.png>`    | `StorageFile` + `BitmapDecoder` + `Windows.Media.Ocr.OcrEngine` extracting text and word bounds from PNG/JPG |
| [Toast Notification](winrt/toast-notification/index.ts) | `node examples/winrt/toast-notification/index.ts`       | Native Windows toast notifications via `XmlDocument` + `ToastNotificationManager`                            |
| [Bluetooth LE Scanner](winrt/bluetooth-scan/index.ts)   | `node examples/winrt/bluetooth-scan/index.ts`           | Live BLE advertisement scanning via `BluetoothLEAdvertisementWatcher` and `onReceived` WinRT events          |

## WinUI 3 (Windows App SDK, `--winapp`)

Requires the installed Windows App Runtime (`bootstrapWindowsAppRuntime()`, zero `Bootstrap.dll`).

| Example                                             | Run                                     | What it demonstrates                                                                                                                                          |
| --------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Hello WinUI 3](winui3/hello/index.ts)              | `node examples/winui3/hello/index.ts`   | Minimal `class App extends Application` with `override onLaunched()` + XAML `Window` (counterpart to `pywinrt/samples/winui3/hello_app.py`)                   |
| [Async WinUI 3](winui3/async/index.ts)              | `node examples/winui3/async/index.ts`   | WinUI 3 (`AppWindow` + `DesktopWindowXamlSource` + `startWin32MessageLoop`) with `onClick(async () => ...)` (`timers/promises`, `fetch`, WinRT `*Async()`)    |
| [WinUI 3 Controls Gallery](winui3/gallery/index.ts) | `node examples/winui3/gallery/index.ts` | Native `class GalleryApp extends Application`, `new Window()`, `new MicaBackdrop()`, `NavigationView`, Light/Dark `{ThemeResource}` and 30 Fluent v2 controls |

For conceptual walkthroughs and full API guides, see [Guides](../guides/README.md).
