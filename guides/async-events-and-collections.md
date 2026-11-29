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

Pass `{ signal }` (an `AbortSignal`) to cancel a pending operation cooperatively via `IAsyncInfo::Cancel()`. On `AsyncStatus.Error`, `GetResults()` runs first so WinRT originates `IRestrictedErrorInfo`, populating `COMError.details.restrictedDescription` automatically via `@node-ctypes/comtypes`. On settlement (success, cancellation, error or timeout), `IAsyncInfo::Close()` and `Release()` run automatically.

## Events and WinRT delegates

Generated runtime classes emit ergonomic, **typed** `on<Event>((sender, args) => ...)` methods for `TypedEventHandler<TSender, TArgs>`, `EventHandler<T>`, and custom 0/1/2-arg WinRT delegates:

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
- `on<Event>()` releases its temporary initial COM pointer immediately after `add_<Event>` succeeds — the WinRT event source holds the COM reference and keeps the JS delegate alive automatically until either `subscription.remove()` / `using` unsubscribes or the native control/source is destroyed. You can attach events on a temporary `using` control wrapper without retaining either the wrapper or the subscription handle.
- Methods taking a WinRT delegate parameter directly (such as `Application.start(callback)`) accept a plain JavaScript function directly, automatically wrapped via `createDelegateHandler`.

## Collections, nullable values and byte arrays

- **`IVectorView<T>` / `IIterable<T>`**: decoded eagerly into `T[]` via `readVectorView` / `readIterable`, releasing the COM view/iterator afterwards.
- **`IVector<T>`**: wrapped in a mutable, `Disposable` `WinRTVector<T, TIn>` supporting `.size`, `.getAt(i)`, `.toArray()`, `for...of`, `.setAt(i, v)`, `.insertAt(i, v)`, `.append(v)`, `.removeAt(i)`, `.removeAtEnd()`, `.clear()` (for example `Application.resources.mergedDictionaries.append(xamlControlsResources)`).
- **`IMapView<K, V>` / `IMap<K, V>`**: decoded into a JavaScript `Map<K, V>` via `readMapView` using the computed `IIterable<IKeyValuePair<K, V>>` PIID.
- **`IReference<T>`**: unwrapped to `T | null` via `readReference`.
- **Byte arrays**: `PassArray` / `FillArray` accept any `Uint8Array` / `Buffer`; `ReceiveArray` copies bytes out and frees WinRT's `CoTaskMemAlloc` buffer via `takeCoTaskMemBytes`.

## Boxing and unboxing (`PropertyValue`)

WinRT APIs typed as `Object` (`IInspectable*`) — such as `Button.content`, `FrameworkElement.tag`, `PropertySet`, and `ResourceDictionary` — expect boxed `Windows.Foundation.IPropertyValue` instances for primitives and value types:

```typescript
import { boxString, boxValue, getPropertyType, PropertyType, unboxValue } from "@node-ctypes/windows";

using boxed = boxValue("Click me"); // or boxString("Click me"), boxInt32(42), boxDateTime(new Date()), boxRect(...)
console.log(getPropertyType(boxed) === PropertyType.String); // true
console.log(unboxValue(boxed)); // "Click me"
```

`boxValue()` handles `string`, `boolean`, `number` (`Int32` / `Double`), `bigint` (`Int64` / `UInt64`), `Date` (`DateTime`), `GUID`, `WinRTObject` (`AddRef`), and `null`. Explicit typed helpers (`boxUInt8`, `boxInt16`, `boxUInt16`, `boxInt32`, `boxUInt32`, `boxInt64`, `boxUInt64`, `boxSingle`, `boxDouble`, `boxBoolean`, `boxString`, `boxGuid`, `boxDateTime`, `boxTimeSpan`, `boxPoint`, `boxSize`, `boxRect`) force an exact `PropertyType`. `unboxValue()` decodes any `IPropertyValue` back to JavaScript and returns non-`IPropertyValue` WinRT objects unchanged.

## Disposal, weak references and `WinRTObject`

Every projected WinRT runtime class extends `WinRTObject`, which implements `Disposable`:

- `using obj = ...` (or `obj.dispose()`) calls `IClosable::Close()` when supported (via zero-exception `tryQueryInterface(IClosable)`), then releases the COM reference.
- `obj.as(SubClass)` / `obj.tryAs(SubClass)` perform typed `QueryInterface` casts (for example casting `FrameworkElement.findName("MySlider")` to `Slider`).
- `obj.asWeak()` / `obj.tryAsWeak()` obtain a `Disposable` `WinRTWeakRef<T>` via `IWeakReferenceSource`: call `weak.resolve()` (or `weak.resolveAs(SubClass)`) to obtain a strong reference while the target is still alive, or `null` once its reference count has reached zero.
- `obj.getRuntimeClassName()` calls `IInspectable::GetRuntimeClassName`.
