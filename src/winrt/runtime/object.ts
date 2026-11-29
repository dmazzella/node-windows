import { COMInterface, COMPointer, IUnknown, IWeakReference, IWeakReferenceSource, resolveWeakReference, sync } from "@node-ctypes/comtypes";
import type { InterfaceDef, InterfacePointer } from "@node-ctypes/comtypes";
import { getRuntimeClassName, IInspectable, tryClose } from "./native.ts";

/**
 * Weak reference to a projected WinRT object (`IWeakReference`).
 * Call {@link resolve} to obtain a new strong owned wrapper while the target
 * is still alive (`null` once its reference count has reached zero).
 */
export class WinRTWeakRef<T extends WinRTObject = WinRTObject> implements Disposable {
  readonly raw: InterfacePointer<typeof IWeakReference>;
  readonly #ctor: new (pointer: COMPointer) => T;
  readonly #iface: InterfaceDef<any>;

  constructor(weak: InterfacePointer<typeof IWeakReference>, ctor: new (pointer: COMPointer) => T, iface: InterfaceDef<any>) {
    this.raw = weak;
    this.#ctor = ctor;
    this.#iface = iface;
  }

  get address(): bigint {
    return this.raw.address;
  }

  get released(): boolean {
    return this.raw.released;
  }

  /**
   * Upgrade the weak reference to a strong owned instance of `T`, or `null` if
   * the target object has already been released.
   */
  resolve(): T | null {
    if (this.raw.released) return null;
    const ptr = resolveWeakReference(this.raw, this.#iface);
    return ptr ? new this.#ctor(ptr) : null;
  }

  /**
   * Upgrade the weak reference to a strong owned instance of `TargetClass`, or
   * `null` if the target object has already been released.
   */
  resolveAs<U extends WinRTObject>(TargetClass: (new (pointer: COMPointer) => U) & { readonly defaultInterface: InterfaceDef<any> }): U | null {
    if (this.raw.released) return null;
    const ptr = resolveWeakReference(this.raw, TargetClass.defaultInterface);
    return ptr ? new TargetClass(ptr) : null;
  }

  dispose(): void {
    if (!this.raw.released) this.raw.Release();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

/**
 * Base wrapper for projected WinRT objects (`runtimeclass` and interface instances).
 *
 * Implements `Disposable` (`using obj = ...`): calls `IClosable::Close()` if
 * supported, then releases the underlying COM reference.
 */
export class WinRTObject implements Disposable {
  readonly raw: COMPointer;
  #aggregate: Disposable | null;

  constructor(pointer: COMPointer, aggregate: Disposable | null = null) {
    this.raw = pointer;
    this.#aggregate = aggregate;
  }

  /** Adopt a raw native interface pointer address (takes ownership of 1 reference). */
  static fromAddress<T extends WinRTObject>(this: new (pointer: COMPointer) => T, address: bigint, iface: InterfaceDef<any> = IInspectable, addRef = false): T {
    return new this(COMPointer.fromAddress(address, iface, { addRef }));
  }

  get address(): bigint {
    return this.raw.address;
  }

  get released(): boolean {
    return this.raw.released;
  }

  /** Query another WinRT/COM interface (`QueryInterface`), returning a new owned COM pointer. */
  queryInterface<I extends InterfaceDef<any>>(iface: I): InterfacePointer<I> {
    return this.raw.QueryInterface(iface);
  }

  /** Try `QueryInterface`, returning `null` if the interface is not supported. */
  tryQueryInterface<I extends InterfaceDef<any>>(iface: I): InterfacePointer<I> | null {
    return this.raw.tryQueryInterface(iface);
  }

  /**
   * Cast (`QueryInterface`) this WinRT object to a projected runtime class
   * (e.g. `const btn = root.findName("MyBtn")!.as(Button)`), returning a new owned wrapper.
   */
  as<T extends WinRTObject>(TargetClass: (new (pointer: COMPointer) => T) & { readonly defaultInterface: InterfaceDef<any> }): T {
    return new TargetClass(this.raw.QueryInterface(TargetClass.defaultInterface));
  }

  /** Like {@link as}, returning `null` if the object does not implement `TargetClass`. */
  tryAs<T extends WinRTObject>(TargetClass: (new (pointer: COMPointer) => T) & { readonly defaultInterface: InterfaceDef<any> }): T | null {
    const ptr = this.raw.tryQueryInterface(TargetClass.defaultInterface);
    return ptr ? new TargetClass(ptr) : null;
  }

  /**
   * Obtain a weak reference (`IWeakReferenceSource::GetWeakReference`) to this
   * WinRT object. Throws `COMError` (`E_NOINTERFACE`) if the object does not
   * support weak references.
   */
  asWeak(): WinRTWeakRef<this> {
    using source = this.raw.QueryInterface(IWeakReferenceSource);
    const weak = sync(source).GetWeakReference();
    if (!weak) throw new Error("IWeakReferenceSource::GetWeakReference returned NULL");
    const ctor = this.constructor as new (pointer: COMPointer) => this;
    const defaultIface = (this.constructor as { readonly defaultInterface?: InterfaceDef<any> }).defaultInterface ?? this.raw.interface;
    return new WinRTWeakRef<this>(weak, ctor, defaultIface);
  }

  /** Like {@link asWeak}, returning `null` if the object does not implement `IWeakReferenceSource`. */
  tryAsWeak(): WinRTWeakRef<this> | null {
    const source = this.raw.tryQueryInterface(IWeakReferenceSource);
    if (!source) return null;
    using owned = source;
    const weak = sync(owned).GetWeakReference();
    if (!weak) return null;
    const ctor = this.constructor as new (pointer: COMPointer) => this;
    const defaultIface = (this.constructor as { readonly defaultInterface?: InterfaceDef<any> }).defaultInterface ?? this.raw.interface;
    return new WinRTWeakRef<this>(weak, ctor, defaultIface);
  }

  /** Return the concrete WinRT runtime class name (`IInspectable::GetRuntimeClassName`). */
  getRuntimeClassName(): string {
    return getRuntimeClassName(this.raw);
  }

  /** Close (`IClosable::Close` when supported), release the COM reference, and dispose any attached COM aggregate when no external COM refs remain. */
  dispose(): void {
    const agg = this.#aggregate as (Disposable & { beginWrapperDispose?: () => void; endWrapperDispose?: () => void }) | null;
    this.#aggregate = null;
    agg?.beginWrapperDispose?.();
    try {
      if (!this.raw.released) {
        tryClose(this.raw);
        this.raw.Release();
      }
    } finally {
      if (agg) {
        if (agg.endWrapperDispose) {
          agg.endWrapperDispose();
        } else {
          agg[Symbol.dispose]();
        }
      }
    }
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

/** Extract a raw pointer address (`bigint`) from a `WinRTObject`, `COMPointer`, or `bigint`. */
export function unwrapWinRTPointer(value: WinRTObject | COMPointer | bigint | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  if (typeof value === "bigint") return value;
  return value.address;
}

const argIfaceCache = new Map<string, InterfaceDef<any>>();

function getArgInterface(iid: string): InterfaceDef<any> {
  const key = iid.toUpperCase();
  let iface = argIfaceCache.get(key);
  if (!iface) {
    iface = COMInterface({ name: `IWinRTArg_${key}`, iid: key, extends: IUnknown, methods: [] });
    argIfaceCache.set(key, iface);
  }
  return iface;
}

export interface MarshalledWinRTPointer {
  readonly ptr: bigint;
  readonly owned: COMPointer | null;
}

/**
 * Resolve a WinRT object / COM pointer argument to the exact COM interface IID
 * expected by the callee's ABI slot. Fast-paths when the pointer already holds
 * the expected IID; otherwise performs `QueryInterface` and returns an `owned`
 * pointer that the caller must release in `finally`.
 */
export function queryWinRTArgPointer(value: WinRTObject | COMPointer | bigint | null | undefined, expectedIid: string): MarshalledWinRTPointer {
  if (value === null || value === undefined) return { ptr: 0n, owned: null };
  if (typeof value === "bigint") return { ptr: value, owned: null };
  const raw = value instanceof WinRTObject ? value.raw : value;
  if (raw.address === 0n) return { ptr: 0n, owned: null };
  const currentIid = raw.interface?.iid?.toString();
  if (currentIid && currentIid.toUpperCase() === expectedIid.toUpperCase()) {
    return { ptr: raw.address, owned: null };
  }
  const qi = raw.QueryInterface(getArgInterface(expectedIid));
  return { ptr: qi.address, owned: qi };
}
