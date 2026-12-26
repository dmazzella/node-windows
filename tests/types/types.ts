import type {
  AwaitAsyncOptions,
  CreateWinRTDelegateOptions,
  FetchWin32MetadataOptions,
  GenerateOptions,
  GenerateWin32Options,
  ImplementCOMOptions,
  ImplementWinRTOptions,
  MarshalReferenceOptions,
  PropertyTypeValue,
  ScannedProjectImports,
  ScanProjectOptions,
  StaExecutor,
  StaExecutorOptions,
  TrustLevelValue,
  Win32Arch,
  Win32Bitfield,
  Win32CallbackArg,
  Win32MdStore,
  Win32PointerScalar,
  Win32PropertyKey,
  Win32PtrFieldKind,
  Win32SearchMatch,
  Win32StringArg,
  WinMdStore,
  WinRTAsyncCallOptions,
  WinRTBoxableInput,
  WinRTImplementation,
  WinRTMap,
  WinRTObject,
  WinRTSearchMatch,
  WinRTWeakRef,
  WrapCollectionOptions,
} from "../../dist/index.js";
import {
  asyncOperationPiid,
  borrowOverrideBaseInterface,
  borrowWinRTInterface,
  boxChar16,
  boxCustomReference,
  boxString,
  boxValue,
  computePiid,
  createStaExecutor,
  createWinRTDelegate,
  defaultWin32Arch,
  defaultWin32WinMdPath,
  fetchWin32Metadata,
  flushProjectedBases,
  generateNamespaceModule,
  generateWin32NamespaceModule,
  getPropertyType,
  implementCOM,
  implementWinRT,
  isWinRTInstanceOf,
  iterateIterable,
  iterateMapView,
  iterateVectorView,
  mapPiid,
  mapViewPiid,
  marshalInspectableArg,
  marshalReferenceArg,
  PropertyType,
  referencePiid,
  resolveProjectedBase,
  scanProjectImports,
  TrustLevel,
  typedEventHandlerPiid,
  unboxValue,
  unwrapWin32AnsiString,
  unwrapWin32OutAnsiString,
  unwrapWin32WideString,
  vectorPiid,
  version,
  Win32Structure,
  Win32Union,
  WinRTStruct,
  wrapMap,
  wrapVector,
  writeWinRTOutPointer,
} from "../../dist/index.js";
import type {
  ConstantRow,
  EventMapRow,
  EventRow,
  FieldRow,
  GenericParamRow,
  InterfaceImplRow,
  MemberRefRow,
  MethodDefRow,
  MethodSemanticsRow,
  ParamRow,
  PropertyMapRow,
  PropertyRow,
  TableIdValue,
  TypeRefRow,
  TypeSpecRow,
} from "../../dist/ecma335/index.js";
import type { FieldRow as MetaFieldRow, TableIdValue as MetaTableIdValue } from "../../dist/metadata/index.js";
import { Ecma335File, TableId } from "../../dist/ecma335/index.js";
import { loadWin32Dll, unwrapWin32Pointer } from "../../dist/win32/index.js";
import { WinRTObject as WinRTObjectSub } from "../../dist/winrt/index.js";
import {
  generateNamespaceModule as genWinRTFromSub,
  generateWin32NamespaceModule as genWin32FromSub,
  scanProjectImports as scanFromSub,
  type ScannedProjectImports as ScannedFromSub,
  type ScanProjectOptions as ScanOptsFromSub,
} from "../../dist/codegen/index.js";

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
  const _comOpts: ImplementCOMOptions = { threading: "free", agile: true };
  const _winrtOpts: ImplementWinRTOptions = { className: "Test", trustLevel: TrustLevel.BaseTrust };
  const _tl: TrustLevelValue = TrustLevel.FullTrust;
  const _cbArg: Win32CallbackArg = null;
  const _bf: Win32Bitfield | null = null;
  const _pk: Win32PropertyKey | null = null;
  const _impl: WinRTImplementation | null = null;
  const _callOpts: WinRTAsyncCallOptions = { timeoutMs: 0 };
  const _boxIn: WinRTBoxableInput = "auto";
  const _wrapOpts: WrapCollectionOptions = { addRef: true };
  const _rtMatches: WinRTSearchMatch[] = store.search("OcrEngine");
  const _w32Matches: Win32SearchMatch[] = win32.search("LoadLibraryExW");
  const _staOpts: StaExecutorOptions = { name: "test-sta" };
  const _sta: StaExecutor | null = null;
  const _strArg: Win32StringArg = 32512;
  const _ptrScalar: Win32PointerScalar | null = null;
  const _ptrKind: Win32PtrFieldKind = "utf16";
  const _mapRef: WinRTMap<string, unknown> | null = null;
  const _mRefOpts: MarshalReferenceOptions = { boxBigInt: true };
  const _tidVal: TableIdValue = TableId.TypeDef;
  const _metaTid: MetaTableIdValue = _tidVal;
  const _ecmaRows: [
    ConstantRow?,
    EventMapRow?,
    EventRow?,
    FieldRow?,
    MetaFieldRow?,
    GenericParamRow?,
    InterfaceImplRow?,
    MemberRefRow?,
    MethodDefRow?,
    MethodSemanticsRow?,
    ParamRow?,
    PropertyMapRow?,
    PropertyRow?,
    TypeRefRow?,
    TypeSpecRow?,
  ] = [];
  const _ver: string = version;
  const _delOpts: CreateWinRTDelegateOptions = { propagateErrorAsHresult: true };
  const _genOptsTrans: GenerateOptions = { transitiveSignatures: true };
  const _w32OptsTrans: GenerateWin32Options = { transitiveSignatures: true };
  const _scanOpts: ScanProjectOptions = { allowCustomNamespaces: false };
  const _scanOptsSub: ScanOptsFromSub = _scanOpts;
  const _scanned: ScannedProjectImports | null = null;
  const _scannedSub: ScannedFromSub | null = _scanned;
  const _isInst: boolean = isWinRTInstanceOf(obj, WinRTObjectSub);
  flushProjectedBases();
  void [
    _ver,
    _delOpts,
    _genOptsTrans,
    _w32OptsTrans,
    _scanOpts,
    _scanOptsSub,
    _scanned,
    _scannedSub,
    _isInst,
    borrowOverrideBaseInterface,
    resolveProjectedBase,
    scanProjectImports,
    scanFromSub,
    genWinRTFromSub,
    genWin32FromSub,
    writeWinRTOutPointer,
    _mRefOpts,
    _metaTid,
    _ecmaRows,
    createWinRTDelegate,
    WinRTStruct,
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
    unwrapWin32WideString,
    unwrapWin32AnsiString,
    unwrapWin32OutAnsiString,
    Win32Structure,
    Win32Union,
    createStaExecutor,
    WinRTObjectSub,
    borrowWinRTInterface,
    boxChar16,
    boxCustomReference,
    marshalInspectableArg,
    marshalReferenceArg,
    vectorPiid,
    referencePiid,
    mapPiid,
    mapViewPiid,
    wrapVector,
    wrapMap,
    iterateIterable,
    iterateMapView,
    iterateVectorView,
    implementCOM,
    implementWinRT,
    _comOpts,
    _winrtOpts,
    _tl,
    _cbArg,
    _bf,
    _pk,
    _impl,
    _callOpts,
    _boxIn,
    _wrapOpts,
    _rtMatches,
    _w32Matches,
    _staOpts,
    _sta,
    _strArg,
    _ptrScalar,
    _ptrKind,
    _mapRef,
  ];
  return generateNamespaceModule(store, "Windows.Media.Ocr", opts);
}
