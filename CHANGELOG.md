# Changelog

All notable changes to `@node-ctypes/windows` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.3.1] - 2026-12-30

### Changed

- Updated `@node-ctypes/comtypes` dependency to `^0.4.5`.

### Fixed

- **Non-blocking libuv IOCP cooperation in `startWin32MessageLoop()`**:
  - Upgraded `startWin32MessageLoop()` (`src/win32/runtime.ts`) onto `@node-ctypes/comtypes` `0.4.5`'s libuv-cooperative message pump so background `node-ctypes` `callAsync` calls, `ThreadSafeFunction` WinRT async completions, filesystem/network I/O, and workers never stall in `MsgWaitForMultipleObjectsEx` while WinUI 3, Win32, and STA COM message bursts continue to drain with near-zero latency.

## [0.3.0] - 2026-12-26

### Added

- **Cross-namespace WinRT / WinUI 3 class inheritance & `[Symbol.hasInstance]` (`instanceof`)**:
  - Generated WinRT runtime classes now extend their nearest projected base class across sibling namespaces (e.g. `Button extends ButtonBase extends ContentControl extends Control extends FrameworkElement extends UIElement extends DependencyObject`), cutting duplicate inherited member code across WinUI 3 projections by ~60% while remaining 100% immune to circular ESM Temporal Dead Zone (`ReferenceError`) via `resolveProjectedBase()` and `flushProjectedBases()`.
  - Added `WinRTObject[Symbol.hasInstance]`, `isWinRTInstanceOf()`, and `static readonly ancestorClassNames` on projected classes so `obj instanceof TargetClass` works across intra- and cross-namespace prototype chains, separately generated projections, and raw `WinRTObject.fromAddress(...)` wrappers (via `defaultInterface` `QueryInterface` probe).
- **Protected `[Composable]` WinRT base classes, value-returning `[Overridable]` virtual methods & `super` base calls**:
  - Extracted `CompositionType.Protected` factories (`WinRTClassDef.protectedComposableFactories`) so protected composable base classes (such as WinUI 3 `Panel`, `Control`, `FrameworkElement`, `UIElement`, and `Selector`) expose `static createComposed(...)` and support direct TypeScript ES6 subclassing (`class CustomPanel extends Panel`) while throwing `TypeError` on direct `new Panel()` instantiation.
  - Generated `[Overridable]` virtual hooks now support non-void return values (`measureOverride`, `arrangeOverride`, `onCreateAutomationPeer`, `goToElementStateCore`, etc.) and delegate `super.<method>(...)` calls directly to the aggregated `innerUnknown` via `borrowOverrideBaseInterface()` and `WinRTAggregate.innerUnknown`.
  - Disambiguated `[Overridable]` virtual hooks whose names collide with public instance events or members (such as WinUI 3 `IControlOverrides::OnKeyDown` vs `UIElement.onKeyDown`) as `on<Event>Override` (`onKeyDownOverride`), preserving all public `UIElement` input/focus event subscriptions on `Control` subclasses.
- **Value-returning & arbitrary-arity WinRT delegates**:
  - Extended WinRT delegate codegen and `createWinRTDelegate()` (`CreateWinRTDelegateOptions`, `writeWinRTOutPointer()`) to support arbitrary parameter counts and non-void `[out, retval]` return types (`CreateDefaultValueCallback`, predicates, scalars, `HSTRING`, `GUID`, structs, `WinRTStruct`, boxed `Object`, `IReference<T>`, and projected classes/interfaces) with `E_POINTER` validation and `{ propagateErrorAsHresult: true }` `HRESULT` error translation.
- **Zero-config project import scanner (`node-windows generate --scan` & `scanProjectImports`)**:
  - Added comment-, string-, template-, and regex-literal-aware TypeScript/JavaScript import scanner `scanProjectImports()` (`ScannedProjectImports`, `ScanProjectOptions`, exported from `@node-ctypes/windows` and `@node-ctypes/windows/codegen`) and CLI flags `--scan <dir>` / `--win32-out <dir>` to automatically discover all imported WinRT and Win32 namespaces, symbols (including `*Fields` / `*Methods` companion types and `import * as ns` member accesses), and target directories directly from project source files.
- **Smart transitive `--only` (`transitiveSignatures`), cross-namespace interface inlining & Win32 sibling deduplication**:
  - WinRT `includeTypes` / `--only` now defaults to `transitiveSignatures: true`, automatically retaining cross-namespace base classes in `siblingNamespaces`, fixed-point covariant output/event-arg chains (`OcrEngine -> OcrResult -> OcrLine -> OcrWord`, `BluetoothLEAdvertisementWatcher -> ... -> BluetoothLEAdvertisement`), and depth-1 input signature types (`UIElementCollection`, `ContentDialogButtonClickEventArgs`), while inlining external non-sibling `COMInterface`s (`IButtonBase`, `IRangeBase`, `IFrameworkElementOverrides`) so standalone/scanned single-namespace modules always expose inherited members (`Button.onClick`, `Slider.value`, `Panel.measureOverride`).
  - Win32 `writeWin32NamespaceModules` / `generateWin32NamespaceModule` now automatically retains transitive `[Out]` COM interfaces within generated namespaces (`IUIAutomation -> IUIAutomationElement`, `ID2D1Factory -> ID2D1RenderTarget`, `IWICImagingFactory -> IWICBitmap`) and promotes shared cross-namespace structs, enums, typedefs, and base COM interfaces into filtered sibling modules (`RECT` and `HWND` exported once from `Windows.Win32.Foundation`).
- **Fast `--isolatedDeclarations` TypeScript output & single-pass `--js` emitter**:
  - Annotated all generated WinRT and Win32 exports (`COMInterface`, enums, constants, `WINFUNCTYPE`/`CFUNCTYPE` delegates, struct statics) for full TypeScript `--isolatedDeclarations` and `--noUnusedLocals` compliance (emitting type-only `import type * as` for type-only sibling imports and zero-runtime-cost `type` unions for internal inlined enums).
  - Upgraded `node-windows generate --js` to emit `.js` + `.d.ts` in a single fast pass via `ts.transpileModule` + `ts.transpileDeclaration` without `ts.createProgram` full-project typechecking or requiring `@types/node`.
- **Node.js 24+ CommonJS `require(esm)` parity & `version` export**:
  - Added `"default"` export conditions across all package subpaths in `package.json` and exported `version = "0.3.0"` from `@node-ctypes/windows`.
  - Extended `defaultWin32WinMdPath()` to also check `NODE_WINDOWS_WIN32_WINMD` and workspace-local `.cache/winmd/<ver>/Windows.Win32.winmd`.

### Deprecated

- Unified `createTypedEventHandler()` and `createDelegateHandler()` onto `createWinRTDelegate()` and marked both `@deprecated` in favor of `createWinRTDelegate()`.

### Fixed

- **Win32 & WinRT full-SDK ABI and codegen hardening**:
  - Excluded non-`IUnknown` pure C++ virtual classes (`IXAudio2Voice`, `ID3DInclude`, `ID3D11ShaderReflection*`, etc.) from `COMInterface` emission and `COMPointer` wrapping (unwrapping `[Out]` pointers as raw `bigint | null` without bogus `+3` `IUnknown` slot shifts or `Release()` crashes), preserved GUID-less `IUnknown`-derived base COM vtables (`DirectShow.IVPBaseConfig` / `IVPBaseNotify` with `register: false`), and gracefully handled unloaded external `TypeRef` COM bases (`MediaFoundation.ID3D12Video*`).
  - Added collision-free `callOn(target$, ...)` parameter naming for functions with a `target` parameter (`OpenGL.glBindTexture`), disambiguated COM method parameters shadowing `typeof <Interface>` return types (`Mmc.Node`), emitted `_align_` and `_size$` on non-union `ExplicitLayout` Win32 structs, and achieved **0** diagnostics across all 438 WinRT/WinUI 3 and all 324 Win32 namespaces under `tsc --strict --noUnusedLocals --noUnusedParameters --verbatimModuleSyntax --isolatedDeclarations`.
  - Enabled polymorphic `instanceof` downcasts from projected base-class wrappers (`uiElement instanceof Button`) while isolating user ES6 subclasses via `Object.hasOwn`, resolved `asWeak().resolve()` on ES6 subclasses of `[Composable]` classes against the nearest projected WinRT base wrapper without re-invoking `createComposed`, and prevented runtime subclassing of sealed/non-composable WinRT classes.
- **Leak-safe `[out, retval]` pointer writing, synchronous `timeoutMs` handling & aggregated `super` lifecycle**: `writeWinRTOutPointer()` now releases owned `COMPointer`s cleanly when `outAddr` is `0n` (`E_POINTER`) or on write failure, `awaitWinRT*` evaluates `timeoutMs` deadlines from call entry without falling through to `put_Completed` on synchronous expiry, `createWinRTAggregate` re-verifies `refCount === 0` before microtask teardown (preventing resurrection races) and stabilizes `refCount === 0` during `forwardSlotToInner` `QueryInterface` calls, and `WinRTObject.dispose()` retains `#aggregate` while external COM holders keep `innerUnknown` alive.
- **TypeScript `TS2358` control-flow narrowing on non-union struct parameters**: widened intermediate `instanceof` fallback checks in generated WinRT struct marshaling so methods typed directly with a `Structure` parameter compile cleanly under `tsc --strict`.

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
