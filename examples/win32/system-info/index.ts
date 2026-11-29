/**
 * Win32 System Information — pure TypeScript P/Invoke & structs via `@node-ctypes/windows/win32`.
 *
 * Demonstrates zero-boilerplate Win32 projections generated from `Windows.Win32.winmd`:
 *   - Lazy DLL binding (`kernel32.dll`, `user32.dll`) with zero hand-written `WinDLL` calls
 *   - Automatic struct pointer unwrapping (`MEMORYSTATUSEX`, `RECT`)
 *   - Never loads `combase.dll` or the WinRT runtime (`@node-ctypes/windows/win32`)
 *
 * Generate projections once:
 *   npx node-windows fetch-win32
 *   npm run examples:gen -- win32/system-info
 *
 * Run:
 *   node examples/win32/system-info/index.ts
 */
import { ctypes } from "@node-ctypes/windows/win32";
import { RECT } from "./generated/Windows.Win32.Foundation.ts";
import { COMPUTER_NAME_FORMAT, GetComputerNameExW, GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX } from "./generated/Windows.Win32.System.SystemInformation.ts";
import { GetCurrentProcessId, GetCurrentThreadId } from "./generated/Windows.Win32.System.Threading.ts";
import { GetDesktopWindow, GetSystemMetrics, GetWindowRect, SYSTEM_METRICS_INDEX } from "./generated/Windows.Win32.UI.WindowsAndMessaging.ts";

function formatGiB(bytes: bigint): string {
  return `${(Number(bytes) / 1024 ** 3).toFixed(2)} GiB`;
}

function readComputerName(): string {
  const len = new ctypes.c_uint32(256);
  const buf = Buffer.alloc(len.value * 2);
  if (GetComputerNameExW(COMPUTER_NAME_FORMAT.ComputerNamePhysicalDnsHostname, buf, ctypes.byref(len)) !== 0) {
    return buf.toString("utf16le", 0, len.value * 2);
  }
  return "(unknown)";
}

// 1. Process, thread, host, uptime
const pid = GetCurrentProcessId();
const tid = GetCurrentThreadId();
const uptimeSec = Number(GetTickCount64() / 1000n);
const hours = Math.floor(uptimeSec / 3600);
const mins = Math.floor((uptimeSec % 3600) / 60);

console.log(`Host:           ${readComputerName()}`);
console.log(`Process / TID:  PID=${pid}, TID=${tid} (node ${process.version}, ${process.arch})`);
console.log(`System uptime:  ${hours}h ${mins}m (${uptimeSec}s)`);

// 2. Physical & virtual memory via MEMORYSTATUSEX struct (auto-unwrapped, using .async on libuv threadpool!)
const mem = new MEMORYSTATUSEX();
mem.dwLength = ctypes.sizeof(MEMORYSTATUSEX);
if ((await GlobalMemoryStatusEx.async(mem)) !== 0) {
  console.log(`Memory load:    ${mem.dwMemoryLoad}%`);
  console.log(`Physical RAM:   ${formatGiB(mem.ullAvailPhys)} free / ${formatGiB(mem.ullTotalPhys)} total`);
  console.log(`Pagefile:       ${formatGiB(mem.ullAvailPageFile)} free / ${formatGiB(mem.ullTotalPageFile)} total`);
}

// 3. Display & desktop window bounds via RECT struct
const screenW = GetSystemMetrics(SYSTEM_METRICS_INDEX.SM_CXSCREEN);
const screenH = GetSystemMetrics(SYSTEM_METRICS_INDEX.SM_CYSCREEN);
const monitors = GetSystemMetrics(SYSTEM_METRICS_INDEX.SM_CMONITORS);
const desktop = GetDesktopWindow();
const rect = new RECT();
GetWindowRect(desktop, rect);

console.log(`Primary screen: ${screenW}x${screenH} (${monitors} monitor${monitors === 1 ? "" : "s"})`);
console.log(`Desktop RECT:   (${rect.left}, ${rect.top}) -> (${rect.right}, ${rect.bottom})`);
