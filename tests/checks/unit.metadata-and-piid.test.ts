import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  asyncOperationCompletedHandlerPiid,
  asyncOperationPiid,
  asyncOperationWithProgressCompletedHandlerPiid,
  asyncOperationWithProgressPiid,
  BlobReader,
  computePiid,
  decodeMethodSig,
  Ecma335File,
  enumSignature,
  eventHandlerPiid,
  generateNamespaceModule,
  mapIterablePiid,
  mapPiid,
  mapViewPiid,
  packPackageVersion,
  pinterfaceSignature,
  readSigType,
  referencePiid,
  runtimeClassSignature,
  structSignature,
  typedEventHandlerPiid,
  vectorPiid,
  vectorViewPiid,
  WINRT_GENERIC_GUIDS,
  WinMdStore,
  writeNamespaceModules,
} from "../../dist/index.js";

describe("WinRT PIID (UUIDv5) computation", () => {
  it("matches exact Microsoft Windows SDK IIDs for parameterized interfaces and delegates", () => {
    // Verified directly against Windows SDK 10.0.26100.0 headers:
    // - windows.graphics.capture.h:
    //   ITypedEventHandler<Direct3D11CaptureFramePool*, IInspectable*> = {51a947f7-79cf-5a3e-a3a5-1289cfa6dfe8}
    //   ITypedEventHandler<GraphicsCaptureItem*, IInspectable*>        = {e9c610c0-a68c-5bd9-8021-8589346eeee2}
    const framePoolSig = runtimeClassSignature("Windows.Graphics.Capture.Direct3D11CaptureFramePool", "{24eb6d22-1975-422e-82e7-780dbd8ddf24}");
    const captureItemSig = runtimeClassSignature("Windows.Graphics.Capture.GraphicsCaptureItem", "{79c3f95b-31f7-4ec2-a464-632ef5d30760}");

    assert.equal(typedEventHandlerPiid(framePoolSig, "cinterface(IInspectable)"), "{51A947F7-79CF-5A3E-A3A5-1289CFA6DFE8}");
    assert.equal(typedEventHandlerPiid(captureItemSig, "cinterface(IInspectable)"), "{E9C610C0-A68C-5BD9-8021-8589346EEEE2}");

    // OcrResult / OcrLine / OcrWord parameterized interfaces
    const ocrResultSig = runtimeClassSignature("Windows.Media.Ocr.OcrResult", "{9bd235b2-175b-3d6a-92e2-388c206e2f63}");
    assert.equal(asyncOperationPiid(ocrResultSig), "{C7D7118E-AE36-59C0-AC76-7BADEE711C8B}");
    assert.equal(asyncOperationCompletedHandlerPiid(ocrResultSig), "{989C1371-444A-5E7E-B197-9EAAF9D2829A}");

    // Helper signature builders
    assert.equal(enumSignature("Windows.Graphics.Imaging.BitmapPixelFormat", true), "enum(Windows.Graphics.Imaging.BitmapPixelFormat;i4)");
    assert.equal(structSignature("Windows.Foundation.Rect", ["f4", "f4", "f4", "f4"]), "struct(Windows.Foundation.Rect;f4;f4;f4;f4)");
    assert.equal(computePiid(pinterfaceSignature(WINRT_GENERIC_GUIDS.IVectorView, ["string"])), vectorViewPiid("string"));
    assert.equal(computePiid(pinterfaceSignature(WINRT_GENERIC_GUIDS.IVector, ["string"])), vectorPiid("string"));
    assert.equal(computePiid(pinterfaceSignature(WINRT_GENERIC_GUIDS.IReference, ["b1"])), referencePiid("b1"));
    assert.equal(computePiid(pinterfaceSignature(WINRT_GENERIC_GUIDS.IMap, ["string", "cinterface(IInspectable)"])), mapPiid("string", "cinterface(IInspectable)"));
    assert.equal(computePiid(pinterfaceSignature(WINRT_GENERIC_GUIDS.IMapView, ["string", "string"])), mapViewPiid("string", "string"));

    // Progress, EventHandler, Map iterable PIIDs & PACKAGE_VERSION packing
    assert.match(asyncOperationWithProgressPiid("u4", "u4"), /^\{[0-9A-F-]{36}\}$/);
    assert.match(asyncOperationWithProgressCompletedHandlerPiid("u4", "u4"), /^\{[0-9A-F-]{36}\}$/);
    assert.match(eventHandlerPiid("cinterface(IInspectable)"), /^\{[0-9A-F-]{36}\}$/);
    assert.match(mapIterablePiid("string", "string"), /^\{[0-9A-F-]{36}\}$/);
    assert.equal(packPackageVersion(1, 6, 2, 3), 0x0001_0006_0002_0003n);
  });
});

describe("WinMdStore (ECMA-335 .winmd metadata reader)", { skip: process.platform !== "win32" }, () => {
  it("loads System32 WinMetadata and resolves enums, structs, interfaces, and runtime classes", () => {
    const store = new WinMdStore();
    assert.ok(store.files.length >= 10, "expected System32 WinMetadata .winmd files");
    const namespaces = store.listNamespaces();
    assert.ok(namespaces.includes("Windows.Media.Ocr"));
    assert.ok(namespaces.includes("Windows.Graphics.Capture"));
    assert.ok(namespaces.includes("Windows.Globalization"));

    const pixelFmt = store.getType("Windows.Graphics.Imaging.BitmapPixelFormat");
    assert.equal(pixelFmt?.kind, "enum");
    assert.equal(pixelFmt.members.find((m) => m.name === "Bgra8")?.value, 87);

    const rect = store.getType("Windows.Foundation.Rect");
    assert.equal(rect?.kind, "struct");
    assert.deepEqual(
      rect.fields.map((f) => f.name),
      ["X", "Y", "Width", "Height"],
    );

    const ocrEngine = store.getType("Windows.Media.Ocr.OcrEngine");
    assert.equal(ocrEngine?.kind, "class");
    assert.deepEqual(ocrEngine.staticInterfaces, ["Windows.Media.Ocr.IOcrEngineStatics"]);

    const bitmap = store.getType("Windows.Graphics.Imaging.SoftwareBitmap");
    assert.equal(bitmap?.kind, "class");
    assert.equal(bitmap.isClosable, true);

    // Symbol search (exact ranking + method & enum member lookup)
    const ocrMatches = store.search("OcrEngine");
    assert.ok(ocrMatches.length >= 1);
    assert.equal(ocrMatches[0]?.name, "OcrEngine");
    assert.equal(ocrMatches[0]?.namespace, "Windows.Media.Ocr");
    const methodMatches = store.search("TryCreateFromUserProfileLanguages", { namespaceFilter: "Ocr" });
    assert.ok(methodMatches.some((m) => m.kind === "method" && m.namespace === "Windows.Media.Ocr"));

    // Generated WinRT codegen features: /* @__PURE__ */, async options?, auto-boxing, and collection methods
    const foundationCode = generateNamespaceModule(store, "Windows.Foundation");
    assert.match(foundationCode, /\/\* @__PURE__ \*\/ winrt\$\.comtypes\.COMInterface\(/);
    assert.match(foundationCode, /\/\* @__PURE__ \*\/ Object\.freeze\(/);
    // WwwFormUrlDecoder implements IVectorView<IWwwFormUrlDecoderEntry> -> direct .toArray() & Symbol.iterator
    assert.match(foundationCode, /class WwwFormUrlDecoder extends winrt\$\.WinRTObject[\s\S]*?toArray\(\):/);
    assert.match(foundationCode, /\[globalThis\.Symbol\.iterator\]\(\):/);

    const collectionsCode = generateNamespaceModule(store, "Windows.Foundation.Collections", {
      includeTypes: { "Windows.Foundation.Collections": ["PropertySet", "StringMap"] },
    });
    assert.match(collectionsCode, /asMap\(\): winrt\$\.WinRTMap<string, winrt\$\.WinRTObject \| null, string, winrt\$\.WinRTBoxableInput>/);
    assert.match(collectionsCode, /insert\(key: string, value: winrt\$\.WinRTBoxableInput\): boolean/);

    const ocrCode = generateNamespaceModule(store, "Windows.Media.Ocr");
    assert.match(ocrCode, /recognizeAsync\(bitmap:[\s\S]*?options\?: winrt\$\.WinRTAsyncCallOptions\): Promise<OcrResult \| null>/);

    // Cross-namespace `includeTypes` retains interfaces in sibling namespaces required by selected classes
    const crossImaging = {
      "Windows.Foundation": ["Uri"],
      "Windows.Graphics.Imaging": ["SoftwareBitmap"],
    };
    const imagingSibs = new Set(["Windows.Foundation", "Windows.Graphics.Imaging"]);
    const filteredImagingFoundation = generateNamespaceModule(store, "Windows.Foundation", {
      siblingNamespaces: imagingSibs,
      includeTypes: crossImaging,
    });
    assert.match(filteredImagingFoundation, /export const IClosable =/);

    // Local struct topological ordering (`Windows.Foundation.Numerics`: `Vector3` emitted before `Plane`)
    const numericsCode = generateNamespaceModule(store, "Windows.Foundation.Numerics");
    const vec3Pos = numericsCode.indexOf("export class Vector3 ");
    const planePos = numericsCode.indexOf("export class Plane ");
    assert.ok(vec3Pos >= 0 && planePos > vec3Pos, "Vector3 must be emitted before Plane to prevent TDZ ReferenceError");

    // WinRT struct `String` (`WinRTStruct` + `_hstringFields_`) and `Boolean` (`c_bool`) fields (`Windows.Storage.Search.SortEntry`)
    const searchCode = generateNamespaceModule(store, "Windows.Storage.Search", {
      includeTypes: { "Windows.Storage.Search": ["SortEntry"] },
    });
    assert.match(searchCode, /export class SortEntry extends winrt\$\.WinRTStruct<SortEntryFields>/);
    assert.match(searchCode, /static _hstringFields_: readonly string\[\] = \["PropertyName"\];/);
    assert.match(searchCode, /\["AscendingOrder", winrt\$\.ctypes\.c_bool\]/);

    // WinRT `FillArray` (`[Out] byte[]` on `IDataReader.ReadBytes`) emits `[c_uint32, c_void_p]`
    const streamsCode = generateNamespaceModule(store, "Windows.Storage.Streams", {
      includeTypes: { "Windows.Storage.Streams": ["IDataReader"] },
    });
    assert.match(streamsCode, /"ReadBytes", \[winrt\$\.ctypes\.c_uint32, winrt\$\.ctypes\.c_void_p\]/);

    // WinRT `IReference<UInt64>` setter accepts `bigint | number` and passes `{ boxBigInt: true }`
    if (namespaces.includes("Windows.Web.Http.Headers")) {
      const httpHeadersCode = generateNamespaceModule(store, "Windows.Web.Http.Headers", {
        includeTypes: { "Windows.Web.Http.Headers": ["HttpContentHeaderCollection"] },
      });
      assert.match(httpHeadersCode, /set contentLength\(value: bigint \| number \| winrt\$\.WinRTObject/);
      assert.match(httpHeadersCode, /\{ boxBigInt: true \}/);
    }

    // WinRT void-delegate parameter marshals non-function COM/WinRT pointers via `queryWinRTArgPointer` (not raw `unwrapWinRTPointer`)
    const threadingCode = generateNamespaceModule(store, "Windows.System.Threading", {
      includeTypes: { "Windows.System.Threading": ["ThreadPool", "WorkItemHandler"] },
    });
    assert.match(threadingCode, /winrt\$\.queryWinRTArgPointer\(/);
    assert.doesNotMatch(threadingCode, /winrt\$\.unwrapWinRTPointer\(/);

    // Unloaded external type throws in `typeSignature` instead of fabricating bogus `rc(...)` PIIDs
    const emptyStore = new WinMdStore([]);
    assert.throws(() => emptyStore.typeSignature({ kind: "named", fullName: "Unloaded.External.MyStruct" }), /not found in loaded WinMdStore/);

    // Namespace path-traversal guard in `writeNamespaceModules`
    assert.throws(() => writeNamespaceModules(store, ["../escape"], "out"), /Invalid WinRT namespace/);

    // Malformed / truncated ECMA-335 `.winmd` and `#Blob` resilience (no infinite loop, no 536M-iteration OOM)
    assert.throws(() => new BlobReader(Buffer.alloc(0)).readU8(), RangeError);
    assert.throws(() => new BlobReader(Buffer.from([0xf0])).readCompressedUInt(), RangeError);
    // 5-byte truncated MethodSig claiming 536,870,911 params (0xDFFFFFFF) must fail in O(1)
    assert.throws(() => decodeMethodSig(Buffer.from([0x00, 0xdf, 0xff, 0xff, 0xff])), RangeError);
    // Excessively nested BYREF (depth > 64) must throw RangeError
    assert.throws(() => readSigType(new BlobReader(Buffer.alloc(70, 0x10))), RangeError);
    assert.throws(() => new Ecma335File("bad.winmd", Buffer.from("not-a-pe")), /not a valid PE/);

    // Crafted minimal PE with BSJB metadata root and unterminated stream name (must throw, never infinite-loop)
    const fakePe = Buffer.alloc(512, 0);
    fakePe.writeUInt16LE(0x5a4d, 0); // MZ
    fakePe.writeUInt32LE(0x80, 0x3c); // peOffset = 0x80
    fakePe.writeUInt32LE(0x00004550, 0x80); // PE\0\0
    fakePe.writeUInt16LE(1, 0x80 + 6); // 1 section
    fakePe.writeUInt16LE(240, 0x80 + 20); // PE32+ optHeaderSize
    const opt = 0x80 + 24;
    fakePe.writeUInt16LE(0x20b, opt); // PE32+
    fakePe.writeUInt32LE(16, opt + 108); // NumberOfRvaAndSizes = 16
    fakePe.writeUInt32LE(0x1000, opt + 112 + 14 * 8); // CLI header RVA = 0x1000
    const sec = opt + 240;
    fakePe.writeUInt32LE(0x100, sec + 8); // VirtualSize
    fakePe.writeUInt32LE(0x1000, sec + 12); // VirtualAddress
    fakePe.writeUInt32LE(0x80, sec + 16); // SizeOfRawData
    fakePe.writeUInt32LE(0x180, sec + 20); // PointerToRawData = 0x180
    // CLI header at 0x180: metaRva = 0x1020, metaSize = 0x50
    fakePe.writeUInt32LE(0x1020, 0x180 + 8);
    fakePe.writeUInt32LE(0x50, 0x180 + 12);
    // BSJB at 0x1a0 with 1 stream whose name lacks a NUL terminator up to metaEnd
    fakePe.writeUInt32LE(0x424a5342, 0x1a0);
    fakePe.writeUInt32LE(4, 0x1a0 + 12); // versionLen = 4
    fakePe.writeUInt16LE(1, 0x1a0 + 16 + 4 + 2); // streamCount = 1
    fakePe.fill(0x41, 0x1a0 + 24 + 8, 0x1a0 + 0x50); // non-NUL 'A's to end of metadata
    assert.throws(() => new Ecma335File("unterminated-stream.winmd", fakePe), /stream name/);
  });
});
