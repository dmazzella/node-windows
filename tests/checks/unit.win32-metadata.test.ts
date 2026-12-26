import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import ts from "typescript";
import { defaultWin32WinMdPath, fetchWin32Metadata, generateWin32NamespaceModule, Win32MdStore, writeWin32NamespaceModules } from "../../dist/index.js";
import { extractFileFromZip } from "../../dist/win32/fetch.js";

const win32Path = defaultWin32WinMdPath();

describe("Win32MdStore (Windows.Win32.winmd metadata reader & codegen)", { skip: !win32Path }, () => {
  it("indexes namespaces, P/Invoke functions, constants, typedefs, structs, unions, fixed arrays, and COM interfaces", () => {
    const store = new Win32MdStore(win32Path!, "x64");
    const namespaces = store.listNamespaces();
    assert.ok(namespaces.length >= 200, `expected >= 200 Win32 namespaces, got ${namespaces.length}`);
    assert.ok(namespaces.includes("Windows.Win32.System.Threading"));
    assert.ok(namespaces.includes("Windows.Win32.UI.WindowsAndMessaging"));
    assert.ok(namespaces.includes("Windows.Win32.Graphics.Direct2D"));

    // P/Invoke functions & FORCEINLINE filtering
    const threading = store.getNamespace("Windows.Win32.System.Threading");
    assert.equal(
      threading.functions.some((f) => f.dll.toUpperCase() === "FORCEINLINE"),
      false,
      "FORCEINLINE pseudo-DLL entries should be excluded",
    );
    const getPid = threading.functions.find((f) => f.name === "GetCurrentProcessId");
    assert.ok(getPid);
    assert.equal(getPid.dll.toUpperCase(), "KERNEL32.DLL");
    assert.equal(getPid.params.length, 0);
    assert.deepEqual(getPid.returnType, { kind: "primitive", name: "UInt32" });

    // SetLastError attribute on GetWindowRect
    const wm = store.getNamespace("Windows.Win32.UI.WindowsAndMessaging");
    const getRect = wm.functions.find((f) => f.name === "GetWindowRect");
    assert.ok(getRect);
    assert.equal(getRect.dll.toUpperCase(), "USER32.DLL");
    assert.equal(getRect.setLastError, true);
    assert.equal(getRect.params.length, 2);

    // NativeTypedef classification
    const hwnd = store.getType("Windows.Win32.Foundation.HWND");
    assert.equal(hwnd?.kind, "typedef");
    const pwstr = store.getType("Windows.Win32.Foundation.PWSTR");
    assert.equal(pwstr?.kind, "typedef");
    assert.equal(pwstr.stringKind, "utf16");
    const pstr = store.getType("Windows.Win32.Foundation.PSTR");
    assert.equal(pstr?.kind, "typedef");
    assert.equal(pstr.stringKind, "ansi");

    // Fixed-size array in LOGFONTW
    const logfont = store.getType("Windows.Win32.Graphics.Gdi.LOGFONTW");
    assert.equal(logfont?.kind, "struct");
    const face = logfont.fields.find((f) => f.name === "lfFaceName");
    assert.ok(face);
    assert.equal(face.type.kind, "fixedArray");
    assert.equal(face.type.length, 32);

    // Nested union in INPUT
    const input = store.getType("Windows.Win32.UI.Input.KeyboardAndMouse.INPUT");
    assert.equal(input?.kind, "struct");
    assert.equal(input.nestedStructs.length, 1);
    assert.equal(input.nestedStructs[0].isUnion, true);
    assert.deepEqual(
      input.nestedStructs[0].fields.map((f) => f.name),
      ["mi", "ki", "hi"],
    );

    // COM interface hierarchy, param flags, and struct-return method (MSVC sret)
    const bmp = store.getType("Windows.Win32.Graphics.Direct2D.ID2D1Bitmap");
    assert.equal(bmp?.kind, "interface");
    assert.equal(bmp.guid, "{A2296057-EA42-4099-983B-539FB6505426}");
    assert.equal(bmp.base, "Windows.Win32.Graphics.Direct2D.ID2D1Image");
    const getSize = bmp.methods.find((m) => m.name === "GetSize");
    assert.deepEqual(getSize?.returnType, { kind: "named", fullName: "Windows.Win32.Graphics.Direct2D.Common.D2D_SIZE_F" });

    // CoClass extraction (CUIAutomation8) and [RetVal] / [Out] attributes on IUIAutomationElement
    const coclass = store.getType("Windows.Win32.UI.Accessibility.CUIAutomation8");
    assert.equal(coclass?.kind, "coclass");
    assert.equal(coclass.guid, "{E22AD333-B25F-460C-83D0-0581107395C9}");
    const uiaEl = store.getType("Windows.Win32.UI.Accessibility.IUIAutomationElement");
    assert.equal(uiaEl?.kind, "interface");
    const getName = uiaEl.methods.find((m) => m.name === "get_CurrentName");
    assert.equal(getName?.params[0]?.isOut, true);
    assert.equal(getName?.params[0]?.isRetVal, true);

    // [NativeBitfield] decoding on DCB
    const dcb = store.getType("Windows.Win32.Devices.Communication.DCB");
    assert.equal(dcb?.kind, "struct");
    const bfField = dcb.fields.find((f) => f.bitfields && f.bitfields.length > 0);
    assert.ok(bfField && bfField.bitfields!.some((b) => b.name === "fBinary" && b.offset === 0 && b.length === 1));
    assert.ok(bfField.bitfields!.some((b) => b.name === "fDtrControl" && b.length === 2));

    // PROPERTYKEY constant decoding on Media.Audio
    const audio = store.getNamespace("Windows.Win32.Media.Audio");
    const pkey = audio.constants.find((c) => c.name === "PKEY_AudioEndpoint_FormFactor");
    assert.deepEqual(pkey?.propertyKey, { fmtid: "{1DA5D803-D492-4EDD-8C23-E0C0FFEE7F0E}", pid: 0 });

    // Delegate calling convention decoding on WNDENUMPROC
    const wndEnum = store.getType("Windows.Win32.UI.WindowsAndMessaging.WNDENUMPROC");
    assert.equal(wndEnum?.kind, "delegate");
    assert.equal(wndEnum.callingConvention, "winapi");
  });

  it("generates tree-shaken Win32 TypeScript with transitive dependencies, callOn, delegates, bitfields, PROPERTYKEY, and high-level COMMETHODs", async () => {
    const store = new Win32MdStore(win32Path!, "x64");
    const code = generateWin32NamespaceModule(store, "Windows.Win32.UI.WindowsAndMessaging", {
      includeTypes: {
        "Windows.Win32.UI.WindowsAndMessaging": ["GetSystemMetrics", "GetWindowRect", "EnumWindows", "WNDENUMPROC", "SYSTEM_METRICS_INDEX"],
      },
    });
    assert.match(code, /export const GetSystemMetrics:/);
    assert.match(code, /export const GetWindowRect:/);
    assert.match(code, /async\(.*\): Promise<number>;/);
    assert.match(code, /callOn\(target: win32\$\.ctypes\.ExecutorTarget.*\): Promise<number>;/);
    assert.match(code, /export const WNDENUMPROC:.*win32\$\.ctypes\.WINFUNCTYPE\(/);
    assert.match(code, /export const SYSTEM_METRICS_INDEX:.*Object\.freeze\(/);
    // Transitive dependency Windows.Win32.Foundation.RECT should be inlined automatically
    assert.match(code, /class RECT extends win32\$\.ctypes\.Structure/);
    // Shared Win32 runtime helpers should be referenced instead of duplicated per file
    assert.match(code, /win32\$\.loadWin32Dll\(/);
    assert.match(code, /win32\$\.unwrapWin32Pointer\(/);
    // Unrequested symbols should not be emitted
    assert.doesNotMatch(code, /export const CreateWindowExW:/);

    // Bitfields on DCB and PROPERTYKEY on Media.Audio
    const commCode = generateWin32NamespaceModule(store, "Windows.Win32.Devices.Communication", {
      includeTypes: { "Windows.Win32.Devices.Communication": ["DCB"] },
    });
    assert.match(commCode, /\["fBinary", win32\$\.ctypes\.c_uint32, 1\]/);
    assert.match(commCode, /\["fDtrControl", win32\$\.ctypes\.c_uint32, 2\]/);

    const audioCode = generateWin32NamespaceModule(store, "Windows.Win32.Media.Audio", {
      includeTypes: { "Windows.Win32.Media.Audio": ["PKEY_AudioEndpoint_FormFactor"] },
    });
    assert.match(audioCode, /export const PKEY_AudioEndpoint_FormFactor: win32\$\.Win32PropertyKey = \/\* @__PURE__ \*\/ Object\.freeze\(/);

    // High-level COM generation (COMMETHOD, propget, BSTR, VARIANT, CoClass, and [HIGH-2] transitive `[Out]` COM interfaces)
    const accCode = generateWin32NamespaceModule(store, "Windows.Win32.UI.Accessibility", {
      includeTypes: {
        "Windows.Win32.UI.Accessibility": ["CUIAutomation8", "IUIAutomation"],
      },
    });
    assert.match(accCode, /export const CUIAutomation8: win32\$\.comtypes\.CoClass/);
    assert.match(accCode, /export const IUIAutomationElement:/, "[HIGH-2]: [Out] IUIAutomationElement must be retained automatically from IUIAutomation");
    assert.match(accCode, /export const IUIAutomationCondition:/);
    assert.match(accCode, /export const IUIAutomationElementArray:/);
    assert.match(accCode, /readonly CurrentName: string;/);
    assert.match(accCode, /win32\$\.comtypes\.COMMETHOD\(\["propget"\], win32\$\.comtypes\.HRESULT, "CurrentName"/);
    assert.match(accCode, /win32\$\.comtypes\.VARIANT/);

    // Fast cross-namespace Win32 symbol search
    const loadLibMatches = store.search("LoadLibraryExW");
    assert.ok(loadLibMatches.some((m) => m.namespace === "Windows.Win32.System.LibraryLoader" && m.kind === "function" && m.name === "LoadLibraryExW"));
    const freeLibMatches = store.search("FreeLibrary");
    assert.ok(freeLibMatches.some((m) => m.namespace === "Windows.Win32.Foundation" && m.kind === "function" && m.name === "FreeLibrary"));
    const dpiConstMatches = store.search("DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2");
    assert.equal(dpiConstMatches[0]?.namespace, "Windows.Win32.UI.HiDpi");
    assert.equal(dpiConstMatches[0]?.kind, "constant");

    // MAKEINTRESOURCE (`Win32StringArg` + `unwrapWin32WideString`), negative pseudo-handle widening (`| number`), and `Win32Structure` pointer pinning
    const wmRichCode = generateWin32NamespaceModule(store, "Windows.Win32.UI.WindowsAndMessaging", {
      includeTypes: {
        "Windows.Win32.UI.WindowsAndMessaging": ["LoadCursorW", "WNDCLASSEXW", "WINDOWPOS", "IDC_ARROW", "HWND_TOPMOST"],
      },
    });
    assert.match(wmRichCode, /win32\$\.unwrapWin32WideString\(lpCursorName\)/);
    assert.match(wmRichCode, /class WNDCLASSEXW extends win32\$\.Win32Structure<WNDCLASSEXWFields>/);
    assert.match(wmRichCode, /static _ptrFields_: Readonly<Record<string, win32\$\.Win32PtrFieldKind>> = \{ "lpfnWndProc": "ptr", "lpszMenuName": "utf16", "lpszClassName": "utf16" \};/);
    assert.match(wmRichCode, /get lpszClassName\(\): bigint \| null;/);
    assert.match(wmRichCode, /set lpszClassName\(value: win32\$\.Win32StringArg \| win32\$\.Win32PointerScalar\);/);
    assert.match(wmRichCode, /set hwndInsertAfter\(value: .* \| number \| null\);/);

    const hiDpiCode = generateWin32NamespaceModule(store, "Windows.Win32.UI.HiDpi", {
      includeTypes: {
        "Windows.Win32.UI.HiDpi": ["DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2", "SetProcessDpiAwarenessContext"],
      },
    });
    assert.match(hiDpiCode, /value: DPI_AWARENESS_CONTEXT \| bigint \| number \| null/);

    // `[In, Out]` ANSI `PSTR` (e.g. CreateProcessA lpCommandLine) wraps JS string via `unwrapWin32OutAnsiString`
    const procACode = generateWin32NamespaceModule(store, "Windows.Win32.System.Threading", {
      includeTypes: {
        "Windows.Win32.System.Threading": ["CreateProcessA"],
      },
    });
    assert.match(procACode, /win32\$\.unwrapWin32OutAnsiString\(lpCommandLine\)/);

    // Arch-gated search & nested struct lookup must never poison `#typeCache` with wrong-arch structs (e.g. ARM64/x86 CONTEXT on x64)
    const freshX64 = new Win32MdStore(win32Path!, "x64");
    const ctxMatches = freshX64.search("CONTEXT", { namespaceFilter: "Diagnostics.Debug", includeMembers: false });
    assert.ok(ctxMatches.some((m) => m.fullName === "Windows.Win32.System.Diagnostics.Debug.CONTEXT"));
    const ctxType = freshX64.getType("Windows.Win32.System.Diagnostics.Debug.CONTEXT");
    assert.equal(ctxType?.kind, "struct");
    assert.ok(ctxType.fields.some((f) => f.name === "Rax"), "expected x64 CONTEXT register field Rax after search()");
    assert.equal(ctxType.fields.some((f) => f.name === "X0"), false, "ARM64 register X0 must not leak into x64 CONTEXT");
    const nestedCtx = freshX64.getType("Windows.Win32.System.Diagnostics.Debug.CONTEXT+_Anonymous_e__Union+_Anonymous_e__Struct");
    assert.equal(nestedCtx?.kind, "struct");
    assert.ok(nestedCtx.fields.some((f) => f.name === "Xmm0"), "nested CONTEXT struct must inherit enclosing x64 SupportedArchitecture");
    assert.equal(nestedCtx.fields.some((f) => f.name === "X0"), false, "ARM64 nested register X0 must not leak on x64");

    // `Windows.Win32.System.Com` builtin IUnknown/IDispatch re-exports & cross-namespace derived Win32 COM interfaces
    const comNsCode = generateWin32NamespaceModule(store, "Windows.Win32.System.Com", {
      includeTypes: { "Windows.Win32.System.Com": ["IUnknown", "IDispatch", "IStream"] },
    });
    assert.match(comNsCode, /export const IUnknown:.*= win32\$\.comtypes\.IUnknown;/);
    assert.match(comNsCode, /export const IDispatch:.*= win32\$\.comtypes\.IDispatch;/);
    assert.doesNotMatch(comNsCode, /const win32\$\.comtypes\./);

    // 0.3.0: Cross-namespace sibling type deduplication (`RECT` & `HWND` promoted to `Windows.Win32.Foundation` instead of duplicated inline)
    const dedupDir = mkdtempSync(join(tmpdir(), "node-win32-dedup-"));
    try {
      writeWin32NamespaceModules(store, ["Windows.Win32.Foundation", "Windows.Win32.UI.WindowsAndMessaging"], dedupDir, {
        includeTypes: {
          "Windows.Win32.Foundation": ["CloseHandle"],
          "Windows.Win32.UI.WindowsAndMessaging": ["GetWindowRect"],
        },
      });
      const fndOut = readFileSync(join(dedupDir, "Windows.Win32.Foundation.ts"), "utf8");
      const wmOut = readFileSync(join(dedupDir, "Windows.Win32.UI.WindowsAndMessaging.ts"), "utf8");
      assert.match(fndOut, /export class RECT\b/);
      assert.match(fndOut, /export type HWND\b/);
      assert.doesNotMatch(wmOut, /class RECT\b/);
      assert.match(wmOut, /ns_Windows_Win32_Foundation\$\.RECT/);

      // `ts.transpileDeclaration` (`isolatedDeclarations: true`) emits Win32 `.d.ts` with 0 diagnostics
      for (const sampleWin32 of [code, commCode, audioCode, accCode, comNsCode, fndOut, wmOut]) {
        const decl = ts.transpileDeclaration(sampleWin32, {
          fileName: "Win32Sample.ts",
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, strict: true, isolatedDeclarations: true },
        });
        const errs = (decl.diagnostics ?? []).filter((d) => d.category === ts.DiagnosticCategory.Error);
        assert.equal(errs.length, 0, `expected 0 Win32 isolatedDeclarations diagnostics, got: ${errs.map((e) => e.messageText).join("; ")}`);
      }

      // 0.3.0 Cold-Eye Regressions:
      // - `OpenGL.glBindTexture(target, texture)` collision-free `callOn(target$: ExecutorTarget, target: number, texture: number)`
      // - `DirectShow.IVPConfig` GUID-less base vtable interface (`IVPBaseConfig` emitted with `register: false` preserving 13 base slots)
      // - `MediaFoundation.ID3D12VideoDecoder` unloaded external `TypeRef` base skipped cleanly without undeclared `ID3D12Pageable`
      // - `tsc --strict --noUnusedLocals --noUnusedParameters` 0 errors across edge-case namespaces (`XmlLite`, `BiometricFramework`, `HtmlHelp`, `OpenGL`, `DirectShow`, `MediaFoundation`)
      const win32Import = pathToFileURL(resolve(import.meta.dirname, "../../dist/win32/index.js")).href;
      const win32Dts = resolve(import.meta.dirname, "../../dist/win32/index.d.ts");
      const strictDir = mkdtempSync(join(tmpdir(), "node-win32-strict-"));
      try {
        writeFileSync(join(strictDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");
        const strictFiles = writeWin32NamespaceModules(
          store,
          [
            "Windows.Win32.Foundation",
            "Windows.Win32.Graphics.OpenGL",
            "Windows.Win32.Media.DirectShow",
            "Windows.Win32.Media.MediaFoundation",
            "Windows.Win32.Data.Xml.XmlLite",
            "Windows.Win32.Devices.BiometricFramework",
            "Windows.Win32.Data.HtmlHelp",
            "Windows.Win32.Security.Cryptography.UI",
            "Windows.Win32.Media.Audio.XAudio2",
            "Windows.Win32.System.Mmc",
          ],
          strictDir,
          {
            includeTypes: {
              "Windows.Win32.Foundation": ["CloseHandle"],
              "Windows.Win32.Graphics.OpenGL": ["glBindTexture"],
              "Windows.Win32.Media.DirectShow": ["IVPConfig"],
              "Windows.Win32.Media.MediaFoundation": ["ID3D12VideoDecoder", "MFStartup"],
              "Windows.Win32.Data.Xml.XmlLite": ["CreateXmlReader"],
              "Windows.Win32.Devices.BiometricFramework": ["WinBioOpenSession"],
              "Windows.Win32.Data.HtmlHelp": ["HtmlHelpW"],
              "Windows.Win32.Security.Cryptography.UI": ["CryptUIDlgViewCertificateW", "CRYPTUI_VIEWCERTIFICATE_STRUCTW"],
              "Windows.Win32.Media.Audio.XAudio2": ["IXAudio2", "IXAudio2MasteringVoice", "IXAudio2EngineCallback"],
            },
          },
        );
        const glOut = readFileSync(join(strictDir, "Windows.Win32.Graphics.OpenGL.ts"), "utf8");
        assert.match(glOut, /callOn\(target\$: win32\$\.ctypes\.ExecutorTarget, target: number, texture: number\)/);

        const dsOut = readFileSync(join(strictDir, "Windows.Win32.Media.DirectShow.ts"), "utf8");
        assert.match(dsOut, /const IVPBaseConfig:[\s\S]*?register: false/);
        assert.match(dsOut, /export const IVPConfig:[\s\S]*?extends: IVPBaseConfig/);

        const mfOut = readFileSync(join(strictDir, "Windows.Win32.Media.MediaFoundation.ts"), "utf8");
        assert.doesNotMatch(mfOut, /ID3D12Pageable/);

        // R2-1: Non-`IUnknown` pure C++ virtual classes (`IXAudio2MasteringVoice`, `IXAudio2EngineCallback`) must NOT be emitted as COM interfaces or wrapped in `COMPointer`!
        const xaOut = readFileSync(join(strictDir, "Windows.Win32.Media.Audio.XAudio2.ts"), "utf8");
        assert.doesNotMatch(xaOut, /const IXAudio2MasteringVoice\b/);
        assert.doesNotMatch(xaOut, /const IXAudio2EngineCallback\b/);
        assert.match(xaOut, /CreateMasteringVoice\([^)]*\): Promise<bigint \| null>/);
        assert.match(xaOut, /RegisterForCallbacks\(pCallback: Buffer \| ArrayBufferView \| bigint \| null\)/);

        // R2-3: `Mmc.Node.GetParent(Node$)` must not shadow `typeof Node` in return type (`TS2344`)
        const mmcOut = readFileSync(join(strictDir, "Windows.Win32.System.Mmc.ts"), "utf8");
        assert.match(mmcOut, /GetParent\(Node\$:/);

        const prog = ts.createProgram(strictFiles, {
          target: ts.ScriptTarget.ES2022,
          module: ts.ModuleKind.NodeNext,
          moduleResolution: ts.ModuleResolutionKind.NodeNext,
          lib: ["lib.es2022.d.ts", "lib.esnext.disposable.d.ts"],
          types: [],
          paths: {
            "@node-ctypes/windows/win32": [win32Dts],
          },
          allowImportingTsExtensions: true,
          noEmit: true,
          strict: true,
          noUnusedLocals: true,
          noUnusedParameters: true,
          verbatimModuleSyntax: true,
          skipLibCheck: true,
        });
        const diags = ts.getPreEmitDiagnostics(prog).filter((d) => d.category === ts.DiagnosticCategory.Error);
        assert.equal(
          diags.length,
          0,
          `expected 0 --noUnusedLocals errors on Win32 edge-case modules, got: ${diags.map((d) => `${d.file?.fileName}: ${ts.flattenDiagnosticMessageText(d.messageText, " ")}`).join("; ")}`,
        );

        // Execute DirectShow module at runtime to verify vtable slot count on `IVPConfig` (3 IUnknown + 13 IVPBaseConfig + 2 IVPConfig = 18)
        writeWin32NamespaceModules(store, ["Windows.Win32.Foundation", "Windows.Win32.Media.DirectShow"], strictDir, {
          importFrom: win32Import,
          includeTypes: {
            "Windows.Win32.Foundation": ["CloseHandle"],
            "Windows.Win32.Media.DirectShow": ["IVPConfig"],
          },
        });
        const dsMod = await import(pathToFileURL(join(strictDir, "Windows.Win32.Media.DirectShow.ts")).href);
        assert.equal(dsMod.IVPConfig.allMethods.length, 3 + 13 + 2, "IVPConfig must preserve all 13 IVPBaseConfig base vtable slots");
      } finally {
        rmSync(strictDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(dedupDir, { recursive: true, force: true });
    }

    const d2dSibs = new Set(["Windows.Win32.Graphics.Direct2D", "Windows.Win32.Graphics.Direct2D.Common"]);
    const d2dSinkCode = generateWin32NamespaceModule(store, "Windows.Win32.Graphics.Direct2D", {
      siblingNamespaces: d2dSibs,
      includeTypes: {
        "Windows.Win32.Graphics.Direct2D": ["ID2D1GeometrySink"],
        "Windows.Win32.Graphics.Direct2D.Common": ["ID2D1SimplifiedGeometrySink"],
      },
    });
    assert.doesNotMatch(d2dSinkCode, /(?:interface|const)\s+ns_Windows_Win32_Graphics_Direct2D_Common\$\./);

    // Fixed-size struct arrays (`BITMAPINFO.bmiColors`), 64-bit bitfields (`NET_LUID_LH`), and `UIntPtr` bitfields (`PSAPI_WORKING_SET_BLOCK`)
    const gdiBmpCode = generateWin32NamespaceModule(store, "Windows.Win32.Graphics.Gdi", {
      includeTypes: { "Windows.Win32.Graphics.Gdi": ["BITMAPINFO"] },
    });
    assert.match(gdiBmpCode, /bmiColors: ArrayLike<RGBQUAD> & \{ \[index: number\]: RGBQUAD \};/);

    const ndisCode = generateWin32NamespaceModule(store, "Windows.Win32.NetworkManagement.Ndis", {
      includeTypes: { "Windows.Win32.NetworkManagement.Ndis": ["NET_LUID_LH"] },
    });
    assert.match(ndisCode, /get NetLuidIndex\(\): number;/);
    assert.match(ndisCode, /set NetLuidIndex\(value: number \| bigint\);/);

    const psapiCode = generateWin32NamespaceModule(store, "Windows.Win32.System.ProcessStatus", {
      includeTypes: { "Windows.Win32.System.ProcessStatus": ["PSAPI_WORKING_SET_BLOCK"] },
    });
    assert.match(psapiCode, /\["Protection", win32\$\.ctypes\.c_size_t, 5\]/);

    // Win32 COM `[Out] PWSTR` binds `c_void_p` (`Buffer | ArrayBufferView | bigint | null`) while `[In] PCWSTR` binds `c_wchar_p` (`string | null`)
    const shellComCode = generateWin32NamespaceModule(store, "Windows.Win32.UI.Shell", {
      includeTypes: { "Windows.Win32.UI.Shell": ["IShellLinkW"] },
    });
    assert.match(shellComCode, /\[\["in"\], win32\$\.ctypes\.c_void_p, "pszFile"\]/);
    assert.match(shellComCode, /GetPath\(pszFile: Buffer \| ArrayBufferView \| bigint \| null,/);
    assert.match(shellComCode, /SetPath\(pszFile: string \| null\)/);

    // Path-traversal and ZIP integrity checks (including valid 4-part NuGet version support)
    assert.throws(() => writeWin32NamespaceModules(store, ["../escape"], "out"), /Invalid Win32 namespace/);
    await assert.rejects(() => fetchWin32Metadata({ version: "../../evil" }), /Invalid NuGet package version/);
    const tmp4PartDir = join(tmpdir(), `node-win32-4part-${process.pid}`);
    const ver4Part = "71.0.60.1-preview";
    mkdirSync(join(tmp4PartDir, ver4Part), { recursive: true });
    try {
      writeFileSync(join(tmp4PartDir, ver4Part, "Windows.Win32.winmd"), Buffer.alloc(128, 0x42));
      const ok4 = await fetchWin32Metadata({ version: ver4Part, cacheDir: tmp4PartDir });
      assert.equal(ok4.cached, true);
      assert.equal(ok4.version, ver4Part);
    } finally {
      rmSync(tmp4PartDir, { recursive: true, force: true });
    }

    // Minimal valid vs CRC-corrupted ZIP buffer check for `extractFileFromZip`
    const payload = Buffer.from("BSJB-mock-winmd-payload-bytes-for-zip-crc32-verification");
    const deflated = deflateRawSync(payload);
    const fname = Buffer.from("metadata/Windows.Win32.winmd", "utf8");
    const localHdr = Buffer.alloc(30 + fname.length);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(8, 8); // deflate
    localHdr.writeUInt32LE(crc32(payload) >>> 0, 14);
    localHdr.writeUInt32LE(deflated.length, 18);
    localHdr.writeUInt32LE(payload.length, 22);
    localHdr.writeUInt16LE(fname.length, 26);
    fname.copy(localHdr, 30);
    const cdOffset = localHdr.length + deflated.length;
    const cdHdr = Buffer.alloc(46 + fname.length);
    cdHdr.writeUInt32LE(0x02014b50, 0);
    cdHdr.writeUInt16LE(8, 10);
    cdHdr.writeUInt32LE(crc32(payload) >>> 0, 16);
    cdHdr.writeUInt32LE(deflated.length, 20);
    cdHdr.writeUInt32LE(payload.length, 24);
    cdHdr.writeUInt16LE(fname.length, 28);
    cdHdr.writeUInt32LE(0, 42);
    fname.copy(cdHdr, 46);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdHdr.length, 12);
    eocd.writeUInt32LE(cdOffset, 16);
    const goodZip = Buffer.concat([localHdr, deflated, cdHdr, eocd]);
    assert.deepEqual(extractFileFromZip(goodZip, "Windows.Win32.winmd"), payload);
    const badCrcZip = Buffer.from(goodZip);
    badCrcZip.writeUInt32LE((crc32(payload) ^ 0xffffffff) >>> 0, cdOffset + 16);
    assert.throws(() => extractFileFromZip(badCrcZip, "Windows.Win32.winmd"), /CRC-32/);
  });
});
