import { setTimeout as sleep } from "node:timers/promises";
import { byref, c_int32, c_uint32, c_uint8, c_void_p, memmove } from "node-ctypes";
import { checkHRESULT, COMInterface, COMObject, COMPointer, HRESULT, IUnknown, S_OK, STDMETHOD, sync } from "@node-ctypes/comtypes";
import type { InterfaceDef, InterfacePointer } from "@node-ctypes/comtypes";
import {
  AsyncStatus,
  coTaskMemFree,
  IAgileObject,
  IAsyncAction,
  IAsyncActionCompletedHandler,
  IAsyncActionWithProgressRaw,
  IAsyncInfo,
  IAsyncOperationRaw,
  IAsyncOperationWithProgressRaw,
  IInspectable,
  IIterableRaw,
  IIteratorRaw,
  IKeyValuePairRaw,
  IReferenceRaw,
  IVectorViewRaw,
} from "./native.ts";
import { queryWinRTArgPointer, WinRTObject } from "./object.ts";
import type { MarshalledWinRTPointer } from "./object.ts";

const completedHandlerInterfaces = new Map<string, InterfaceDef<any>>();
const completedHandlerClasses = new WeakMap<InterfaceDef<any>, new (onDone: (status: number) => void) => COMObject>();

function getCompletedHandlerInterface(iid: string): InterfaceDef<any> {
  const key = iid.toUpperCase();
  let iface = completedHandlerInterfaces.get(key);
  if (!iface) {
    iface = COMInterface({
      name: `IAsyncOperationCompletedHandler_${key.slice(1, 9)}`,
      iid: key,
      extends: IUnknown,
      methods: [STDMETHOD(HRESULT, "onCompleted", [c_void_p, c_int32])],
    });
    completedHandlerInterfaces.set(key, iface);
  }
  return iface;
}

function getCompletedHandlerClass(handlerIface: InterfaceDef<any>): new (onDone: (status: number) => void) => COMObject {
  let Cls = completedHandlerClasses.get(handlerIface);
  if (!Cls) {
    Cls = class CompletedDelegate extends COMObject {
      static _com_interfaces_ = [handlerIface, IAgileObject];
      static _threading_ = "free" as const;
      readonly #onDone: (status: number) => void;

      constructor(onDone: (status: number) => void) {
        super();
        this.enableFreeThreadedMarshaler();
        this.#onDone = onDone;
      }

      onCompleted(_asyncInfo: unknown, asyncStatus: number): number {
        this.#onDone(asyncStatus);
        return S_OK;
      }
    };
    completedHandlerClasses.set(handlerIface, Cls);
  }
  return Cls;
}

export interface AwaitAsyncOptions {
  /** PIID of `IAsyncOperationCompletedHandler<T>` for zero-polling event completion. */
  readonly completedHandlerIid?: string;
  /** Optional timeout in milliseconds. When omitted or `<= 0`, waits indefinitely until settled or `signal` aborts. */
  readonly timeoutMs?: number;
  /** Optional `AbortSignal` to cancel the underlying `IAsyncInfo` cooperatively. */
  readonly signal?: AbortSignal;
}

/** Options accepted by generated WinRT `*Async(...)` projection methods (`timeoutMs` and `signal`). */
export type WinRTAsyncCallOptions = Omit<AwaitAsyncOptions, "completedHandlerIid">;

const MAX_TIMER_MS = 0x7fffffff;

async function awaitAsyncCore<I extends InterfaceDef<any>, T>(addr: bigint, iface: I, label: string, readResult: (op: InterfacePointer<I>) => T, handlerIface: InterfaceDef<any> | null, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  if (!addr) throw new Error(`WinRT ${label} pointer is NULL`);
  const op = COMPointer.fromAddress(addr, iface);
  let info: InterfacePointer<typeof IAsyncInfo> | null = null;

  const cancelBestEffort = () => {
    if (!info || info.released) return;
    try {
      sync(info).Cancel();
    } catch {
      // Ignore cancel failure.
    }
  };

  const finalize = () => {
    if (info && !info.released) {
      try {
        sync(info).Close();
      } catch {
        // Best-effort close.
      }
      if (!info.released) info.Release();
    }
    if (!op.released) op.Release();
  };

  try {
    info = op.QueryInterface(IAsyncInfo);
    if (signal?.aborted) {
      cancelBestEffort();
      throw signal.reason ?? new DOMException(`WinRT ${label} was aborted`, "AbortError");
    }

    const statusBox = new c_int32(0);
    const statusRef = byref(statusBox);
    sync(info).get_Status(statusRef);
    let status = Number(statusBox.value);

    if (status === AsyncStatus.Started) {
      const hasTimeout = timeoutMs > 0 && Number.isFinite(timeoutMs);
      if (handlerIface) {
        const HandlerClass = getCompletedHandlerClass(handlerIface);
        status = await new Promise<number>((resolve, reject) => {
          let settled = false;
          let handlerPtr: InterfacePointer<any> | null = null;
          let timer: ReturnType<typeof setTimeout> | null = null;
          // `COMObject` `_threading_ = "free"` callbacks are `.unref()`'d in `@node-ctypes/comtypes`;
          // keep a lightweight ref'd handle active while awaiting background WinRT completion when no
          // user `timeoutMs` timer is set so standalone top-level `await` scripts never exit prematurely.
          let keepAliveTimer: ReturnType<typeof setInterval> | null = hasTimeout ? null : setInterval(() => {}, MAX_TIMER_MS);
          const cleanupWait = () => {
            if (timer !== null) {
              clearTimeout(timer);
              timer = null;
            }
            if (keepAliveTimer !== null) {
              clearInterval(keepAliveTimer);
              keepAliveTimer = null;
            }
            if (signal && onAbort) signal.removeEventListener("abort", onAbort);
          };
          const onAbort = signal
            ? () => {
                if (settled) return;
                settled = true;
                cleanupWait();
                cancelBestEffort();
                handlerPtr?.Release();
                reject(signal.reason ?? new DOMException(`WinRT ${label} was aborted`, "AbortError"));
              }
            : null;
          if (hasTimeout) {
            const deadline = Date.now() + timeoutMs;
            const armTimer = () => {
              if (settled) return;
              const remaining = deadline - Date.now();
              if (remaining <= 0) {
                settled = true;
                cleanupWait();
                cancelBestEffort();
                handlerPtr?.Release();
                reject(new Error(`WinRT ${label} timed out after ${timeoutMs}ms`));
              } else {
                timer = setTimeout(armTimer, Math.min(remaining, MAX_TIMER_MS));
              }
            };
            armTimer();
          }
          if (signal && onAbort) signal.addEventListener("abort", onAbort, { once: true });

          const delegate = new HandlerClass((asyncStatus) => {
            if (!settled) {
              settled = true;
              cleanupWait();
              setImmediate(() => {
                handlerPtr?.Release();
                resolve(asyncStatus);
              });
            }
          });
          handlerPtr = delegate.QueryInterface(handlerIface);
          try {
            (sync(op) as unknown as { put_Completed(ptr: bigint): void }).put_Completed(handlerPtr.address);
          } catch (error) {
            if (!settled) {
              settled = true;
              cleanupWait();
              handlerPtr.Release();
              reject(error);
            }
          }
        });
      } else {
        const deadline = hasTimeout ? Date.now() + timeoutMs : Infinity;
        while (status === AsyncStatus.Started) {
          if (signal?.aborted) {
            cancelBestEffort();
            throw signal.reason ?? new DOMException(`WinRT ${label} was aborted`, "AbortError");
          }
          if (hasTimeout && Date.now() >= deadline) {
            cancelBestEffort();
            throw new Error(`WinRT ${label} timed out after ${timeoutMs}ms`);
          }
          await sleep(5);
          sync(info).get_Status(statusRef);
          status = Number(statusBox.value);
        }
      }
    }

    if (status === AsyncStatus.Canceled) {
      if (signal?.aborted) throw signal.reason ?? new DOMException(`WinRT ${label} was aborted`, "AbortError");
      throw new Error(`WinRT ${label} was canceled`);
    }
    if (status === AsyncStatus.Error) {
      // Calling GetResults() on a failed WinRT async operation originates the
      // operation's IRestrictedErrorInfo on this thread, which comtypes 0.4+
      // captures automatically into COMError.details.restrictedDescription.
      readResult(op);
      const errBox = new c_int32(0);
      sync(info).get_ErrorCode(byref(errBox));
      checkHRESULT(Number(errBox.value), `WinRT ${label}`);
      throw new Error(`WinRT ${label} failed`);
    }

    return readResult(op);
  } finally {
    finalize();
  }
}

/**
 * Await a WinRT `IAsyncAction` using `IAsyncActionCompletedHandler` (zero polling).
 * Takes ownership of `actionAddr` and closes/releases it when settled.
 */
export function awaitWinRTAction(actionAddr: bigint, options: number | WinRTAsyncCallOptions = {}): Promise<void> {
  const timeoutMs = typeof options === "number" ? options : (options.timeoutMs ?? 0);
  const signal = typeof options === "number" ? undefined : options.signal;
  return awaitAsyncCore(
    actionAddr,
    IAsyncAction,
    "IAsyncAction",
    (action) => {
      sync(action).GetResults();
    },
    IAsyncActionCompletedHandler,
    timeoutMs,
    signal,
  );
}

/**
 * Await any WinRT `IAsyncOperation<T>` and convert the raw result buffer/pointer
 * via `readResult(op)`.
 *
 * When `options.completedHandlerIid` is provided, attaches a free-threaded
 * `IAsyncOperationCompletedHandler<T>` (`put_Completed`, zero polling); otherwise
 * falls back to lightweight `IAsyncInfo::get_Status` polling.
 *
 * Takes ownership of `opAddr` and closes/releases it after reading results.
 */
export function awaitWinRTAsync<T>(opAddr: bigint, readResult: (op: InterfacePointer<typeof IAsyncOperationRaw>) => T, options: AwaitAsyncOptions = {}): Promise<T> {
  return awaitAsyncCore(opAddr, IAsyncOperationRaw, "IAsyncOperation", readResult, options.completedHandlerIid ? getCompletedHandlerInterface(options.completedHandlerIid) : null, options.timeoutMs ?? 0, options.signal);
}

/**
 * Await a WinRT `IAsyncOperationWithProgress<TResult, TProgress>` (slots 8/10 for
 * `put_Completed` / `GetResults`), taking ownership of `opAddr`.
 */
export function awaitWinRTAsyncWithProgress<T>(opAddr: bigint, readResult: (op: InterfacePointer<typeof IAsyncOperationWithProgressRaw>) => T, options: AwaitAsyncOptions = {}): Promise<T> {
  return awaitAsyncCore(opAddr, IAsyncOperationWithProgressRaw, "IAsyncOperationWithProgress", readResult, options.completedHandlerIid ? getCompletedHandlerInterface(options.completedHandlerIid) : null, options.timeoutMs ?? 0, options.signal);
}

/**
 * Await a WinRT `IAsyncActionWithProgress<TProgress>`, taking ownership of `actionAddr`.
 */
export function awaitWinRTActionWithProgress(actionAddr: bigint, options: AwaitAsyncOptions = {}): Promise<void> {
  return awaitAsyncCore(
    actionAddr,
    IAsyncActionWithProgressRaw,
    "IAsyncActionWithProgress",
    (action) => {
      sync(action).GetResults();
    },
    options.completedHandlerIid ? getCompletedHandlerInterface(options.completedHandlerIid) : null,
    options.timeoutMs ?? 0,
    options.signal,
  );
}

/**
 * Unwrap a nullable WinRT `IReference<T>` (`0n` -> `null`), releasing the
 * `IReference` COM pointer after reading its value.
 */
export function readReference<T>(refAddr: bigint, readValue: (ref: InterfacePointer<typeof IReferenceRaw>) => T): T | null {
  if (!refAddr || refAddr === 0n) return null;
  using ref = COMPointer.fromAddress(refAddr, IReferenceRaw);
  return readValue(ref);
}

function disposeCollectedItem(item: unknown): void {
  if ((typeof item === "object" && item !== null) || typeof item === "function") {
    const disposable = item as { [Symbol.dispose]?: () => void };
    const disposeFn = disposable[Symbol.dispose];
    if (typeof disposeFn === "function") {
      try {
        disposeFn.call(disposable);
      } catch {
        // Best-effort cleanup when a multi-item read fails partway through.
      }
    }
  }
}

function* emptyIterator<T>(): IterableIterator<T> {}

function ownedIterator<T>(owner: COMPointer, body: () => Generator<T, void, unknown>): IterableIterator<T> {
  let gen: Generator<T, void, unknown> | null = null;
  let closed = false;
  const releaseOwner = (): void => {
    closed = true;
    if (!owner.released) owner.Release();
  };
  return {
    next(): IteratorResult<T> {
      if (closed) return { done: true, value: undefined };
      try {
        gen ??= body();
        const res = gen.next();
        if (res.done) releaseOwner();
        return res;
      } catch (err) {
        releaseOwner();
        throw err;
      }
    },
    return(value?: unknown): IteratorResult<T> {
      if (closed) return { done: true, value: value as undefined };
      try {
        if (gen) return gen.return(value as undefined);
        return { done: true, value: value as undefined };
      } finally {
        releaseOwner();
      }
    },
    throw(err?: unknown): IteratorResult<T> {
      if (closed) throw err;
      try {
        if (gen) return gen.throw(err);
        throw err;
      } finally {
        releaseOwner();
      }
    },
    [Symbol.iterator]() {
      return this;
    },
  };
}

/**
 * Lazily iterate a WinRT `IVectorView<T>` or `IVector<T>` one element at a time,
 * releasing `viewAddr` deterministically when iteration finishes or exits early.
 */
export function iterateVectorView<T>(viewAddr: bigint, readElement: (view: InterfacePointer<typeof IVectorViewRaw>, index: number) => T): IterableIterator<T> {
  if (!viewAddr) return emptyIterator();
  const view = COMPointer.fromAddress(viewAddr, IVectorViewRaw);
  return ownedIterator(view, function* () {
    const sizeBox = new c_uint32(0);
    sync(view).get_Size(byref(sizeBox));
    const count = Number(sizeBox.value);
    for (let index = 0; index < count; index++) {
      yield readElement(view, index);
    }
  });
}

/**
 * Read every element of a WinRT `IVectorView<T>` or `IVector<T>` (both share
 * slots 6 `GetAt` and 7 `get_Size`) into a JavaScript array, releasing the view.
 */
export function readVectorView<T>(viewAddr: bigint, readElement: (view: InterfacePointer<typeof IVectorViewRaw>, index: number) => T): T[] {
  if (!viewAddr) return [];
  using view = COMPointer.fromAddress(viewAddr, IVectorViewRaw);
  const sizeBox = new c_uint32(0);
  sync(view).get_Size(byref(sizeBox));
  const count = Number(sizeBox.value);
  const items: T[] = [];
  try {
    for (let index = 0; index < count; index++) {
      items.push(readElement(view, index));
    }
    return items;
  } catch (err) {
    for (const item of items) disposeCollectedItem(item);
    throw err;
  }
}

class CTypeLookup<V> {
  readonly #obj = new WeakMap<object, V>();
  readonly #prim = new Map<unknown, V>();

  get(key: unknown): V | undefined {
    return (typeof key === "object" && key !== null) || typeof key === "function" ? this.#obj.get(key) : this.#prim.get(key);
  }

  set(key: unknown, value: V): void {
    if ((typeof key === "object" && key !== null) || typeof key === "function") {
      this.#obj.set(key, value);
    } else {
      this.#prim.set(key, value);
    }
  }
}

const DEFAULT_IVECTOR_IID = "{913337E9-11A1-4345-A3A2-4E7F956E222D}";
const DEFAULT_IMAP_IID = "{3C2925FE-8519-45C1-AA79-197B6718C1C1}";

const vectorInterfaces = new CTypeLookup<Map<string, InterfaceDef<any>>>();
let vectorInterfaceSeq = 0;

function getVectorInterface(elemCType: unknown, iid: string = DEFAULT_IVECTOR_IID): InterfaceDef<any> {
  const normIid = iid.toUpperCase();
  let byIid = vectorInterfaces.get(elemCType);
  if (!byIid) {
    byIid = new Map();
    vectorInterfaces.set(elemCType, byIid);
  }
  let iface = byIid.get(normIid);
  if (!iface) {
    iface = COMInterface({
      name: `IVectorRaw_${++vectorInterfaceSeq}`,
      iid: normIid,
      extends: IInspectable,
      methods: [
        STDMETHOD(HRESULT, "GetAt", [c_uint32, c_void_p]),
        STDMETHOD(HRESULT, "get_Size", [c_void_p]),
        STDMETHOD(HRESULT, "GetView", [c_void_p]),
        STDMETHOD(HRESULT, "IndexOf", [elemCType as any, c_void_p, c_void_p]),
        STDMETHOD(HRESULT, "SetAt", [c_uint32, elemCType as any]),
        STDMETHOD(HRESULT, "InsertAt", [c_uint32, elemCType as any]),
        STDMETHOD(HRESULT, "RemoveAt", [c_uint32]),
        STDMETHOD(HRESULT, "Append", [elemCType as any]),
        STDMETHOD(HRESULT, "RemoveAtEnd", []),
        STDMETHOD(HRESULT, "Clear", []),
      ],
    });
    byIid.set(normIid, iface);
  }
  return iface;
}

/**
 * Typed mutable wrapper for a WinRT `Windows.Foundation.Collections.IVector<T>`.
 * Supports `size`, `getAt`, `toArray`, iteration, `setAt`, `insertAt`, `append`,
 * `removeAt`, `removeAtEnd`, `clear`, and `Disposable` (`using`).
 */
export class WinRTVector<T, TIn = T> implements Disposable, Iterable<T> {
  readonly raw: InterfacePointer<any>;
  readonly #readElement: (vec: InterfacePointer<typeof IVectorViewRaw>, index: number) => T;
  readonly #writeElement: (value: TIn, invoke: (abiArg: unknown) => void) => void;

  constructor(
    vectorAddr: bigint,
    elemCType: unknown,
    readElement: (vec: InterfacePointer<typeof IVectorViewRaw>, index: number) => T,
    writeElement: (value: TIn, invoke: (abiArg: unknown) => void) => void,
    addRef = false,
    iid?: string,
  ) {
    const iface = getVectorInterface(elemCType, iid);
    this.raw = COMPointer.fromAddress(vectorAddr, iface, { addRef });
    this.#readElement = readElement;
    this.#writeElement = writeElement;
  }

  get address(): bigint {
    return this.raw.address;
  }

  get released(): boolean {
    return this.raw.released;
  }

  #syncRaw(): {
    get_Size(out: unknown): void;
    SetAt(index: number, value: unknown): void;
    InsertAt(index: number, value: unknown): void;
    Append(value: unknown): void;
    RemoveAt(index: number): void;
    RemoveAtEnd(): void;
    Clear(): void;
  } {
    return sync(this.raw) as any;
  }

  get size(): number {
    const sizeBox = new c_uint32(0);
    this.#syncRaw().get_Size(byref(sizeBox));
    return Number(sizeBox.value);
  }

  getAt(index: number): T {
    return this.#readElement(this.raw as unknown as InterfacePointer<typeof IVectorViewRaw>, index);
  }

  toArray(): T[] {
    const count = this.size;
    const view = this.raw as unknown as InterfacePointer<typeof IVectorViewRaw>;
    const items: T[] = [];
    try {
      for (let i = 0; i < count; i++) items.push(this.#readElement(view, i));
      return items;
    } catch (err) {
      for (const item of items) disposeCollectedItem(item);
      throw err;
    }
  }

  *[Symbol.iterator](): IterableIterator<T> {
    const count = this.size;
    const view = this.raw as unknown as InterfacePointer<typeof IVectorViewRaw>;
    for (let i = 0; i < count; i++) yield this.#readElement(view, i);
  }

  setAt(index: number, value: TIn): void {
    this.#writeElement(value, (abiArg) => {
      this.#syncRaw().SetAt(index, abiArg);
    });
  }

  insertAt(index: number, value: TIn): void {
    this.#writeElement(value, (abiArg) => {
      this.#syncRaw().InsertAt(index, abiArg);
    });
  }

  append(value: TIn): void {
    this.#writeElement(value, (abiArg) => {
      this.#syncRaw().Append(abiArg);
    });
  }

  removeAt(index: number): void {
    this.#syncRaw().RemoveAt(index);
  }

  removeAtEnd(): void {
    this.#syncRaw().RemoveAtEnd();
  }

  clear(): void {
    this.#syncRaw().Clear();
  }

  dispose(): void {
    if (!this.raw.released) this.raw.Release();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

/** Options for {@link wrapVector} and {@link wrapMap} ownership / `QueryInterface` resolution. */
export interface WrapCollectionOptions {
  /** Expected parameterized interface IID (`PIID`). When provided, resolves the target to `iid` via `QueryInterface`. */
  readonly iid?: string;
  /**
   * Whether to `AddRef()` the incoming pointer instead of adopting an existing reference.
   * Defaults to `false` for raw `bigint` addresses (preserving `[out, retval]` adoption)
   * and `true` for live `WinRTObject` / `COMPointer` instances (preventing COM double-release).
   */
  readonly addRef?: boolean;
}

function resolveCollectionPointer(target: bigint | WinRTObject | COMPointer | MarshalledWinRTPointer | null | undefined, options?: WrapCollectionOptions): { readonly addr: bigint; readonly addRef: boolean } | null {
  if (target === null || target === undefined || target === 0n) return null;
  if (typeof target === "bigint") {
    if (options?.iid) {
      using base = COMPointer.fromAddress(target, IInspectable, { addRef: options.addRef ?? false });
      const q = queryWinRTArgPointer(base, options.iid);
      if (!q.ptr) return null;
      if (q.owned) return { addr: q.owned.detach(), addRef: false };
      return { addr: base.detach(), addRef: false };
    }
    return { addr: target, addRef: options?.addRef ?? false };
  }
  if (!(target instanceof WinRTObject) && !(target instanceof COMPointer) && "ptr" in target && "owned" in target) {
    if (!target.ptr) return null;
    if (options?.addRef === true) {
      if (options.iid) {
        if (target.owned) {
          const q = queryWinRTArgPointer(target.owned, options.iid);
          if (!q.ptr) return null;
          if (q.owned) return { addr: q.owned.detach(), addRef: false };
          return { addr: q.ptr, addRef: true };
        }
        using tmp = COMPointer.fromAddress(target.ptr, IInspectable, { addRef: true });
        const q = queryWinRTArgPointer(tmp, options.iid);
        if (!q.ptr) return null;
        if (q.owned) return { addr: q.owned.detach(), addRef: false };
        return { addr: tmp.detach(), addRef: false };
      }
      return { addr: target.ptr, addRef: true };
    }
    if (target.owned) {
      if (options?.iid) {
        using owned = target.owned;
        const q = queryWinRTArgPointer(owned, options.iid);
        if (!q.ptr) return null;
        if (q.owned) return { addr: q.owned.detach(), addRef: false };
        return { addr: owned.detach(), addRef: false };
      }
      return { addr: target.owned.detach(), addRef: false };
    }
    if (options?.iid) {
      using tmp = COMPointer.fromAddress(target.ptr, IInspectable, { addRef: options.addRef ?? true });
      const q = queryWinRTArgPointer(tmp, options.iid);
      if (!q.ptr) return null;
      if (q.owned) return { addr: q.owned.detach(), addRef: false };
      return { addr: tmp.detach(), addRef: false };
    }
    return { addr: target.ptr, addRef: options?.addRef ?? true };
  }
  const raw = target instanceof WinRTObject ? target.raw : target;
  if (!raw.address) return null;
  if (options?.iid) {
    const q = queryWinRTArgPointer(raw, options.iid);
    if (!q.ptr) return null;
    if (q.owned) {
      return { addr: q.owned.detach(), addRef: false };
    }
    return { addr: q.ptr, addRef: options.addRef ?? true };
  }
  return { addr: raw.address, addRef: options?.addRef ?? true };
}

/**
 * Wrap a WinRT `IVector<T>` (from a raw `bigint` `[out, retval]` address, a live
 * `WinRTObject` / `COMPointer`, or a `MarshalledWinRTPointer` from `queryWinRTArgPointer`)
 * in a mutable `WinRTVector<T, TIn>`, or `null` if NULL.
 *
 * - Passing a raw `bigint` adopts ownership by default (`addRef: false`).
 * - Passing a `WinRTObject` or `COMPointer` borrows safely with `AddRef()` (`addRef: true`,
 *   or `QueryInterface(options.iid)` when `options.iid` is given).
 * - Passing a `MarshalledWinRTPointer` consumes `owned.detach()` (or `AddRef`s when `owned`
 *   was fast-pathed as `null`), preventing `FinalizationRegistry` double-release crashes.
 */
export function wrapVector<T, TIn = T>(
  target: bigint | WinRTObject | COMPointer | MarshalledWinRTPointer | null | undefined,
  elemCType: unknown,
  readElement: (vec: InterfacePointer<typeof IVectorViewRaw>, index: number) => T,
  writeElement: (value: TIn, invoke: (abiArg: unknown) => void) => void,
  options?: WrapCollectionOptions,
): WinRTVector<T, TIn> | null {
  getVectorInterface(elemCType, options?.iid);
  const resolved = resolveCollectionPointer(target, options);
  if (!resolved) return null;
  return new WinRTVector(resolved.addr, elemCType, readElement, writeElement, resolved.addRef, options?.iid);
}

const mapInterfaces = new CTypeLookup<CTypeLookup<Map<string, InterfaceDef<any>>>>();
let mapInterfaceSeq = 0;

function getMapInterface(keyCType: unknown, valCType: unknown, iid: string = DEFAULT_IMAP_IID): InterfaceDef<any> {
  const normIid = iid.toUpperCase();
  let byVal = mapInterfaces.get(keyCType);
  if (!byVal) {
    byVal = new CTypeLookup();
    mapInterfaces.set(keyCType, byVal);
  }
  let byIid = byVal.get(valCType);
  if (!byIid) {
    byIid = new Map();
    byVal.set(valCType, byIid);
  }
  let iface = byIid.get(normIid);
  if (!iface) {
    iface = COMInterface({
      name: `IMapRaw_${++mapInterfaceSeq}`,
      iid: normIid,
      extends: IInspectable,
      methods: [
        STDMETHOD(HRESULT, "Lookup", [keyCType as any, c_void_p]),
        STDMETHOD(HRESULT, "get_Size", [c_void_p]),
        STDMETHOD(HRESULT, "HasKey", [keyCType as any, c_void_p]),
        STDMETHOD(HRESULT, "GetView", [c_void_p]),
        STDMETHOD(HRESULT, "Insert", [keyCType as any, valCType as any, c_void_p]),
        STDMETHOD(HRESULT, "Remove", [keyCType as any]),
        STDMETHOD(HRESULT, "Clear", []),
      ],
    });
    byIid.set(normIid, iface);
  }
  return iface;
}

/**
 * Typed mutable wrapper for a WinRT `Windows.Foundation.Collections.IMap<K, V>`
 * (such as `PropertySet`, `ValueSet`, or WinUI 3 `ResourceDictionary`).
 */
export class WinRTMap<K, V, KIn = K, VIn = V> implements Disposable, Iterable<[K, V]> {
  readonly raw: InterfacePointer<any>;
  readonly #iterablePiid: string;
  readonly #writeKey: (key: KIn, invoke: (abiKey: unknown) => void) => void;
  readonly #writeValue: (val: VIn, invoke: (abiVal: unknown) => void) => void;
  readonly #readLookup: (invoke: (outArg: unknown) => void) => V;
  readonly #readPairKey: (pair: InterfacePointer<typeof IKeyValuePairRaw>) => K;
  readonly #readPairValue: (pair: InterfacePointer<typeof IKeyValuePairRaw>) => V;

  constructor(
    mapAddr: bigint,
    keyCType: unknown,
    valCType: unknown,
    iterablePiid: string,
    writeKey: (key: KIn, invoke: (abiKey: unknown) => void) => void,
    writeValue: (val: VIn, invoke: (abiVal: unknown) => void) => void,
    readLookup: (invoke: (outArg: unknown) => void) => V,
    readPairKey: (pair: InterfacePointer<typeof IKeyValuePairRaw>) => K,
    readPairValue: (pair: InterfacePointer<typeof IKeyValuePairRaw>) => V,
    addRef = false,
    iid?: string,
  ) {
    const iface = getMapInterface(keyCType, valCType, iid);
    this.raw = COMPointer.fromAddress(mapAddr, iface, { addRef });
    this.#iterablePiid = iterablePiid;
    this.#writeKey = writeKey;
    this.#writeValue = writeValue;
    this.#readLookup = readLookup;
    this.#readPairKey = readPairKey;
    this.#readPairValue = readPairValue;
  }

  get address(): bigint {
    return this.raw.address;
  }

  get released(): boolean {
    return this.raw.released;
  }

  #syncRaw(): {
    Lookup(key: unknown, out: unknown): void;
    get_Size(out: unknown): void;
    HasKey(key: unknown, out: unknown): void;
    Insert(key: unknown, value: unknown, replacedOut: unknown): void;
    Remove(key: unknown): void;
    Clear(): void;
  } {
    return sync(this.raw) as any;
  }

  get size(): number {
    const sizeBox = new c_uint32(0);
    this.#syncRaw().get_Size(byref(sizeBox));
    return Number(sizeBox.value);
  }

  hasKey(key: KIn): boolean {
    const out = new c_uint8(0);
    this.#writeKey(key, (abiKey) => {
      this.#syncRaw().HasKey(abiKey, byref(out));
    });
    return out.value !== 0;
  }

  lookup(key: KIn): V {
    let result!: V;
    this.#writeKey(key, (abiKey) => {
      result = this.#readLookup((outArg) => {
        this.#syncRaw().Lookup(abiKey, outArg);
      });
    });
    return result;
  }

  insert(key: KIn, value: VIn): boolean {
    const replaced = new c_uint8(0);
    this.#writeKey(key, (abiKey) => {
      this.#writeValue(value, (abiVal) => {
        this.#syncRaw().Insert(abiKey, abiVal, byref(replaced));
      });
    });
    return replaced.value !== 0;
  }

  remove(key: KIn): void {
    this.#writeKey(key, (abiKey) => {
      this.#syncRaw().Remove(abiKey);
    });
  }

  clear(): void {
    this.#syncRaw().Clear();
  }

  toMap(): Map<K, V> {
    if (this.raw.released || !this.raw.address) return new Map();
    this.raw.AddRef();
    return readMapView(this.raw.address, this.#iterablePiid, this.#readPairKey, this.#readPairValue);
  }

  *[Symbol.iterator](): IterableIterator<[K, V]> {
    if (this.raw.released || !this.raw.address) return;
    this.raw.AddRef();
    yield* iterateMapView(this.raw.address, this.#iterablePiid, this.#readPairKey, this.#readPairValue);
  }

  dispose(): void {
    if (!this.raw.released) this.raw.Release();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

/** Wrap a WinRT `IMap<K, V>` pointer/object in a mutable {@link WinRTMap}, or `null` if NULL. */
export function wrapMap<K, V, KIn = K, VIn = V>(
  target: bigint | WinRTObject | COMPointer | MarshalledWinRTPointer | null | undefined,
  keyCType: unknown,
  valCType: unknown,
  iterablePiid: string,
  writeKey: (key: KIn, invoke: (abiKey: unknown) => void) => void,
  writeValue: (val: VIn, invoke: (abiVal: unknown) => void) => void,
  readLookup: (invoke: (outArg: unknown) => void) => V,
  readPairKey: (pair: InterfacePointer<typeof IKeyValuePairRaw>) => K,
  readPairValue: (pair: InterfacePointer<typeof IKeyValuePairRaw>) => V,
  options?: WrapCollectionOptions,
): WinRTMap<K, V, KIn, VIn> | null {
  getMapInterface(keyCType, valCType, options?.iid);
  const resolved = resolveCollectionPointer(target, options);
  if (!resolved) return null;
  return new WinRTMap(resolved.addr, keyCType, valCType, iterablePiid, writeKey, writeValue, readLookup, readPairKey, readPairValue, resolved.addRef, options?.iid);
}

/**
 * Lazily iterate a WinRT `IIterable<T>` one element at a time, releasing both
 * the iterable and its `IIterator<T>` deterministically on completion or early exit.
 */
export function iterateIterable<T>(iterableAddr: bigint, readCurrent: (iter: InterfacePointer<typeof IIteratorRaw>) => T): IterableIterator<T> {
  if (!iterableAddr) return emptyIterator();
  const iterable = COMPointer.fromAddress(iterableAddr, IIterableRaw);
  return ownedIterator(iterable, function* () {
    const iterOut = new c_void_p(0n);
    sync(iterable).First(byref(iterOut));
    const iterAddr = BigInt(iterOut.value ?? 0n);
    if (!iterAddr) return;
    using iter = COMPointer.fromAddress(iterAddr, IIteratorRaw);

    const hasBox = new c_uint8(0);
    const hasRef = byref(hasBox);
    const syncIter = sync(iter);
    syncIter.get_HasCurrent(hasRef);
    while (hasBox.value !== 0) {
      const item = readCurrent(iter);
      yield item;
      syncIter.MoveNext(hasRef);
    }
  });
}

/**
 * Iterate any WinRT `IIterable<T>` into a JavaScript array, releasing both the
 * iterable and its `IIterator<T>`.
 */
export function readIterable<T>(iterableAddr: bigint, readCurrent: (iter: InterfacePointer<typeof IIteratorRaw>) => T): T[] {
  if (!iterableAddr) return [];
  using iterable = COMPointer.fromAddress(iterableAddr, IIterableRaw);
  const iterOut = new c_void_p(0n);
  sync(iterable).First(byref(iterOut));
  const iterAddr = BigInt(iterOut.value ?? 0n);
  if (!iterAddr) return [];
  using iter = COMPointer.fromAddress(iterAddr, IIteratorRaw);

  const items: T[] = [];
  const hasBox = new c_uint8(0);
  const hasRef = byref(hasBox);
  const syncIter = sync(iter);
  syncIter.get_HasCurrent(hasRef);
  try {
    while (hasBox.value !== 0) {
      items.push(readCurrent(iter));
      syncIter.MoveNext(hasRef);
    }
    return items;
  } catch (err) {
    for (const item of items) disposeCollectedItem(item);
    throw err;
  }
}

const iterableInterfaces = new Map<string, InterfaceDef<any>>();

function getIterableInterface(piid: string): InterfaceDef<any> {
  const key = piid.toUpperCase();
  let iface = iterableInterfaces.get(key);
  if (!iface) {
    iface = COMInterface({
      name: `IIterable_${key.slice(1, 9)}`,
      iid: key,
      extends: IInspectable,
      methods: [STDMETHOD(HRESULT, "First", [c_void_p])],
    });
    iterableInterfaces.set(key, iface);
  }
  return iface;
}

/**
 * Lazily iterate a WinRT `IMapView<K, V>` or `IMap<K, V>` one `[key, value]` pair
 * at a time via `IIterable<IKeyValuePair<K, V>>` (`iterablePiid`), releasing all
 * COM pointers deterministically even on early `break` / `return` / `throw`.
 */
export function iterateMapView<K, V>(
  mapAddr: bigint,
  iterablePiid: string,
  readKey: (pair: InterfacePointer<typeof IKeyValuePairRaw>) => K,
  readValue: (pair: InterfacePointer<typeof IKeyValuePairRaw>) => V,
): IterableIterator<[K, V]> {
  if (!mapAddr) return emptyIterator();
  const map = COMPointer.fromAddress(mapAddr, IInspectable);
  return ownedIterator(map, function* () {
    const iterableIface = getIterableInterface(iterablePiid);
    using iterable = map.QueryInterface(iterableIface);

    const iterOut = new c_void_p(0n);
    sync(iterable).First(byref(iterOut));
    const iterAddr = BigInt(iterOut.value ?? 0n);
    if (!iterAddr) return;
    using iter = COMPointer.fromAddress(iterAddr, IIteratorRaw);

    const hasBox = new c_uint8(0);
    const hasRef = byref(hasBox);
    const pairOut = new c_void_p(0n);
    const pairRef = byref(pairOut);
    const syncIter = sync(iter);
    syncIter.get_HasCurrent(hasRef);
    while (hasBox.value !== 0) {
      pairOut.value = 0n;
      syncIter.get_Current(pairRef);
      const pairAddr = BigInt(pairOut.value ?? 0n);
      if (pairAddr) {
        let entry: [K, V];
        {
          using pair = COMPointer.fromAddress(pairAddr, IKeyValuePairRaw);
          let hasKey = false;
          let key!: K;
          try {
            key = readKey(pair);
            hasKey = true;
            entry = [key, readValue(pair)];
          } catch (err) {
            if (hasKey) disposeCollectedItem(key);
            throw err;
          }
        }
        yield entry;
      }
      syncIter.MoveNext(hasRef);
    }
  });
}

/**
 * Read a WinRT `IMapView<K, V>` or `IMap<K, V>` into a JavaScript `Map<K, V>`
 * by `QueryInterface`ing `IIterable<IKeyValuePair<K, V>>` (`iterablePiid`),
 * releasing all COM pointers afterwards.
 */
export function readMapView<K, V>(mapAddr: bigint, iterablePiid: string, readKey: (pair: InterfacePointer<typeof IKeyValuePairRaw>) => K, readValue: (pair: InterfacePointer<typeof IKeyValuePairRaw>) => V): Map<K, V> {
  const result = new Map<K, V>();
  if (!mapAddr) return result;
  using map = COMPointer.fromAddress(mapAddr, IInspectable);
  const iterableIface = getIterableInterface(iterablePiid);
  using iterable = map.QueryInterface(iterableIface);

  const iterOut = new c_void_p(0n);
  sync(iterable).First(byref(iterOut));
  const iterAddr = BigInt(iterOut.value ?? 0n);
  if (!iterAddr) return result;
  using iter = COMPointer.fromAddress(iterAddr, IIteratorRaw);

  const hasBox = new c_uint8(0);
  const hasRef = byref(hasBox);
  const pairOut = new c_void_p(0n);
  const pairRef = byref(pairOut);
  const syncIter = sync(iter);
  syncIter.get_HasCurrent(hasRef);
  try {
    while (hasBox.value !== 0) {
      pairOut.value = 0n;
      syncIter.get_Current(pairRef);
      const pairAddr = BigInt(pairOut.value ?? 0n);
      if (pairAddr) {
        using pair = COMPointer.fromAddress(pairAddr, IKeyValuePairRaw);
        let hasKey = false;
        let key!: K;
        try {
          key = readKey(pair);
          hasKey = true;
          result.set(key, readValue(pair));
        } catch (err) {
          if (hasKey) disposeCollectedItem(key);
          throw err;
        }
      }
      syncIter.MoveNext(hasRef);
    }
    return result;
  } catch (err) {
    for (const [k, v] of result) {
      disposeCollectedItem(k);
      disposeCollectedItem(v);
    }
    throw err;
  }
}

/**
 * Copy `length` bytes out of a WinRT `ReceiveArray` (`CoTaskMemAlloc`'d buffer)
 * into a Node `Buffer`, freeing `dataPtr` with `CoTaskMemFree`.
 */
export function takeCoTaskMemBytes(dataPtr: bigint, length: number): Buffer {
  if (!dataPtr || dataPtr === 0n || length <= 0) {
    coTaskMemFree(dataPtr);
    return Buffer.alloc(0);
  }
  try {
    const out = Buffer.allocUnsafe(length);
    memmove(out, dataPtr, length);
    return out;
  } finally {
    coTaskMemFree(dataPtr);
  }
}

const eventHandlerInterfaces = new Map<string, InterfaceDef<any>>();
const typedEventHandlerClasses = new WeakMap<InterfaceDef<any>, new (cb: (senderAddr: bigint, argsAddr: bigint) => void) => COMObject>();

/**
 * Create a free-threaded WinRT `TypedEventHandler<TSender, TArgs>` COM delegate
 * with the computed `piid`. Caller owns the returned COM pointer and must
 * release it after calling `remove_<Event>(token)`.
 */
export function createTypedEventHandler(piid: string, callback: (senderAddr: bigint, argsAddr: bigint) => void): InterfacePointer<any> {
  const key = piid.toUpperCase();
  let iface = eventHandlerInterfaces.get(key);
  if (!iface) {
    iface = COMInterface({
      name: `TypedEventHandler_${key.slice(1, 9)}`,
      iid: key,
      extends: IUnknown,
      methods: [STDMETHOD(HRESULT, "onEvent", [c_void_p, c_void_p])],
    });
    eventHandlerInterfaces.set(key, iface);
  }
  let Delegate = typedEventHandlerClasses.get(iface);
  if (!Delegate) {
    const eventIface = iface;
    Delegate = class TypedEventDelegate extends COMObject {
      static _com_interfaces_ = [eventIface, IAgileObject];
      static _threading_ = "free" as const;
      readonly #callback: (senderAddr: bigint, argsAddr: bigint) => void;

      constructor(cb: (senderAddr: bigint, argsAddr: bigint) => void) {
        super();
        this.enableFreeThreadedMarshaler();
        this.#callback = cb;
      }

      onEvent(sender: bigint | null, args: bigint | null): number {
        const s = sender ? BigInt(sender) : 0n;
        const a = args ? BigInt(args) : 0n;
        try {
          this.#callback(s, a);
        } catch (err) {
          queueMicrotask(() => {
            throw err;
          });
        }
        return S_OK;
      }
    };
    typedEventHandlerClasses.set(iface, Delegate);
  }

  return new Delegate(callback).QueryInterface(iface);
}

const delegateCtypeIds = new WeakMap<object, number>();
const delegatePrimIds = new Map<unknown, number>();
let nextDelegateCtypeId = 1;
let winrtDelegateSeq = 0;

function delegateArgTypeId(t: unknown): number {
  if ((typeof t === "object" && t !== null) || typeof t === "function") {
    let id = delegateCtypeIds.get(t);
    if (id === undefined) {
      id = nextDelegateCtypeId++;
      delegateCtypeIds.set(t, id);
    }
    return id;
  }
  let id = delegatePrimIds.get(t);
  if (id === undefined) {
    id = nextDelegateCtypeId++;
    delegatePrimIds.set(t, id);
  }
  return id;
}

const winrtDelegateCache = new Map<string, { readonly iface: InterfaceDef<any>; readonly Delegate: new (cb: (...args: any[]) => void) => COMObject }>();

/**
 * Create a free-threaded WinRT delegate COM server (`[DelegateIface, IAgileObject]`)
 * with exact per-parameter FFI ABI `argTypes` (`c_uint8` for `Boolean`, `c_float`/`c_double`
 * for `XMM` floats, `c_int32`/`c_int64` for signed scalars, `GUID` / `Structure` for value structs,
 * `c_void_p` for interface/HSTRING pointers).
 */
export function createWinRTDelegate(iid: string, argTypes: readonly unknown[], callback: (...args: any[]) => void): InterfacePointer<any> {
  const normIid = iid.toUpperCase();
  const cacheKey = `${normIid}|${argTypes.map(delegateArgTypeId).join(",")}`;
  let entry = winrtDelegateCache.get(cacheKey);
  if (!entry) {
    const iface = COMInterface({
      name: `WinRTDelegateTyped_${normIid.slice(1, 9)}_${++winrtDelegateSeq}`,
      iid: normIid,
      extends: IUnknown,
      methods: [STDMETHOD(HRESULT, "onEvent", argTypes as any[])],
    });
    const Delegate = class WinRTTypedDelegate extends COMObject {
      static _com_interfaces_ = [iface, IAgileObject];
      static _threading_ = "free" as const;
      readonly #callback: (...args: any[]) => void;

      constructor(cb: (...args: any[]) => void) {
        super();
        this.enableFreeThreadedMarshaler();
        this.#callback = cb;
      }

      onEvent(...args: any[]): number {
        try {
          this.#callback(...args);
        } catch (err) {
          queueMicrotask(() => {
            throw err;
          });
        }
        return S_OK;
      }
    };
    entry = { iface, Delegate };
    winrtDelegateCache.set(cacheKey, entry);
  }
  return new entry.Delegate(callback).QueryInterface(entry.iface);
}

const singleArgHandlerInterfaces = new Map<string, InterfaceDef<any>>();
const singleArgHandlerClasses = new WeakMap<InterfaceDef<any>, new (cb: (...args: bigint[]) => void) => COMObject>();

/**
 * Create a free-threaded WinRT `EventHandler<T>` or single-argument custom delegate
 * (`Invoke(IInspectable* sender, T args)` — note WinRT `EventHandler<T>` has 2 params `(sender, args)`,
 * whereas custom delegates with 0 or 1 param are supported via `paramCount`).
 */
export function createDelegateHandler(iid: string, paramCount: 0 | 1 | 2, callback: (...args: bigint[]) => void): InterfacePointer<any> {
  if (paramCount === 2) {
    return createTypedEventHandler(iid, (a, b) => callback(a, b));
  }
  const key = `${iid.toUpperCase()}:${paramCount}`;
  let iface = singleArgHandlerInterfaces.get(key);
  if (!iface) {
    const argTypes = paramCount === 1 ? [c_void_p] : [];
    iface = COMInterface({
      name: `WinRTDelegate_${iid.slice(1, 9)}_${paramCount}`,
      iid: iid.toUpperCase(),
      extends: IUnknown,
      methods: [STDMETHOD(HRESULT, "onEvent", argTypes)],
    });
    singleArgHandlerInterfaces.set(key, iface);
  }
  let Delegate = singleArgHandlerClasses.get(iface);
  if (!Delegate) {
    const delegateIface = iface;
    const hasArg = paramCount === 1;
    Delegate = class SingleArgDelegate extends COMObject {
      static _com_interfaces_ = [delegateIface, IAgileObject];
      static _threading_ = "free" as const;
      readonly #callback: (...args: bigint[]) => void;

      constructor(cb: (...args: bigint[]) => void) {
        super();
        this.enableFreeThreadedMarshaler();
        this.#callback = cb;
      }

      onEvent(a?: bigint | null): number {
        try {
          if (hasArg) this.#callback(a ? BigInt(a) : 0n);
          else this.#callback();
        } catch (err) {
          queueMicrotask(() => {
            throw err;
          });
        }
        return S_OK;
      }
    };
    singleArgHandlerClasses.set(iface, Delegate);
  }

  return new Delegate(callback).QueryInterface(iface);
}
