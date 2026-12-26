import { addressof, array, byref, c_char_p, c_int32, c_uint32, c_void_p, c_wchar_p, memmove, WINFUNCTYPE, writeValue } from "node-ctypes";
import { COMError, COMInterface, COMPointer, E_FAIL, E_NOINTERFACE, HRESULT, S_OK, STDMETHOD, sync } from "@node-ctypes/comtypes";
import type { InterfaceDef } from "@node-ctypes/comtypes";
import { createHString } from "./native.ts";
import { ATTACH_WINRT_AGGREGATE, WinRTObject } from "./object.ts";

function aggregateSlotArgType(t: unknown): unknown {
  if (t === c_wchar_p || t === c_char_p) return c_void_p;
  if (typeof t === "function" || (typeof t === "object" && t !== null)) {
    const meta = t as { _isPointerType?: boolean; _pointerTo?: unknown; _isFuncPtr?: boolean };
    if (meta._isPointerType || meta._pointerTo !== undefined || meta._isFuncPtr) return c_void_p;
  }
  return t;
}

const UNHANDLED_OVERRIDE = Symbol("node-windows.unhandledOverride");

const IID_IUnknown = "{00000000-0000-0000-C000-000000000046}";
const IID_IInspectable = "{AF86E2E0-B12D-4C6A-9C5A-D7AA65101E90}";
const E_POINTER_HR = -2147467261; // 0x80004003
const guidScratch = Buffer.allocUnsafe(16);
const zero4 = Buffer.alloc(4);

const IUnknownRaw = COMInterface({
  name: "IUnknownRaw",
  iid: IID_IUnknown,
  methods: [STDMETHOD(HRESULT, "QI", [c_void_p, c_void_p]), STDMETHOD(c_uint32, "AR", []), STDMETHOD(c_uint32, "Rel", [])],
});

function readGuidUpper(riidAddr: bigint): string {
  memmove(guidScratch, riidAddr, 16);
  const a = guidScratch.readUInt32LE(0).toString(16).padStart(8, "0");
  const b = guidScratch.readUInt16LE(4).toString(16).padStart(4, "0");
  const c = guidScratch.readUInt16LE(6).toString(16).padStart(4, "0");
  const d = guidScratch.subarray(8, 10).toString("hex");
  const e = guidScratch.subarray(10, 16).toString("hex");
  return `{${a}-${b}-${c}-${d}-${e}}`.toUpperCase();
}

function writeOutPointer(outAddr: bigint, value: bigint): void {
  writeValue(outAddr, c_void_p, value);
}

export interface WinRTOverrideSpec {
  /** Generated WinRT overrides interface (e.g. `IApplicationOverrides`). */
  readonly iface: InterfaceDef<any>;
  /** Method implementations keyed by vtable method name (e.g. `{ OnLaunched(args) { ... } }`). */
  readonly impl: Readonly<Record<string, (...args: any[]) => number | void>>;
}

export interface WinRTDelegateSpec {
  /** Interface IID to expose on the aggregated outer object (e.g. `IXamlMetadataProvider`). */
  readonly iface: InterfaceDef<any>;
  /** Backing WinRT/COM object whose `QueryInterface(iface)` pointer will be handed out. */
  readonly target: WinRTObject | COMPointer;
}

export interface WinRTAggregateOptions {
  /** Runtime class name returned by `IInspectable::GetRuntimeClassName`. */
  readonly className: string;
  /** Override interfaces implemented by the outer object (dispatched via their generated vtable layout). */
  readonly overrides?: readonly WinRTOverrideSpec[];
  /** Additional interfaces delegated directly to existing WinRT/COM objects. */
  readonly delegates?: readonly WinRTDelegateSpec[];
  /** Optional error hook invoked if an override implementation throws. */
  readonly onError?: (error: unknown, methodName: string) => void;
}

export interface WinRTAggregate extends Disposable {
  /** Outer `IInspectable*` address to pass as `baseInterface` to `Class.createComposed(agg.outerAddress, ...)`. */
  readonly outerAddress: bigint;
  /** Attached non-delegating inner `IUnknown*`, or `null` if not yet attached or already disposed. */
  readonly innerUnknown?: COMPointer | null;
  /** Attach the inner non-delegating `IInspectable*` returned by `Class.createComposed(...)`. */
  attachInner(innerAddress: bigint): void;
  /** Release the attached inner object and cached delegate references. */
  dispose(): void;
}

interface ManagedWinRTAggregate extends WinRTAggregate {
  /** Drop the temporary creation reference once `createComposed()` has AddRef'd the outer object. */
  releaseInitialRef(): void;
  /** Bind the owning JS `WinRTObject` wrapper so external COM refs promote a `WeakRef` to a strong ref while needed. */
  bindWrapper(wrapper: object | null): void;
  /** Retrieve the live JS wrapper instance (from strong pin or `WeakRef`), or `null` if collected. */
  getWrapper<T extends object>(): T | null;
  /** Called by `WinRTObject.dispose()` right before releasing `this.raw`. */
  beginWrapperDispose(): void;
  /** Called by `WinRTObject.dispose()` right after releasing `this.raw` to synchronously finalize when unreferenced. */
  endWrapperDispose(): void;
}

// Keeps aggregated outer COM vtables / libffi closures alive as long as ANY COM
// reference (`refCount > 0`) exists — including while an unreachable JS wrapper's
// `COMPointer` awaits its `FinalizationRegistry` `Release()` callback.
const liveAggregates = new Set<WinRTAggregate>();

const wrapperFinalizer = new FinalizationRegistry<() => void>((onWrapperCollected) => {
  onWrapperCollected();
});

/**
 * Create a generic COM-aggregating outer `IInspectable` for subclassing any
 * WinRT `[Composable]` runtime class (e.g. `Application`, `Page`, `UserControl`,
 * or custom C++/WinRT composable classes) using generated `.winmd` interfaces.
 *
 * Works in both normal and Electron mirror (`NODE_CTYPES_NO_EXTERNAL_BUFFERS=1`) modes.
 */
export function createWinRTAggregate(options: WinRTAggregateOptions): WinRTAggregate {
  let refCount = 1;
  let wrapperRefs = 0;
  let weakWrapper: WeakRef<object> | null = null;
  let pinnedWrapper: object | null = null;
  let wrapperToken: object | null = null;
  let inWrapperDispose = false;
  let disposed = false;
  let innerUnknown: COMPointer<typeof IUnknownRaw> | null = null;
  const keepAlive: unknown[] = [];
  const callbacks: Array<{ release?: () => void }> = [];
  let aggregate!: ManagedWinRTAggregate;

  const syncPin = (): void => {
    if (disposed) {
      pinnedWrapper = null;
      liveAggregates.delete(aggregate);
      return;
    }
    if (refCount > 0) {
      liveAggregates.add(aggregate);
    } else {
      liveAggregates.delete(aggregate);
    }
    // Strongly retain the JS wrapper instance ONLY when native COM holders retain
    // references beyond the JS wrapper's own active `COMPointer` (`refCount > effectiveWrapperRefs`).
    // When `refCount <= effectiveWrapperRefs`, hold only `WeakRef` so unreferenced subclasses
    // remain eligible for V8 GC (after which `COMPointer`'s finalizer drops `refCount` to 0).
    const liveWrapper = weakWrapper?.deref() as { readonly raw?: { readonly released?: boolean } } | undefined;
    const effectiveWrapperRefs = liveWrapper && liveWrapper.raw?.released !== true ? wrapperRefs : 0;
    if (liveWrapper && refCount > effectiveWrapperRefs) {
      pinnedWrapper = liveWrapper;
    } else {
      pinnedWrapper = null;
    }
  };

  const unregisterWrapperToken = (): void => {
    if (wrapperToken) {
      wrapperFinalizer.unregister(wrapperToken);
      wrapperToken = null;
    }
  };

  const makeComBlock = (slotCallbacks: ReadonlyArray<{ readonly pointer: bigint; release?: () => void }>): bigint => {
    const VtableType = array(c_void_p, slotCallbacks.length);
    const vtable = new VtableType();
    for (let i = 0; i < slotCallbacks.length; i++) {
      keepAlive.push(slotCallbacks[i]);
      vtable[i] = slotCallbacks[i].pointer;
    }
    const block = new c_void_p(addressof(vtable));
    keepAlive.push(vtable, block);
    return addressof(block);
  };

  // Pre-resolve delegated interfaces once so hot `QueryInterface` calls only AddRef.
  const delegateMap = new Map<string, COMPointer<typeof IUnknownRaw>>();
  for (const spec of options.delegates ?? []) {
    const raw = spec.target instanceof WinRTObject ? spec.target.raw : spec.target;
    const qi = raw.QueryInterface(spec.iface);
    const cached = COMPointer.fromAddress(qi.address, IUnknownRaw);
    qi.detach();
    delegateMap.set(spec.iface.iid.toString().toUpperCase(), cached);
  }

  let outerInspectableAddr = 0n;
  const overrideBlocks = new Map<string, bigint>();

  const qiCb = WINFUNCTYPE(
    c_int32,
    c_void_p,
    c_void_p,
    c_void_p,
  )((_self, riid, ppv) => {
    const outAddr = BigInt(ppv ?? 0n);
    if (!outAddr) return E_POINTER_HR;
    if (!riid) {
      writeOutPointer(outAddr, 0n);
      return E_POINTER_HR;
    }
    const iid = readGuidUpper(BigInt(riid));

    if (iid === IID_IUnknown || iid === IID_IInspectable) {
      refCount++;
      syncPin();
      writeOutPointer(outAddr, outerInspectableAddr);
      return S_OK;
    }

    const overrideAddr = overrideBlocks.get(iid);
    if (overrideAddr !== undefined) {
      refCount++;
      syncPin();
      writeOutPointer(outAddr, overrideAddr);
      return S_OK;
    }

    const delegated = delegateMap.get(iid);
    if (delegated && !delegated.released) {
      sync(delegated).AR();
      writeOutPointer(outAddr, delegated.address);
      return S_OK;
    }

    if (innerUnknown && !innerUnknown.released) {
      try {
        return sync(innerUnknown).QI(BigInt(riid), outAddr) as number;
      } catch (err) {
        return (err as { hresult?: number })?.hresult ?? E_NOINTERFACE;
      }
    }

    writeOutPointer(outAddr, 0n);
    return E_NOINTERFACE;
  });

  const addRefCb = WINFUNCTYPE(
    c_uint32,
    c_void_p,
  )(() => {
    refCount++;
    syncPin();
    return refCount;
  });
  const releaseCb = WINFUNCTYPE(
    c_uint32,
    c_void_p,
  )(() => {
    if (refCount > 0) refCount--;
    syncPin();
    if (refCount === 0 && !disposed && !inWrapperDispose) {
      // Defer releasing libffi closures until this native Release() frame has returned,
      // re-verifying `refCount === 0` in case the aggregate was resurrected before microtask drain.
      queueMicrotask(() => {
        if (refCount === 0 && !disposed && !inWrapperDispose) {
          dispose();
        }
      });
    }
    return refCount;
  });
  const getIidsCb = WINFUNCTYPE(
    c_int32,
    c_void_p,
    c_void_p,
    c_void_p,
  )((_self, countPtr, iidsPtr) => {
    if (!countPtr || !iidsPtr) return E_POINTER_HR;
    memmove(BigInt(countPtr), zero4, 4);
    writeOutPointer(BigInt(iidsPtr), 0n);
    return S_OK;
  });
  const getNameCb = WINFUNCTYPE(
    c_int32,
    c_void_p,
    c_void_p,
  )((_self, outPtr) => {
    if (!outPtr) return E_POINTER_HR;
    writeOutPointer(BigInt(outPtr), options.className ? createHString(options.className) : 0n);
    return S_OK;
  });
  const getTrustCb = WINFUNCTYPE(
    c_int32,
    c_void_p,
    c_void_p,
  )((_self, outPtr) => {
    if (!outPtr) return E_POINTER_HR;
    memmove(BigInt(outPtr), zero4, 4);
    return S_OK;
  });

  const inspectableSlots = [qiCb, addRefCb, releaseCb, getIidsCb, getNameCb, getTrustCb] as const;
  callbacks.push(...inspectableSlots);
  outerInspectableAddr = makeComBlock(inspectableSlots);

  const withStabilizedOuterRef = <R>(run: () => R): R => {
    if (refCount > 0) return run();
    refCount = 1;
    try {
      return run();
    } finally {
      refCount = Math.max(0, refCount - 1);
    }
  };

  const forwardSlotToInner = (iface: InterfaceDef<any>, methodName: string, args: unknown[]): number => {
    if (!innerUnknown || innerUnknown.released) return S_OK;
    return withStabilizedOuterRef(() => {
      let innerOv: COMPointer | null = null;
      try {
        const innerOut = new c_void_p(0n);
        sync(innerUnknown!).QI(iface.iid._buffer, byref(innerOut));
        const innerAddr = BigInt(innerOut.value ?? 0n);
        if (!innerAddr) return S_OK;
        innerOv = COMPointer.fromAddress(innerAddr, iface);
        const target = sync(innerOv) as unknown as Record<string, (...a: unknown[]) => unknown>;
        const res = target[methodName](...args);
        return typeof res === "number" ? res : S_OK;
      } catch (err) {
        return typeof (err as { hresult?: unknown })?.hresult === "number" ? (err as { hresult: number }).hresult : E_FAIL;
      } finally {
        if (innerOv && !innerOv.released) innerOv.Release();
      }
    });
  };

  for (const spec of options.overrides ?? []) {
    const methods = spec.iface.allMethods;
    const slots: Array<{ readonly pointer: bigint }> = [...inspectableSlots];
    for (let i = 6; i < methods.length; i++) {
      const m = methods[i];
      const fn = spec.impl[m.name];
      const restype = m.restype === HRESULT ? c_int32 : aggregateSlotArgType(m.restype);
      const argtypes = m.argtypes.map(aggregateSlotArgType);
      const cb = WINFUNCTYPE(
        restype as any,
        c_void_p,
        ...(argtypes as any[]),
      )((_self: unknown, ...args: unknown[]) => {
        if (!fn) {
          return forwardSlotToInner(spec.iface, m.name, args);
        }
        try {
          const res = fn(...args);
          if ((res as unknown) === UNHANDLED_OVERRIDE) {
            return forwardSlotToInner(spec.iface, m.name, args);
          }
          return typeof res === "number" ? res : S_OK;
        } catch (err) {
          const hr = err instanceof COMError && err.hresult < 0 ? err.hresult : E_FAIL;
          if (options.onError) {
            options.onError(err, m.name);
            return hr;
          }
          if (!(err instanceof COMError)) {
            queueMicrotask(() => {
              throw err;
            });
          }
          return hr;
        }
      });
      callbacks.push(cb);
      slots.push(cb);
    }
    overrideBlocks.set(spec.iface.iid.toString().toUpperCase(), makeComBlock(slots));
  }

  const attachInner = (innerAddress: bigint): void => {
    if (innerAddress === 0n) return;
    if (innerUnknown && !innerUnknown.released) innerUnknown.Release();
    innerUnknown = COMPointer.fromAddress(innerAddress, IUnknownRaw);
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    unregisterWrapperToken();
    pinnedWrapper = null;
    weakWrapper = null;
    liveAggregates.delete(aggregate);
    if (innerUnknown && !innerUnknown.released) {
      innerUnknown.Release();
      innerUnknown = null;
    }
    for (const d of delegateMap.values()) {
      if (!d.released) d.Release();
    }
    delegateMap.clear();
    overrideBlocks.clear();
    for (const cb of callbacks.splice(0)) {
      try {
        cb.release?.();
      } catch {
        // Ignore already-released callback.
      }
    }
    keepAlive.length = 0;
  };

  aggregate = {
    outerAddress: outerInspectableAddr,
    get innerUnknown(): COMPointer | null {
      return innerUnknown && !innerUnknown.released ? innerUnknown : null;
    },
    attachInner,
    dispose,
    [Symbol.dispose]: dispose,
    releaseInitialRef(): void {
      if (refCount > 0) refCount--;
      syncPin();
      if (refCount === 0 && !disposed) {
        dispose();
      }
    },
    bindWrapper(wrapper: object | null): void {
      unregisterWrapperToken();
      if (wrapper) {
        weakWrapper = new WeakRef(wrapper);
        wrapperRefs = 1;
        const token = {};
        wrapperToken = token;
        wrapperFinalizer.register(
          wrapper,
          () => {
            wrapperToken = null;
            wrapperRefs = 0;
            weakWrapper = null;
            syncPin();
          },
          token,
        );
      } else {
        weakWrapper = null;
        wrapperRefs = 0;
      }
      syncPin();
    },
    getWrapper<T extends object>(): T | null {
      return ((pinnedWrapper ?? weakWrapper?.deref()) as T | undefined) ?? null;
    },
    beginWrapperDispose(): void {
      inWrapperDispose = true;
      unregisterWrapperToken();
      wrapperRefs = 0;
      syncPin();
    },
    endWrapperDispose(): void {
      inWrapperDispose = false;
      syncPin();
      if (refCount === 0 && !disposed) {
        dispose();
      }
    },
  };

  syncPin();
  return aggregate;
}

export interface WinRTSubclassOptions {
  /** Runtime class name returned by `IInspectable::GetRuntimeClassName` (defaults to subclass name). */
  readonly className?: string;
  /** Additional COM/WinRT interfaces delegated to backing objects (e.g. `IXamlMetadataProvider`). */
  readonly delegates?: readonly WinRTDelegateSpec[];
  /** Optional error hook invoked if an override method throws. */
  readonly onError?: (error: unknown, methodName: string) => void;
}

export interface WinRTOverrideBinding {
  /** Override COM interface (e.g. `IApplicationOverrides`). */
  readonly iface: InterfaceDef<any>;
  /** Mapping from vtable slot name (e.g. `"OnLaunched"`) to JS method name + raw-arg invoker. */
  readonly methods: ReadonlyArray<{
    readonly slot: string;
    readonly jsName: string;
    readonly invoke: (self: any, ...rawArgs: any[]) => number | void;
  }>;
}

export interface PreparedWinRTSubclass<T extends WinRTObject> {
  readonly pointer: COMPointer;
  readonly aggregate: WinRTAggregate;
  readonly selfRef: { current: T | null };
}

/**
 * Prepare COM aggregation for an ES6 subclass of a `[Composable]` WinRT class
 * (e.g. `class MyApp extends Application`). Inspects `derivedCtor.prototype`
 * against `baseCtor.prototype` and only wires override interfaces that the
 * subclass actually overrides; all other interfaces delegate directly to the
 * inner WinRT object.
 */
export function prepareWinRTSubclass<T extends WinRTObject>(
  derivedCtor: Function,
  baseCtor: ComposableWinRTClass<T> & { readonly prototype: object; readonly className?: string },
  overrideBindings: readonly WinRTOverrideBinding[],
  options?: WinRTSubclassOptions,
): PreparedWinRTSubclass<T> {
  let managed!: ManagedWinRTAggregate;
  const selfRef: { current: T | null } = {
    get current(): T | null {
      return managed.getWrapper<T>();
    },
    set current(val: T | null) {
      managed.bindWrapper(val);
    },
  };
  const derivedProto = derivedCtor.prototype as Record<string, unknown>;
  const baseProto = baseCtor.prototype as Record<string, unknown>;
  const overrides: WinRTOverrideSpec[] = [];

  for (const binding of overrideBindings) {
    const impl: Record<string, (...args: any[]) => number | void> = {};
    let hasAny = false;
    for (const m of binding.methods) {
      if (typeof derivedProto[m.jsName] === "function" && derivedProto[m.jsName] !== baseProto[m.jsName]) {
        hasAny = true;
        impl[m.slot] = (...rawArgs: any[]) => {
          const self = managed.getWrapper<T>();
          if (!self) return UNHANDLED_OVERRIDE as unknown as number;
          return m.invoke(self, ...rawArgs);
        };
      }
    }
    if (hasAny) overrides.push({ iface: binding.iface, impl });
  }

  const className = options?.className ?? (derivedCtor.name || `${baseCtor.className ?? "WinRT"}Subclass`);
  const aggregate = createWinRTAggregate({
    className,
    overrides,
    delegates: options?.delegates,
    onError: options?.onError,
  });
  managed = aggregate as ManagedWinRTAggregate;

  let composed: { readonly instance: T | null; readonly inner: bigint };
  try {
    composed = baseCtor.createComposed(aggregate.outerAddress);
  } catch (err) {
    aggregate.dispose();
    throw err;
  }
  aggregate.attachInner(composed.inner);
  if (!composed.instance) {
    aggregate.dispose();
    throw new Error(`createComposed(${className}) returned NULL`);
  }
  managed.releaseInitialRef();
  return { pointer: composed.instance.raw, aggregate, selfRef };
}

export interface ComposableWinRTClass<T extends WinRTObject> {
  createComposed(outer: bigint): { readonly instance: T | null; readonly inner: bigint };
}

export interface ComposedWinRTInstance<T extends WinRTObject> extends Disposable {
  /** The composed WinRT runtime class instance (e.g. `Application`). */
  readonly instance: T;
  /** Underlying COM aggregator (disposed automatically when all COM references are released). */
  readonly aggregate: WinRTAggregate;
  dispose(): void;
}

/**
 * Instantiate any WinRT `[Composable]` class (such as `Application`, `Page`, or
 * `UserControl`) with COM-aggregated overrides and/or delegated interfaces in a
 * single call. Override implementations receive `(self, ...args)` where `self`
 * is the typed composed instance `T`.
 */
export function composeWinRTClass<T extends WinRTObject>(
  TargetClass: ComposableWinRTClass<T>,
  options: {
    readonly className: string;
    readonly overrides?: ReadonlyArray<{
      readonly iface: InterfaceDef<any>;
      readonly impl: Readonly<Record<string, (self: T, ...args: any[]) => number | void>>;
    }>;
    readonly delegates?: readonly WinRTDelegateSpec[];
    readonly onError?: (error: unknown, methodName: string) => void;
  },
): ComposedWinRTInstance<T> {
  let managed!: ManagedWinRTAggregate;
  const boundOverrides = options.overrides?.map((spec) => ({
    iface: spec.iface,
    impl: Object.fromEntries(
      Object.entries(spec.impl).map(([name, fn]) => [
        name,
        (...args: unknown[]) => {
          const self = managed.getWrapper<T>();
          if (!self) return UNHANDLED_OVERRIDE as unknown as number;
          return fn(self, ...args);
        },
      ]),
    ),
  }));
  const aggregate = createWinRTAggregate({
    className: options.className,
    overrides: boundOverrides,
    delegates: options.delegates,
    onError: options.onError,
  });
  managed = aggregate as ManagedWinRTAggregate;

  let composed: { readonly instance: T | null; readonly inner: bigint };
  try {
    composed = TargetClass.createComposed(aggregate.outerAddress);
  } catch (err) {
    aggregate.dispose();
    throw err;
  }
  aggregate.attachInner(composed.inner);
  if (!composed.instance) {
    aggregate.dispose();
    throw new Error(`createComposed(${options.className}) returned NULL`);
  }
  const instance = composed.instance;
  instance[ATTACH_WINRT_AGGREGATE](aggregate);
  managed.bindWrapper(instance);
  managed.releaseInitialRef();

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    instance.dispose();
  };
  return { instance, aggregate, dispose, [Symbol.dispose]: dispose };
}
