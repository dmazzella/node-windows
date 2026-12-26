import { resolve } from "node:path";
import { writeNamespaceModules } from "../winrt/codegen.ts";
import { defaultWinMdPaths, WinMdStore } from "../winrt/metadata.ts";
import { bootstrapWindowsAppRuntime } from "../winrt/runtime/bootstrap.ts";

export interface WinRTCliOptions {
  readonly winmd?: readonly string[];
  readonly winapp: boolean;
  readonly filter?: string;
  readonly out?: string;
  readonly import?: string;
  readonly only?: readonly string[];
  readonly js: boolean;
}

export function parseOnly(onlyArgs: readonly string[] | undefined): Record<string, string[]> {
  const includeTypes: Record<string, string[]> = {};
  for (const spec of onlyArgs ?? []) {
    const sep = spec.indexOf(":");
    if (sep <= 0) throw new Error(`Invalid --only syntax "${spec}": expected Namespace:Type1,Type2`);
    const ns = spec.slice(0, sep);
    const list = spec
      .slice(sep + 1)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    includeTypes[ns] = [...(includeTypes[ns] ?? []), ...list];
  }
  return includeTypes;
}

export function mergeIncludeTypes(
  base: Readonly<Record<string, readonly string[]>>,
  overrides: Readonly<Record<string, readonly string[]>>,
): Record<string, string[]> {
  const merged: Record<string, string[]> = {};
  for (const [ns, list] of Object.entries(base)) {
    merged[ns] = [...new Set(list)];
  }
  for (const [ns, list] of Object.entries(overrides)) {
    merged[ns] = [...new Set([...(merged[ns] ?? []), ...list])];
  }
  return merged;
}

const SAFE_CLI_NAMESPACE_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

export function needsWinAppSdk(namespaces: readonly string[]): boolean {
  return namespaces.some((ns) => ns.startsWith("Microsoft.UI.") || ns.startsWith("Microsoft.Windows."));
}

export async function runWinRTCommand(
  command: string,
  targets: readonly string[],
  options: WinRTCliOptions,
  emitJavaScript: (directory: string, files: readonly string[], specifier: string) => Promise<string[]>,
  usage: string,
  premergedIncludeTypes?: Readonly<Record<string, readonly string[]>>,
): Promise<number> {
  let winAppRuntime: (Disposable & { readonly packagePath: string }) | null = null;
  const winmdPaths = options.winmd ? [...options.winmd, ...defaultWinMdPaths()] : defaultWinMdPaths();
  const autoWinApp = !options.winapp && !options.winmd && process.platform === "win32" && needsWinAppSdk(targets);
  if (options.winapp) {
    winAppRuntime = bootstrapWindowsAppRuntime();
    if (winAppRuntime.packagePath) winmdPaths.push(winAppRuntime.packagePath);
  } else if (autoWinApp) {
    try {
      winAppRuntime = bootstrapWindowsAppRuntime();
      if (winAppRuntime.packagePath) winmdPaths.push(winAppRuntime.packagePath);
    } catch {
      // Degrade gracefully when Windows App Runtime is not installed.
    }
  }

  try {
    const store = new WinMdStore(winmdPaths);

    if (command === "namespaces") {
      const filter = options.filter?.toLowerCase();
      const list = store.listNamespaces().filter((ns) => !filter || ns.toLowerCase().includes(filter));
      for (const ns of list) console.log(`${ns} (${store.getNamespace(ns).length} types)`);
      return 0;
    }

    if (command === "info") {
      const ns = targets[0];
      if (!ns) {
        console.error(usage);
        return 1;
      }
      const types = store.getNamespace(ns);
      if (types.length === 0) {
        console.error(`Namespace not found: ${ns}`);
        return 1;
      }
      console.log(`${ns} (${types.length} types)`);
      for (const t of types) {
        const extra =
          t.kind === "interface" || t.kind === "delegate"
            ? t.guid
              ? ` ${t.guid}`
              : ""
            : t.kind === "class"
              ? ` (${t.staticInterfaces.length} static, ${t.interfaces.length} interfaces)`
              : t.kind === "enum"
                ? ` (${t.members.length} values)`
                : ` (${t.fields.length} fields)`;
        console.log(`  ${t.kind.padEnd(10)} ${t.name}${extra}`);
      }
      return 0;
    }

    if (command === "search") {
      if (targets.length === 0) {
        console.error(usage);
        return 1;
      }
      for (const query of targets) {
        const matches = store.search(query, { namespaceFilter: options.filter });
        for (const m of matches) {
          console.log(`${m.namespace.padEnd(42)} ${m.kind.padEnd(11)} ${m.name}${m.detail ? ` (${m.detail})` : ""}`);
        }
      }
      return 0;
    }

    if (command === "generate") {
      if (targets.length === 0) {
        console.error(usage);
        return 1;
      }
      for (const ns of targets) {
        if (!SAFE_CLI_NAMESPACE_RE.test(ns)) {
          throw new Error(`Invalid WinRT namespace identifier: ${JSON.stringify(ns)}`);
        }
      }
      const onlyMap = parseOnly(options.only);
      const includeTypes = premergedIncludeTypes ? mergeIncludeTypes(premergedIncludeTypes, onlyMap) : onlyMap;
      const directory = resolve(options.out ?? ".");
      const tsFiles = writeNamespaceModules(store, targets, directory, {
        importFrom: options.import,
        includeTypes: Object.keys(includeTypes).length > 0 ? includeTypes : undefined,
      });
      const written = options.js ? await emitJavaScript(directory, tsFiles, options.import ?? "@node-ctypes/windows") : tsFiles;
      for (const path of written) console.log(path);
      return 0;
    }

    console.error(usage);
    return 1;
  } finally {
    winAppRuntime?.[Symbol.dispose]();
  }
}
