import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { defaultWin32WinMdPath, generateWin32NamespaceModule, Win32MdStore } from "../../dist/index.js";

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

  it("generates tree-shaken Win32 TypeScript with transitive dependencies, callOn, delegates, bitfields, PROPERTYKEY, and high-level COMMETHODs", () => {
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
    assert.match(code, /export const WNDENUMPROC = win32\$\.ctypes\.WINFUNCTYPE\(/);
    assert.match(code, /export const SYSTEM_METRICS_INDEX = Object\.freeze\(/);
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
    assert.match(audioCode, /export const PKEY_AudioEndpoint_FormFactor: win32\$\.Win32PropertyKey = Object\.freeze\(/);

    // High-level COM generation (COMMETHOD, propget, BSTR, VARIANT, CoClass)
    const accCode = generateWin32NamespaceModule(store, "Windows.Win32.UI.Accessibility", {
      includeTypes: {
        "Windows.Win32.UI.Accessibility": ["CUIAutomation8", "IUIAutomation", "IUIAutomationElement"],
      },
    });
    assert.match(accCode, /export const CUIAutomation8: win32\$\.comtypes\.CoClass/);
    assert.match(accCode, /readonly CurrentName: string;/);
    assert.match(accCode, /win32\$\.comtypes\.COMMETHOD\(\["propget"\], win32\$\.comtypes\.HRESULT, "CurrentName"/);
    assert.match(accCode, /win32\$\.comtypes\.VARIANT/);
  });
});
