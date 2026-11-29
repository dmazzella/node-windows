import { c_int, c_ssize_t, c_uint, c_void_p, CDLL, Structure, Union, WinDLL } from "node-ctypes";
import type { ExecutorTarget } from "node-ctypes";
import { pumpMessages, startMessagePump, waitAndPumpMessages } from "@node-ctypes/comtypes";

/** Bound native Win32 FFI function supporting sync, libuv threadpool (`callAsync`), and `Executor` (`callOn`) calls. */
export type Win32BoundFunction = ((...args: any[]) => any) & {
  callAsync(...args: any[]): Promise<any>;
  callOn(target: ExecutorTarget, ...args: any[]): Promise<any>;
};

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
 * Unwrap a `node-ctypes` `Structure` or `Union` instance (including `GUID`) to its
 * backing `Buffer` when passed to a Win32 `c_void_p` pointer parameter.
 */
export function unwrapWin32Pointer(value: unknown): unknown {
  return value instanceof Structure || value instanceof Union ? value._buffer : value;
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
