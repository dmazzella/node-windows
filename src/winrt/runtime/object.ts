import { addressof, c_void_p, cast, memmove, readValue, sizeof, Structure, writeValue } from "node-ctypes";
import { COMError, COMInterface, COMPointer, E_POINTER, IUnknown, IWeakReference, IWeakReferenceSource, resolveWeakReference, sync } from "@node-ctypes/comtypes";
import type { InterfaceDef, InterfacePointer } from "@node-ctypes/comtypes";
import { createHString, deleteHString, duplicateHString, getRuntimeClassName, IInspectable, readHString, tryClose } from "./native.ts";

export const ATTACH_WINRT_AGGREGATE = Symbol("node-windows.attachAggregate");
export const BORROW_WINRT_INNER = Symbol("node-windows.borrowInner");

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

function resolveProjectedWrapperCtor(
  instance: WinRTObject,
): (new (pointer: COMPointer) => WinRTObject) & { readonly defaultInterface?: InterfaceDef<any> } {
  let cur: unknown = instance.constructor;
  while (typeof cur === "function" && cur !== WinRTObject && cur !== Function.prototype) {
    if (Object.hasOwn(cur, "defaultInterface")) {
      return cur as (new (pointer: COMPointer) => WinRTObject) & { readonly defaultInterface?: InterfaceDef<any> };
    }
    cur = Object.getPrototypeOf(cur);
  }
  return WinRTObject;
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
    if (!(pointer instanceof COMPointer)) {
      throw new TypeError("WinRTObject constructor requires a COMPointer instance");
    }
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
   *
   * Note: When called on a user ES6 subclass of a `[Composable]` WinRT class,
   * `resolve()` constructs a new owned wrapper of the nearest projected WinRT base class.
   */
  asWeak(): WinRTWeakRef<this> {
    using source = this.raw.QueryInterface(IWeakReferenceSource);
    const weak = sync(source).GetWeakReference();
    if (!weak) throw new Error("IWeakReferenceSource::GetWeakReference returned NULL");
    const ctor = resolveProjectedWrapperCtor(this);
    const defaultIface = ctor.defaultInterface ?? this.raw.interface;
    return new WinRTWeakRef<this>(weak, ctor as new (pointer: COMPointer) => this, defaultIface);
  }

  /** Like {@link asWeak}, returning `null` if the object does not implement `IWeakReferenceSource`. */
  tryAsWeak(): WinRTWeakRef<this> | null {
    const source = this.raw.tryQueryInterface(IWeakReferenceSource);
    if (!source) return null;
    using owned = source;
    const weak = sync(owned).GetWeakReference();
    if (!weak) return null;
    const ctor = resolveProjectedWrapperCtor(this);
    const defaultIface = ctor.defaultInterface ?? this.raw.interface;
    return new WinRTWeakRef<this>(weak, ctor as new (pointer: COMPointer) => this, defaultIface);
  }

  /** Return the concrete WinRT runtime class name (`IInspectable::GetRuntimeClassName`). */
  getRuntimeClassName(): string {
    return getRuntimeClassName(this.raw);
  }

  /** Close (`IClosable::Close` when supported), release the COM reference, and dispose any attached COM aggregate when no external COM refs remain. */
  dispose(): void {
    const agg = this.#aggregate as (Disposable & { readonly innerUnknown?: COMPointer | null; beginWrapperDispose?: () => void; endWrapperDispose?: () => void }) | null;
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
        if (!agg.innerUnknown) {
          this.#aggregate = null;
        }
      }
    }
  }

  [Symbol.dispose](): void {
    this.dispose();
  }

  /** @internal Attach an outer COM aggregate after `createComposed(...)` constructs the wrapper. */
  [ATTACH_WINRT_AGGREGATE](aggregate: Disposable): void {
    this.#aggregate = aggregate;
  }

  /** @internal Return the attached aggregate's non-delegating `innerUnknown` pointer, if composed. */
  [BORROW_WINRT_INNER](): COMPointer | null {
    const agg = this.#aggregate as (Disposable & { readonly innerUnknown?: COMPointer | null }) | null;
    const inner = agg?.innerUnknown ?? null;
    return inner && !inner.released ? inner : null;
  }

  static [Symbol.hasInstance](instance: unknown): boolean {
    return isWinRTInstanceOf(instance, this);
  }
}

const pendingBaseLinks: Array<() => boolean> = [];

/**
 * Resolve all deferred cross-namespace WinRT base class prototype links queued
 * during circular ESM module initialization. Safe and idempotent to call at any time.
 */
export function flushProjectedBases(): void {
  for (let pass = 0; pass < 16 && pendingBaseLinks.length > 0; pass++) {
    let progressed = false;
    for (let i = pendingBaseLinks.length - 1; i >= 0; i--) {
      if (pendingBaseLinks[i]()) {
        pendingBaseLinks.splice(i, 1);
        progressed = true;
      }
    }
    if (!progressed) break;
  }
}

/**
 * Resolve a cross-namespace WinRT base class constructor for `class Derived extends ...`.
 * When circular ESM module evaluation encounters a TDZ `ReferenceError` on the sibling
 * namespace binding, returns a self-healing bridge subclass linked synchronously by
 * {@link flushProjectedBases} before user code executes.
 */
export function resolveProjectedBase<TBase extends abstract new (...args: any[]) => any>(getBase: () => TBase): TBase {
  try {
    const base = getBase();
    if (typeof base === "function") return base;
  } catch {
    // Sibling module is mid-evaluation in a circular ESM import graph (TDZ).
  }
  class DeferredProjectedBase extends WinRTObject {
    constructor(...args: any[]) {
      if (pendingBaseLinks.length > 0) flushProjectedBases();
      super(...(args as [COMPointer, (Disposable | null)?]));
    }
  }
  pendingBaseLinks.push(() => {
    try {
      const base = getBase();
      if (typeof base !== "function") return false;
      Object.setPrototypeOf(DeferredProjectedBase.prototype, base.prototype);
      Object.setPrototypeOf(DeferredProjectedBase, base);
      return true;
    } catch {
      return false;
    }
  });
  return DeferredProjectedBase as unknown as TBase;
}

/**
 * WinRT `instanceof` check supporting intra- and cross-namespace JS prototype
 * chains, separately generated projections (`ancestorClassNames`), and raw
 * `WinRTObject.fromAddress(...)` wrappers (via `defaultInterface` `QueryInterface` probe).
 */
export function isWinRTInstanceOf(
  value: unknown,
  targetClass: Function & { readonly className?: string; readonly defaultInterface?: InterfaceDef<any> },
): boolean {
  if (pendingBaseLinks.length > 0) flushProjectedBases();
  if (Function.prototype[Symbol.hasInstance].call(targetClass, value)) return true;
  if (targetClass === WinRTObject) return false;
  if (!Function.prototype[Symbol.hasInstance].call(WinRTObject, value)) return false;
  // Only projected WinRT classes (defining their own static `className`) participate in WinRT metadata/QI matching;
  // user ES6 subclasses rely strictly on their JS prototype chain checked above.
  if (!Object.hasOwn(targetClass, "className")) return false;
  const obj = value as WinRTObject;
  const ctor = obj.constructor as Function & { readonly className?: string; readonly ancestorClassNames?: ReadonlySet<string> };
  const targetName = targetClass.className;
  if (typeof targetName === "string" && targetName.length > 0) {
    if (ctor.className === targetName || ctor.ancestorClassNames?.has(targetName)) return true;
  }
  const targetAncestors = Object.hasOwn(targetClass, "ancestorClassNames")
    ? (targetClass as { readonly ancestorClassNames?: ReadonlySet<string> }).ancestorClassNames
    : undefined;
  const canProbePolymorphic =
    obj.constructor === WinRTObject ||
    (typeof ctor.className === "string" && ctor.className.length > 0 && Boolean(targetAncestors?.has(ctor.className))) ||
    Function.prototype.isPrototypeOf.call(obj.constructor, targetClass);
  if (canProbePolymorphic && !obj.released && Object.hasOwn(targetClass, "defaultInterface")) {
    const iface = targetClass.defaultInterface;
    if (iface && !iface.iid.equals(IInspectable.iid)) {
      try {
        const probe = obj.raw.tryQueryInterface(iface);
        if (probe) {
          probe.Release();
          return true;
        }
      } catch {
        return false;
      }
    }
  }
  return false;
}

/**
 * Borrow an `[Overridable]` interface pointer from `self`'s aggregated `innerUnknown`
 * when `self` is a composed subclass (so `super.measureOverride(...)` / `super.onLaunched(...)`
 * invokes C++/WinRT's base implementation without re-entering `outer`), or from `self.raw` otherwise.
 */
export function borrowOverrideBaseInterface<I extends InterfaceDef<any>>(
  self: WinRTObject,
  iface: I,
): { readonly ptr: InterfacePointer<I>; [Symbol.dispose](): void } {
  const inner = self[BORROW_WINRT_INNER]();
  return borrowWinRTInterface(inner ?? self.raw, iface);
}

/**
 * Transfer or `AddRef` a marshalled WinRT COM interface pointer into a native
 * `[out, retval]` pointer slot (used by value-returning WinRT delegates and overrides).
 */
export function writeWinRTOutPointer(outAddr: bigint, marshalled: MarshalledWinRTPointer): void {
  if (!outAddr || outAddr === 0n) {
    if (marshalled.owned && !marshalled.owned.released) marshalled.owned.Release();
    throw new COMError(E_POINTER);
  }
  try {
    if (marshalled.owned && !marshalled.owned.released) {
      writeValue(outAddr, c_void_p, marshalled.owned.address);
      marshalled.owned.detach();
    } else if (marshalled.ptr && marshalled.ptr !== 0n) {
      const addRefd = COMPointer.fromAddress(marshalled.ptr, IUnknown, { addRef: true });
      try {
        writeValue(outAddr, c_void_p, addRefd.address);
        addRefd.detach();
      } catch (err) {
        if (!addRefd.released) addRefd.Release();
        throw err;
      }
    } else {
      writeValue(outAddr, c_void_p, 0n);
    }
  } catch (err) {
    if (marshalled.owned && !marshalled.owned.released) marshalled.owned.Release();
    throw err;
  }
}

const noopDispose = (): void => {};

/**
 * Borrow an interface pointer for `iface` from `raw`: fast-paths with zero COM
 * calls when `raw.interface === iface`, otherwise performs `QueryInterface(iface)`
 * and releases the temporary pointer on `[Symbol.dispose]`.
 */
export function borrowWinRTInterface<I extends InterfaceDef<any>>(
  raw: COMPointer,
  iface: I,
): { readonly ptr: InterfacePointer<I>; [Symbol.dispose](): void } {
  if (raw.interface === iface) {
    return { ptr: raw as InterfacePointer<I>, [Symbol.dispose]: noopDispose };
  }
  const qi = raw.QueryInterface(iface);
  return {
    ptr: qi,
    [Symbol.dispose](): void {
      if (!qi.released) qi.Release();
    },
  };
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

const WINRT_HSTR_BOX = Symbol("winrt.hstring.init");
const WINRT_HSTR_ADOPT = Symbol("winrt.hstring.adopt");
const EMPTY_VOID_P = new c_void_p(0n);

const hstringTokenFinalizer = new FinalizationRegistry<bigint>((hs) => {
  if (hs) deleteHString(hs);
});

function boxOwnedHString(hs: bigint): unknown {
  if (!hs) return EMPTY_VOID_P;
  const token = { hs };
  hstringTokenFinalizer.register(token, hs);
  return cast({ _as_parameter_: hs, pin: token } as any, c_void_p);
}

function isPlainStructInit(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== "object" || Array.isArray(v) || ArrayBuffer.isView(v) || v instanceof ArrayBuffer) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

interface WinRTStructMeta {
  readonly hstringFields: ReadonlySet<string> | null;
  readonly fieldNames: readonly string[];
}

const winrtStructMetaCache = new WeakMap<Function, WinRTStructMeta>();

function collectWinRTStructMeta(Ctor: Function): WinRTStructMeta {
  const chain: Function[] = [];
  for (let cur: unknown = Ctor; typeof cur === "function" && cur !== WinRTStruct && cur !== Structure && cur !== Function.prototype; cur = Object.getPrototypeOf(cur)) {
    chain.push(cur);
  }
  chain.reverse();
  let hstrings: Set<string> | null = null;
  const fieldNames: string[] = [];
  for (const cls of chain) {
    if (Object.hasOwn(cls, "_hstringFields_")) {
      const list = (cls as { _hstringFields_?: readonly string[] })._hstringFields_;
      if (Array.isArray(list) && list.length > 0) {
        hstrings ??= new Set<string>();
        for (const n of list) hstrings.add(n);
      }
    }
    if (Object.hasOwn(cls, "_fields_")) {
      const f = (cls as { _fields_?: unknown })._fields_;
      if (Array.isArray(f)) {
        for (const entry of f) {
          if (Array.isArray(entry) && typeof entry[0] === "string") fieldNames.push(entry[0]);
        }
      }
    }
  }
  return { hstringFields: hstrings, fieldNames };
}

function getWinRTStructMeta(Ctor: Function): WinRTStructMeta {
  let meta = winrtStructMetaCache.get(Ctor);
  if (!meta) {
    meta = collectWinRTStructMeta(Ctor);
    winrtStructMetaCache.set(Ctor, meta);
  }
  return meta;
}

function patchWinRTStructDef(Ctor: Function, def: any): void {
  const meta = collectWinRTStructMeta(Ctor);
  const resolvedNames = Array.isArray(def?.fields) ? def.fields.map((f: { name: string }) => f.name) : meta.fieldNames;
  winrtStructMetaCache.set(Ctor, { hstringFields: meta.hstringFields, fieldNames: resolvedNames });
  const hset = meta.hstringFields;
  if (!hset || !def?.fieldWriters || !def?.fieldReaders) return;
  for (const fieldName of hset) {
    const origReader = def.fieldReaders[fieldName];
    if (typeof origReader === "function" && !(origReader as { _winrtHstr?: boolean })._winrtHstr) {
      const wrappedReader = (buf: Buffer, relOff?: number): string => {
        const raw = origReader(buf, relOff);
        return raw ? readHString(BigInt(raw)) : "";
      };
      (wrappedReader as { _winrtHstr?: boolean })._winrtHstr = true;
      def.fieldReaders[fieldName] = wrappedReader;
    }
    const origWriter = def.fieldWriters[fieldName];
    if (typeof origWriter === "function" && !(origWriter as { _winrtHstr?: boolean })._winrtHstr) {
      const wrappedWriter = (buf: Buffer, val: unknown, relOff?: number): void => {
        if (typeof val === "object" && val !== null && WINRT_HSTR_ADOPT in val) {
          origWriter(buf, boxOwnedHString((val as Record<symbol, bigint>)[WINRT_HSTR_ADOPT]), relOff);
          return;
        }
        const unwrapped = typeof val === "object" && val !== null && WINRT_HSTR_BOX in val ? (val as Record<symbol, unknown>)[WINRT_HSTR_BOX] : val;
        if (unwrapped === null || unwrapped === undefined || unwrapped === "" || unwrapped === 0n) {
          origWriter(buf, EMPTY_VOID_P, relOff);
          return;
        }
        if (typeof unwrapped === "string") {
          origWriter(buf, boxOwnedHString(createHString(unwrapped)), relOff);
          return;
        }
        if (typeof unwrapped === "bigint") {
          origWriter(buf, new c_void_p(unwrapped), relOff);
          return;
        }
        origWriter(buf, unwrapped, relOff);
      };
      (wrappedWriter as { _winrtHstr?: boolean })._winrtHstr = true;
      def.fieldWriters[fieldName] = wrappedWriter;
    }
  }
}

function collectHStringOffsets(Cls: Function, baseOffset = 0, out: number[] = []): number[] {
  if (typeof Cls !== "function") return out;
  sizeof(Cls as any);
  const def = (
    Cls as unknown as {
      _structDef?: {
        fields?: Array<{ name: string; offset: number; cls?: unknown }>;
      };
    }
  )._structDef;
  if (!Array.isArray(def?.fields)) return out;
  const meta = getWinRTStructMeta(Cls);
  for (const f of def.fields) {
    const absOff = baseOffset + f.offset;
    if (meta.hstringFields?.has(f.name)) {
      out.push(absOff);
    } else if (typeof f.cls === "function" && f.cls.prototype instanceof WinRTStruct) {
      collectHStringOffsets(f.cls, absOff, out);
    }
  }
  return out;
}

function sameOffsets(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * `ctypes.Structure` subclass for WinRT value structs containing `String` (`HSTRING`)
 * fields (e.g. `Windows.Storage.Search.SortEntry`, `Microsoft.UI.Xaml.Markup.XmlnsDefinition`).
 * Automatically marshals JS `string` <-> native `HSTRING` on both reads and writes
 * (including `NODE_CTYPES_NO_EXTERNAL_BUFFERS=1` mirror mode) and frees owned `HSTRING`s on GC.
 */
export class WinRTStruct<TFields extends Record<string, any> = Record<string, any>> extends Structure {
  declare static _hstringFields_?: readonly string[];

  static get _structDef(): any {
    return Reflect.get(Structure, "_structDef", this);
  }

  static set _structDef(def: any) {
    winrtStructMetaCache.delete(this);
    if (def !== null && def !== undefined) {
      patchWinRTStructDef(this, def);
    }
    Reflect.set(Structure, "_structDef", def, this);
  }

  /** Adopt ownership of any non-null `HSTRING` handles written directly into `instance._buffer` by a native `[out]` call. */
  static adoptOut<T extends WinRTStruct>(instance: T): T {
    const Ctor = instance.constructor;
    const def = (
      Ctor as unknown as {
        _structDef?: {
          fields?: Array<{ name: string; offset: number; cls?: unknown }>;
          fieldWriters?: Record<string, (buf: Buffer, val: unknown, relOff?: number) => void>;
        };
      }
    )._structDef;
    const meta = getWinRTStructMeta(Ctor);
    if (Array.isArray(def?.fields)) {
      const buf = instance._buffer;
      for (const f of def.fields) {
        if (meta.hstringFields?.has(f.name)) {
          const raw = readValue(buf, c_void_p, f.offset);
          const hs = raw ? BigInt(raw) : 0n;
          if (hs !== 0n) def.fieldWriters?.[f.name]?.(buf, { [WINRT_HSTR_ADOPT]: hs });
        } else if (typeof (f.cls as { adoptOut?: unknown } | undefined)?.adoptOut === "function") {
          const sub = (instance as Record<string, unknown>)[f.name];
          if (sub instanceof WinRTStruct) WinRTStruct.adoptOut(sub);
        }
      }
    }
    return instance;
  }

  /**
   * Copy `instance` into a native `[out]` buffer at `outAddr` (e.g. `IReference<T>::get_Value`),
   * duplicating every non-null `HSTRING` field via `WindowsDuplicateString` so the caller receives
   * independent owned `HSTRING` handles without aliasing or invalidating `instance`.
   */
  static copyToOut(instance: Structure, outAddr: bigint, schemaClass: Function = instance?.constructor): void {
    if (!(instance instanceof Structure)) {
      throw new TypeError("WinRTStruct.copyToOut requires a ctypes.Structure instance");
    }
    if (!outAddr || outAddr === 0n) {
      throw new TypeError("WinRTStruct.copyToOut requires a non-null output address");
    }
    const targetBytes = sizeof(schemaClass as any);
    const srcBytes = sizeof(instance);
    if (srcBytes !== targetBytes) {
      throw new RangeError(`Struct size mismatch: expected ${targetBytes} bytes, got ${srcBytes}`);
    }
    const targetOffsets = collectHStringOffsets(schemaClass);
    if (instance.constructor !== schemaClass) {
      const srcOffsets = collectHStringOffsets(instance.constructor);
      if (!sameOffsets(srcOffsets, targetOffsets)) {
        throw new TypeError("Incompatible Structure layout for WinRTStruct HSTRING fields");
      }
    }
    memmove(outAddr, addressof(instance), targetBytes);
    const duplicated: Array<{ readonly slotAddr: bigint; readonly hs: bigint }> = [];
    try {
      for (const off of targetOffsets) {
        const slotAddr = outAddr + BigInt(off);
        const raw = readValue(slotAddr, c_void_p);
        const srcHs = raw ? BigInt(raw) : 0n;
        if (srcHs !== 0n) {
          const dupHs = duplicateHString(srcHs);
          writeValue(slotAddr, c_void_p, dupHs);
          duplicated.push({ slotAddr, hs: dupHs });
        }
      }
    } catch (err) {
      for (const d of duplicated) {
        writeValue(d.slotAddr, c_void_p, 0n);
        deleteHString(d.hs);
      }
      throw err;
    }
  }

  /** Clone a layout-compatible `WinRTStruct` into a new `TargetClass` instance with independently duplicated `HSTRING` fields. */
  static cloneAs<T extends WinRTStruct>(TargetClass: new () => T, source: Structure): T {
    if (!(source instanceof Structure)) {
      throw new TypeError("WinRTStruct.cloneAs requires a ctypes.Structure instance");
    }
    const targetBytes = sizeof(TargetClass as any);
    const srcBytes = sizeof(source);
    if (srcBytes !== targetBytes) {
      throw new RangeError(`Struct size mismatch: expected ${targetBytes} bytes, got ${srcBytes}`);
    }
    if (source.constructor !== TargetClass) {
      if (!sameOffsets(collectHStringOffsets(source.constructor), collectHStringOffsets(TargetClass))) {
        throw new TypeError("Incompatible Structure layout for WinRTStruct HSTRING fields");
      }
    }
    const copy = new TargetClass();
    WinRTStruct.copyToOut(source, addressof(copy), TargetClass);
    return WinRTStruct.adoptOut(copy);
  }

  /** Copy a same-sized plain (non-`HSTRING`) `Structure` into a new `TargetClass` instance (mirror-mode safe). */
  static copyPlainAs<T extends Structure>(TargetClass: new () => T, source: Structure): T {
    if (!(source instanceof Structure)) {
      throw new TypeError("WinRTStruct.copyPlainAs requires a ctypes.Structure instance");
    }
    const targetBytes = sizeof(TargetClass as any);
    const srcBytes = sizeof(source);
    if (srcBytes !== targetBytes) {
      throw new RangeError(`Struct size mismatch: expected ${targetBytes} bytes, got ${srcBytes}`);
    }
    if (collectHStringOffsets(source.constructor).length > 0) {
      throw new TypeError("Cannot reinterpret an HSTRING-owning WinRTStruct as a plain Structure");
    }
    const copy = new TargetClass();
    memmove(addressof(copy), addressof(source), targetBytes);
    return copy;
  }

  /** View a same-sized plain (non-`HSTRING`) `Structure` as `TargetClass` at its native address (mirror-mode safe). */
  static viewPlainAs<T extends Structure>(TargetClass: { new (): T; from_address(address: bigint): T }, source: Structure): T {
    if (!(source instanceof Structure)) {
      throw new TypeError("WinRTStruct.viewPlainAs requires a ctypes.Structure instance");
    }
    const targetBytes = sizeof(TargetClass as any);
    const srcBytes = sizeof(source);
    if (srcBytes !== targetBytes) {
      throw new RangeError(`Struct size mismatch: expected ${targetBytes} bytes, got ${srcBytes}`);
    }
    if (collectHStringOffsets(source.constructor).length > 0) {
      throw new TypeError("Cannot reinterpret an HSTRING-owning WinRTStruct as a plain Structure");
    }
    return TargetClass.from_address(addressof(source));
  }

  constructor(init?: TFields);
  constructor(...args: any[]);
  constructor(...args: any[]) {
    const meta = getWinRTStructMeta(new.target);
    if (meta.hstringFields && args.length > 0) {
      if (args.length === 1 && isPlainStructInit(args[0])) {
        const src = args[0];
        let clone: Record<string, unknown> | null = null;
        for (const k of Object.keys(src)) {
          if (meta.hstringFields.has(k) && typeof src[k] === "string") {
            clone ??= { ...src };
            clone[k] = { [WINRT_HSTR_BOX]: src[k] };
          }
        }
        if (clone) args = [clone];
      } else if (meta.fieldNames.length > 0) {
        let cloned: unknown[] | null = null;
        for (let i = 0; i < args.length && i < meta.fieldNames.length; i++) {
          if (meta.hstringFields.has(meta.fieldNames[i]) && typeof args[i] === "string") {
            cloned ??= [...args];
            cloned[i] = { [WINRT_HSTR_BOX]: args[i] };
          }
        }
        if (cloned) args = cloned;
      }
    }
    super(...args);
  }
}
