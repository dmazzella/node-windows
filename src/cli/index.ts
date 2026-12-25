#!/usr/bin/env node
import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { defaultWin32WinMdPath } from "../win32/fetch.ts";
import { defaultWinMdPaths } from "../winrt/metadata.ts";
import { runFetchWin32Command, runWin32Command } from "./win32.ts";
import { runWinRTCommand } from "./winrt.ts";

const USAGE = `Usage:
  node-windows namespaces [--winmd <path>] [--winapp] [--win32] [--arch <x64|x86|arm64>] [--filter <substring>]
  node-windows info <namespace> [--winmd <path>] [--winapp] [--win32] [--arch <x64|x86|arm64>] [--filter <substring>]
  node-windows search <symbol...> [--winmd <path>] [--winapp] [--win32] [--arch <x64|x86|arm64>] [--filter <nsSubstring>]
  node-windows generate <namespace...> [--out <dir>] [--winmd <path>] [--winapp] [--win32] [--arch <x64|x86|arm64>] [--only <Ns:T1,T2>] [--import <specifier>] [--js]
  node-windows fetch-win32 [--version <ver>] [--out <dir>] [--force]

Reads Windows Runtime (.winmd) or Win32 (Windows.Win32.winmd) ECMA-335 metadata
and generates strictly-typed TypeScript projections powered by @node-ctypes/windows.

Options:
  --winapp               Also load .winmd files from the installed Windows App Runtime (WinUI 3, Windows AI)
  --win32                Read Microsoft.Windows.SDK.Win32Metadata (Windows.Win32.winmd); auto-enabled for Windows.Win32.* targets
  --arch <x64|x86|arm64> Target architecture for Win32 metadata filtering (default: current Node process arch)
  --only <Ns:T1,T2,...>  Tree-shake a namespace to only the listed symbols (repeatable)
  --js                   Compile generated .ts files to .js + .d.ts via TypeScript

Examples:
  node-windows namespaces --filter Media
  node-windows info Windows.Media.Ocr
  node-windows generate Windows.Media.Ocr Windows.Globalization --out src/winrt
  node-windows fetch-win32
  node-windows namespaces --win32 --filter Direct2D
  node-windows search LoadLibraryExW FreeLibrary --win32
  node-windows search ContentDialog --winapp
  node-windows generate Windows.Win32.UI.WindowsAndMessaging --only Windows.Win32.UI.WindowsAndMessaging:GetSystemMetrics,GetWindowRect,SYSTEM_METRICS_INDEX --out src/win32`;

function typePaths(specifier: string): Record<string, string[]> {
  const paths: Record<string, string[]> = {};
  if (specifier === "@node-ctypes/windows") {
    paths["@node-ctypes/windows"] = [fileURLToPath(new URL("../index.d.ts", import.meta.url))];
  } else if (specifier === "@node-ctypes/windows/win32") {
    paths["@node-ctypes/windows/win32"] = [fileURLToPath(new URL("../win32/index.d.ts", import.meta.url))];
  } else if (specifier === "@node-ctypes/windows/winrt") {
    paths["@node-ctypes/windows/winrt"] = [fileURLToPath(new URL("../winrt/index.d.ts", import.meta.url))];
  }
  for (const pkg of ["@node-ctypes/comtypes", "node-ctypes"]) {
    try {
      paths[pkg] = [fileURLToPath(import.meta.resolve(pkg)).replace(/\.js$/, ".d.ts")];
    } catch {
      // Resolved normally from output directory.
    }
  }
  return paths;
}

async function emitJavaScript(directory: string, files: readonly string[], specifier: string): Promise<string[]> {
  let ts: typeof import("typescript");
  try {
    ts = (await import("typescript")).default as typeof import("typescript");
  } catch {
    throw new Error("--js requires typescript and @types/node (npm install --save-dev typescript @types/node)");
  }
  const program = ts.createProgram([...files], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    lib: ["lib.es2022.d.ts", "lib.esnext.disposable.d.ts"],
    declaration: true,
    rewriteRelativeImportExtensions: true,
    allowImportingTsExtensions: true,
    skipLibCheck: true,
    strict: true,
    outDir: directory,
    rootDir: directory,
    paths: typePaths(specifier),
  });
  const result = program.emit();
  const errors = ts
    .getPreEmitDiagnostics(program)
    .concat(result.diagnostics)
    .filter((d) => d.category === ts.DiagnosticCategory.Error);
  if (errors.length) {
    throw new Error(ts.formatDiagnostics(errors, { getCanonicalFileName: (n) => n, getCurrentDirectory: () => directory, getNewLine: () => "\n" }));
  }
  const outputs: string[] = [];
  for (const file of files) {
    rmSync(file);
    const stem = basename(file, ".ts");
    outputs.push(join(directory, `${stem}.js`), join(directory, `${stem}.d.ts`));
  }
  return outputs;
}

async function main(argv: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      out: { type: "string", short: "o" },
      winmd: { type: "string", multiple: true },
      only: { type: "string", multiple: true },
      winapp: { type: "boolean", default: false },
      win32: { type: "boolean", default: false },
      arch: { type: "string" },
      version: { type: "string" },
      force: { type: "boolean", default: false },
      import: { type: "string" },
      filter: { type: "string", short: "f" },
      js: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  const [command, ...targets] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return command || values.help ? 0 : 1;
  }

  if (command === "fetch-win32") {
    return runFetchWin32Command({
      winmd: values.winmd,
      arch: values.arch,
      version: values.version,
      force: values.force,
      filter: values.filter,
      out: values.out,
      import: values.import,
      only: values.only,
      js: values.js,
    });
  }

  const isWin32 = values.win32 || (command !== "search" && targets.length > 0 && targets.every((t) => t.startsWith("Windows.Win32.")));
  if (isWin32) {
    return runWin32Command(
      command,
      targets,
      {
        winmd: values.winmd,
        arch: values.arch,
        version: values.version,
        force: values.force,
        filter: values.filter,
        out: values.out,
        import: values.import,
        only: values.only,
        js: values.js,
      },
      emitJavaScript,
      USAGE,
    );
  }

  // When `node-windows search <symbol>` is invoked without `--win32` or `--winapp` or `--winmd`,
  // search System32 WinRT metadata (when present) AND cached Win32 metadata (when present locally).
  if (command === "search" && !values.winapp && !values.winmd) {
    if (targets.length === 0) {
      console.error(USAGE);
      return 1;
    }
    const hasWinRT = defaultWinMdPaths().length > 0;
    const hasWin32 = Boolean(defaultWin32WinMdPath());
    if (!hasWinRT && !hasWin32) {
      throw new Error("No .winmd metadata files found. Run `node-windows fetch-win32`, pass `--winmd <path>`, or run on Windows 10/11.");
    }
    let rc = 0;
    if (hasWinRT) {
      rc = await runWinRTCommand(
        command,
        targets,
        {
          winmd: undefined,
          winapp: false,
          filter: values.filter,
          out: values.out,
          import: values.import,
          only: values.only,
          js: values.js,
        },
        emitJavaScript,
        USAGE,
      );
    }
    if (hasWin32) {
      const w32Rc = await runWin32Command(
        command,
        targets,
        {
          winmd: undefined,
          arch: values.arch,
          version: values.version,
          force: values.force,
          filter: values.filter,
          out: values.out,
          import: values.import,
          only: values.only,
          js: values.js,
        },
        emitJavaScript,
        USAGE,
      );
      if (rc === 0) rc = w32Rc;
    }
    return rc;
  }

  return runWinRTCommand(
    command,
    targets,
    {
      winmd: values.winmd,
      winapp: values.winapp,
      filter: values.filter,
      out: values.out,
      import: values.import,
      only: values.only,
      js: values.js,
    },
    emitJavaScript,
    USAGE,
  );
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
