# Changelog

All notable changes to `@node-ctypes/windows` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] - 2026-12-26

### Changed

- Updated `@node-ctypes/comtypes` dependency to `^0.4.4`.

## [0.2.0] - 2026-12-25

### Added

- **Cross-namespace `.winmd` symbol search (`node-windows search`)**:
  - Added architecture-filtered `.search(query, options?)` to `WinMdStore` (`WinRTSearchMatch`) and `Win32MdStore` (`Win32SearchMatch`), plus `npx node-windows search <symbol...> [--win32] [--winapp] [--winmd <path>] [--arch <x64|x86|arm64>] [--filter <nsSubstring>]` (searching both System32 WinRT metadata and cached `Windows.Win32.winmd` automatically when invoked without `--win32` or `--winapp`).
- **Intra-namespace WinRT / WinUI 3 class inheritance**:
  - Generated WinRT runtime classes now emit their natural intra-namespace `extends` hierarchy in topological order (e.g. `class Button extends ContentControl extends Control`, `class StackPanel extends Panel`, `class FrameworkElement extends UIElement extends DependencyObject`), backed by `borrowWinRTInterface()` for zero-allocation ancestor interface borrowing and automatic cross-namespace `--only` (`includeTypes`) ancestor interface retention.
- **Direct collection methods on WinRT runtime classes & `WinRTMap`**:
  - Runtime classes implementing `IVector<T>`, `IVectorView<T>`, `IMap<K, V>`, `IMapView<K, V>`, or `IIterable<T>` (such as WinUI 3 `UIElementCollection`, `PropertySet`, and `ResourceDictionary`) now directly expose `.append()`, `.clear()`, `.size`, `.getAt()`, `.setAt()`, `.insertAt()`, `.removeAt()`, `.removeAtEnd()`, `.toArray()`, `.asVector()`, `.insert()`, `.lookup()`, `.hasKey()`, `.remove()`, `.toMap()`, `.asMap()`, and lazy `for...of` iteration (`iterateVectorView`, `iterateMapView`, `iterateIterable`).
  - Exported `WinRTMap`, `wrapMap()`, and `WrapCollectionOptions` (`{ iid, addRef }`), taught `wrapVector()` and `wrapMap()` to safely borrow `WinRTObject`, `COMPointer`, and `MarshalledWinRTPointer` inputs without double-releasing COM references (with partial-failure cleanup on element/entry iteration errors), and ensured `iterateVectorView()`, `iterateIterable()`, and `iterateMapView()` adopt COM ownership eagerly before the first `.next()` call.
- **Auto-boxing for `Object` (`IInspectable*`) and `IReference<T>` (`Nullable<T>`)**:
  - Generated setters and parameters typed as `System.Object` or `Windows.Foundation.IReference<T>` now accept plain JavaScript primitives, `Date`, `GUID`, enums, structs, and `null` directly (`WinRTBoxableInput`, `T | null`) via `marshalInspectableArg()` and `marshalReferenceArg()` (`MarshalReferenceOptions`, `MarshalledWinRTPointer`), releasing temporary boxed COM wrappers automatically after each native call.
  - Added `boxChar16()` and `boxCustomReference()` implementing the complete 45-slot `IPropertyValue` + `IReference<T>` ABI vtable for `DateTime`, `TimeSpan`, full 64-bit `bigint` (`Int64`, `UInt64`, `IntPtr`, `UIntPtr` via `{ boxBigInt: true }`), and arbitrary WinRT enums and structs.
- **Trailing `WinRTAsyncCallOptions` (`{ timeoutMs, signal }`) on generated `*Async` methods**:
  - Every generated WinRT `*Async` method now accepts an optional trailing `options?: WinRTAsyncCallOptions` argument for cooperative `AbortSignal` cancellation (`IAsyncInfo::Cancel()`) and per-call deadlines, including deadlines exceeding `2^31 - 1` ms via timer chaining.
- **Arbitrary WinRT delegate marshaling (`createWinRTDelegate`) & `WinRTStruct`**:
  - Added `createWinRTDelegate()` (`WinRTDelegateSpec`) to wrap plain JavaScript callbacks into cached free-threaded (`IAgileObject` + FTM) COM delegates with full ABI parameter marshaling (`HSTRING`, `WinRTObject`, `GUID`, by-value structs, booleans, scalars) across `on<Event>()` subscriptions and delegate method parameters.
  - Added `WinRTStruct` base class with `keptObjects`-backed `HSTRING` field ownership (`adoptOut`, `copyToOut`, `cloneAs`, `FinalizationRegistry`) and `duplicateHString()` so WinRT structs containing strings never leak or dangle across `[out]` calls, `IReference<T>` boxing, copies, mirror mode (`NODE_CTYPES_NO_EXTERNAL_BUFFERS=1`), and array views.
- **Automatic V8 GC lifetime pinning in Win32 structs & unions (`Win32Structure`, `Win32Union`)**:
  - Generated Win32 structs and unions now inherit from `Win32Structure` and `Win32Union`, wiring pointer/string/callback field writers directly into `node-ctypes`'s root-`ArrayBuffer` `keptObjects` table across direct construction, `from_buffer`, `from_buffer_copy`, `from_address`, `.array()`, user subclasses, and `NODE_CTYPES_NO_EXTERNAL_BUFFERS=1` mirror mode (keeping JS strings, multi-NUL filter strings, `Buffer`s, `TypedArray`s, nested structs, and `WINFUNCTYPE` callbacks alive for the struct's lifetime).
- **Win32 `MAKEINTRESOURCE`, string buffer helpers & negative pseudo-handle ergonomics**:
  - Added `Win32StringArg`, `Win32PointerScalar`, `Win32CallbackArg`, `unwrapWin32WideString()`, `unwrapWin32AnsiString()`, and `unwrapWin32OutAnsiString()`, allowing integer resource IDs (`LoadCursorW(null, IDC_ARROW)`), `Buffer`s, and JS strings on `PWSTR`/`PCWSTR`/`PSTR`/`PCSTR` parameters, and accepting negative `number` constants (`DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4`, `INVALID_HANDLE_VALUE = -1`, `HWND_TOPMOST = -1`) directly on handle/`IntPtr` parameters and struct fields without manual unsigned `BigInt` casting.
- **Dedicated COM STA thread executor (`createStaExecutor`)**:
  - Added `createStaExecutor()` (`StaExecutor`, `StaExecutorOptions`) spawning a dedicated OS worker thread pre-initialized with `CoInitializeEx(NULL, COINIT_APARTMENTTHREADED)` and draining in-flight calls before `CoUninitialize()` on `close()`, ready for `Fn.callOn(sta, ...)` modal Shell/Win32/COM operations.
- **Complete ECMA-335 table row type exports**:
  - Exported `ClassLayoutRow`, `ConstantRow`, `CustomAttributeRow`, `EventMapRow`, `EventRow`, `FieldLayoutRow`, `GenericParamRow`, `ImplMapRow`, `MemberRefRow`, `MethodSemanticsRow`, `ModuleRefRow`, `NestedClassRow`, `PropertyMapRow`, `PropertyRow`, `TypeSpecRow`, and `TableIdValue` from `@node-ctypes/windows` and `@node-ctypes/windows/ecma335`.

### Changed

- **No artificial 30-second default timeout on WinRT `*Async` calls**: `AwaitAsyncOptions.timeoutMs` now defaults to `0` (wait until settled or aborted) so interactive operations (`ContentDialog.showAsync()`, `FileOpenPicker`, Windows Hello prompts) never time out prematurely while waiting for user input.
- **Bundler tree-shaking (`/* @__PURE__ */`)**: annotated all generated WinRT and Win32 enums, `COMInterface(...)` declarations, `GUID` and `PROPERTYKEY` constants, callback factories, and `CoClass` descriptors with `/* @__PURE__ */` for dead-code elimination in esbuild, Rollup, Rolldown, and Webpack (~25–50% smaller bundled modules).
- **CLI `--winmd` resolution**: passing `--winmd <path>` on Windows now merges with `defaultWinMdPaths()` (`C:\Windows\System32\WinMetadata`) so component and third-party `.winmd` files automatically resolve `Windows.Foundation.*` system types.
- Updated `node-ctypes` dependency to `^2.20.0`.

### Fixed

- **COM aggregation (`composeWinRTClass` / `createWinRTAggregate` / `prepareWinRTSubclass`) lifetime, V8 GC safety & partial override forwarding**: held a self-clearing strong reference while external COM consumers retain references beyond the JS wrapper (including after `composed.instance.dispose()`), deferred releasing `innerUnk` until final teardown (`refCount === 0`), and automatically forwarded unoverridden vtable slots on partially-overridden `[OverridableAttribute]` interfaces (e.g. `IFrameworkElementOverrides`, `IControlOverrides`) to `innerUnknown` instead of returning a no-op `S_OK`.
- **Top-level `await` event-loop keep-alive**: `awaitWinRT*` now maintains a ref'd keep-alive handle while pending so standalone scripts using top-level `await` on WinRT async methods with no other active libuv handles never exit early with exit code 13.
- **Win32 COM `IUnknown` / `IDispatch` & cross-namespace derived interfaces**: removed duplicate `IUnknown` method declarations on `Windows.Win32.System.Com.IUnknown`, skipped redundant `IDispatch` vtable re-declarations, imported cross-namespace Win32 COM base interfaces instead of falling back to `IUnknown` (preventing vtable slot shifts), and emitted asymmetric `get`/`set` TypeScript accessors when `propget` and `propput` value types differ.
- **Win32 & WinRT ABI accuracy**: fixed WinRT `FillArray` (`[Out]` array) `[c_uint32, c_void_p]` ABI parameter expansion, topologically sorted intra-namespace WinRT structs (`Windows.Foundation.Numerics`) and used 1-byte `c_bool` for WinRT `Boolean` struct fields, resolved struct/enum/nested Win32 `fixedArray` element types instead of degrading to `c_uint8`, supported 64-bit (`Int64`/`UInt64`/`IntPtr`/`UIntPtr`) Win32 `[NativeBitfield]` backing fields, inherited `[SupportedArchitecture]` masks on nested anonymous Win32 structs/unions, enforced 2-byte UTF-16LE NUL termination in `unwrapWin32WideString` (preventing `Buffer` slab pool over-reads) and UTF-8 marshaling in `unwrapWin32OutAnsiString`, guarded `WinRTObject` construction against `COMPointer` coercion to `0n`, and added `E_POINTER` / `E_OUTOFMEMORY` guards to custom `implementWinRT()` `IInspectable` thunks.
- **Actionable `.winmd` diagnostics**: `WinMdStore.typeSignature()` now throws a descriptive error naming the missing namespace/type and suggesting `--winapp` or `--winmd <path>` when a referenced `.winmd` is not loaded.

### Security

- **Hardened `fetchWin32Metadata` NuGet downloader & ZIP extractor**: restricted `version` to valid SemVer/NuGet characters to prevent URL injection and cache path traversal, validated ZIP Central Directory and local header bounds, enforced `maxOutputLength` on `inflateRawSync` (zip-bomb mitigation), verified CRC-32 checksums, and extracted via atomic `.tmp` write + rename.
- **Hardened `Ecma335File` `.winmd` binary parser**: added strict bounds checks on DOS/PE headers, CLI metadata stream `offset + size` slices, `#Blob` heap reads, compressed unsigned integers (`0xC0` mask), and recursive `SigType` decoding depth (`MAX_SIG_DEPTH = 64`).

## [0.1.2] - 2026-12-22

### Changed

- Updated `node-ctypes` dependency to `^2.19.0` and `@node-ctypes/comtypes` dependency to `^0.4.2`.

## [0.1.1] - 2026-12-14

### Changed

- Updated `node-ctypes` dependency to `^2.18.2` and `@node-ctypes/comtypes` dependency to `^0.4.1`.

## [0.1.0] - 2026-12-03

### Added

- **Unified Windows projection & `.winmd` code generator (`@node-ctypes/windows`)**:
  - Domain-oriented modular architecture (`src/ecma335/`, `src/win32/`, `src/winrt/`, `src/cli/`) with subpath exports (`@node-ctypes/windows`, `/win32`, `/winrt`, `/ecma335`, `/metadata`, `/codegen`) and CLI `node-windows`.
  - Built on `node-ctypes@^2.16.0` and `@node-ctypes/comtypes@^0.4.0`.
- **Win32 `.winmd` (`Microsoft.Windows.SDK.Win32Metadata` / `Windows.Win32.winmd`) reader, code generator & CLI**:
  - Extended `Ecma335File` with `ClassLayout`, `FieldLayout`, `ModuleRef`, `ImplMap`, `NestedClass`, `BlobReader` numeric readers, `SigType.fixedArray` (exact C fixed-array sizes), and `SigType.fnPtr`.
  - Added `Win32MdStore`, `defaultWin32WinMdPath()`, `defaultWin32Arch()`, `Win32ArchFlag`, and pure-Node `fetchWin32Metadata()` (NuGet fetch + `node:zlib` ZIP extraction, zero external tools) supporting architecture-aware filtering (`x64` / `x86` / `arm64`), `Apis` P/Invoke functions (`SetLastError`, calling conventions, filtering out `FORCEINLINE`), `[NativeTypedef]` wrappers, sequential/explicit structs & unions, `[NativeBitfield]` struct bitfields (`DCB`), nested structs/unions, fixed arrays, constants (`GUID`, `PROPERTYKEY`/`DEVPROPKEY`, strings, numbers, bigints), enums, typed callbacks/delegates (`WINFUNCTYPE`/`CFUNCTYPE`), COM CoClasses (`CUIAutomation8`, `FileOpenDialog`, `ShellLink`, ...), and Win32 COM interfaces with `[RetVal]` / `[ComOutPtr]` / `[NativeArrayInfo]` / `[MemorySize]` parameter metadata.
  - Added `generateWin32NamespaceModule()`, `writeWin32NamespaceModules()`, `loadWin32Dll()`, `unwrapWin32Pointer()`, and `implementCOM()` emitting lazy Win32 P/Invoke functions with sync (`Fn(...)`), libuv threadpool (`await Fn.async(...)`), and dedicated `Executor` (`await Fn.callOn(target, ...)`) entry points, typed `WINFUNCTYPE`/`CFUNCTYPE` callbacks, **high-level COM interfaces** (`comtypes.COMMETHOD` with `[out]`/`[retval]` unwrapping, `propget`/`propput` accessors, `BSTR`, `VARIANT`, `SAFEARRAY`, `REFGUID`, `lazy()` interface pointers, `CoClass` descriptors, and MSVC `sret` struct returns via `@node-ctypes/comtypes@0.4.0`), plus `--only` transitive dependency closure.
  - Added `node-windows fetch-win32` and `--win32` / `--arch <x64|x86|arm64>` CLI support (auto-enabled for `Windows.Win32.*` targets).
- **WinRT & Windows App SDK runtime and code generator**:
  - Zero-dependency ECMA-335 `.winmd` reader (`WinMdStore`), WinRT UUIDv5 PIID calculator (`computePiid`), TypeScript code generator (`--winapp`, `--only`, `--js`), event-driven WinRT async/events/collections (`WinRTVector`, `readMapView`, `readReference`), native ES6 subclassing for composable WinRT classes (`createWinRTAggregate` / `prepareWinRTSubclass`), and `bootstrapWindowsAppRuntime()` (Windows 11 Dynamic Dependencies without `Bootstrap.dll`).
  - **WinRT `PropertyValue` boxing & unboxing**: `PropertyType`, `IPropertyValue`, `IPropertyValueStatics`, `boxValue()`, `unboxValue()`, `getPropertyType()`, `dateToWinRTDateTime()`, `winRTDateTimeToDate()`, and all 17 typed `box*` helpers.
  - **WinRT weak references**: `WinRTWeakRef`, `WinRTObject.asWeak()`, and `WinRTObject.tryAsWeak()` built on `@node-ctypes/comtypes` 0.4.0's `IWeakReference` / `IWeakReferenceSource`.
  - **Cooperative `AbortSignal` cancellation & `IRestrictedErrorInfo`**: `signal?: AbortSignal` on all `awaitWinRT*` helpers, `GetResults()`-first rich error propagation, and Free-Threaded Marshaler (`enableFreeThreadedMarshaler()`) on agile WinRT delegates.
  - **Custom WinRT interface implementation (`implementWinRT()`, `TrustLevel`)**: implement `IInspectable`-based WinRT interfaces in TypeScript with automatic `GetIids`, `GetRuntimeClassName`, `GetTrustLevel`, `IAgileObject`, Free-Threaded Marshaler, and `IWeakReferenceSource`.
  - **Win32 DPI & message-pump helpers** (`enablePerMonitorDpiAwareness`, `getWindowDpiScale`, `pumpWin32Messages`, `waitAndPumpWin32Messages`, `startWin32MessageLoop`).
- **Documentation & examples**:
  - Modular guides, TypeDoc site, and 10 runnable TypeScript examples organized under `examples/win32/`, `examples/winrt/`, and `examples/winui3/` with `npm run examples:gen`.
