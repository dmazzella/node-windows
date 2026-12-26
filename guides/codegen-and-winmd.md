---
title: Code generation and WinMD metadata
---

# Code generation and WinMD metadata

## Zero-dependency ECMA-335 `.winmd` reader

`WinMdStore` parses PE/COFF ECMA-335 metadata tables directly in JavaScript (`Ecma335File`) with zero native dependencies:

- By default on Windows, `defaultWinMdPaths()` loads `C:\Windows\System32\WinMetadata\*.winmd`, which is present on every Windows 10 and Windows 11 installation without needing the Windows SDK.
- Pass `--winmd <file-or-dir>` (repeatable) to load the unified `Windows.winmd` or third-party `.winmd` files.
- Pass `--winapp` to automatically attach the installed Windows App Runtime (`Microsoft.WindowsAppRuntime.*`) via `bootstrapWindowsAppRuntime()` and include its `.winmd` directory (`Microsoft.UI.Xaml.winmd`, `Microsoft.UI.winmd`, `Microsoft.Windows.AI.*.winmd`, ...).

```typescript
import { WinMdStore, generateNamespaceModule } from "@node-ctypes/windows";

const store = new WinMdStore();
console.log(store.listNamespaces().filter((ns) => ns.startsWith("Windows.Media")));
const tsSource = generateNamespaceModule(store, "Windows.Media.Ocr");
```

## Exact WinRT PIID computation

WinRT identifies parameterized generic interfaces and delegates (`IAsyncOperation<T>`, `IAsyncOperationCompletedHandler<T>`, `IVectorView<T>`, `TypedEventHandler<TSender, TArgs>`, `IIterable<IKeyValuePair<K, V>>`, ...) by computing a deterministic **UUIDv5 (SHA-1)** over the canonical WinRT signature string under Microsoft's fixed WinRT namespace UUID (`{11f47ad5-7b73-42c0-abae-878b1e16adee}`).

`computePiid(signature)` (memoized) and convenience helpers (`asyncOperationPiid`, `asyncOperationCompletedHandlerPiid`, `vectorPiid`, `vectorViewPiid`, `referencePiid`, `mapPiid`, `mapViewPiid`, `typedEventHandlerPiid`, `eventHandlerPiid`, `iterablePiid`, `mapIterablePiid`, ...) implement this specification identically to `windows-rs` and `PyWinRT`.

## Searching symbols across `.winmd` metadata

Use `npx node-windows search <symbol...>` (or `store.search(query)` programmatically) to locate classes, interfaces, methods, enums, or Win32 functions/constants without knowing their namespace up front:

```sh
npx node-windows search OcrEngine
npx node-windows search ContentDialog --winapp
npx node-windows search LoadLibraryExW FreeLibrary --win32
```

## Zero-config project scanning (`--scan`) and smart tree-shaking (`--only`)

Instead of maintaining namespace and `--only` symbol lists by hand, pass `--scan <dir>` (repeatable, or call `scanProjectImports(dirs)` programmatically) to automatically discover every WinRT and Win32 namespace, symbol, and relative output directory imported across your `.ts`/`.js` files (skipping comments, strings, regex literals, `node_modules`, and previously generated files):

```sh
npx node-windows generate --scan src --winapp
```

You can also pass `--only <Namespace:Type1,Type2,...>` explicitly (`includeTypes` in `GenerateOptions`). By default (`transitiveSignatures: true`), `--only` and `--scan` automatically retain:

- All intra- and cross-namespace base classes across `siblingNamespaces` (so `Button` retains `ButtonBase -> ContentControl -> Control -> FrameworkElement -> UIElement -> DependencyObject`), and
- Depth-1 method, property, and event signature types (so requesting `StackPanel` or `ContentDialog` automatically types `panel.children` as `UIElementCollection | null` and `dlg.onPrimaryButtonClick` with `ContentDialogButtonClickEventArgs | null` instead of `WinRTObject`).

Pass `{ transitiveSignatures: false }` in `GenerateOptions` when you want strict zero-expansion minimal allowlists.

```sh
npx node-windows generate Microsoft.UI.Xaml Microsoft.UI.Xaml.Controls \
  --winapp \
  --only Microsoft.UI.Xaml:Application,Window \
  --only Microsoft.UI.Xaml.Controls:StackPanel,Button,TextBlock,Slider \
  --out src/winrt
```

All generated TypeScript modules (WinRT and Win32) are 100% `--isolatedDeclarations` and `--noUnusedLocals` compliant, enabling single-pass `--js` (`.js` + `.d.ts`) emission in milliseconds via `ts.transpileDeclaration` without requiring `@types/node`.

## Generated TypeScript mappings

| WinRT construct                                          | Generated TypeScript                                                                                                                                                                                                                     |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enum`                                                   | Tree-shakeable (`/* @__PURE__ */`) frozen const object + union type (or zero-runtime-cost union `type` when inlined internally)                                                                                                          |
| `struct`                                                 | `WinRTStruct` (`node-ctypes` `Structure` subclass with `keptObjects`-backed `HSTRING` lifetime pinning) + `FooFields` plain-object interface                                                                                             |
| `interface`                                              | Tree-shakeable (`/* @__PURE__ */`) `COMInterface` declaration extending `IInspectable` with explicit `InterfaceDef<...$Methods, ...$SyncMethods>` annotations                                                                            |
| `runtimeclass`                                           | Intra- and cross-namespace TS class hierarchy (`Button -> ButtonBase -> ContentControl -> Control -> FrameworkElement -> UIElement -> DependencyObject`, cycle-safe via `resolveProjectedBase`) + `[Symbol.hasInstance]` (`instanceof`)  |
| `[Composable(IFactory, Public \| Protected)]`            | Direct ES6 subclassing (`class MyApp extends Application`, `class CustomPanel extends Panel`), `createComposed(outer, ...)`, and typed void + value-returning `[Overridable]` hooks (`measureOverride`, `super.measureOverride`, `on<Event>Override`) |
| Delegates (void & value-returning)                       | Arbitrary-arity typed JS callbacks (`(sender, args) => void`, `() => WinRTBoxableInput`, predicates, struct/scalar/interface returns) wrapped in agile COM delegates via `createWinRTDelegate`                                           |
| `IAsyncAction` / `IAsyncOperation<T>` / `*Progress`   | `Promise<void>` / `Promise<T>` via free-threaded `CompletedHandler`, with optional trailing `options?: WinRTAsyncCallOptions` (`{ timeoutMs, signal }`)                                            |
| `Object` (`IInspectable*`)                            | Getter returns `WinRTObject \| null`; setter/parameters accept `WinRTBoxableInput` (auto-boxes `string`, `boolean`, `number`, `Date`, `GUID`)                                                      |
| `IReference<T>`                                       | Getter returns `T \| null`; setter/parameters auto-box `T \| null` (primitives, `DateTime`, `TimeSpan`, custom enums & structs)                                                                    |
| `IVectorView<T>` / `IIterable<T>`                     | `T[]` on properties/methods; `.size`, `.getAt(i)`, `.toArray()`, `for...of` directly on collection runtime classes                                                                                 |
| `IVector<T>`                                          | Mutable `WinRTVector<T, TIn> \| null` (and `.append()`, `.clear()`, `.size`, `.getAt()`, `for...of`, `.asVector()` directly on `UIElementCollection` / collection classes)                         |
| `IMapView<K, V>` / `IMap<K, V>`                       | `Map<K, V>` on properties/methods; `.insert()`, `.lookup()`, `.hasKey()`, `.remove()`, `.clear()`, `.toMap()`, `.asMap()` directly on `PropertySet` / `ResourceDictionary`                         |
| `byte[]` (`PassArray` / `FillArray` / `ReceiveArray`) | `Uint8Array` input / `Buffer` output (with automatic `CoTaskMemFree`)                                                                                                                              |
| Polymorphic interface / base-class arguments          | Automatic `queryWinRTArgPointer` (`QueryInterface` when IIDs differ, fast-pathed when equal)                                                                                                       |
| Casting (`as` / `tryAs`)                              | `element.as(Button)` / `element.tryAs(Button)` (zero-throw `tryQueryInterface`)                                                                                                                    |

## Win32 metadata (`Windows.Win32.winmd`)

See the dedicated [Win32 metadata and code generation](win32-metadata.md) guide for `fetch-win32`, `Win32MdStore`, P/Invoke, structs/unions/fixed arrays, and Win32 COM interfaces.
