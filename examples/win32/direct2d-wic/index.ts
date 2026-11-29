/**
 * Direct2D + WIC Offscreen Vector Rendering to PNG — pure TypeScript Win32 COM via `@node-ctypes/windows/win32`.
 *
 * Demonstrates high-level Win32 COM interfaces generated from `Windows.Win32.winmd`
 * (neither Direct2D nor WIC ships a COM TypeLib!):
 *   - Automatic `[out]`/`[retval]` unwrapping (including multi-out tuples like `GetDesktopDpi()`)
 *   - Plain JS object struct arguments (`{ r, g, b, a }`, `{ rect, radiusX, radiusY }`)
 *   - Automatic MSVC `sret` struct returns (`rt.GetSize()` 8B, `brush.GetColor()` 16B) via `@node-ctypes/comtypes`
 *   - Zero hand-written `COMInterface` or `WinDLL` definitions
 *
 * Generate projections once:
 *   npx node-windows fetch-win32
 *   npm run examples:gen -- win32/direct2d-wic
 *
 * Run:
 *   node examples/win32/direct2d-wic/index.ts
 *   node examples/win32/direct2d-wic/index.ts path/to/output.png
 */
import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { comtypes, ctypes } from "@node-ctypes/windows/win32";
import { D2D1_ALPHA_MODE } from "./generated/Windows.Win32.Graphics.Direct2D.Common.ts";
import { D2D1CreateFactory, D2D1_FACTORY_TYPE, D2D1_RENDER_TARGET_PROPERTIES, ID2D1Factory } from "./generated/Windows.Win32.Graphics.Direct2D.ts";
import { CLSID_WICImagingFactory, GUID_ContainerFormatPng, GUID_WICPixelFormat32bppPBGRA, IWICImagingFactory, WICBitmapCreateCacheOption, WICBitmapEncoderCacheOption } from "./generated/Windows.Win32.Graphics.Imaging.ts";

const GENERIC_WRITE = 0x40000000;
const DXGI_FORMAT_B8G8R8A8_UNORM = 87;

const outPath = resolve(process.argv[2] ?? join(tmpdir(), "node-windows-direct2d-demo.png"));
const width = 480;
const height = 270;

// 1. Create ID2D1Factory via generated P/Invoke
const factoryPtrBuf = Buffer.alloc(ctypes.sizeof(ctypes.c_void_p));
comtypes.checkHRESULT(D2D1CreateFactory(D2D1_FACTORY_TYPE.D2D1_FACTORY_TYPE_SINGLE_THREADED, ID2D1Factory.iid, null, factoryPtrBuf), "D2D1CreateFactory");
const rawFactory = ctypes.sizeof(ctypes.c_void_p) === 8 ? factoryPtrBuf.readBigUInt64LE(0) : BigInt(factoryPtrBuf.readUInt32LE(0));
using factory = comtypes.COMPointer.fromAddress(rawFactory, ID2D1Factory);

const [dpiX, dpiY] = await factory.GetDesktopDpi();
console.log(`Direct2D factory ready (desktop DPI: ${dpiX}x${dpiY})`);

// 2. Create an offscreen 480x270 WIC bitmap and bind a Direct2D render target to it
using wic = await comtypes.CreateObject(CLSID_WICImagingFactory, { interface: IWICImagingFactory });
using wicBitmap = (await wic.CreateBitmap(width, height, GUID_WICPixelFormat32bppPBGRA, WICBitmapCreateCacheOption.WICBitmapCacheOnLoad))!;

const rtProps = new D2D1_RENDER_TARGET_PROPERTIES();
rtProps.pixelFormat.format = DXGI_FORMAT_B8G8R8A8_UNORM;
rtProps.pixelFormat.alphaMode = D2D1_ALPHA_MODE.D2D1_ALPHA_MODE_PREMULTIPLIED;
using rt = (await factory.CreateWicBitmapRenderTarget(wicBitmap, rtProps))!;

// 8-byte struct return (D2D_SIZE_F) via automatic MSVC sret ABI
const size = await rt.GetSize();
console.log(`RenderTarget size (sret): ${size.width}x${size.height}`);

// 3. Draw anti-aliased vector shapes with plain JS object struct literals
using cardBrush = (await rt.CreateSolidColorBrush({ r: 0.09, g: 0.45, b: 0.88, a: 1.0 }, null))!;
using accentBrush = (await rt.CreateSolidColorBrush({ r: 0.98, g: 0.75, b: 0.18, a: 0.95 }, null))!;
using strokeBrush = (await rt.CreateSolidColorBrush({ r: 1.0, g: 1.0, b: 1.0, a: 0.9 }, null))!;

// 16-byte struct return (D2D1_COLOR_F) via automatic MSVC sret ABI
const brushColor = await cardBrush.GetColor();
console.log(`Primary brush color (sret): rgba(${brushColor.r.toFixed(2)}, ${brushColor.g.toFixed(2)}, ${brushColor.b.toFixed(2)}, ${brushColor.a.toFixed(2)})`);

await rt.BeginDraw();
await rt.Clear({ r: 0.08, g: 0.1, b: 0.16, a: 1.0 });
await rt.FillRoundedRectangle({ rect: { left: 32, top: 32, right: 448, bottom: 238 }, radiusX: 20, radiusY: 20 }, cardBrush);
await rt.DrawRoundedRectangle({ rect: { left: 32, top: 32, right: 448, bottom: 238 }, radiusX: 20, radiusY: 20 }, strokeBrush, 3, null);
await rt.FillEllipse({ point: { x: 150, y: 135 }, radiusX: 64, radiusY: 64 }, accentBrush);
await rt.DrawEllipse({ point: { x: 330, y: 135 }, radiusX: 64, radiusY: 64 }, strokeBrush, 6, null);
await rt.EndDraw();

// 4. Encode the rendered WIC bitmap to a real PNG file using generated WIC COM interfaces
using stream = (await wic.CreateStream())!;
await stream.InitializeFromFilename(outPath, GENERIC_WRITE);
using encoder = (await wic.CreateEncoder(GUID_ContainerFormatPng, null))!;
await encoder.Initialize(stream, WICBitmapEncoderCacheOption.WICBitmapEncoderNoCache);
const [frame, frameProps] = await encoder.CreateNewFrame(null);
using _frame = frame!;
using _frameProps = frameProps;
await _frame.Initialize(frameProps);
await _frame.SetSize(width, height);
await _frame.SetPixelFormat(GUID_WICPixelFormat32bppPBGRA);
await _frame.WriteSource(wicBitmap, null);
await _frame.Commit();
await encoder.Commit();

const bytes = statSync(outPath).size;
console.log(`Wrote PNG (${bytes.toLocaleString()} bytes) -> ${outPath}`);
