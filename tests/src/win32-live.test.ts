import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { comtypes, ctypes, defaultWin32WinMdPath, Win32MdStore, writeWin32NamespaceModules } from "../../dist/win32/index.js";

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
          "Windows.Win32.UI.WindowsAndMessaging",
          "Windows.Win32.UI.Input.KeyboardAndMouse",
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
            "Windows.Win32.UI.WindowsAndMessaging": ["GetSystemMetrics", "GetDesktopWindow", "GetWindowRect", "SYSTEM_METRICS_INDEX"],
            "Windows.Win32.UI.Input.KeyboardAndMouse": ["INPUT", "INPUT_TYPE"],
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
            "Windows.Win32.UI.Accessibility": ["CUIAutomation8", "IUIAutomation", "IUIAutomationElement", "UIA_PROPERTY_ID"],
          },
        },
      );
      assert.equal(files.length, 9);

      const foundation = (await import(pathToFileURL(join(tempDir, "Windows.Win32.Foundation.ts")).href)) as {
        RECT: new () => ctypes.Structure & { left: number; top: number; right: number; bottom: number };
      };
      const threading = (await import(pathToFileURL(join(tempDir, "Windows.Win32.System.Threading.ts")).href)) as {
        GetCurrentProcessId: (() => number) & { async(): Promise<number> };
        GetCurrentThreadId: (() => number) & { async(): Promise<number> };
      };
      const wm = (await import(pathToFileURL(join(tempDir, "Windows.Win32.UI.WindowsAndMessaging.ts")).href)) as {
        GetSystemMetrics: ((idx: number) => number) & { async(idx: number): Promise<number> };
        GetDesktopWindow: () => bigint | null;
        GetWindowRect: ((hwnd: bigint | null, rect: unknown) => number) & { async(hwnd: bigint | null, rect: unknown): Promise<number> };
        SYSTEM_METRICS_INDEX: { readonly SM_CXSCREEN: number; readonly SM_CYSCREEN: number };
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
        UIA_PROPERTY_ID: { readonly UIA_NamePropertyId: number };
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

      // 3. Exact native struct/union/fixed-array ABI sizes on Windows
      assert.equal(ctypes.sizeof(gdi.LOGFONTW), 92);
      assert.equal(ctypes.sizeof(kbm.INPUT), process.arch === "ia32" ? 28 : 40);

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
        assert.equal(typeof name, "string");
        assert.ok(name.length > 0, `expected non-empty desktop root name, got ${JSON.stringify(name)}`);
        const viaVariant = await root.GetCurrentPropertyValue(acc.UIA_PROPERTY_ID.UIA_NamePropertyId);
        assert.equal(viaVariant, name);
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
