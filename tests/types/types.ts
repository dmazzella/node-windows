import type { AwaitAsyncOptions, FetchWin32MetadataOptions, GenerateOptions, GenerateWin32Options, PropertyTypeValue, Win32Arch, Win32MdStore, WinMdStore, WinRTObject, WinRTWeakRef } from "../../dist/index.js";
import {
  asyncOperationPiid,
  boxString,
  boxValue,
  computePiid,
  defaultWin32Arch,
  defaultWin32WinMdPath,
  fetchWin32Metadata,
  generateNamespaceModule,
  generateWin32NamespaceModule,
  getPropertyType,
  PropertyType,
  typedEventHandlerPiid,
  unboxValue,
} from "../../dist/index.js";
import { Ecma335File, TableId } from "../../dist/ecma335/index.js";
import { loadWin32Dll, unwrapWin32Pointer } from "../../dist/win32/index.js";
import { WinRTObject as WinRTObjectSub } from "../../dist/winrt/index.js";

export function typeCheck(store: WinMdStore, win32: Win32MdStore, obj: WinRTObject, opts: GenerateOptions, w32Opts: GenerateWin32Options): string {
  const _a: string = computePiid("b1");
  const _b: string = asyncOperationPiid("b1");
  const _c: string = typedEventHandlerPiid("cinterface(IInspectable)", "cinterface(IInspectable)");
  const _name: string = obj.getRuntimeClassName();
  const _weak: WinRTWeakRef<WinRTObject> = obj.asWeak();
  const _maybeWeak: WinRTWeakRef<WinRTObject> | null = obj.tryAsWeak();
  const _resolved: WinRTObject | null = _weak.resolve();
  const _boxed: WinRTObject | null = boxValue("hello");
  const _boxedStr: WinRTObject = boxString("hi");
  const _propType: PropertyTypeValue | null = getPropertyType(_boxedStr);
  const _unboxed: unknown = unboxValue(_boxed);
  const _asyncOpts: AwaitAsyncOptions = { timeoutMs: 1000, signal: new AbortController().signal };
  const _arch: Win32Arch = defaultWin32Arch();
  const _w32Path: string | null = defaultWin32WinMdPath();
  const _fetchOpts: FetchWin32MetadataOptions = { force: false };
  const _w32Code: string = generateWin32NamespaceModule(win32, "Windows.Win32.System.Threading", w32Opts);
  void [
    _a,
    _b,
    _c,
    _name,
    _weak,
    _maybeWeak,
    _resolved,
    _boxed,
    _boxedStr,
    _propType,
    _unboxed,
    _asyncOpts,
    PropertyType.String,
    _arch,
    _w32Path,
    _fetchOpts,
    fetchWin32Metadata,
    _w32Code,
    Ecma335File,
    TableId.TypeDef,
    loadWin32Dll,
    unwrapWin32Pointer,
    WinRTObjectSub,
  ];
  return generateNamespaceModule(store, "Windows.Media.Ocr", opts);
}
