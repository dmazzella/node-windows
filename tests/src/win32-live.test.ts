import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { comtypes, ctypes, defaultWin32WinMdPath, implementCOM, Win32MdStore, writeWin32NamespaceModules } from "../../dist/win32/index.js";

const win32Path = defaultWin32WinMdPath();
const skipWin32 = process.platform !== "win32" || !win32Path;

describe("Win32 codegen live Windows execution", { skip: skipWin32 }, () => {
  it("generates and executes Win32 P/Invoke, structs, unions, fixed arrays, and Direct2D COM with MSVC sret", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "node-windows-win32-live-"));
    try {
      writeFileSync(join(tempDir, "package.json"), JSON.stringify({ type: "module" }));
      const store = new Win32MdStore(win32Path!);
      const importFrom = pathToFileURL(resolve(import.meta.dirname, "../../dist/win32/index.js")).href;

      const files = writeWin32NamespaceModules(
        store,
        [
          "Windows.Win32.Foundation",
          "Windows.Win32.System.Threading",
          "Windows.Win32.UI.HiDpi",
          "Windows.Win32.UI.WindowsAndMessaging",
          "Windows.Win32.UI.Input.KeyboardAndMouse",
          "Windows.Win32.Devices.Communication",
          "Windows.Win32.Media.Audio",
          "Windows.Win32.Graphics.Gdi",
          "Windows.Win32.Graphics.Imaging",
          "Windows.Win32.Graphics.Direct2D.Common",
          "Windows.Win32.Graphics.Direct2D",
          "Windows.Win32.UI.Accessibility",
        ],
        tempDir,
        {
          importFrom,
          includeTypes: {
            "Windows.Win32.Foundation": ["RECT", "HWND"],
            "Windows.Win32.System.Threading": ["GetCurrentProcessId", "GetCurrentThreadId"],
            "Windows.Win32.UI.HiDpi": ["DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2", "IsValidDpiAwarenessContext"],
            "Windows.Win32.UI.WindowsAndMessaging": [
              "GetSystemMetrics",
              "GetDesktopWindow",
              "GetWindowRect",
              "CreateWindowExW",
              "DestroyWindow",
              "LoadCursorW",
              "IDC_ARROW",
              "HWND_MESSAGE",
              "EnumWindows",
              "WNDENUMPROC",
              "SYSTEM_METRICS_INDEX",
            ],
            "Windows.Win32.UI.Input.KeyboardAndMouse": ["INPUT", "INPUT_TYPE"],
            "Windows.Win32.Devices.Communication": ["DCB"],
            "Windows.Win32.Media.Audio": ["PKEY_AudioEndpoint_FormFactor"],
            "Windows.Win32.Graphics.Gdi": ["LOGFONTW"],
            "Windows.Win32.Graphics.Imaging": ["CLSID_WICImagingFactory", "GUID_WICPixelFormat32bppPBGRA", "WICBitmapCreateCacheOption", "IWICImagingFactory", "IWICBitmap"],
            "Windows.Win32.Graphics.Direct2D.Common": ["D2D1_COLOR_F", "D2D1_PIXEL_FORMAT", "D2D_SIZE_F", "D2D_SIZE_U", "D2D1_ALPHA_MODE"],
            "Windows.Win32.Graphics.Direct2D": [
              "D2D1CreateFactory",
              "D2D1_FACTORY_TYPE",
              "D2D1_RENDER_TARGET_PROPERTIES",
              "D2D1_RENDER_TARGET_TYPE",
              "D2D1_RENDER_TARGET_USAGE",
              "D2D1_FEATURE_LEVEL",
              "ID2D1Factory",
              "ID2D1RenderTarget",
              "ID2D1SolidColorBrush",
              "ID2D1Bitmap",
            ],
            "Windows.Win32.UI.Accessibility": ["CUIAutomation8", "IUIAutomation", "IUIAutomationElement", "IUIAutomationFocusChangedEventHandler", "UIA_PROPERTY_ID"],
          },
        },
      );
      assert.equal(files.length, 12);

      const foundation = (await import(pathToFileURL(join(tempDir, "Windows.Win32.Foundation.ts")).href)) as {
        RECT: new () => ctypes.Structure & { left: number; top: number; right: number; bottom: number };
      };
      const threading = (await import(pathToFileURL(join(tempDir, "Windows.Win32.System.Threading.ts")).href)) as {
        GetCurrentProcessId: (() => number) & { async(): Promise<number>; callOn(target: ctypes.ExecutorTarget): Promise<number> };
        GetCurrentThreadId: (() => number) & { async(): Promise<number>; callOn(target: ctypes.ExecutorTarget): Promise<number> };
      };
      const hidpi = (await import(pathToFileURL(join(tempDir, "Windows.Win32.UI.HiDpi.ts")).href)) as {
        DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: number;
        IsValidDpiAwarenessContext: (ctx: number | bigint | null) => number;
      };
      const wm = (await import(pathToFileURL(join(tempDir, "Windows.Win32.UI.WindowsAndMessaging.ts")).href)) as {
        GetSystemMetrics: ((idx: number) => number) & { async(idx: number): Promise<number>; callOn(target: ctypes.ExecutorTarget, idx: number): Promise<number> };
        GetDesktopWindow: () => bigint | null;
        GetWindowRect: ((hwnd: bigint | null, rect: unknown) => number) & {
          async(hwnd: bigint | null, rect: unknown): Promise<number>;
          callOn(target: ctypes.ExecutorTarget, hwnd: bigint | null, rect: unknown): Promise<number>;
        };
        CreateWindowExW: (
          exStyle: number,
          className: string | number | null,
          windowName: string | null,
          style: number,
          x: number,
          y: number,
          w: number,
          h: number,
          parent: bigint | number | null,
          menu: bigint | null,
          inst: bigint | null,
          param: null,
        ) => bigint | null;
        DestroyWindow: (hwnd: bigint | null) => number;
        LoadCursorW: (hInstance: bigint | null, lpCursorName: string | number | bigint | null) => bigint | null;
        IDC_ARROW: number;
        EnumWindows: (cb: unknown, lParam: bigint | number) => number;
        WNDENUMPROC: (fn: (hwnd: bigint | null, lParam: bigint) => number) => { readonly pointer: bigint; release(): void };
        SYSTEM_METRICS_INDEX: { readonly SM_CXSCREEN: number; readonly SM_CYSCREEN: number };
      };
      const comm = (await import(pathToFileURL(join(tempDir, "Windows.Win32.Devices.Communication.ts")).href)) as {
        DCB: (new () => ctypes.Structure & { fBinary: number; fParity: number; fDtrControl: number }) & typeof ctypes.Structure;
      };
      const audio = (await import(pathToFileURL(join(tempDir, "Windows.Win32.Media.Audio.ts")).href)) as {
        PKEY_AudioEndpoint_FormFactor: { readonly fmtid: comtypes.GUID; readonly pid: number };
      };
      const kbm = (await import(pathToFileURL(join(tempDir, "Windows.Win32.UI.Input.KeyboardAndMouse.ts")).href)) as {
        INPUT: typeof ctypes.Structure;
      };
      const gdi = (await import(pathToFileURL(join(tempDir, "Windows.Win32.Graphics.Gdi.ts")).href)) as {
        LOGFONTW: typeof ctypes.Structure;
      };
      const imaging = (await import(pathToFileURL(join(tempDir, "Windows.Win32.Graphics.Imaging.ts")).href)) as {
        CLSID_WICImagingFactory: comtypes.GUID;
        GUID_WICPixelFormat32bppPBGRA: comtypes.GUID;
        WICBitmapCreateCacheOption: { readonly WICBitmapCacheOnLoad: number };
        IWICImagingFactory: comtypes.InterfaceDef;
      };
      const d2dCommon = (await import(pathToFileURL(join(tempDir, "Windows.Win32.Graphics.Direct2D.Common.ts")).href)) as {
        D2D1_ALPHA_MODE: { readonly D2D1_ALPHA_MODE_PREMULTIPLIED: number };
      };
      const d2d = (await import(pathToFileURL(join(tempDir, "Windows.Win32.Graphics.Direct2D.ts")).href)) as {
        D2D1CreateFactory: (factoryType: number, riid: unknown, pFactoryOptions: unknown, ppIFactory: unknown) => number;
        D2D1_FACTORY_TYPE: { readonly D2D1_FACTORY_TYPE_SINGLE_THREADED: number };
        D2D1_RENDER_TARGET_PROPERTIES: new () => ctypes.Structure & {
          type: number;
          pixelFormat: { format: number; alphaMode: number };
          dpiX: number;
          dpiY: number;
          usage: number;
          minLevel: number;
        };
        ID2D1Factory: comtypes.InterfaceDef;
      };
      const acc = (await import(pathToFileURL(join(tempDir, "Windows.Win32.UI.Accessibility.ts")).href)) as {
        CUIAutomation8: comtypes.CoClass;
        IUIAutomation: comtypes.InterfaceDef;
        IUIAutomationFocusChangedEventHandler: comtypes.InterfaceDef;
        UIA_PROPERTY_ID: { readonly UIA_NamePropertyId: number; readonly UIA_ClassNamePropertyId: number };
      };

      // 1. P/Invoke kernel32 (sync + .async on libuv threadpool)
      assert.equal(threading.GetCurrentProcessId(), process.pid);
      assert.equal(await threading.GetCurrentProcessId.async(), process.pid);
      assert.ok(threading.GetCurrentThreadId() > 0);
      const workerTid = await threading.GetCurrentThreadId.async();
      assert.ok(workerTid > 0);

      // 2. P/Invoke user32 + RECT struct pointer unwrapping (sync + .async)
      const cx = wm.GetSystemMetrics(wm.SYSTEM_METRICS_INDEX.SM_CXSCREEN);
      const cy = await wm.GetSystemMetrics.async(wm.SYSTEM_METRICS_INDEX.SM_CYSCREEN);
      assert.ok(cx > 0 && cy > 0, `expected positive screen dimensions, got ${cx}x${cy}`);

      const desktop = wm.GetDesktopWindow();
      assert.ok(desktop !== null && desktop !== 0n);
      const rect = new foundation.RECT();
      const ok = wm.GetWindowRect(desktop, rect);
      assert.notEqual(ok, 0);
      assert.ok(rect.right > rect.left && rect.bottom > rect.top, `unexpected desktop RECT: ${rect.left},${rect.top},${rect.right},${rect.bottom}`);

      const rectAsync = new foundation.RECT();
      assert.notEqual(await wm.GetWindowRect.async(desktop, rectAsync), 0);
      assert.equal(rectAsync.right, rect.right);
      assert.equal(rectAsync.bottom, rect.bottom);

      // 2b. Dedicated Executor (.callOn + thread affinity + AbortSignal)
      const exec = new ctypes.Executor({ name: "win32-live-test" });
      try {
        assert.equal(await threading.GetCurrentProcessId.callOn(exec), process.pid);
        const tid1 = await threading.GetCurrentThreadId.callOn(exec);
        const tid2 = await threading.GetCurrentThreadId.callOn(exec);
        assert.equal(tid1, tid2, "Executor callOn must preserve dedicated OS thread affinity");
        const rectExec = new foundation.RECT();
        assert.notEqual(await wm.GetWindowRect.callOn(exec, desktop, rectExec), 0);
        assert.equal(rectExec.right, rect.right);
        const ac = new AbortController();
        ac.abort(new Error("aborted-callOn"));
        await assert.rejects(threading.GetCurrentProcessId.callOn({ executor: exec, signal: ac.signal }), /aborted-callOn/);
      } finally {
        exec.close();
      }

      // 2c. MAKEINTRESOURCE (`LoadCursorW(null, IDC_ARROW)`) + negative pseudo-handle (`DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4`)
      const arrowCursor = wm.LoadCursorW(null, wm.IDC_ARROW);
      assert.ok(arrowCursor !== null && arrowCursor !== 0n);
      assert.notEqual(hidpi.IsValidDpiAwarenessContext(hidpi.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2), 0);

      // 2d. Generated Win32 Callback (WNDENUMPROC + EnumWindows; creates a temporary hidden window so isolated sandboxes always have >= 1 top-level window)
      const dummyHwnd = wm.CreateWindowExW(0, "STATIC", "node-windows-test", 0, 0, 0, 1, 1, null, null, null, null);
      let seenWindows = 0;
      let seenLParam = 0n;
      const enumCb = wm.WNDENUMPROC((_hwnd, lParam) => {
        seenWindows++;
        seenLParam = lParam;
        return seenWindows < 3 ? 1 : 0;
      });
      try {
        wm.EnumWindows(enumCb, 0x1234n);
        assert.ok(seenWindows >= 1 && seenWindows <= 3);
        assert.equal(seenLParam, 0x1234n);
      } finally {
        enumCb.release();
        if (dummyHwnd) wm.DestroyWindow(dummyHwnd);
      }

      // 3. Exact native struct/union/fixed-array/bitfield ABI sizes + PROPERTYKEY on Windows
      assert.equal(ctypes.sizeof(gdi.LOGFONTW), 92);
      assert.equal(ctypes.sizeof(kbm.INPUT), process.arch === "ia32" ? 28 : 40);
      assert.equal(ctypes.sizeof(comm.DCB), 28);
      const dcb = new comm.DCB();
      dcb.fBinary = 1;
      dcb.fParity = 1;
      dcb.fDtrControl = 2; // bits 4..5
      assert.equal(dcb.fBinary, 1);
      assert.equal(dcb.fParity, 1);
      assert.equal(dcb.fDtrControl, 2);
      assert.equal(dcb._buffer.readUInt32LE(8), 0b10_00_11);
      assert.equal(audio.PKEY_AudioEndpoint_FormFactor.fmtid.toString(), "{1DA5D803-D492-4EDD-8C23-E0C0FFEE7F0E}");
      assert.equal(audio.PKEY_AudioEndpoint_FormFactor.pid, 0);

      // 3b. implementCOM() ergonomic COM server with IAgileObject + WeakReference
      let focusCalls = 0;
      const focusHandler = implementCOM([acc.IUIAutomationFocusChangedEventHandler], {
        HandleFocusChangedEvent() {
          focusCalls++;
          return comtypes.S_OK;
        },
      });
      using focusPtr = focusHandler.QueryInterface(acc.IUIAutomationFocusChangedEventHandler);
      using agilePtr = focusPtr.QueryInterface(comtypes.IAgileObject);
      assert.ok(agilePtr.address !== 0n);
      await (focusPtr as unknown as { HandleFocusChangedEvent(sender: null): Promise<number> }).HandleFocusChangedEvent(null);
      assert.equal(focusCalls, 1);

      // 4. High-level Direct2D + WIC COM interfaces generated from Windows.Win32.winmd (COMMETHOD + MSVC sret!)
      const factoryPtrBuf = Buffer.alloc(ctypes.sizeof(ctypes.c_void_p));
      const hr = d2d.D2D1CreateFactory(d2d.D2D1_FACTORY_TYPE.D2D1_FACTORY_TYPE_SINGLE_THREADED, d2d.ID2D1Factory.iid, null, factoryPtrBuf);
      assert.equal(hr, 0, `D2D1CreateFactory failed with 0x${(hr >>> 0).toString(16)}`);
      const rawFactory = ctypes.sizeof(ctypes.c_void_p) === 8 ? factoryPtrBuf.readBigUInt64LE(0) : BigInt(factoryPtrBuf.readUInt32LE(0));
      assert.notEqual(rawFactory, 0n);

      const factory = comtypes.COMPointer.fromAddress(rawFactory, d2d.ID2D1Factory) as unknown as {
        GetDesktopDpi(): Promise<[number, number]>;
        CreateWicBitmapRenderTarget(
          target: unknown,
          props: unknown,
        ): Promise<{
          GetSize(): Promise<{ width: number; height: number }>;
          CreateSolidColorBrush(
            color: { r: number; g: number; b: number; a: number },
            props: null,
          ): Promise<{
            GetColor(): Promise<{ r: number; g: number; b: number; a: number }>;
            [Symbol.dispose](): void;
          }>;
          [Symbol.dispose](): void;
        }>;
        [Symbol.dispose](): void;
      };
      try {
        // Multi-out tuple return via COMMETHOD
        const [dpiX, dpiY] = await factory.GetDesktopDpi();
        assert.ok(dpiX >= 72 && dpiY >= 72);

        // Generated IWICImagingFactory (REFGUID + out IWICBitmap* unwrapped automatically!)
        const wic = (await comtypes.CreateObject(imaging.CLSID_WICImagingFactory, { interface: imaging.IWICImagingFactory })) as unknown as {
          CreateBitmap(w: number, h: number, fmt: comtypes.GUID, opt: number): Promise<comtypes.COMPointer>;
          [Symbol.dispose](): void;
        };
        try {
          using wicBmp = await wic.CreateBitmap(32, 24, imaging.GUID_WICPixelFormat32bppPBGRA, imaging.WICBitmapCreateCacheOption.WICBitmapCacheOnLoad);
          assert.ok(wicBmp);
          const rtProps = new d2d.D2D1_RENDER_TARGET_PROPERTIES();
          rtProps.pixelFormat.format = 87; // DXGI_FORMAT_B8G8R8A8_UNORM
          rtProps.pixelFormat.alphaMode = d2dCommon.D2D1_ALPHA_MODE.D2D1_ALPHA_MODE_PREMULTIPLIED;
          using rt = await factory.CreateWicBitmapRenderTarget(wicBmp, rtProps);
          assert.ok(rt);

          // 8-byte struct return (D2D_SIZE_F) via generated ID2D1RenderTarget (MSVC sret)
          const size = await rt.GetSize();
          assert.equal(size.width, 32);
          assert.equal(size.height, 24);

          // Plain JS object struct literal input + 16-byte struct return (D2D1_COLOR_F, MSVC sret)
          using brush = await rt.CreateSolidColorBrush({ r: 0.25, g: 0.5, b: 0.75, a: 1.0 }, null);
          assert.ok(brush);
          const got = await brush.GetColor();
          assert.equal(got.r, 0.25);
          assert.equal(got.g, 0.5);
          assert.equal(got.b, 0.75);
          assert.equal(got.a, 1.0);
        } finally {
          wic[Symbol.dispose]();
        }
      } finally {
        factory[Symbol.dispose]();
      }

      // 5. High-level UI Automation COM generated purely from Windows.Win32.winmd (CoClass + out COM + propget BSTR + VARIANT + SAFEARRAY + RECT!)
      const uia = (await comtypes.CreateObject(acc.CUIAutomation8, { interface: acc.IUIAutomation })) as unknown as {
        GetRootElement(): Promise<{
          readonly CurrentName: string;
          readonly CurrentClassName: string;
          readonly CurrentBoundingRectangle: { left: number; top: number; right: number; bottom: number };
          GetCurrentPropertyValue(propertyId: number): Promise<unknown>;
          GetRuntimeId(): Promise<number[] | null>;
          [Symbol.dispose](): void;
        }>;
        [Symbol.dispose](): void;
      };
      try {
        using root = await uia.GetRootElement();
        assert.ok(root);
        const name = root.CurrentName;
        const className = root.CurrentClassName;
        assert.equal(typeof name, "string");
        assert.equal(typeof className, "string");
        assert.ok(name.length > 0 || className.length > 0, `expected non-empty desktop root name or className, got ${JSON.stringify({ name, className })}`);
        const viaVariant = await root.GetCurrentPropertyValue(acc.UIA_PROPERTY_ID.UIA_NamePropertyId);
        assert.equal(viaVariant, name);
        const classViaVariant = await root.GetCurrentPropertyValue(acc.UIA_PROPERTY_ID.UIA_ClassNamePropertyId);
        assert.equal(classViaVariant, className);
        const bounds = root.CurrentBoundingRectangle;
        assert.ok(bounds.right > bounds.left && bounds.bottom > bounds.top);
        const runtimeId = await root.GetRuntimeId();
        assert.ok(Array.isArray(runtimeId) && runtimeId.length > 0);
      } finally {
        uia[Symbol.dispose]();
      }
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
