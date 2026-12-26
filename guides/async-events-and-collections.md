---
title: Async, events and collections
---

# Async, events and collections

## Event-driven WinRT async

Every generated method returning a WinRT async interface resolves to a standard JavaScript `Promise`:

- `IAsyncAction` → `awaitWinRTAction(addr, timeoutMsOrOptions?)` → `Promise<void>`
- `IAsyncOperation<T>` → `awaitWinRTAsync(addr, readResult, { completedHandlerIid, timeoutMs, signal })` → `Promise<T>`
- `IAsyncOperationWithProgress<T, P>` → `awaitWinRTAsyncWithProgress(...)` → `Promise<T>`
- `IAsyncActionWithProgress<P>` → `awaitWinRTActionWithProgress(...)` → `Promise<void>`

When `completedHandlerIid` is provided (always emitted by the code generator), `@node-ctypes/windows` attaches a free-threaded `COMObject` implementing `[CompletedHandler, IAgileObject]` (with the Windows Free-Threaded Marshaler via `enableFreeThreadedMarshaler()`) via `put_Completed` — **zero polling**, keeping Node.js's event loop completely idle until WinRT signals completion. Handler classes are cached per `InterfaceDef` (`WeakMap`) so repeated async calls reuse a single native vtable and libffi closure set.

Pass `{ signal, timeoutMs }` (`WinRTAsyncCallOptions`) directly as the trailing optional argument on any generated `*Async` method (e.g. `await dlg.showAsync({ signal })` or `await engine.recognizeAsync(bitmap, { timeoutMs: 5000 })`) to cancel a pending operation cooperatively via `IAsyncInfo::Cancel()` or enforce a deadline. By default (`timeoutMs` omitted or `<= 0`), async calls wait without an artificial timeout so modal UI dialogs (`ContentDialog`, `FileOpenPicker`, Windows Hello prompts) remain open until user interaction completes. On `AsyncStatus.Error`, `GetResults()` runs first so WinRT originates `IRestrictedErrorInfo`, populating `COMError.details.restrictedDescription` automatically via `@node-ctypes/comtypes`. On settlement (success, cancellation, error or timeout), `IAsyncInfo::Close()` and `Release()` run automatically.

## Events and WinRT delegates

Generated runtime classes emit ergonomic, **typed** `on<Event>((sender, args) => ...)` methods for `TypedEventHandler<TSender, TArgs>`, `EventHandler<T>`, and custom WinRT delegates of any arity:

```typescript
using watcher = new BluetoothLEAdvertisementWatcher();
using subscription = watcher.onReceived((_sender, args) => {
  if (!args) return;
  console.log(args.bluetoothAddress.toString(16), args.rawSignalStrengthInDBm);
});
// Disposing `subscription` calls `remove_Received(token)` and releases the COM delegate.
```

- `sender` and `args` are automatically wrapped in their projected `WinRTObject` subclasses as borrowed references and released automatically after the callback returns (use `.as(Class)` to retain an owned reference beyond the callback).
- Delegates are free-threaded (`IAgileObject`) and cached per IID so repeated subscriptions do not rebuild vtables.
- `on<Event>()` releases its temporary initial COM pointer immediately after `add_<Event>` succeeds — the WinRT event source holds the COM reference and keeps the JS delegate alive automatically until either `subscription.remove()` / `using` unsubscribes or the native control/source is destroyed. For fire-and-forget UI handlers on non-`IClosable` XAML elements (such as `Button.onClick`), you do not need to retain the temporary JS control wrapper once subscribed; if you later want to call `subscription.remove()` explicitly (or if the source implements `IClosable`, where `using` calls `Close()`), keep the source wrapper alive until unsubscribing.
- Methods taking a WinRT delegate parameter directly — both void callbacks (`Application.start(callback)`, `ThreadPool.runAsync(handler)`) and **value-returning delegates** (`CreateDefaultValueCallback`, predicates, string/scalar/struct/interface/boxed returns) — accept a plain JavaScript function directly, automatically wrapped via `createWinRTDelegate(..., { propagateErrorAsHresult: true })` and `writeWinRTOutPointer()`. Legacy `createTypedEventHandler` and `createDelegateHandler` remain available as `@deprecated` wrappers over `createWinRTDelegate`.

## Collections, nullable values and byte arrays

- **`IVectorView<T>` / `IIterable<T>`**: decoded eagerly into `T[]` via `readVectorView` / `readIterable`, releasing the COM view/iterator afterwards.
- **`IVector<T>`**: wrapped in a mutable, `Disposable` `WinRTVector<T, TIn>` supporting `.size`, `.getAt(i)`, `.toArray()`, `for...of`, `.setAt(i, v)`, `.insertAt(i, v)`, `.append(v)`, `.removeAt(i)`, `.removeAtEnd()`, `.clear()`. Collection runtime classes implementing `IVector<T>` (such as WinUI 3 `UIElementCollection` on `StackPanel.children`) expose these methods directly on the class instance; `wrapVector()` also safely borrows `WinRTObject` / `COMPointer` / `MarshalledWinRTPointer` targets without double-releasing COM references.
- **`IMapView<K, V>` / `IMap<K, V>`**: decoded into a JavaScript `Map<K, V>` via `readMapView`, and mutable `IMap<K, V>` runtime classes (such as `PropertySet` or `ResourceDictionary`) expose `.insert(k, v)`, `.lookup(k)`, `.hasKey(k)`, `.remove(k)`, `.clear()`, `.size`, `.toMap()`, and `.asMap()` (`WinRTMap`).
- **`IReference<T>` & `Object` auto-boxing**: getters unwrap `IReference<T>` to `T | null`; generated setters and parameters for `Object` (`IInspectable*`) and `IReference<T>` (`Nullable<T>`) accept plain JS primitives (`string`, `boolean`, `number`, `Date`, `GUID`, enums, structs, `null`) directly (`btn.content = "Save"`, `toggle.isChecked = true`), boxing and releasing temporary `PropertyValue` / `IReference` wrappers automatically.
- **Byte arrays**: `PassArray` / `FillArray` accept any `Uint8Array` / `Buffer`; `ReceiveArray` copies bytes out and frees WinRT's `CoTaskMemAlloc` buffer via `takeCoTaskMemBytes`.

## Boxing and unboxing (`PropertyValue`)

WinRT APIs typed as `Object` (`IInspectable*`) — such as `Button.content`, `FrameworkElement.tag`, `PropertySet`, and `ResourceDictionary` — expect boxed `Windows.Foundation.IPropertyValue` instances for primitives and value types:

```typescript
import { boxString, boxValue, getPropertyType, PropertyType, unboxValue } from "@node-ctypes/windows";

using boxed = boxValue("Click me"); // or boxString("Click me"), boxInt32(42), boxDateTime(new Date()), boxRect(...)
console.log(getPropertyType(boxed) === PropertyType.String); // true
console.log(unboxValue(boxed)); // "Click me"
```

`boxValue()` handles `string`, `boolean`, `number` (`Int32` / `Double`), `bigint` (`Int64` / `UInt64`), `Date` (`DateTime`), `GUID`, `WinRTObject` (`AddRef`), and `null`. Explicit typed helpers (`boxUInt8`, `boxInt16`, `boxUInt16`, `boxInt32`, `boxUInt32`, `boxInt64`, `boxUInt64`, `boxSingle`, `boxDouble`, `boxChar16`, `boxBoolean`, `boxString`, `boxGuid`, `boxDateTime`, `boxTimeSpan`, `boxPoint`, `boxSize`, `boxRect`, plus `boxCustomReference` for arbitrary `IReference<T>` enums/structs) force an exact `PropertyType`. `unboxValue()` decodes any `IPropertyValue` back to JavaScript and returns non-`IPropertyValue` WinRT objects unchanged.

## Disposal, weak references and `WinRTObject`

Every projected WinRT runtime class extends `WinRTObject`, which implements `Disposable`:

- `using obj = ...` (or `obj.dispose()`) calls `IClosable::Close()` when supported (via zero-exception `tryQueryInterface(IClosable)`), then releases the COM reference.
- `obj instanceof TargetClass` works out-of-the-box via `WinRTObject[Symbol.hasInstance]` (`isWinRTInstanceOf`): checks both intra- and cross-namespace JS prototype chains, `ancestorClassNames` across separately generated projections, and `QueryInterface(TargetClass.defaultInterface)` for raw `WinRTObject.fromAddress(...)` instances.
- `obj.as(SubClass)` / `obj.tryAs(SubClass)` perform typed `QueryInterface` casts (for example casting `FrameworkElement.findName("MySlider")` to `Slider`).
- `obj.asWeak()` / `obj.tryAsWeak()` obtain a `Disposable` `WinRTWeakRef<T>` via `IWeakReferenceSource`: call `weak.resolve()` (or `weak.resolveAs(SubClass)`) to obtain a strong reference while the target is still alive, or `null` once its reference count has reached zero.
- `obj.getRuntimeClassName()` calls `IInspectable::GetRuntimeClassName`.
