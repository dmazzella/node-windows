import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

function defaultCacheRoot(): string {
  if (process.platform === "win32" && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, "node-windows", "win32metadata");
  }
  return join(homedir(), ".cache", "node-windows", "win32metadata");
}

function newestWinMdIn(rootDir: string): string | null {
  if (!existsSync(rootDir)) return null;
  const dirs = readdirSync(rootDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (let i = dirs.length - 1; i >= 0; i--) {
    const candidate = join(rootDir, dirs[i], "Windows.Win32.winmd");
    if (existsSync(candidate)) return candidate;
  }
  const direct = join(rootDir, "Windows.Win32.winmd");
  return existsSync(direct) ? direct : null;
}

/**
 * Locate a cached or locally installed `Windows.Win32.winmd`:
 * 1. `WIN32_METADATA_PATH` environment variable
 * 2. Local `node-windows` cache (`%LOCALAPPDATA%\node-windows\win32metadata\<ver>\Windows.Win32.winmd`)
 * 3. NuGet global package cache (`~/.nuget/packages/microsoft.windows.sdk.win32metadata/<ver>/Windows.Win32.winmd`)
 */
export function defaultWin32WinMdPath(): string | null {
  const envPath = process.env.WIN32_METADATA_PATH;
  if (envPath && existsSync(envPath)) return envPath;
  const cached = newestWinMdIn(defaultCacheRoot());
  if (cached) return cached;
  const nugetRoot = join(homedir(), ".nuget", "packages", "microsoft.windows.sdk.win32metadata");
  return newestWinMdIn(nugetRoot);
}

/** Extract a single named file from a ZIP / `.nupkg` buffer using pure Node `node:zlib` (no external tools). */
function extractFileFromZip(zip: Buffer, targetFileName: string): Buffer {
  const minEocd = Math.max(0, zip.length - 65557);
  let eocd = -1;
  for (let i = zip.length - 22; i >= minEocd; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Invalid ZIP/nupkg archive: EOCD record not found");

  const entryCount = zip.readUInt16LE(eocd + 10);
  const cdOffset = zip.readUInt32LE(eocd + 16);
  const targetLower = targetFileName.toLowerCase();

  let cursor = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (zip.readUInt32LE(cursor) !== 0x02014b50) throw new Error("Invalid ZIP central directory header");
    const method = zip.readUInt16LE(cursor + 10);
    const compSize = zip.readUInt32LE(cursor + 20);
    const nameLen = zip.readUInt16LE(cursor + 28);
    const extraLen = zip.readUInt16LE(cursor + 30);
    const commentLen = zip.readUInt16LE(cursor + 32);
    const localOff = zip.readUInt32LE(cursor + 42);
    const name = zip.toString("utf8", cursor + 46, cursor + 46 + nameLen);
    const base = name.split(/[\\/]/).pop()?.toLowerCase();
    cursor += 46 + nameLen + extraLen + commentLen;

    if (base !== targetLower) continue;
    if (zip.readUInt32LE(localOff) !== 0x04034b50) throw new Error("Invalid ZIP local file header");
    const lNameLen = zip.readUInt16LE(localOff + 26);
    const lExtraLen = zip.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const compressed = zip.subarray(dataStart, dataStart + compSize);
    if (method === 0) return Buffer.from(compressed);
    if (method === 8) return inflateRawSync(compressed);
    throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
  }
  throw new Error(`${targetFileName} not found inside Microsoft.Windows.SDK.Win32Metadata package`);
}

export interface FetchWin32MetadataOptions {
  /** Specific NuGet version (e.g. `"71.0.45-preview"`). Defaults to the latest version on nuget.org. */
  readonly version?: string;
  /** Cache directory (defaults to `%LOCALAPPDATA%\node-windows\win32metadata`). */
  readonly cacheDir?: string;
  /** Re-download even if the target version is already cached locally. */
  readonly force?: boolean;
}

/**
 * Download and cache the official Microsoft `Windows.Win32.winmd` metadata file
 * from NuGet (`Microsoft.Windows.SDK.Win32Metadata`), returning the local file path.
 * Cross-platform (uses built-in `fetch` and `node:zlib`).
 */
export async function fetchWin32Metadata(options: FetchWin32MetadataOptions = {}): Promise<{ readonly path: string; readonly version: string; readonly cached: boolean }> {
  const cacheRoot = options.cacheDir ?? defaultCacheRoot();
  let version = options.version;
  if (!version) {
    const resp = await fetch("https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.win32metadata/index.json");
    if (!resp.ok) throw new Error(`Failed to query NuGet index for Microsoft.Windows.SDK.Win32Metadata: HTTP ${resp.status}`);
    const data = (await resp.json()) as { readonly versions: readonly string[] };
    version = data.versions[data.versions.length - 1];
    if (!version) throw new Error("No versions found for Microsoft.Windows.SDK.Win32Metadata on NuGet");
  }

  const destDir = join(cacheRoot, version);
  const destPath = join(destDir, "Windows.Win32.winmd");
  if (!options.force && existsSync(destPath)) {
    return { path: destPath, version, cached: true };
  }

  const lower = version.toLowerCase();
  const nupkgUrl = `https://api.nuget.org/v3-flatcontainer/microsoft.windows.sdk.win32metadata/${lower}/microsoft.windows.sdk.win32metadata.${lower}.nupkg`;
  const resp = await fetch(nupkgUrl);
  if (!resp.ok) throw new Error(`Failed to download ${nupkgUrl}: HTTP ${resp.status}`);
  const zipBuf = Buffer.from(await resp.arrayBuffer());
  const winmd = extractFileFromZip(zipBuf, "Windows.Win32.winmd");
  mkdirSync(destDir, { recursive: true });
  writeFileSync(destPath, winmd);
  return { path: destPath, version, cached: false };
}
