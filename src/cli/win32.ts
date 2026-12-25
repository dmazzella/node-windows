import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { generateWin32NamespaceModule } from "../win32/codegen.ts";
import { fetchWin32Metadata } from "../win32/fetch.ts";
import { defaultWin32Arch, type Win32Arch, Win32MdStore } from "../win32/metadata.ts";
import { parseOnly } from "./winrt.ts";

export interface Win32CliOptions {
  readonly winmd?: readonly string[];
  readonly arch?: string;
  readonly version?: string;
  readonly force: boolean;
  readonly filter?: string;
  readonly out?: string;
  readonly import?: string;
  readonly only?: readonly string[];
  readonly js: boolean;
}

function parseArch(raw: string | undefined): Win32Arch {
  if (!raw) return defaultWin32Arch();
  const norm = raw.toLowerCase();
  if (norm === "x64" || norm === "x86" || norm === "arm64") return norm;
  throw new Error(`Invalid --arch "${raw}": expected x64, x86, or arm64`);
}

export async function runFetchWin32Command(options: Win32CliOptions): Promise<number> {
  const res = await fetchWin32Metadata({
    version: options.version,
    cacheDir: options.out ? resolve(options.out) : undefined,
    force: options.force,
  });
  console.log(`${res.path} (${res.version}${res.cached ? ", cached" : ", downloaded"})`);
  return 0;
}

export async function runWin32Command(command: string, targets: readonly string[], options: Win32CliOptions, emitJavaScript: (directory: string, files: readonly string[], specifier: string) => Promise<string[]>, usage: string): Promise<number> {
  const arch = parseArch(options.arch);
  const store = new Win32MdStore(options.winmd?.[0], arch);

  if (command === "namespaces") {
    const filter = options.filter?.toLowerCase();
    const list = store.listNamespaces().filter((ns) => !filter || ns.toLowerCase().includes(filter));
    for (const ns of list) console.log(ns);
    return 0;
  }

  if (command === "info") {
    const ns = targets[0];
    if (!ns) {
      console.error(usage);
      return 1;
    }
    const c = store.getNamespace(ns);
    const total = c.functions.length + c.constants.length + c.enums.length + c.typedefs.length + c.structs.length + c.interfaces.length + c.coclasses.length + c.delegates.length;
    if (total === 0) {
      console.error(`Win32 namespace not found: ${ns}`);
      return 1;
    }
    console.log(
      `${ns} [${arch}] (${c.functions.length} functions, ${c.constants.length} constants, ${c.structs.length} structs, ${c.enums.length} enums, ${c.typedefs.length} typedefs, ${c.interfaces.length} COM interfaces, ${c.coclasses.length} coclasses, ${c.delegates.length} delegates)`,
    );
    const filter = options.filter?.toLowerCase();
    const print = (kind: string, name: string, extra = "") => {
      if (filter && !name.toLowerCase().includes(filter)) return;
      console.log(`  ${kind.padEnd(10)} ${name}${extra}`);
    };
    for (const fn of c.functions) print("function", fn.name, ` (${fn.dll}!${fn.entryPoint})`);
    for (const i of c.interfaces) print("interface", i.name, i.guid ? ` ${i.guid} (${i.methods.length} methods)` : "");
    for (const cc of c.coclasses) print("coclass", cc.name, ` ${cc.guid}`);
    for (const s of c.structs) print(s.isUnion ? "union" : "struct", s.name, ` (${s.fields.length} fields)`);
    for (const e of c.enums) print("enum", e.name, ` (${e.members.length} values)`);
    for (const t of c.typedefs) print("typedef", t.name);
    for (const d of c.delegates) print("delegate", d.name);
    if (filter) {
      for (const k of c.constants) print("constant", k.name, ` = ${String(k.value)}`);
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
        console.log(`${m.namespace.padEnd(48)} ${m.kind.padEnd(11)} ${m.name}${m.detail ? ` (${m.detail})` : ""}`);
      }
    }
    return 0;
  }

  if (command === "generate") {
    if (targets.length === 0) {
      console.error(usage);
      return 1;
    }
    const safeNsRe = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;
    for (const ns of targets) {
      if (!safeNsRe.test(ns)) {
        throw new Error(`Invalid Win32 namespace identifier: ${JSON.stringify(ns)}`);
      }
    }
    const includeTypes = parseOnly(options.only);
    const directory = resolve(options.out ?? ".");
    mkdirSync(directory, { recursive: true });
    const siblingNamespaces = new Set(targets);
    const tsFiles: string[] = [];
    for (const ns of targets) {
      const code = generateWin32NamespaceModule(store, ns, {
        importFrom: options.import,
        siblingNamespaces,
        includeTypes: Object.keys(includeTypes).length > 0 ? includeTypes : undefined,
      });
      const filePath = join(directory, `${ns}.ts`);
      writeFileSync(filePath, code, "utf8");
      tsFiles.push(filePath);
    }
    const written = options.js ? await emitJavaScript(directory, tsFiles, options.import ?? "@node-ctypes/windows/win32") : tsFiles;
    for (const path of written) console.log(path);
    return 0;
  }

  console.error(usage);
  return 1;
}
