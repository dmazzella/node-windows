import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Win32CoClassDef, Win32ComInterfaceDef, Win32ComMethod, Win32ConstantDef, Win32DelegateDef, Win32EnumDef, Win32FunctionDef, Win32MdStore, Win32Param, Win32StructDef, Win32TypedefDef, Win32TypeRef } from "./metadata.ts";

export interface GenerateWin32Options {
  /** Import specifier for the Win32 runtime barrel (default `"@node-ctypes/windows/win32"`). */
  readonly importFrom?: string;
  /** Set of sibling namespaces being generated in the same directory, for cross-file imports. */
  readonly siblingNamespaces?: ReadonlySet<string>;
  /**
   * Optional per-namespace allowlist of symbol names (functions, constants, structs,
   * enums, typedefs, COM interfaces, delegates) to emit. All transitive dependencies
   * (structs, nested unions, enums, typedefs, base COM interfaces) are included automatically.
   */
  readonly includeTypes?: Readonly<Record<string, readonly string[]>>;
}

const JS_RESERVED = new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "let",
  "static",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
  "arguments",
  "eval",
]);

function safeIdent(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9_$]/g, "_");
  if (!clean) return "_arg";
  const prefixed = /^\d/.test(clean) ? `_${clean}` : clean;
  return JS_RESERVED.has(prefixed) ? `${prefixed}_` : prefixed;
}

function namespaceOf(fullName: string): string {
  const plus = fullName.indexOf("+");
  const top = plus >= 0 ? fullName.slice(0, plus) : fullName;
  const dot = top.lastIndexOf(".");
  return dot >= 0 ? top.slice(0, dot) : "";
}

function localIdentForFullName(fullName: string): string {
  const ns = namespaceOf(fullName);
  const rel = ns ? fullName.slice(ns.length + 1) : fullName;
  return safeIdent(rel.replace(/\+/g, "_"));
}

function aliasForNamespace(ns: string): string {
  return `ns_${ns.replace(/\./g, "_")}$`;
}

function primitiveCType(name: string): string {
  switch (name) {
    case "Boolean":
    case "UInt8":
      return "win32$.ctypes.c_uint8";
    case "Int8":
      return "win32$.ctypes.c_int8";
    case "Int16":
      return "win32$.ctypes.c_int16";
    case "UInt16":
    case "Char":
      return "win32$.ctypes.c_uint16";
    case "Int32":
      return "win32$.ctypes.c_int32";
    case "UInt32":
      return "win32$.ctypes.c_uint32";
    case "Int64":
      return "win32$.ctypes.c_int64";
    case "UInt64":
      return "win32$.ctypes.c_uint64";
    case "Single":
      return "win32$.ctypes.c_float";
    case "Double":
      return "win32$.ctypes.c_double";
    case "IntPtr":
      return "win32$.ctypes.c_ssize_t";
    case "UIntPtr":
      return "win32$.ctypes.c_size_t";
    case "Guid":
      return "win32$.comtypes.GUID";
    default:
      return "win32$.ctypes.c_void_p";
  }
}

function primitiveTsType(name: string, position: "param" | "return" | "field" = "param"): string {
  switch (name) {
    case "Boolean":
      return "number";
    case "Int64":
    case "UInt64":
      return "bigint";
    case "IntPtr":
    case "UIntPtr":
      return position === "param" ? "bigint | number" : "bigint";
    case "Guid":
      return position === "return" ? "win32$.comtypes.GUID" : "win32$.comtypes.GUID | Buffer";
    default:
      return "number";
  }
}

interface Win32GenContext {
  readonly store: Win32MdStore;
  readonly targetNamespace: string;
  readonly siblingNamespaces: ReadonlySet<string>;
  readonly siblingExports: ReadonlyMap<string, ReadonlySet<string>>;
  readonly emittedTypeNames: Map<string, string>; // fullName -> local TS identifier
  readonly exportedFullNames: Set<string>;
  readonly siblingImports: Map<string, string>; // ns -> alias
  readonly neededEnums: Map<string, Win32EnumDef>;
  readonly neededTypedefs: Map<string, Win32TypedefDef>;
  readonly neededStructs: Map<string, Win32StructDef>;
  readonly neededInterfaces: Map<string, Win32ComInterfaceDef>;
  readonly neededCoClasses: Map<string, Win32CoClassDef>;
  readonly neededDelegates: Map<string, Win32DelegateDef>;
}

const BUILTIN_COM_INTERFACES: Readonly<Record<string, string>> = {
  "Windows.Win32.System.Com.IUnknown": "win32$.comtypes.IUnknown",
  "Windows.Win32.System.Com.IDispatch": "win32$.comtypes.IDispatch",
};

const COM_SPECIAL_TYPES = new Set(["Windows.Win32.Foundation.BSTR", "Windows.Win32.System.Variant.VARIANT", "Windows.Win32.System.Com.SAFEARRAY"]);

function isPointerUnderlying(ref: Win32TypeRef): boolean {
  return ref.kind === "ptr" || ref.kind === "fnPtr" || (ref.kind === "primitive" && (ref.name === "IntPtr" || ref.name === "UIntPtr"));
}

function resolveTypeIdent(ctx: Win32GenContext, fullName: string): string {
  const builtin = BUILTIN_COM_INTERFACES[fullName];
  if (builtin) return builtin;

  const existing = ctx.emittedTypeNames.get(fullName);
  if (existing) return existing;

  const ns = namespaceOf(fullName);
  const shortIdent = localIdentForFullName(fullName);
  if (ns !== ctx.targetNamespace && ctx.siblingNamespaces.has(ns) && !fullName.includes("+")) {
    const allowed = ctx.siblingExports.get(ns);
    if (!allowed || allowed.has(shortIdent)) {
      let alias = ctx.siblingImports.get(ns);
      if (!alias) {
        alias = aliasForNamespace(ns);
        ctx.siblingImports.set(ns, alias);
      }
      return `${alias}.${shortIdent}`;
    }
  }

  // Inline external or local type under a collision-free identifier.
  let ident = shortIdent;
  const usedValues = new Set(ctx.emittedTypeNames.values());
  if (usedValues.has(ident)) {
    const prefix = ns.split(".").pop() ?? "ext";
    ident = safeIdent(`${prefix}_${shortIdent}`);
    let n = 2;
    while (usedValues.has(ident)) ident = safeIdent(`${prefix}_${shortIdent}_${n++}`);
  }
  ctx.emittedTypeNames.set(fullName, ident);
  return ident;
}

function collectTypeRef(ctx: Win32GenContext, ref: Win32TypeRef, visited: Set<string>, byPointer = false, forCom = false): void {
  switch (ref.kind) {
    case "ptr":
      collectTypeRef(ctx, ref.inner, visited, true, forCom);
      return;
    case "fixedArray":
      collectTypeRef(ctx, ref.element, visited, false, forCom);
      return;
    case "named": {
      if (BUILTIN_COM_INTERFACES[ref.fullName]) return;
      if (ref.fullName === "Windows.Win32.Foundation.HRESULT") return;
      if (forCom && COM_SPECIAL_TYPES.has(ref.fullName)) return;
      const def = ctx.store.getType(ref.fullName);
      if (!def) return;
      // If exported by a sibling module, just record the import rather than inlining.
      const ns = namespaceOf(ref.fullName);
      if (ns !== ctx.targetNamespace && ctx.siblingNamespaces.has(ns) && !ref.fullName.includes("+")) {
        const shortIdent = localIdentForFullName(ref.fullName);
        const allowed = ctx.siblingExports.get(ns);
        if (!allowed || allowed.has(shortIdent)) {
          resolveTypeIdent(ctx, ref.fullName);
          return;
        }
      }
      // Avoid pulling massive transitive graphs of unrequested COM interfaces via parameter references.
      if ((byPointer || forCom) && def.kind === "interface" && !ctx.exportedFullNames.has(ref.fullName)) {
        return;
      }
      collectTypeDef(ctx, def, visited);
      return;
    }
    default:
      return;
  }
}

function collectTypeDef(ctx: Win32GenContext, def: Win32EnumDef | Win32TypedefDef | Win32StructDef | Win32ComInterfaceDef | Win32CoClassDef | Win32DelegateDef, visited: Set<string>): void {
  if (visited.has(def.fullName)) return;
  visited.add(def.fullName);
  const ident = resolveTypeIdent(ctx, def.fullName);
  if (ident.includes(".")) return;

  switch (def.kind) {
    case "enum":
      ctx.neededEnums.set(def.fullName, def);
      return;
    case "typedef":
      ctx.neededTypedefs.set(def.fullName, def);
      collectTypeRef(ctx, def.underlying, visited, false, false);
      return;
    case "delegate":
      ctx.neededDelegates.set(def.fullName, def);
      collectTypeRef(ctx, def.returnType, visited, false, true);
      for (const p of def.params) collectTypeRef(ctx, p.type, visited, false, true);
      return;
    case "coclass":
      ctx.neededCoClasses.set(def.fullName, def);
      return;
    case "struct":
      ctx.neededStructs.set(def.fullName, def);
      for (const nested of def.nestedStructs) collectTypeDef(ctx, nested, visited);
      for (const f of def.fields) collectTypeRef(ctx, f.type, visited, false, false);
      return;
    case "interface":
      ctx.neededInterfaces.set(def.fullName, def);
      if (def.base && !BUILTIN_COM_INTERFACES[def.base]) {
        const baseDef = ctx.store.getType(def.base);
        if (baseDef?.kind === "interface") collectTypeDef(ctx, baseDef, visited);
      }
      for (const m of def.methods) {
        collectTypeRef(ctx, m.returnType, visited, false, true);
        for (const p of m.params) collectTypeRef(ctx, p.type, visited, false, true);
      }
      return;
  }
}

/** Return the `node-ctypes` FFI type expression for a Win32 type in struct fields, function params, or return slots. */
function ffiTypeFor(ctx: Win32GenContext, ref: Win32TypeRef, position: "field" | "param" | "return" | "comReturn"): string {
  switch (ref.kind) {
    case "void":
      return "null";
    case "primitive":
      return primitiveCType(ref.name);
    case "ptr":
    case "fnPtr":
      return "win32$.ctypes.c_void_p";
    case "fixedArray": {
      const elem = ffiTypeFor(ctx, ref.element, "field");
      return `win32$.ctypes.array(${elem}, ${Math.max(1, ref.length)})`;
    }
    case "named": {
      if (ref.fullName === "Windows.Win32.Foundation.HRESULT") {
        return position === "comReturn" ? "win32$.comtypes.HRESULT" : "win32$.ctypes.c_int32";
      }
      if (BUILTIN_COM_INTERFACES[ref.fullName]) return "win32$.ctypes.c_void_p";
      const def = ctx.store.getType(ref.fullName);
      if (!def) return "win32$.ctypes.c_void_p";
      switch (def.kind) {
        case "enum":
          return primitiveCType(def.underlying);
        case "delegate":
        case "interface":
        case "coclass":
          return "win32$.ctypes.c_void_p";
        case "typedef":
          if (def.stringKind === "utf16") return position === "param" ? "win32$.ctypes.c_wchar_p" : "win32$.ctypes.c_void_p";
          if (def.stringKind === "ansi") return position === "param" ? "win32$.ctypes.c_char_p" : "win32$.ctypes.c_void_p";
          if (def.isHresult) return position === "comReturn" ? "win32$.comtypes.HRESULT" : "win32$.ctypes.c_int32";
          if (isPointerUnderlying(def.underlying)) return "win32$.ctypes.c_void_p";
          return ffiTypeFor(ctx, def.underlying, position);
        case "struct":
          return resolveTypeIdent(ctx, def.fullName);
      }
    }
  }
}

function ptrFieldKindFor(ctx: Win32GenContext, ref: Win32TypeRef): "utf16" | "ansi" | "ptr" | null {
  switch (ref.kind) {
    case "ptr":
    case "fnPtr":
      return "ptr";
    case "named": {
      if (BUILTIN_COM_INTERFACES[ref.fullName]) return "ptr";
      const def = ctx.store.getType(ref.fullName);
      if (!def) return null;
      if (def.kind === "delegate" || def.kind === "interface" || def.kind === "coclass") return "ptr";
      if (def.kind === "typedef") {
        if (def.stringKind === "utf16") return "utf16";
        if (def.stringKind === "ansi") return "ansi";
      }
      return null;
    }
    default:
      return null;
  }
}

function tsTypeFor(ctx: Win32GenContext, ref: Win32TypeRef, position: "param" | "return" | "field"): { readonly ts: string; readonly unwrapKind?: "ptr" | "wstr" | "astr" } {
  switch (ref.kind) {
    case "void":
      return { ts: "void" };
    case "primitive":
      return { ts: primitiveTsType(ref.name, position) };
    case "fnPtr":
      return position === "param" ? { ts: "win32$.Win32CallbackArg", unwrapKind: "ptr" } : { ts: "bigint | null" };
    case "ptr": {
      if (position === "param" && ref.inner.kind === "primitive" && ref.inner.name === "Guid") {
        return { ts: "win32$.comtypes.GUID | Buffer | ArrayBufferView | bigint | null", unwrapKind: "ptr" };
      }
      if (position === "param" && ref.inner.kind === "named") {
        const innerDef = ctx.store.getType(ref.inner.fullName);
        if (innerDef?.kind === "struct") {
          const ident = resolveTypeIdent(ctx, innerDef.fullName);
          return { ts: `${ident} | Buffer | ArrayBufferView | bigint | null`, unwrapKind: "ptr" };
        }
      }
      if (position === "param") return { ts: "Buffer | ArrayBufferView | bigint | null", unwrapKind: "ptr" };
      return { ts: "bigint | null" };
    }
    case "fixedArray": {
      const elemFieldTs = tsTypeFor(ctx, ref.element, "field").ts;
      const arrTs = `ArrayLike<${elemFieldTs}> & { [index: number]: ${elemFieldTs} }`;
      if (position === "param") {
        const elemParamTs = tsTypeFor(ctx, ref.element, "param").ts;
        return { ts: `${arrTs} | ReadonlyArray<${elemParamTs}>` };
      }
      return { ts: arrTs };
    }
    case "named": {
      if (ref.fullName === "Windows.Win32.Foundation.HRESULT") return { ts: "number" };
      if (BUILTIN_COM_INTERFACES[ref.fullName]) return { ts: "bigint | null" };
      const def = ctx.store.getType(ref.fullName);
      if (!def) return { ts: "bigint | null" };
      switch (def.kind) {
        case "enum":
          return { ts: resolveTypeIdent(ctx, def.fullName) };
        case "delegate":
          return position === "param" ? { ts: "win32$.Win32CallbackArg", unwrapKind: "ptr" } : { ts: "bigint | null" };
        case "interface":
        case "coclass":
          return { ts: "bigint | null" };
        case "typedef": {
          const ident = resolveTypeIdent(ctx, def.fullName);
          if (def.stringKind === "utf16") {
            return position === "param" ? { ts: "win32$.Win32StringArg", unwrapKind: "wstr" } : { ts: "bigint | null" };
          }
          if (def.stringKind === "ansi") {
            return position === "param" ? { ts: "win32$.Win32StringArg", unwrapKind: "astr" } : { ts: "bigint | null" };
          }
          if (def.isBool || def.isHresult) return { ts: "number" };
          if (isPointerUnderlying(def.underlying)) {
            return { ts: position === "param" ? `${ident} | bigint | number | null` : `${ident} | null` };
          }
          return { ts: ident };
        }
        case "struct": {
          const ident = resolveTypeIdent(ctx, def.fullName);
          return { ts: position === "param" ? `${ident} | ${ident}Fields` : ident };
        }
      }
    }
  }
}

function topoSortStructs(ctx: Win32GenContext): Win32StructDef[] {
  const result: Win32StructDef[] = [];
  const state = new Map<string, 1 | 2>(); // 1=visiting, 2=done

  const visit = (def: Win32StructDef) => {
    if (state.get(def.fullName) === 2) return;
    if (state.get(def.fullName) === 1) return; // break cycle
    state.set(def.fullName, 1);

    const walkRef = (ref: Win32TypeRef) => {
      if (ref.kind === "fixedArray") {
        walkRef(ref.element);
      } else if (ref.kind === "named") {
        const dep = ctx.neededStructs.get(ref.fullName);
        if (dep) visit(dep);
      }
    };
    for (const nested of def.nestedStructs) {
      if (ctx.neededStructs.has(nested.fullName)) visit(nested);
    }
    for (const f of def.fields) walkRef(f.type);

    state.set(def.fullName, 2);
    result.push(def);
  };

  for (const def of ctx.neededStructs.values()) visit(def);
  return result;
}

function topoSortInterfaces(ctx: Win32GenContext): Win32ComInterfaceDef[] {
  const result: Win32ComInterfaceDef[] = [];
  const state = new Map<string, 1 | 2>();

  const visit = (def: Win32ComInterfaceDef) => {
    if (state.get(def.fullName) === 2 || state.get(def.fullName) === 1) return;
    state.set(def.fullName, 1);
    if (def.base) {
      const baseDef = ctx.neededInterfaces.get(def.base);
      if (baseDef) visit(baseDef);
    }
    state.set(def.fullName, 2);
    result.push(def);
  };

  for (const def of ctx.neededInterfaces.values()) visit(def);
  return result;
}

function emitStructDef(ctx: Win32GenContext, def: Win32StructDef, ident: string, exported: boolean): string[] {
  const kw = exported ? "export " : "";
  const lines: string[] = [];

  if (def.fields.length === 0) {
    lines.push(`${kw}interface ${ident}Fields {}`);
    lines.push(`${kw}class ${ident} extends win32$.ctypes.Structure {`);
    lines.push(`  static _fields_ = [["_dummy", win32$.ctypes.c_uint8]] as const;`);
    lines.push(`}`);
    return lines;
  }

  // Handle ExplicitLayout structs whose fields have non-zero offsets.
  if (def.isExplicitLayout && !def.isUnion) {
    const branchNames: string[] = [];
    const seenFields = new Set<string>();
    const branchClasses: string[] = [];
    const ptrEntries: Array<readonly [string, "utf16" | "ansi" | "ptr"]> = [];
    const accessorEntries: Array<readonly [string, string, string]> = [];
    def.fields.forEach((f, idx) => {
      const fName = safeIdent(f.name);
      if (seenFields.has(fName)) return;
      seenFields.add(fName);
      const off = f.offset ?? 0;
      const bName = `${ident}_b${idx}$`;
      branchNames.push(bName);
      const cType = ffiTypeFor(ctx, f.type, "field");
      const pKind = ptrFieldKindFor(ctx, f.type);
      const bBase = pKind ? "win32$.Win32Structure" : "win32$.ctypes.Structure";
      const ptrStatic = pKind ? ` static _ptrFields_: Readonly<Record<string, win32$.Win32PtrFieldKind>> = { ${JSON.stringify(fName)}: ${JSON.stringify(pKind)} };` : "";
      const rTs = tsTypeFor(ctx, f.type, "field").ts;
      const wTs = pKind ? `${tsTypeFor(ctx, f.type, "param").ts} | win32$.Win32PointerScalar` : tsTypeFor(ctx, f.type, "param").ts;
      if (pKind) {
        ptrEntries.push([fName, pKind]);
        accessorEntries.push([fName, rTs, wTs]);
      } else if (rTs !== wTs && f.type.kind !== "named") {
        accessorEntries.push([fName, rTs, wTs]);
      } else if (rTs !== wTs && f.type.kind === "named" && ctx.store.getType(f.type.fullName)?.kind === "typedef") {
        accessorEntries.push([fName, rTs, wTs]);
      }
      if (off > 0) {
        branchClasses.push(
          `class ${bName} extends ${bBase} { static _pack_ = 1;${ptrStatic} static _fields_: ReadonlyArray<win32$.ctypes.FieldEntry> = [["_pad$", win32$.ctypes.array(win32$.ctypes.c_uint8, ${off})], [${JSON.stringify(fName)}, ${cType}]]; }`,
        );
      } else {
        branchClasses.push(`class ${bName} extends ${bBase} { static _pack_ = 1;${ptrStatic} static _fields_: ReadonlyArray<win32$.ctypes.FieldEntry> = [[${JSON.stringify(fName)}, ${cType}]]; }`);
      }
    });
    for (const bc of branchClasses) lines.push(bc);
    lines.push(`${kw}interface ${ident}Fields {`);
    const seenDecl = new Set<string>();
    for (const f of def.fields) {
      const fName = safeIdent(f.name);
      if (seenDecl.has(fName)) continue;
      seenDecl.add(fName);
      const pKind = ptrFieldKindFor(ctx, f.type);
      const pTs = pKind ? `${tsTypeFor(ctx, f.type, "param").ts} | win32$.Win32PointerScalar` : tsTypeFor(ctx, f.type, "param").ts;
      lines.push(`  ${fName}?: ${pTs};`);
    }
    lines.push(`}`);
    if (accessorEntries.length > 0) {
      lines.push(`${kw}interface ${ident} {`);
      for (const [fName, rTs, wTs] of accessorEntries) {
        lines.push(`  get ${fName}(): ${rTs};`);
        lines.push(`  set ${fName}(value: ${wTs});`);
      }
      lines.push(`}`);
    }
    const accessorSet = new Set(accessorEntries.map((e) => e[0]));
    const outerBase = ptrEntries.length > 0 ? `win32$.Win32Union<${ident}Fields>` : "win32$.ctypes.Union";
    lines.push(`${kw}class ${ident} extends ${outerBase} {`);
    if (ptrEntries.length > 0) {
      lines.push(`  static _ptrFields_: Readonly<Record<string, win32$.Win32PtrFieldKind>> = { ${ptrEntries.map(([n, k]) => `${JSON.stringify(n)}: ${JSON.stringify(k)}`).join(", ")} };`);
    }
    lines.push(`  static _anonymous_: readonly string[] = [${branchNames.map((_, i) => JSON.stringify(`_b${i}$`)).join(", ")}];`);
    lines.push(`  static _fields_: ReadonlyArray<win32$.ctypes.FieldEntry> = [${branchNames.map((b, i) => `[${JSON.stringify(`_b${i}$`)}, ${b}]`).join(", ")}];`);
    const seenProp = new Set<string>();
    for (const f of def.fields) {
      const fName = safeIdent(f.name);
      if (seenProp.has(fName) || accessorSet.has(fName)) continue;
      seenProp.add(fName);
      lines.push(`  declare ${fName}: ${tsTypeFor(ctx, f.type, "field").ts};`);
    }
    lines.push(`}`);
    return lines;
  }

  interface EmittedField {
    readonly jsName: string;
    readonly ffiType: string;
    readonly paramTs: string;
    readonly fieldTs: string;
    readonly ptrKind: "utf16" | "ansi" | "ptr" | null;
    readonly needsAccessorMerge: boolean;
    readonly bitLength?: number;
    readonly isPad?: boolean;
  }

  const seenNames = new Set<string>();
  const bitWidthOf = (ref: Win32TypeRef): number => {
    if (ref.kind !== "primitive") return 0;
    switch (ref.name) {
      case "Int8":
      case "UInt8":
        return 8;
      case "Int16":
      case "UInt16":
        return 16;
      case "Int32":
      case "UInt32":
        return 32;
      case "Int64":
      case "UInt64":
        return 64;
      case "IntPtr":
      case "UIntPtr":
        return ctx.store.arch === "x86" ? 32 : 64;
      default:
        return 0;
    }
  };

  const emittedFields: EmittedField[] = [];
  let padCounter = 0;

  for (const f of def.fields) {
    const bw = !def.isUnion && f.bitfields && f.bitfields.length > 0 ? bitWidthOf(f.type) : 0;
    const validBitfields = bw > 0 && f.bitfields!.every((bf, i, arr) => bf.offset >= 0 && bf.length > 0 && bf.offset + bf.length <= bw && (i === 0 || bf.offset >= arr[i - 1].offset + arr[i - 1].length));

    if (validBitfields) {
      const cType = ffiTypeFor(ctx, f.type, "field");
      const padTs = bw === 64 ? "number | bigint" : "number";
      let cursor = 0;
      for (const bf of f.bitfields!) {
        if (bf.offset > cursor) {
          emittedFields.push({ jsName: `_bitpad${padCounter++}$`, ffiType: cType, paramTs: padTs, fieldTs: padTs, ptrKind: null, needsAccessorMerge: false, bitLength: bf.offset - cursor, isPad: true });
        }
        let bfName = safeIdent(bf.name);
        let n = 2;
        while (seenNames.has(bfName)) bfName = `${safeIdent(bf.name)}_${n++}`;
        seenNames.add(bfName);
        const bfFieldTs = bf.length > 53 ? "bigint" : "number";
        const bfParamTs = bw === 64 ? "number | bigint" : "number";
        emittedFields.push({
          jsName: bfName,
          ffiType: cType,
          paramTs: bfParamTs,
          fieldTs: bfFieldTs,
          ptrKind: null,
          needsAccessorMerge: bfFieldTs !== bfParamTs,
          bitLength: bf.length,
        });
        cursor = bf.offset + bf.length;
      }
      if (cursor < bw) {
        emittedFields.push({ jsName: `_bitpad${padCounter++}$`, ffiType: cType, paramTs: padTs, fieldTs: padTs, ptrKind: null, needsAccessorMerge: false, bitLength: bw - cursor, isPad: true });
      }
      continue;
    }

    let fName = safeIdent(f.name);
    let n = 2;
    while (seenNames.has(fName)) fName = `${safeIdent(f.name)}_${n++}`;
    seenNames.add(fName);
    const ptrKind = ptrFieldKindFor(ctx, f.type);
    const rawParamTs = tsTypeFor(ctx, f.type, "param").ts;
    const fieldTs = tsTypeFor(ctx, f.type, "field").ts;
    const paramTs = ptrKind ? `${rawParamTs} | win32$.Win32PointerScalar` : rawParamTs;
    const isScalarOrHandleDiff =
      ptrKind !== null ||
      (fieldTs !== paramTs && (f.type.kind === "primitive" || (f.type.kind === "named" && ctx.store.getType(f.type.fullName)?.kind === "typedef")));
    emittedFields.push({
      jsName: fName,
      ffiType: ffiTypeFor(ctx, f.type, "field"),
      paramTs,
      fieldTs,
      ptrKind,
      needsAccessorMerge: isScalarOrHandleDiff,
    });
  }

  const ptrFields = emittedFields.filter((f) => !f.isPad && f.ptrKind !== null);
  const accessorFields = emittedFields.filter((f) => !f.isPad && f.needsAccessorMerge);
  const baseClass = ptrFields.length > 0 ? (def.isUnion ? `win32$.Win32Union<${ident}Fields>` : `win32$.Win32Structure<${ident}Fields>`) : def.isUnion ? "win32$.ctypes.Union" : "win32$.ctypes.Structure";

  lines.push(`${kw}interface ${ident}Fields {`);
  for (const f of emittedFields) {
    if (!f.isPad) lines.push(`  ${f.jsName}?: ${f.paramTs};`);
  }
  lines.push(`}`);
  if (accessorFields.length > 0) {
    lines.push(`${kw}interface ${ident} {`);
    for (const f of accessorFields) {
      lines.push(`  get ${f.jsName}(): ${f.fieldTs};`);
      lines.push(`  set ${f.jsName}(value: ${f.paramTs});`);
    }
    lines.push(`}`);
  }
  lines.push(`${kw}class ${ident} extends ${baseClass} {`);
  if (def.packingSize > 0) {
    lines.push(`  static _pack_ = ${def.packingSize};`);
  }
  if (ptrFields.length > 0) {
    lines.push(`  static _ptrFields_: Readonly<Record<string, win32$.Win32PtrFieldKind>> = { ${ptrFields.map((f) => `${JSON.stringify(f.jsName)}: ${JSON.stringify(f.ptrKind)}`).join(", ")} };`);
  }
  lines.push(`  static _fields_: ReadonlyArray<win32$.ctypes.FieldEntry> = [`);
  for (const f of emittedFields) {
    if (f.bitLength !== undefined) {
      lines.push(`    [${JSON.stringify(f.jsName)}, ${f.ffiType}, ${f.bitLength}],`);
    } else {
      lines.push(`    [${JSON.stringify(f.jsName)}, ${f.ffiType}],`);
    }
  }
  lines.push(`  ];`);
  for (const f of emittedFields) {
    if (!f.isPad && !f.needsAccessorMerge) lines.push(`  declare ${f.jsName}: ${f.fieldTs};`);
  }
  lines.push(`}`);
  return lines;
}

function emitEnumDef(def: Win32EnumDef, ident: string, exported: boolean): string[] {
  const kw = exported ? "export " : "";
  const isBig = def.underlying === "Int64" || def.underlying === "UInt64";
  const lines: string[] = [];
  lines.push(`${kw}const ${ident} = /* @__PURE__ */ Object.freeze({`);
  const seen = new Set<string>();
  for (const m of def.members) {
    const mName = safeIdent(m.name);
    if (seen.has(mName)) continue;
    seen.add(mName);
    const literal = typeof m.value === "bigint" ? `${m.value}n` : isBig ? `${m.value}n` : String(m.value);
    lines.push(`  ${mName}: ${literal},`);
  }
  lines.push(`} as const);`);
  lines.push(`${kw}type ${ident} = ${isBig ? "bigint" : "number"};`);
  return lines;
}

function emitTypedefDef(ctx: Win32GenContext, def: Win32TypedefDef, ident: string, exported: boolean): string[] {
  const kw = exported ? "export " : "";
  if (def.stringKind !== null) {
    return [`${kw}type ${ident} = win32$.Win32StringArg;`];
  }
  if (def.isBool || def.isHresult) {
    return [`${kw}type ${ident} = number;`];
  }
  if (isPointerUnderlying(def.underlying)) {
    return [`${kw}type ${ident} = bigint;`];
  }
  return [`${kw}type ${ident} = ${tsTypeFor(ctx, def.underlying, "return").ts};`];
}

const COM_POINTER_RESERVED = new Set(["address", "interface", "released", "AddRef", "Release", "QueryInterface", "tryQueryInterface", "as", "is"]);

interface ComParamBinding {
  readonly flags: readonly string[];
  readonly comTypeExpr: string;
  readonly paramName: string;
  readonly isInput: boolean;
  readonly isOutput: boolean;
  readonly isOptional: boolean;
  readonly tsIn: string;
  readonly tsOut: string;
}

function resolveComInterfaceBinding(ctx: Win32GenContext, fullName: string, selfFullName: string, selfIdent: string): { readonly comExpr: string; readonly tsOut: string } {
  if (fullName === selfFullName) {
    return { comExpr: "win32$.comtypes.SELF", tsOut: `win32$.comtypes.InterfacePointer<typeof ${selfIdent}> | null` };
  }
  if (fullName === "Windows.Win32.System.Com.IDispatch") {
    return { comExpr: "win32$.comtypes.IDispatch", tsOut: "win32$.comtypes.AutomationObject | null" };
  }
  if (fullName === "Windows.Win32.System.Com.IUnknown") {
    return { comExpr: "win32$.comtypes.IUnknown", tsOut: "win32$.comtypes.InterfacePointer<typeof win32$.comtypes.IUnknown> | null" };
  }
  const targetDef = ctx.store.getType(fullName);
  if (targetDef?.kind === "interface" && targetDef.guid) {
    const ns = namespaceOf(fullName);
    const shortIdent = localIdentForFullName(fullName);
    const inSibling = ns !== ctx.targetNamespace && ctx.siblingNamespaces.has(ns) && !fullName.includes("+") && (!ctx.siblingExports.get(ns) || ctx.siblingExports.get(ns)!.has(shortIdent));
    if (ctx.neededInterfaces.has(fullName) || ctx.exportedFullNames.has(fullName) || inSibling) {
      const ident = resolveTypeIdent(ctx, fullName);
      return { comExpr: `win32$.comtypes.lazy(() => ${ident})`, tsOut: `win32$.comtypes.InterfacePointer<typeof ${ident}> | null` };
    }
  }
  return { comExpr: "win32$.comtypes.IUnknown", tsOut: "win32$.comtypes.InterfacePointer<typeof win32$.comtypes.IUnknown> | null" };
}

function classifyComParam(ctx: Win32GenContext, p: Win32Param, paramName: string, selfFullName: string, selfIdent: string): ComParamBinding {
  const mkFlags = (isIn: boolean, isOut: boolean): string[] => {
    const f: string[] = [];
    if (isIn) f.push("in");
    if (isOut) f.push("out");
    if (isOut && p.isRetVal) f.push("retval");
    if (isIn && p.isOptional) f.push("optional");
    return f.length > 0 ? f : ["in"];
  };

  // Caller-supplied array / byte buffer pointers always stay raw input pointers.
  if (p.isBuffer) {
    return {
      flags: mkFlags(true, false),
      comTypeExpr: "win32$.ctypes.c_void_p",
      paramName,
      isInput: true,
      isOutput: false,
      isOptional: p.isOptional,
      tsIn: "Buffer | ArrayBufferView | bigint | null",
      tsOut: "bigint | null",
    };
  }

  // Output (or in/out) pointer parameters: unwrap automatically via comtypes COMMETHOD.
  if (p.isOut && p.type.kind === "ptr") {
    const inner = p.type.inner;
    const isIn = p.isIn;

    if (inner.kind === "void") {
      return { flags: mkFlags(true, false), comTypeExpr: "win32$.ctypes.c_void_p", paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "Buffer | ArrayBufferView | bigint | null", tsOut: "bigint | null" };
    }
    if (inner.kind === "ptr") {
      // SAFEARRAY** out parameter -> comtypes SAFEARRAY(VT_VARIANT) auto-detects actual VARTYPE via SafeArrayGetVartype.
      if (inner.inner.kind === "named" && inner.inner.fullName === "Windows.Win32.System.Com.SAFEARRAY") {
        return {
          flags: mkFlags(isIn, true),
          comTypeExpr: "win32$.comtypes.SAFEARRAY(win32$.comtypes.VT_VARIANT)",
          paramName,
          isInput: isIn,
          isOutput: true,
          isOptional: isIn && p.isOptional,
          tsIn: "ArrayLike<unknown> | win32$.comtypes.Typed | null",
          tsOut: "unknown[] | null",
        };
      }
      // [ComOutPtr] void** -> out c_void_p (returns bigint | null).
      if (inner.inner.kind === "void" && p.isComOutPtr && !isIn) {
        return {
          flags: mkFlags(false, true),
          comTypeExpr: "win32$.ctypes.c_void_p",
          paramName,
          isInput: false,
          isOutput: true,
          isOptional: false,
          tsIn: "bigint | null",
          tsOut: "bigint | null",
        };
      }
      return { flags: mkFlags(true, false), comTypeExpr: "win32$.ctypes.c_void_p", paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "Buffer | ArrayBufferView | bigint | null", tsOut: "bigint | null" };
    }
    if (inner.kind === "primitive") {
      if (inner.name === "Guid") {
        return {
          flags: mkFlags(isIn, true),
          comTypeExpr: "win32$.comtypes.GUID",
          paramName,
          isInput: isIn,
          isOutput: true,
          isOptional: isIn && p.isOptional,
          tsIn: "win32$.comtypes.GUIDLike",
          tsOut: "win32$.comtypes.GUID",
        };
      }
      return {
        flags: mkFlags(isIn, true),
        comTypeExpr: primitiveCType(inner.name),
        paramName,
        isInput: isIn,
        isOutput: true,
        isOptional: isIn && p.isOptional,
        tsIn: primitiveTsType(inner.name, "param"),
        tsOut: primitiveTsType(inner.name, "return"),
      };
    }
    if (inner.kind === "named") {
      if (inner.fullName === "Windows.Win32.Foundation.BSTR") {
        return { flags: mkFlags(isIn, true), comTypeExpr: "win32$.comtypes.BSTR", paramName, isInput: isIn, isOutput: true, isOptional: isIn && p.isOptional, tsIn: "string | null", tsOut: "string" };
      }
      if (inner.fullName === "Windows.Win32.System.Variant.VARIANT") {
        return { flags: mkFlags(isIn, true), comTypeExpr: "win32$.comtypes.VARIANT", paramName, isInput: isIn, isOutput: true, isOptional: isIn && p.isOptional, tsIn: "unknown", tsOut: "unknown" };
      }
      if (inner.fullName === "Windows.Win32.Foundation.PWSTR" && !isIn) {
        return { flags: mkFlags(false, true), comTypeExpr: "win32$.comtypes.LPOLESTR", paramName, isInput: false, isOutput: true, isOptional: false, tsIn: "string | null", tsOut: "string | null" };
      }
      if (BUILTIN_COM_INTERFACES[inner.fullName] || ctx.store.getType(inner.fullName)?.kind === "interface") {
        const iface = resolveComInterfaceBinding(ctx, inner.fullName, selfFullName, selfIdent);
        return {
          flags: mkFlags(isIn, true),
          comTypeExpr: iface.comExpr,
          paramName,
          isInput: isIn,
          isOutput: true,
          isOptional: isIn && p.isOptional,
          tsIn: "win32$.comtypes.ComObject | null",
          tsOut: iface.tsOut,
        };
      }
      const def = ctx.store.getType(inner.fullName);
      if (def?.kind === "struct") {
        const sIdent = resolveTypeIdent(ctx, def.fullName);
        return {
          flags: mkFlags(isIn, true),
          comTypeExpr: sIdent,
          paramName,
          isInput: isIn,
          isOutput: true,
          isOptional: isIn && p.isOptional,
          tsIn: `${sIdent} | ${sIdent}Fields`,
          tsOut: sIdent,
        };
      }
      if (def?.kind === "enum" || def?.kind === "typedef") {
        const cType = ffiTypeFor(ctx, inner, "return");
        const tsInfo = tsTypeFor(ctx, inner, "return").ts;
        return {
          flags: mkFlags(isIn, true),
          comTypeExpr: cType,
          paramName,
          isInput: isIn,
          isOutput: true,
          isOptional: isIn && p.isOptional,
          tsIn: tsInfo,
          tsOut: tsInfo,
        };
      }
    }
    return { flags: mkFlags(true, false), comTypeExpr: "win32$.ctypes.c_void_p", paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "Buffer | ArrayBufferView | bigint | null", tsOut: "bigint | null" };
  }

  // Caller-supplied output string / pointer buffers (`[Out] PWSTR`, `[Out] PSTR`, `[Out]` pointer typedefs).
  if (p.isOut) {
    return {
      flags: mkFlags(true, false),
      comTypeExpr: "win32$.ctypes.c_void_p",
      paramName,
      isInput: true,
      isOutput: false,
      isOptional: p.isOptional,
      tsIn: "Buffer | ArrayBufferView | bigint | null",
      tsOut: "bigint | null",
    };
  }

  // Input parameters
  const ref = p.type;
  if (ref.kind === "named") {
    if (ref.fullName === "Windows.Win32.Foundation.BSTR") {
      return { flags: mkFlags(true, false), comTypeExpr: "win32$.comtypes.BSTR", paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "string | null", tsOut: "string" };
    }
    if (ref.fullName === "Windows.Win32.System.Variant.VARIANT") {
      return { flags: mkFlags(true, false), comTypeExpr: "win32$.comtypes.VARIANT", paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "unknown", tsOut: "unknown" };
    }
    if (BUILTIN_COM_INTERFACES[ref.fullName] || ctx.store.getType(ref.fullName)?.kind === "interface") {
      const iface = resolveComInterfaceBinding(ctx, ref.fullName, selfFullName, selfIdent);
      return { flags: mkFlags(true, false), comTypeExpr: iface.comExpr, paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "win32$.comtypes.ComObject | null", tsOut: iface.tsOut };
    }
    const namedDef = ctx.store.getType(ref.fullName);
    if (namedDef?.kind === "typedef") {
      if (namedDef.stringKind === "utf16") {
        return { flags: mkFlags(true, false), comTypeExpr: "win32$.ctypes.c_wchar_p", paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "string | null", tsOut: "string | null" };
      }
      if (namedDef.stringKind === "ansi") {
        return { flags: mkFlags(true, false), comTypeExpr: "win32$.ctypes.c_char_p", paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "string | Buffer | Uint8Array | null", tsOut: "Buffer | null" };
      }
    }
  }
  if (ref.kind === "ptr") {
    if (ref.inner.kind === "primitive" && ref.inner.name === "Guid") {
      return { flags: mkFlags(true, false), comTypeExpr: "win32$.comtypes.REFGUID", paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "win32$.comtypes.GUIDLike | null", tsOut: "win32$.comtypes.GUID" };
    }
    if (ref.inner.kind === "named") {
      if (ref.inner.fullName === "Windows.Win32.System.Variant.VARIANT") {
        return { flags: mkFlags(true, false), comTypeExpr: "win32$.ctypes.POINTER(win32$.comtypes.VARIANT)", paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "unknown", tsOut: "unknown" };
      }
      if (ref.inner.fullName === "Windows.Win32.System.Com.SAFEARRAY") {
        return {
          flags: mkFlags(true, false),
          comTypeExpr: "win32$.comtypes.SAFEARRAY(win32$.comtypes.VT_VARIANT)",
          paramName,
          isInput: true,
          isOutput: false,
          isOptional: p.isOptional,
          tsIn: "ArrayLike<unknown> | win32$.comtypes.Typed | null",
          tsOut: "unknown[] | null",
        };
      }
      const innerDef = ctx.store.getType(ref.inner.fullName);
      if (innerDef?.kind === "struct") {
        const sIdent = resolveTypeIdent(ctx, innerDef.fullName);
        return {
          flags: mkFlags(true, false),
          comTypeExpr: `win32$.ctypes.POINTER(${sIdent})`,
          paramName,
          isInput: true,
          isOutput: false,
          isOptional: p.isOptional,
          tsIn: `${sIdent} | ${sIdent}Fields | Buffer | ArrayBufferView | bigint | null`,
          tsOut: sIdent,
        };
      }
    }
    return { flags: mkFlags(true, false), comTypeExpr: "win32$.ctypes.c_void_p", paramName, isInput: true, isOutput: false, isOptional: p.isOptional, tsIn: "Buffer | ArrayBufferView | bigint | null", tsOut: "bigint | null" };
  }

  return {
    flags: mkFlags(true, false),
    comTypeExpr: ffiTypeFor(ctx, ref, "param"),
    paramName,
    isInput: true,
    isOutput: false,
    isOptional: p.isOptional,
    tsIn: tsTypeFor(ctx, ref, "param").ts,
    tsOut: tsTypeFor(ctx, ref, "return").ts,
  };
}

function emitComInterfaceDef(ctx: Win32GenContext, def: Win32ComInterfaceDef, ident: string, exported: boolean): string[] {
  if (!def.guid) return [];
  const kw = exported ? "export " : "";
  const baseExpr = def.base ? (BUILTIN_COM_INTERFACES[def.base] ?? resolveTypeIdent(ctx, def.base)) : "win32$.comtypes.IUnknown";

  // Precompute raw method names to avoid propget/propput name collisions.
  const rawNames = new Set(def.methods.map((m) => safeIdent(m.name)));
  const seenSlots = new Set<string>();
  const propGetters = new Map<string, string>(); // propName -> tsOut
  const propSetters = new Map<string, string>(); // propName -> tsIn

  interface PreparedMethod {
    readonly idlFlags: readonly string[];
    readonly comName: string;
    readonly slotMemberName: string;
    readonly restypeExpr: string;
    readonly bindings: readonly ComParamBinding[];
    readonly syncRetTs: string;
    readonly isAccessor: boolean;
  }

  const prepared: PreparedMethod[] = [];
  for (const m of def.methods) {
    const seenParams = new Set<string>();
    const bindings = m.params.map((p, idx) => {
      let pName = safeIdent(p.name || `arg${idx}`);
      let n = 2;
      while (seenParams.has(pName)) pName = `${safeIdent(p.name || `arg${idx}`)}_${n++}`;
      seenParams.add(pName);
      return classifyComParam(ctx, p, pName, def.fullName, ident);
    });

    const inputs = bindings.filter((b) => b.isInput);
    const outputs = bindings.filter((b) => b.isOutput);
    const restypeExpr = ffiTypeFor(ctx, m.returnType, "comReturn");
    const rawRetTs = m.returnType.kind === "void" ? "void" : m.returnType.kind === "named" && m.returnType.fullName === "Windows.Win32.Foundation.HRESULT" ? "number" : tsTypeFor(ctx, m.returnType, "return").ts;
    const syncRetTs = outputs.length === 0 ? rawRetTs : outputs.length === 1 ? outputs[0].tsOut : `[${outputs.map((o) => o.tsOut).join(", ")}]`;

    let idlFlags: string[] = [];
    let comName = safeIdent(m.name);
    let slotMemberName = comName;
    let isAccessor = false;

    if (m.name.startsWith("get_") && inputs.length === 0 && outputs.length === 1) {
      const prop = safeIdent(m.name.slice(4));
      if (!rawNames.has(prop) && !COM_POINTER_RESERVED.has(prop) && !seenSlots.has(`_get_${prop}`)) {
        idlFlags = ["propget"];
        comName = prop;
        slotMemberName = `_get_${prop}`;
        isAccessor = true;
        propGetters.set(prop, outputs[0].tsOut);
      }
    } else if (m.name.startsWith("put_") && inputs.length === 1 && outputs.length === 0) {
      const prop = safeIdent(m.name.slice(4));
      if (!rawNames.has(prop) && !COM_POINTER_RESERVED.has(prop) && !seenSlots.has(`_set_${prop}`)) {
        idlFlags = ["propput"];
        comName = prop;
        slotMemberName = `_set_${prop}`;
        isAccessor = true;
        propSetters.set(prop, inputs[0].tsIn);
      }
    }

    if (!isAccessor) {
      let n = 2;
      while (seenSlots.has(slotMemberName)) slotMemberName = `${comName}_${n++}`;
      comName = slotMemberName;
    }
    seenSlots.add(slotMemberName);
    prepared.push({ idlFlags, comName, slotMemberName, restypeExpr, bindings, syncRetTs, isAccessor });
  }

  const allOwnKeys = new Set<string>();
  for (const pm of prepared) allOwnKeys.add(pm.slotMemberName);
  for (const prop of propGetters.keys()) allOwnKeys.add(prop);
  for (const prop of propSetters.keys()) allOwnKeys.add(prop);

  const omitKeys = [...allOwnKeys].map((k) => JSON.stringify(k)).join(" | ");
  const asyncBase = omitKeys ? `Omit<win32$.comtypes.InterfaceMethods<typeof ${baseExpr}>, ${omitKeys}>` : `win32$.comtypes.InterfaceMethods<typeof ${baseExpr}>`;
  const syncBase = omitKeys ? `Omit<win32$.comtypes.SyncInterfaceMethods<typeof ${baseExpr}>, ${omitKeys}>` : `win32$.comtypes.SyncInterfaceMethods<typeof ${baseExpr}>`;

  const formatParams = (bindings: readonly ComParamBinding[]): string => {
    const inputs = bindings.filter((b) => b.isInput);
    // Only mark trailing optional parameters with `?` so TS never sees a required param after an optional one.
    let trailingOptFrom = inputs.length;
    for (let i = inputs.length - 1; i >= 0; i--) {
      if (inputs[i].isOptional) trailingOptFrom = i;
      else break;
    }
    return inputs
      .map((b, i) => {
        if (i >= trailingOptFrom) return `${b.paramName}?: ${b.tsIn}`;
        return `${b.paramName}: ${b.isOptional ? `${b.tsIn} | undefined` : b.tsIn}`;
      })
      .join(", ");
  };

  const emitComProps = (targetLines: string[]): void => {
    for (const [prop, tsOut] of propGetters) {
      const tsIn = propSetters.get(prop);
      if (tsIn !== undefined && tsIn !== tsOut) {
        targetLines.push(`  get ${prop}(): ${tsOut};`);
        targetLines.push(`  set ${prop}(value: ${tsIn});`);
      } else {
        targetLines.push(`  ${tsIn !== undefined ? "" : "readonly "}${prop}: ${tsOut};`);
      }
    }
    for (const [prop, tsIn] of propSetters) {
      if (!propGetters.has(prop)) {
        targetLines.push(`  set ${prop}(value: ${tsIn});`);
      }
    }
  };

  const lines: string[] = [];
  lines.push(`/** Methods of Win32 COM interface ${def.fullName} (${def.guid}) */`);
  lines.push(`${kw}interface ${ident}Methods extends ${asyncBase} {`);
  for (const pm of prepared) {
    const argsStr = formatParams(pm.bindings);
    const retStr = pm.isAccessor ? pm.syncRetTs : `Promise<${pm.syncRetTs}>`;
    lines.push(`  ${pm.slotMemberName}(${argsStr}): ${retStr};`);
  }
  emitComProps(lines);
  lines.push(`}`);

  lines.push(`${kw}interface ${ident}SyncMethods extends ${syncBase} {`);
  for (const pm of prepared) {
    const argsStr = formatParams(pm.bindings);
    lines.push(`  ${pm.slotMemberName}(${argsStr}): ${pm.syncRetTs};`);
  }
  emitComProps(lines);
  lines.push(`}`);

  lines.push(`/** Win32 COM Interface ${def.fullName} (${def.guid}) */`);
  lines.push(`${kw}const ${ident}: win32$.comtypes.InterfaceDef<${ident}Methods, ${ident}SyncMethods> = /* @__PURE__ */ win32$.comtypes.COMInterface({`);
  lines.push(`  name: ${JSON.stringify(def.name)},`);
  lines.push(`  iid: ${JSON.stringify(def.guid)},`);
  lines.push(`  extends: ${baseExpr},`);
  lines.push(`  methods: [`);
  for (const pm of prepared) {
    const idlLiteral = `[${pm.idlFlags.map((f) => JSON.stringify(f)).join(", ")}]`;
    const paramsLiteral = pm.bindings.map((b) => `[[${b.flags.map((f) => JSON.stringify(f)).join(", ")}], ${b.comTypeExpr}, ${JSON.stringify(b.paramName)}]`).join(", ");
    lines.push(`    win32$.comtypes.COMMETHOD(${idlLiteral}, ${pm.restypeExpr}, ${JSON.stringify(pm.comName)}${paramsLiteral ? `, ${paramsLiteral}` : ""}),`);
  }
  lines.push(`  ],`);
  lines.push(`}) as unknown as win32$.comtypes.InterfaceDef<${ident}Methods, ${ident}SyncMethods>;`);
  return lines;
}

function emitCoClassDef(def: Win32CoClassDef, ident: string, exported: boolean): string[] {
  const kw = exported ? "export " : "";
  return [
    `/** Win32 COM CoClass ${def.fullName} (${def.guid}) */`,
    `${kw}const ${ident}: win32$.comtypes.CoClass<typeof win32$.comtypes.IUnknown> = /* @__PURE__ */ Object.freeze({`,
    `  kind: "coclass",`,
    `  name: ${JSON.stringify(def.name)},`,
    `  clsid: /* @__PURE__ */ new win32$.comtypes.GUID(${JSON.stringify(def.guid)}),`,
    `  defaultInterface: win32$.comtypes.IUnknown,`,
    `  sourceInterface: null,`,
    `  interfaces: [],`,
    `  sourceInterfaces: [],`,
    `  canCreate: true,`,
    `});`,
  ];
}

function emitDelegateDef(ctx: Win32GenContext, def: Win32DelegateDef, ident: string, exported: boolean): string[] {
  const kw = exported ? "export " : "";
  const factory = def.callingConvention === "cdecl" ? "win32$.ctypes.CFUNCTYPE" : "win32$.ctypes.WINFUNCTYPE";
  const restype = ffiTypeFor(ctx, def.returnType, "return");
  const argTypes = def.params.map((p) => ffiTypeFor(ctx, p.type, "return"));
  const allArgs = [restype, ...argTypes].join(", ");
  return [`/** Win32 callback ${def.fullName} (${def.callingConvention}) */`, `${kw}const ${ident} = /* @__PURE__ */ ${factory}(${allArgs});`];
}

function emitFunctionDef(ctx: Win32GenContext, fn: Win32FunctionDef, usedTopNames: Set<string>): string[] {
  const fnIdent = safeIdent(fn.name);
  if (usedTopNames.has(fnIdent)) return [];
  usedTopNames.add(fnIdent);

  const abi: "winapi" | "cdecl" = fn.callingConvention === "cdecl" ? "cdecl" : "winapi";
  const restype = ffiTypeFor(ctx, fn.returnType, "return");
  const argTypes = fn.params.map((p) => ffiTypeFor(ctx, p.type, p.isOut ? "return" : "param"));
  const returnTs = tsTypeFor(ctx, fn.returnType, "return").ts;

  const seenParams = new Set<string>();
  const paramEntries = fn.params.map((p: Win32Param, idx: number) => {
    let pName = safeIdent(p.name || `arg${idx}`);
    let n = 2;
    while (seenParams.has(pName)) pName = `${safeIdent(p.name || `arg${idx}`)}_${n++}`;
    seenParams.add(pName);
    const info = tsTypeFor(ctx, p.type, "param");
    return {
      name: pName,
      ts: info.ts,
      unwrapKind: p.isOut ? (info.unwrapKind === "ptr" ? "ptr" : info.unwrapKind === "astr" ? "outAstr" : undefined) : info.unwrapKind,
    };
  });

  const paramList = paramEntries.map((p) => `${p.name}: ${p.ts}`).join(", ");
  const callOnParamList = paramList ? `target: win32$.ctypes.ExecutorTarget, ${paramList}` : `target: win32$.ctypes.ExecutorTarget`;
  const callArgs = paramEntries
    .map((p) => {
      if (p.unwrapKind === "ptr") return `win32$.unwrapWin32Pointer(${p.name})`;
      if (p.unwrapKind === "wstr") return `win32$.unwrapWin32WideString(${p.name})`;
      if (p.unwrapKind === "astr") return `win32$.unwrapWin32AnsiString(${p.name})`;
      if (p.unwrapKind === "outAstr") return `win32$.unwrapWin32OutAnsiString(${p.name})`;
      return p.name;
    })
    .join(", ");
  const callOnArgs = callArgs ? `target, ${callArgs}` : `target`;
  const cacheVar = `fn_${fnIdent}$`;
  const bindFn = `bind_${fnIdent}$`;

  const lines: string[] = [];
  lines.push(`let ${cacheVar}: win32$.Win32BoundFunction | null = null;`);
  lines.push(`function ${bindFn}(): win32$.Win32BoundFunction {`);
  lines.push(`  return (${cacheVar} ??= win32$.loadWin32Dll(${JSON.stringify(fn.dll)}, ${JSON.stringify(abi)}, ${fn.setLastError}).func(${JSON.stringify(fn.entryPoint)}, ${restype}, [${argTypes.join(", ")}]) as win32$.Win32BoundFunction);`);
  lines.push(`}`);
  lines.push(`/** \`${fn.dll}!${fn.entryPoint}\`${fn.setLastError ? " (sets Win32 last error)" : ""} */`);
  lines.push(`export const ${fnIdent}: {`);
  lines.push(`  (${paramList}): ${returnTs};`);
  lines.push(`  /** Async variant executed on the libuv threadpool (\`FFIFunction.callAsync\`). */`);
  lines.push(`  async(${paramList}): Promise<${returnTs}>;`);
  lines.push(`  /** Execute on a dedicated \`ctypes.Executor\` thread (\`FFIFunction.callOn\`, supports \`AbortSignal\` & spin budget). */`);
  lines.push(`  callOn(${callOnParamList}): Promise<${returnTs}>;`);
  lines.push(`} = /* @__PURE__ */ Object.assign(`);
  lines.push(`  function ${fnIdent}(${paramList}): ${returnTs} {`);
  if (fn.returnType.kind === "void") {
    lines.push(`    ${bindFn}()(${callArgs});`);
  } else {
    lines.push(`    return ${bindFn}()(${callArgs}) as ${returnTs};`);
  }
  lines.push(`  },`);
  lines.push(`  {`);
  lines.push(`    async(${paramList}): Promise<${returnTs}> {`);
  lines.push(`      return ${bindFn}().callAsync(${callArgs}) as Promise<${returnTs}>;`);
  lines.push(`    },`);
  lines.push(`    callOn(${callOnParamList}): Promise<${returnTs}> {`);
  lines.push(`      return ${bindFn}().callOn(${callOnArgs}) as Promise<${returnTs}>;`);
  lines.push(`    },`);
  lines.push(`  },`);
  lines.push(`);`);
  return lines;
}

function emitConstantDef(c: Win32ConstantDef, usedTopNames: Set<string>): string[] {
  const ident = safeIdent(c.name);
  if (usedTopNames.has(ident)) return [];
  usedTopNames.add(ident);
  if (c.propertyKey) {
    return [`export const ${ident}: win32$.Win32PropertyKey = /* @__PURE__ */ Object.freeze({ fmtid: /* @__PURE__ */ new win32$.comtypes.GUID(${JSON.stringify(c.propertyKey.fmtid)}), pid: ${c.propertyKey.pid} });`];
  }
  if (c.isGuid && typeof c.value === "string") {
    return [`export const ${ident} = /* @__PURE__ */ new win32$.comtypes.GUID(${JSON.stringify(c.value)});`];
  }
  if (typeof c.value === "bigint") {
    return [`export const ${ident} = ${c.value}n;`];
  }
  if (typeof c.value === "string") {
    return [`export const ${ident} = ${JSON.stringify(c.value)};`];
  }
  return [`export const ${ident} = ${c.value};`];
}

/**
 * Generate a strictly-typed, standalone TypeScript module for a Win32 namespace
 * from `Windows.Win32.winmd` (`Win32MdStore`), with lazy DLL loading and
 * demand-driven transitive tree-shaking (`includeTypes`).
 */
export function generateWin32NamespaceModule(store: Win32MdStore, namespace: string, options: GenerateWin32Options = {}): string {
  const importFrom = options.importFrom ?? "@node-ctypes/windows/win32";
  const siblingNamespaces = options.siblingNamespaces ?? new Set<string>();
  const nsContent = store.getNamespace(namespace);

  const allowList = options.includeTypes?.[namespace];
  const allowSet = allowList && allowList.length > 0 ? new Set(allowList) : null;

  const siblingExports = new Map<string, ReadonlySet<string>>();
  for (const sibNs of siblingNamespaces) {
    if (sibNs === namespace) continue;
    const sibAllow = options.includeTypes?.[sibNs];
    if (sibAllow && sibAllow.length > 0) siblingExports.set(sibNs, new Set(sibAllow));
  }

  const ctx: Win32GenContext = {
    store,
    targetNamespace: namespace,
    siblingNamespaces,
    siblingExports,
    emittedTypeNames: new Map(),
    exportedFullNames: new Set(),
    siblingImports: new Map(),
    neededEnums: new Map(),
    neededTypedefs: new Map(),
    neededStructs: new Map(),
    neededInterfaces: new Map(),
    neededCoClasses: new Map(),
    neededDelegates: new Map(),
  };

  const selectedFunctions = allowSet ? nsContent.functions.filter((fn) => allowSet.has(fn.name)) : nsContent.functions;
  const selectedConstants = allowSet ? nsContent.constants.filter((c) => allowSet.has(c.name)) : nsContent.constants;
  const selectedEnums = allowSet ? nsContent.enums.filter((e) => allowSet.has(e.name)) : nsContent.enums;
  const selectedTypedefs = allowSet ? nsContent.typedefs.filter((t) => allowSet.has(t.name)) : nsContent.typedefs;
  const selectedStructs = allowSet ? nsContent.structs.filter((s) => allowSet.has(s.name)) : nsContent.structs;
  const selectedInterfaces = allowSet ? nsContent.interfaces.filter((i) => allowSet.has(i.name)) : nsContent.interfaces;
  const selectedCoClasses = allowSet ? nsContent.coclasses.filter((cc) => allowSet.has(cc.name)) : nsContent.coclasses;
  const selectedDelegates = allowSet ? nsContent.delegates.filter((d) => allowSet.has(d.name)) : nsContent.delegates;

  const visited = new Set<string>();
  for (const e of selectedEnums) ctx.exportedFullNames.add(e.fullName);
  for (const t of selectedTypedefs) ctx.exportedFullNames.add(t.fullName);
  for (const s of selectedStructs) ctx.exportedFullNames.add(s.fullName);
  for (const i of selectedInterfaces) ctx.exportedFullNames.add(i.fullName);
  for (const cc of selectedCoClasses) ctx.exportedFullNames.add(cc.fullName);
  for (const d of selectedDelegates) ctx.exportedFullNames.add(d.fullName);

  for (const e of selectedEnums) collectTypeDef(ctx, e, visited);
  for (const t of selectedTypedefs) collectTypeDef(ctx, t, visited);
  for (const s of selectedStructs) collectTypeDef(ctx, s, visited);
  for (const i of selectedInterfaces) collectTypeDef(ctx, i, visited);
  for (const cc of selectedCoClasses) collectTypeDef(ctx, cc, visited);
  for (const d of selectedDelegates) collectTypeDef(ctx, d, visited);

  for (const fn of selectedFunctions) {
    collectTypeRef(ctx, fn.returnType, visited, false);
    for (const p of fn.params) collectTypeRef(ctx, p.type, visited, false);
  }

  const body: string[] = [];
  const usedTopNames = new Set<string>();

  // 1. Typedefs
  for (const def of ctx.neededTypedefs.values()) {
    const ident = resolveTypeIdent(ctx, def.fullName);
    const exported = ctx.exportedFullNames.has(def.fullName);
    if (exported) usedTopNames.add(ident);
    body.push(...emitTypedefDef(ctx, def, ident, exported));
  }
  if (ctx.neededTypedefs.size > 0) body.push("");

  // 2. Enums
  for (const def of ctx.neededEnums.values()) {
    const ident = resolveTypeIdent(ctx, def.fullName);
    const exported = ctx.exportedFullNames.has(def.fullName);
    if (exported) usedTopNames.add(ident);
    body.push(...emitEnumDef(def, ident, exported), "");
  }

  // 3. Structs & Unions (topologically ordered)
  for (const def of topoSortStructs(ctx)) {
    const ident = resolveTypeIdent(ctx, def.fullName);
    const exported = ctx.exportedFullNames.has(def.fullName);
    if (exported) usedTopNames.add(ident);
    body.push(...emitStructDef(ctx, def, ident, exported), "");
  }

  // 4. COM Interfaces (topologically ordered)
  if (namespace === "Windows.Win32.System.Com") {
    if (ctx.exportedFullNames.has("Windows.Win32.System.Com.IUnknown")) {
      usedTopNames.add("IUnknown");
      body.push(`export const IUnknown = win32$.comtypes.IUnknown;`, "");
    }
    if (ctx.exportedFullNames.has("Windows.Win32.System.Com.IDispatch")) {
      usedTopNames.add("IDispatch");
      body.push(`export const IDispatch = win32$.comtypes.IDispatch;`, "");
    }
  }
  for (const def of topoSortInterfaces(ctx)) {
    const ident = resolveTypeIdent(ctx, def.fullName);
    const exported = ctx.exportedFullNames.has(def.fullName);
    if (exported) usedTopNames.add(ident);
    body.push(...emitComInterfaceDef(ctx, def, ident, exported), "");
  }

  // 4b. COM CoClasses
  for (const def of ctx.neededCoClasses.values()) {
    const ident = resolveTypeIdent(ctx, def.fullName);
    const exported = ctx.exportedFullNames.has(def.fullName);
    if (exported) usedTopNames.add(ident);
    body.push(...emitCoClassDef(def, ident, exported), "");
  }

  // 4c. Win32 Callbacks / Delegates (WINFUNCTYPE / CFUNCTYPE)
  for (const def of ctx.neededDelegates.values()) {
    const ident = resolveTypeIdent(ctx, def.fullName);
    const exported = ctx.exportedFullNames.has(def.fullName);
    if (exported) usedTopNames.add(ident);
    body.push(...emitDelegateDef(ctx, def, ident, exported), "");
  }

  // 5. Constants
  for (const c of selectedConstants) {
    body.push(...emitConstantDef(c, usedTopNames));
  }
  if (selectedConstants.length > 0) body.push("");

  // 6. P/Invoke Functions
  if (selectedFunctions.length > 0) {
    for (const fn of selectedFunctions) {
      body.push(...emitFunctionDef(ctx, fn, usedTopNames), "");
    }
  }

  const header: string[] = [`// Generated by @node-ctypes/windows (Win32) from Windows.Win32.winmd (${store.arch}) for namespace ${namespace}. Do not edit.`, `import * as win32$ from ${JSON.stringify(importFrom)};`];
  for (const [sibNs, alias] of [...ctx.siblingImports.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    header.push(`import type * as ${alias} from "./${sibNs}.ts";`);
  }
  // If any runtime value (struct/enum/interface) is referenced from a sibling namespace, import as value instead of type-only.
  const bodyText = body.join("\n");
  for (let i = 2; i < header.length; i++) {
    const match = /^import type \* as (\w+\$) from (".+");$/.exec(header[i]);
    if (match && bodyText.includes(`${match[1]}.`)) {
      header[i] = `import * as ${match[1]} from ${match[2]};`;
    }
  }
  header.push("");

  return `${header.join("\n")}\n${bodyText.trimEnd()}\n`;
}

const SAFE_WIN32_NAMESPACE_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

/** Generate and write one `.ts` file per Win32 namespace into `directory`. */
export function writeWin32NamespaceModules(store: Win32MdStore, namespaces: readonly string[], directory: string, options: Omit<GenerateWin32Options, "siblingNamespaces"> = {}): string[] {
  for (const ns of namespaces) {
    if (!SAFE_WIN32_NAMESPACE_RE.test(ns)) {
      throw new Error(`Invalid Win32 namespace identifier: ${JSON.stringify(ns)}`);
    }
  }
  mkdirSync(directory, { recursive: true });
  const siblingNamespaces = new Set(namespaces);
  const written: string[] = [];
  for (const ns of namespaces) {
    const code = generateWin32NamespaceModule(store, ns, { ...options, siblingNamespaces });
    const filePath = join(directory, `${ns}.ts`);
    writeFileSync(filePath, code, "utf8");
    written.push(filePath);
  }
  return written;
}
