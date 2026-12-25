import { c_char_p, c_int, c_ssize_t, c_uint, c_void_p, c_wchar_p, cast, CDLL, Executor, Structure, Union, WinDLL } from "node-ctypes";
import type { ExecutorOptions, ExecutorTarget, SimpleCDataInstance } from "node-ctypes";
import { COMObject, GUID, IAgileObject, IWeakReferenceSource, pumpMessages, startMessagePump, waitAndPumpMessages } from "@node-ctypes/comtypes";
import type { InterfaceDef, Threading } from "@node-ctypes/comtypes";

/** Bound native Win32 FFI function supporting sync, libuv threadpool (`callAsync`), and `Executor` (`callOn`) calls. */
export type Win32BoundFunction = ((...args: any[]) => any) & {
  callAsync(...args: any[]): Promise<any>;
  callOn(target: ExecutorTarget, ...args: any[]): Promise<any>;
};

/** Composite Win32 `PROPERTYKEY` / `DEVPROPKEY` constant (`{ fmtid: GUID, pid: number }`). */
export interface Win32PropertyKey {
  readonly fmtid: GUID;
  readonly pid: number;
}

/** Argument accepted by Win32 P/Invoke callback parameters (a `WINFUNCTYPE`/`CFUNCTYPE` callback, raw pointer, or `null`). */
export type Win32CallbackArg = { readonly pointer: bigint } | { readonly _as_parameter_: bigint } | bigint | number | null;

/** Pointer-valued `node-ctypes` simple scalar instance (`c_void_p`, `c_char_p`, `c_wchar_p`). */
export type Win32PointerScalar = SimpleCDataInstance<bigint | string | null, "pointer" | "string" | "wstring">;

/** String input accepted by Win32 `PWSTR` / `PCWSTR` / `PSTR` / `PCSTR` parameters and struct fields (including `MAKEINTRESOURCE` integer IDs). */
export type Win32StringArg = string | number | Buffer | ArrayBufferView | Win32PointerScalar | bigint | null;

/** Kind of pointer-valued field inside a generated Win32 `Structure` or `Union`. */
export type Win32PtrFieldKind = "utf16" | "ansi" | "ptr";

/** Options for {@link implementCOM}. */
export interface ImplementCOMOptions {
  /** Threading model for COM callbacks (`"free"` for MTA, `"apartment"` for STA; default `"free"`). */
  readonly threading?: Threading;
  /** Aggregate the Windows Free-Threaded Marshaler and expose `IAgileObject` (default `true` when `threading === "free"`). */
  readonly agile?: boolean;
  /** Optional debug name for the generated `COMObject` subclass. */
  readonly name?: string;
}

const comImplClassCache = new Map<string, new (impl: Record<string, unknown>) => COMObject>();

function getOrCreateComImplClass(interfaces: readonly InterfaceDef<any>[], threading: Threading, agile: boolean, name: string): new (impl: Record<string, unknown>) => COMObject {
  const effectiveInterfaces = [...interfaces];
  if (agile && !effectiveInterfaces.includes(IAgileObject)) effectiveInterfaces.push(IAgileObject);
  if (!effectiveInterfaces.includes(IWeakReferenceSource)) effectiveInterfaces.push(IWeakReferenceSource);
  const key = `${threading}|${agile ? 1 : 0}|${effectiveInterfaces.map((i) => i.iid.toString()).join(",")}`;
  let Cls = comImplClassCache.get(key);
  if (!Cls) {
    class DynamicComImpl extends COMObject {
      static override _com_interfaces_ = effectiveInterfaces;
      static override _threading_ = threading;

      constructor(methods: Record<string, unknown>) {
        super();
        Object.assign(this, methods);
        if (agile) this.enableFreeThreadedMarshaler();
      }
    }
    Object.defineProperty(DynamicComImpl, "name", { value: name });
    Cls = DynamicComImpl;
    comImplClassCache.set(key, Cls);
  }
  return Cls;
}

/**
 * Create a live COM object implementing one or more Win32/COM interfaces in
 * TypeScript (the `@node-ctypes/windows` counterpart to `windows-rs`'s `#[implement(...)]`).
 *
 * Built on `@node-ctypes/comtypes`'s `COMObject` — supports STA/MTA threading,
 * `IAgileObject` + Free-Threaded Marshaler (`agile: true`), and `IWeakReferenceSource`
 * (`GetWeakReference()`).
 */
export function implementCOM<const Ifaces extends readonly [InterfaceDef<any>, ...InterfaceDef<any>[]]>(interfaces: Ifaces, methods: Record<string, (...args: any[]) => any>, options: ImplementCOMOptions = {}): COMObject {
  if (!interfaces.length) throw new TypeError("implementCOM requires at least one COM interface");
  const threading = options.threading ?? "free";
  const agile = options.agile ?? threading === "free";
  const name = options.name ?? `COMImpl(${interfaces.map((i) => i.name).join(",")})`;
  const Cls = getOrCreateComImplClass(interfaces, threading, agile, name);
  return new Cls(methods);
}

const dllCache = new Map<string, CDLL>();

/**
 * Load and cache a Win32 DLL (`WinDLL` or `CDLL`) by lowercased name, ABI, and
 * `use_last_error` setting. Shared across all generated Win32 namespace modules.
 */
export function loadWin32Dll(name: string, abi: "winapi" | "cdecl" = "winapi", useLastError = false): CDLL {
  const key = `${name.toLowerCase()}|${abi}|${useLastError ? 1 : 0}`;
  let lib = dllCache.get(key);
  if (!lib) {
    lib = abi === "cdecl" ? new CDLL(name, { use_last_error: useLastError }) : new WinDLL(name, { use_last_error: useLastError });
    dllCache.set(key, lib);
  }
  return lib;
}

/**
 * Unwrap a `node-ctypes` `Structure`, `Union` (including `GUID`), or callback
 * (`WINFUNCTYPE` / `CFUNCTYPE`) to its native buffer or pointer address when
 * passed to a Win32 `c_void_p` parameter.
 */
export function unwrapWin32Pointer(value: unknown): unknown {
  if (value instanceof Structure || value instanceof Union) return value._buffer;
  if ((typeof value === "function" || (typeof value === "object" && value !== null)) && !("_as_parameter_" in value) && "pointer" in value && typeof (value as { pointer: unknown }).pointer === "bigint") {
    return { _as_parameter_: (value as { pointer: bigint }).pointer, pin: value };
  }
  return value;
}

/**
 * Marshal a Win32 `PWSTR` / `PCWSTR` argument:
 * - `string`, `null`, `undefined` pass straight through to `c_wchar_p`
 * - `number` / `bigint` (`MAKEINTRESOURCEW(id)` or raw pointer address) wraps in `c_wchar_p(addr)` (`0` / `0n` -> `null`)
 * - pointer-valued `SimpleCData` (`c_void_p`, `c_char_p`) casts to `c_wchar_p` (preserving `keptObjects`)
 * - plain `Buffer` / `ArrayBufferView` passes zero-copy when already UTF-16 NUL-terminated, or copies with a trailing 2-byte NUL terminator to prevent Buffer pool slab over-reads
 */
export function unwrapWin32WideString(value: unknown): unknown {
  if (value === null || value === undefined || typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") {
    return value === 0 || value === 0n ? null : new c_wchar_p(value);
  }
  if (typeof value === "object") {
    if ((value as { _isSimpleCDataInstance?: boolean })._isSimpleCDataInstance === true && !(value instanceof c_wchar_p)) {
      if ((value as { constructor?: { _isPointerValued?: boolean } }).constructor?._isPointerValued === true) {
        return cast(value as any, c_wchar_p);
      }
      return value;
    }
    if (ArrayBuffer.isView(value)) {
      const tagged = value as unknown as { _charKind?: string; _arrayType?: unknown; _pointerType?: unknown; _structDef?: unknown };
      if (tagged._charKind !== undefined || tagged._arrayType !== undefined || tagged._pointerType !== undefined || tagged._structDef !== undefined) {
        return value;
      }
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      const len = bytes.byteLength;
      if (len >= 2 && (len & 1) === 0 && bytes[len - 2] === 0 && bytes[len - 1] === 0) {
        return bytes;
      }
      const aligned = len + (len & 1);
      const copy = new Uint8Array(aligned + 2);
      copy.set(bytes);
      return copy;
    }
  }
  return value;
}

/**
 * Marshal a Win32 `PSTR` / `PCSTR` argument:
 * - `string`, `Buffer`, `null`, `undefined` pass straight through to `c_char_p`
 * - `number` / `bigint` (`MAKEINTRESOURCEA(id)` / `GetProcAddress` ordinal or raw address) wraps in `c_char_p(addr)` (`0` / `0n` -> `null`)
 * - pointer-valued `SimpleCData` (`c_void_p`, `c_wchar_p`) casts to `c_char_p` (preserving `keptObjects`)
 */
export function unwrapWin32AnsiString(value: unknown): unknown {
  if (value === null || value === undefined || typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") {
    return value === 0 || value === 0n ? null : new c_char_p(value);
  }
  if (typeof value === "object" && (value as { _isSimpleCDataInstance?: boolean })._isSimpleCDataInstance === true && !(value instanceof c_char_p)) {
    if ((value as { constructor?: { _isPointerValued?: boolean } }).constructor?._isPointerValued === true) {
      return cast(value as any, c_char_p);
    }
  }
  return value;
}

/**
 * Marshal an `[Out]` or `[In, Out]` Win32 `PSTR` argument bound as `c_void_p`:
 * encodes JS `string` arguments into a mutable NUL-terminated UTF-8 `Buffer`
 * (retained across sync, `callAsync`, and `callOn` calls) while passing caller
 * `Buffer`s, `ArrayBufferView`s, `Win32PointerScalar`s, and raw addresses in-place.
 */
export function unwrapWin32OutAnsiString(value: unknown): unknown {
  if (typeof value === "string") {
    return Buffer.from(`${value}\0`, "utf8");
  }
  return value;
}

function isPlainInitObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function coerceWin32StructPointer(value: unknown, kind: Win32PtrFieldKind): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === "bigint" || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof c_void_p) return value;
  if (typeof value === "string") {
    const encoded = kind === "ansi" ? Buffer.from(`${value}\0`, "utf8") : Buffer.from(`${value}\0`, "utf16le");
    return cast(encoded, c_void_p);
  }
  if (typeof value === "object" || typeof value === "function") {
    try {
      return cast(value as any, c_void_p);
    } catch (err) {
      if ("pointer" in (value as object) && typeof (value as { pointer: unknown }).pointer === "bigint") {
        // Pin custom `{ pointer: bigint }` objects directly inside `node-ctypes`'s root-ArrayBuffer
        // `keptObjects` table via `_as_parameter_` so subarrays, ExplicitLayout, nested structs,
        // `from_buffer_copy`, and mirror mode all retain the owner identically.
        return cast({ _as_parameter_: (value as { pointer: bigint }).pointer, pin: value } as any, c_void_p);
      }
      throw err;
    }
  }
  return value;
}

interface Win32AggregateMeta {
  readonly ptrFields: Readonly<Record<string, Win32PtrFieldKind>> | null;
  readonly fieldNames: readonly string[];
}

const aggregateMetaCache = new WeakMap<Function, Win32AggregateMeta>();

function collectWin32AggregateMeta(Ctor: Function): Win32AggregateMeta {
  const chain: Function[] = [];
  for (
    let cur: unknown = Ctor;
    typeof cur === "function" && cur !== Win32Structure && cur !== Win32Union && cur !== Structure && cur !== Union && cur !== Function.prototype;
    cur = Object.getPrototypeOf(cur)
  ) {
    chain.push(cur);
  }
  chain.reverse();

  let mergedPtr: Record<string, Win32PtrFieldKind> | null = null;
  const fieldNames: string[] = [];
  for (const cls of chain) {
    if (Object.hasOwn(cls, "_ptrFields_")) {
      const pf = (cls as { _ptrFields_?: Readonly<Record<string, Win32PtrFieldKind>> })._ptrFields_;
      if (pf) {
        mergedPtr ??= {};
        Object.assign(mergedPtr, pf);
      }
    }
    if (Object.hasOwn(cls, "_fields_")) {
      const f = (cls as { _fields_?: unknown })._fields_;
      if (Array.isArray(f)) {
        for (const entry of f) {
          if (Array.isArray(entry) && typeof entry[0] === "string") {
            fieldNames.push(entry[0]);
          }
        }
      } else if (f && typeof f === "object") {
        for (const k of Object.keys(f)) fieldNames.push(k);
      }
    }
  }
  return { ptrFields: mergedPtr, fieldNames };
}

function getWin32AggregateMeta(Ctor: Function): Win32AggregateMeta {
  let meta = aggregateMetaCache.get(Ctor);
  if (!meta) {
    meta = collectWin32AggregateMeta(Ctor);
    aggregateMetaCache.set(Ctor, meta);
  }
  return meta;
}

function patchWin32AggregateDef(Ctor: Function, def: any): void {
  const meta = collectWin32AggregateMeta(Ctor);
  const resolvedNames = Array.isArray(def?.fields) ? def.fields.map((f: { name: string }) => f.name) : meta.fieldNames;
  aggregateMetaCache.set(Ctor, { ptrFields: meta.ptrFields, fieldNames: resolvedNames });
  const ptrFields = meta.ptrFields;
  if (!ptrFields || !def?.fieldWriters) return;
  for (const [fieldName, kind] of Object.entries(ptrFields)) {
    const orig = def.fieldWriters[fieldName];
    if (typeof orig === "function" && !(orig as { _win32Pinned?: boolean })._win32Pinned) {
      const wrapped = (buf: Buffer, val: unknown, relOff?: number) => {
        orig(buf, coerceWin32StructPointer(val, kind), relOff);
      };
      (wrapped as { _win32Pinned?: boolean })._win32Pinned = true;
      def.fieldWriters[fieldName] = wrapped;
    }
  }
}

function preCoerceWin32InitArgs(meta: Win32AggregateMeta, args: unknown[]): unknown[] {
  const ptrFields = meta.ptrFields;
  if (!ptrFields) return args;
  // `node-ctypes`'s `buildInitializers` takes a scalar fast-path (`rawWrite`) when `typeof val !== "object"`
  // (e.g. `typeof val === "string"` or `typeof val === "function"` for `WINFUNCTYPE` callbacks). Pre-converting
  // strings/functions to `c_void_p` instances (`typeof === "object"`) routes them through `fieldWriters` + `keepAlive`.
  if (args.length === 1 && isPlainInitObject(args[0])) {
    const src = args[0];
    let clone: Record<string, unknown> | null = null;
    for (const key of Object.keys(src)) {
      const kind = ptrFields[key];
      if (!kind) continue;
      const v = src[key];
      if (typeof v === "string" || typeof v === "function") {
        clone ??= { ...src };
        clone[key] = coerceWin32StructPointer(v, kind);
      }
    }
    return clone ? [clone] : args;
  }
  const fieldNames = meta.fieldNames;
  if (fieldNames.length > 0) {
    let cloned: unknown[] | null = null;
    for (let i = 0; i < args.length && i < fieldNames.length; i++) {
      const kind = ptrFields[fieldNames[i]];
      if (!kind) continue;
      const v = args[i];
      if (typeof v === "string" || typeof v === "function") {
        cloned ??= [...args];
        cloned[i] = coerceWin32StructPointer(v, kind);
      }
    }
    return cloned ?? args;
  }
  return args;
}

/**
 * `ctypes.Structure` subclass for generated Win32 structures with pointer, string
 * (`PWSTR`/`PCWSTR`/`PSTR`/`PCSTR`), or callback (`WINFUNCTYPE`) fields.
 *
 * Patches `def.fieldWriters` inside `static set _structDef` *before* `node-ctypes`
 * compiles `buildInitializers`, `mirroredAccessors` (`NODE_CTYPES_NO_EXTERNAL_BUFFERS=1`),
 * and prototype descriptors, automatically pinning JS `string`s, `Buffer`s,
 * `TypedArray`s, nested `Structure`s, and callbacks in `keptObjects` (including
 * across user subclasses).
 */
export class Win32Structure<TFields extends Record<string, any> = Record<string, any>> extends Structure {
  declare static _ptrFields_?: Readonly<Record<string, Win32PtrFieldKind>>;

  static get _structDef(): any {
    return Reflect.get(Structure, "_structDef", this);
  }

  static set _structDef(def: any) {
    aggregateMetaCache.delete(this);
    if (def !== null && def !== undefined) {
      patchWin32AggregateDef(this, def);
    }
    Reflect.set(Structure, "_structDef", def, this);
  }

  constructor(init?: TFields);
  constructor(...args: any[]);
  constructor(...args: any[]) {
    const meta = getWin32AggregateMeta(new.target);
    if (meta.ptrFields && args.length > 0) {
      args = preCoerceWin32InitArgs(meta, args);
    }
    super(...args);
  }
}

/** `ctypes.Union` counterpart to {@link Win32Structure} with automatic pointer/string/callback GC pinning. */
export class Win32Union<TFields extends Record<string, any> = Record<string, any>> extends Union {
  declare static _ptrFields_?: Readonly<Record<string, Win32PtrFieldKind>>;

  static get _structDef(): any {
    return Reflect.get(Union, "_structDef", this);
  }

  static set _structDef(def: any) {
    aggregateMetaCache.delete(this);
    if (def !== null && def !== undefined) {
      patchWin32AggregateDef(this, def);
    }
    Reflect.set(Union, "_structDef", def, this);
  }

  constructor(init?: TFields);
  constructor(...args: any[]);
  constructor(...args: any[]) {
    const meta = getWin32AggregateMeta(new.target);
    if (meta.ptrFields && args.length > 0) {
      args = preCoerceWin32InitArgs(meta, args);
    }
    super(...args);
  }
}

/**
 * Drain all queued Win32 messages on the current thread (`PeekMessageW` +
 * `TranslateMessage` + `DispatchMessageW`) without blocking.
 *
 * Delegates to `@node-ctypes/comtypes`'s `pumpMessages()`.
 */
export function pumpWin32Messages(): number {
  if (process.platform !== "win32") return 0;
  return pumpMessages();
}

/**
 * Drain all queued Win32 messages, or if the queue is empty, sleep in the Windows
 * kernel via `MsgWaitForMultipleObjectsEx` (0% CPU) until any input/UI message
 * arrives or `timeoutMs` elapses, then drain immediately.
 *
 * Delegates to `@node-ctypes/comtypes`'s `waitAndPumpMessages()`.
 */
export function waitAndPumpWin32Messages(timeoutMs = 8): number {
  if (process.platform !== "win32") return 0;
  return waitAndPumpMessages(timeoutMs);
}

/**
 * Start a low-latency Win32 message loop interleaved with Node.js's libuv event
 * loop via `MsgWaitForMultipleObjectsEx` + `setImmediate`.
 *
 * Delegates to `@node-ctypes/comtypes`'s `startMessagePump({ mode: "wait", interval })`:
 * wakes up in microseconds whenever mouse/keyboard/WinUI 3 messages arrive,
 * uses ~0% CPU when idle, and yields at least every `idleYieldMs` so libuv
 * timers, promises, and `SIGINT` stay responsive.
 */
export function startWin32MessageLoop(idleYieldMs = 8): Disposable & { stop(): void } {
  if (process.platform !== "win32") {
    const noop = (): void => {};
    return { stop: noop, [Symbol.dispose]: noop };
  }
  return startMessagePump({ mode: "wait", interval: idleYieldMs });
}

interface User32DpiApi {
  readonly SetProcessDpiAwarenessContext: (ctx: bigint) => number;
  readonly GetDpiForWindow: (hwnd: bigint) => number;
}

let dpiApi: User32DpiApi | null = null;

function getDpiApi(): User32DpiApi {
  if (dpiApi) return dpiApi;
  const user32 = loadWin32Dll("user32.dll", "winapi", false);
  dpiApi = {
    SetProcessDpiAwarenessContext: user32.func("SetProcessDpiAwarenessContext", c_int, [c_ssize_t]) as User32DpiApi["SetProcessDpiAwarenessContext"],
    GetDpiForWindow: user32.func("GetDpiForWindow", c_uint, [c_void_p]) as User32DpiApi["GetDpiForWindow"],
  };
  return dpiApi;
}

/**
 * Enable Per-Monitor V2 DPI awareness for the current process
 * (`SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)`).
 *
 * Call this **before** creating any `AppWindow`, `WindowsXamlManager`, or Win32
 * window so WinUI 3 renders crisp HiDPI visuals instead of bitmap-scaled 96 DPI.
 * Returns `true` if awareness was updated, `false` if already set or unavailable.
 */
export function enablePerMonitorDpiAwareness(): boolean {
  if (process.platform !== "win32") return false;
  const api = getDpiApi();
  // -4 = DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, -3 = PER_MONITOR_AWARE fallback
  return api.SetProcessDpiAwarenessContext(-4n) !== 0 || api.SetProcessDpiAwarenessContext(-3n) !== 0;
}

/**
 * Return the DPI scale factor for a Win32 `HWND` / WinUI 3 `AppWindow.id.Value`
 * (`GetDpiForWindow(hwnd) / 96`, e.g. `1`, `1.25`, `1.5`, `2`).
 */
export function getWindowDpiScale(hwndOrWindowId: bigint): number {
  if (process.platform !== "win32" || hwndOrWindowId === 0n) return 1;
  const dpi = getDpiApi().GetDpiForWindow(hwndOrWindowId);
  return dpi > 0 ? dpi / 96 : 1;
}

/** Options for {@link createStaExecutor}. */
export interface StaExecutorOptions {
  /** Thread name shown in debuggers and profilers (default `"node-windows-sta"`). */
  readonly name?: string;
  /** Busy-wait spin budget in microseconds (default `0` for off-main-thread UI/Shell STA calls). */
  readonly spin?: number;
  /** Maximum adaptive spin wait in microseconds (default `0`). */
  readonly spinLimit?: number;
}

/**
 * Dedicated background OS thread initialized as a COM Single-Threaded Apartment
 * (`COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE`) via `node-ctypes`'s native `Executor`.
 *
 * Ideal for modal Win32 Shell / ComDlg32 / CryptUI calls (`GetOpenFileNameW`,
 * `GetSaveFileNameW`, `CryptUIDlgViewCertificateW`, `SHBrowseForFolderW`) without
 * blocking the main WinUI 3 / Node.js thread.
 *
 * Satisfies `ctypes.ExecutorTarget` (`{ readonly executor: Executor }`) so it can
 * be passed directly to any generated `Win32Fn.callOn(sta, ...args)`.
 */
export interface StaExecutor extends Disposable, AsyncDisposable {
  readonly executor: Executor;
  readonly closed: boolean;
  /** Pair this STA thread with an `AbortSignal` for queued `callOn(sta.withSignal(signal), ...)` cancellation. */
  withSignal(signal?: AbortSignal): ExecutorTarget;
  /** Execute an async callback after verifying STA initialization on the dedicated thread. */
  run<T>(fn: (executor: Executor) => T | Promise<T>): Promise<T>;
  /** Uninitialize COM (`CoUninitialize`) on the STA thread and stop the executor. */
  close(): Promise<void>;
  dispose(): void;
}

interface Ole32StaApi {
  readonly CoInitializeEx: Win32BoundFunction;
  readonly CoUninitialize: Win32BoundFunction;
}

let ole32StaApi: Ole32StaApi | null = null;

function getOle32StaApi(): Ole32StaApi {
  if (ole32StaApi) return ole32StaApi;
  const ole32 = loadWin32Dll("ole32.dll", "winapi", false);
  ole32StaApi = {
    CoInitializeEx: ole32.func("CoInitializeEx", c_int, [c_void_p, c_uint]) as Win32BoundFunction,
    CoUninitialize: ole32.func("CoUninitialize", null, []) as Win32BoundFunction,
  };
  return ole32StaApi;
}

const COINIT_APARTMENTTHREADED = 0x2;
const COINIT_DISABLE_OLE1DDE = 0x4;

/**
 * Create a dedicated background native `ctypes.Executor` thread pre-initialized in
 * COM STA mode (`CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)`).
 */
export function createStaExecutor(options: StaExecutorOptions = {}): StaExecutor {
  const executor = new Executor({
    name: options.name ?? "node-windows-sta",
    spin: options.spin ?? 0,
    spinLimit: options.spinLimit ?? 0,
  } as ExecutorOptions);

  let comInitialized = false;
  let closing = false;
  let closePromise: Promise<void> | null = null;
  const activeRuns = new Set<Promise<unknown>>();

  // Queue STA initialization as the very first FIFO job on the executor thread so even
  // immediate `SomeWin32Fn.callOn(sta, ...)` calls execute strictly after `CoInitializeEx`.
  const initPromise: Promise<void> =
    process.platform === "win32"
      ? (getOle32StaApi().CoInitializeEx.callOn(executor, null, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as Promise<number>).then(
          (hr) => {
            if (hr === 0 || hr === 1) {
              comInitialized = true;
              return;
            }
            void executor.close();
            throw new Error(`CoInitializeEx(COINIT_APARTMENTTHREADED) failed with HRESULT 0x${(hr >>> 0).toString(16).padStart(8, "0")}`);
          },
          (err) => {
            void executor.close();
            throw err;
          },
        )
      : Promise.resolve();

  // Prevent unhandled rejection if caller never calls `run()` before `close()`.
  initPromise.catch(() => {});

  const close = (): Promise<void> => {
    closing = true;
    return (closePromise ??= (async () => {
      await initPromise.catch(() => {});
      if (activeRuns.size > 0) {
        await Promise.allSettled([...activeRuns]);
      }
      if (comInitialized && !executor.closed) {
        comInitialized = false;
        await getOle32StaApi()
          .CoUninitialize.callOn(executor)
          .catch(() => {});
      }
      await executor.close();
    })());
  };

  const dispose = (): void => {
    void close();
  };

  return {
    executor,
    get closed(): boolean {
      return closing || executor.closed;
    },
    withSignal(signal?: AbortSignal): ExecutorTarget {
      return signal ? { executor, signal } : executor;
    },
    async run<T>(fn: (exec: Executor) => T | Promise<T>): Promise<T> {
      if (closing || executor.closed) throw new Error("StaExecutor is closed");
      const task = (async () => {
        await initPromise;
        if (closing || executor.closed) throw new Error("StaExecutor is closed");
        return await fn(executor);
      })();
      activeRuns.add(task);
      try {
        return await task;
      } finally {
        activeRuns.delete(task);
      }
    },
    close,
    dispose,
    [Symbol.dispose]: dispose,
    [Symbol.asyncDispose]: close,
  };
}
