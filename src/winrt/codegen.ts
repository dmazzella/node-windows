import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WinMdStore, WinRTClassDef, WinRTDelegateDef, WinRTEnumDef, WinRTInterfaceDef, WinRTMethod, WinRTParam, WinRTStructDef, WinRTTypeRef } from "./metadata.ts";
import {
  asyncActionWithProgressCompletedHandlerPiid,
  asyncOperationCompletedHandlerPiid,
  asyncOperationWithProgressCompletedHandlerPiid,
  eventHandlerPiid,
  iterablePiid,
  mapIterablePiid,
  mapPiid,
  referencePiid,
  typedEventHandlerPiid,
  vectorPiid,
  vectorViewPiid,
} from "./runtime/piid.ts";

export interface GenerateOptions {
  /** Import specifier for `@node-ctypes/windows` (default `"@node-ctypes/windows"`). */
  readonly importFrom?: string;
  /** Set of sibling namespaces being generated in the same directory, for cross-file imports. */
  readonly siblingNamespaces?: ReadonlySet<string>;
  /**
   * Optional per-namespace allowlist of class/interface names to emit (tree-shaking
   * large namespaces like `Microsoft.UI.Xaml.Controls`). All interfaces required by
   * the selected classes are retained automatically.
   */
  readonly includeTypes?: Readonly<Record<string, readonly string[]>>;
  /**
   * When `includeTypes` is provided, automatically retain cross-namespace base classes
   * in `siblingNamespaces` and depth-1 signature types (e.g. `UIElementCollection`,
   * `RowDefinitionCollection`, `*EventArgs`) so generated members return typed classes
   * instead of `WinRTObject` (default `true`).
   */
  readonly transitiveSignatures?: boolean;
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

function toCamelCase(name: string): string {
  if (!name) return name;
  // Preserve leading acronyms nicely: "GUID" -> "guid", "PixelWidth" -> "pixelWidth", "DpiX" -> "dpiX".
  let i = 0;
  while (i < name.length && name[i] >= "A" && name[i] <= "Z") i++;
  if (i === 0) return safeIdent(name);
  if (i === 1 || i === name.length) return safeIdent(name.slice(0, i).toLowerCase() + name.slice(i));
  return safeIdent(name.slice(0, i - 1).toLowerCase() + name.slice(i - 1));
}

function stripArity(name: string): string {
  const tick = name.indexOf("`");
  return tick >= 0 ? name.slice(0, tick) : name;
}

function shortNameOf(fullName: string): string {
  const dot = fullName.lastIndexOf(".");
  return stripArity(dot >= 0 ? fullName.slice(dot + 1) : fullName);
}

function namespaceOf(fullName: string): string {
  const dot = fullName.lastIndexOf(".");
  return dot >= 0 ? fullName.slice(0, dot) : "";
}

/** Map a WinRT primitive to its `node-ctypes` type expression. */
function primitiveCType(name: string): string {
  switch (name) {
    case "Boolean":
      return "winrt$.ctypes.c_uint8";
    case "Int8":
      return "winrt$.ctypes.c_int8";
    case "UInt8":
      return "winrt$.ctypes.c_uint8";
    case "Int16":
      return "winrt$.ctypes.c_int16";
    case "UInt16":
    case "Char":
      return "winrt$.ctypes.c_uint16";
    case "Int32":
      return "winrt$.ctypes.c_int32";
    case "UInt32":
      return "winrt$.ctypes.c_uint32";
    case "Int64":
      return "winrt$.ctypes.c_int64";
    case "UInt64":
      return "winrt$.ctypes.c_uint64";
    case "Single":
      return "winrt$.ctypes.c_float";
    case "Double":
      return "winrt$.ctypes.c_double";
    case "IntPtr":
    case "UIntPtr":
    case "String":
    case "Object":
      return "winrt$.ctypes.c_void_p";
    case "Guid":
      return "winrt$.comtypes.GUID";
    default:
      return "winrt$.ctypes.c_void_p";
  }
}

function primitiveTsType(name: string): string {
  switch (name) {
    case "Boolean":
      return "boolean";
    case "String":
      return "string";
    case "Int64":
    case "UInt64":
    case "IntPtr":
    case "UIntPtr":
      return "bigint";
    case "Guid":
      return "winrt$.comtypes.GUIDLike";
    case "Object":
      return "winrt$.WinRTBoxableInput";
    default:
      return "number";
  }
}

function primitiveReturnTsType(name: string): string {
  switch (name) {
    case "Boolean":
      return "boolean";
    case "String":
      return "string";
    case "Int64":
    case "UInt64":
    case "IntPtr":
    case "UIntPtr":
      return "bigint";
    case "Guid":
      return "winrt$.comtypes.GUID";
    case "Object":
      return "winrt$.WinRTObject | null";
    default:
      return "number";
  }
}

interface EmittedClassSummary {
  readonly fullName: string;
  readonly namespace: string;
  readonly name: string;
  readonly ident: string;
  readonly allCoveredIfaces: ReadonlySet<string>;
  readonly allOverridableHooks: ReadonlySet<string>;
  readonly allStaticSigs: ReadonlyMap<string, string>;
  readonly allInstanceSigs: ReadonlyMap<string, string>;
}

interface NamespaceSelection {
  readonly enums: readonly WinRTEnumDef[];
  readonly structs: readonly WinRTStructDef[];
  readonly interfaces: readonly WinRTInterfaceDef[];
  readonly classes: readonly WinRTClassDef[];
  readonly classByName: ReadonlyMap<string, WinRTClassDef>;
  readonly classSet: ReadonlySet<string>;
  readonly ifaceSet: ReadonlySet<string>;
  readonly enumSet: ReadonlySet<string>;
  readonly structSet: ReadonlySet<string>;
}

interface ProjectionPlan {
  readonly store: WinMdStore;
  readonly allNamespaces: ReadonlySet<string>;
  readonly effectiveIncludeTypes: Readonly<Record<string, readonly string[]>> | undefined;
  readonly selections: Map<string, NamespaceSelection>;
  readonly summaries: Map<string, EmittedClassSummary>;
  readonly summaryVisiting: Set<string>;
}

interface GenerationContext {
  readonly plan: ProjectionPlan;
  readonly store: WinMdStore;
  readonly targetNamespace: string;
  readonly siblingNamespaces: ReadonlySet<string>;
  /** Local struct/enum/interface names inlined because they come from external namespaces. */
  readonly inlinedStructs: Map<string, WinRTStructDef>;
  readonly inlinedEnums: Map<string, WinRTEnumDef>;
  readonly inlinedInterfaces: Map<string, WinRTInterfaceDef>;
  /** Cross-namespace imports from sibling files: `namespace -> alias`. */
  readonly siblingImports: Map<string, string>;
  /** Sibling namespaces referenced at runtime (as opposed to type-only positions). */
  readonly siblingValueImports: Set<string>;
  /** All local class names defined in this file (for return wrapping). */
  readonly localClasses: ReadonlySet<string>;
  readonly localStructs: ReadonlySet<string>;
  readonly localEnums: ReadonlySet<string>;
  readonly localInterfaces: ReadonlySet<string>;
}

function aliasForNamespace(ns: string): string {
  return `ns_${ns.replace(/\./g, "_")}$`;
}

function ensureSiblingImport(ctx: GenerationContext, ns: string): string {
  let alias = ctx.siblingImports.get(ns);
  if (!alias) {
    alias = aliasForNamespace(ns);
    ctx.siblingImports.set(ns, alias);
  }
  return alias;
}

function getNamespaceSelection(plan: ProjectionPlan, ns: string): NamespaceSelection | null {
  if (!plan.allNamespaces.has(ns)) return null;
  const cached = plan.selections.get(ns);
  if (cached) return cached;
  if (plan.store.getNamespace(ns).length === 0) return null;
  const sel = selectNamespaceTypes(plan.store, ns, plan.effectiveIncludeTypes, plan.allNamespaces);
  const full: NamespaceSelection = {
    ...sel,
    classByName: new Map(sel.classes.map((c) => [c.name, c])),
    classSet: new Set(sel.classes.map((c) => c.name)),
    ifaceSet: new Set(sel.interfaces.map((i) => i.name)),
    enumSet: new Set(sel.enums.map((e) => e.name)),
    structSet: new Set(sel.structs.map((s) => s.name)),
  };
  plan.selections.set(ns, full);
  return full;
}

function makeNamespaceContext(plan: ProjectionPlan, targetNamespace: string): GenerationContext {
  const sel = getNamespaceSelection(plan, targetNamespace)!;
  const siblingNamespaces = new Set<string>();
  for (const ns of plan.allNamespaces) {
    if (ns !== targetNamespace) siblingNamespaces.add(ns);
  }
  return {
    plan,
    store: plan.store,
    targetNamespace,
    siblingNamespaces,
    inlinedStructs: new Map(),
    inlinedEnums: new Map(),
    inlinedInterfaces: new Map(),
    siblingImports: new Map(),
    siblingValueImports: new Set(),
    localClasses: sel.classSet,
    localStructs: sel.structSet,
    localEnums: sel.enumSet,
    localInterfaces: sel.ifaceSet,
  };
}

function isClassProjectedInPlan(plan: ProjectionPlan, fullName: string): boolean {
  const ns = namespaceOf(fullName);
  const sel = getNamespaceSelection(plan, ns);
  return Boolean(sel && sel.classSet.has(shortNameOf(fullName)));
}

function ensureStructAvailable(ctx: GenerationContext, fullName: string): string {
  const ns = namespaceOf(fullName);
  const short = shortNameOf(fullName);
  if (ns === ctx.targetNamespace && ctx.localStructs.has(short)) return short;
  if (fullName === "Windows.Foundation.EventRegistrationToken") return "winrt$.EventRegistrationToken";
  const def = ctx.store.getType(fullName);
  if (def && def.kind === "struct") {
    // Always inline cross-namespace structs locally so `COMInterface` definitions
    // never depend on sibling-module top-level exports during circular ESM evaluation.
    if (!ctx.inlinedStructs.has(fullName)) {
      for (const f of def.fields) {
        if (f.type.kind === "named") {
          const fDef = ctx.store.getType(f.type.fullName);
          if (fDef?.kind === "struct") ensureStructAvailable(ctx, fDef.fullName);
          else if (fDef?.kind === "enum") ensureEnumAvailable(ctx, fDef.fullName);
        }
      }
      ctx.inlinedStructs.set(fullName, def);
    }
    return `${fullName.replace(/\./g, "_")}$`;
  }
  return "winrt$.ctypes.c_void_p";
}

function ensureEnumAvailable(ctx: GenerationContext, fullName: string): { readonly ref: string; readonly underlying: "Int32" | "UInt32" } {
  const def = ctx.store.getType(fullName);
  const underlying = def && def.kind === "enum" ? def.underlying : "Int32";
  const ns = namespaceOf(fullName);
  const short = shortNameOf(fullName);
  if (ns === ctx.targetNamespace && ctx.localEnums.has(short)) return { ref: safeIdent(short), underlying };
  if (ctx.siblingNamespaces.has(ns) && getNamespaceSelection(ctx.plan, ns)?.enumSet.has(short)) {
    const alias = ensureSiblingImport(ctx, ns);
    return { ref: `${alias}.${safeIdent(short)}`, underlying };
  }
  if (def && def.kind === "enum") {
    if (!ctx.inlinedEnums.has(fullName)) ctx.inlinedEnums.set(fullName, def);
    return { ref: `${fullName.replace(/\./g, "_")}$`, underlying };
  }
  return { ref: "number", underlying };
}

function classRefExpr(ctx: GenerationContext, fullName: string, asRuntimeValue = false): string | null {
  const ns = namespaceOf(fullName);
  const short = shortNameOf(fullName);
  if (ns === ctx.targetNamespace) return ctx.localClasses.has(short) ? safeIdent(short) : null;
  if (ctx.siblingNamespaces.has(ns)) {
    const sel = getNamespaceSelection(ctx.plan, ns);
    if (!sel || !sel.classSet.has(short)) return null;
    const def = ctx.store.getType(fullName);
    if (def && def.kind === "class") {
      const alias = ensureSiblingImport(ctx, ns);
      if (asRuntimeValue) ctx.siblingValueImports.add(ns);
      return `${alias}.${safeIdent(short)}`;
    }
  }
  return null;
}

/** Return the `node-ctypes` FFI type expression for a WinRT value passed by value in an ABI slot. */
function abiCTypeFor(ctx: GenerationContext, type: WinRTTypeRef): string {
  switch (type.kind) {
    case "primitive":
      return primitiveCType(type.name);
    case "named": {
      const def = ctx.store.getType(type.fullName);
      if (!def) return "winrt$.ctypes.c_void_p";
      if (def.kind === "enum") return def.underlying === "UInt32" ? "winrt$.ctypes.c_uint32" : "winrt$.ctypes.c_int32";
      if (def.kind === "struct") return ensureStructAvailable(ctx, def.fullName);
      return "winrt$.ctypes.c_void_p";
    }
    default:
      return "winrt$.ctypes.c_void_p";
  }
}

/** Return the list of `STDMETHOD` argtypes for a WinRT interface method (exact WinRT ABI). */
function abiMethodArgTypes(ctx: GenerationContext, method: WinRTMethod): string[] {
  const args: string[] = [];
  for (const p of method.params) {
    if (p.isArray) {
      if (p.isByRef) {
        args.push("winrt$.ctypes.c_void_p", "winrt$.ctypes.c_void_p");
      } else {
        args.push("winrt$.ctypes.c_uint32", "winrt$.ctypes.c_void_p");
      }
    } else if (p.isOut || p.isByRef) {
      args.push("winrt$.ctypes.c_void_p");
    } else {
      args.push(abiCTypeFor(ctx, p.type));
    }
  }
  if (method.returnType.kind !== "void") {
    if (method.returnType.kind === "array") {
      args.push("winrt$.ctypes.c_void_p", "winrt$.ctypes.c_void_p");
    } else {
      args.push("winrt$.ctypes.c_void_p");
    }
  }
  return args;
}

function isByteArrayType(type: WinRTTypeRef): boolean {
  return type.kind === "array" && type.element.kind === "primitive" && type.element.name === "UInt8";
}

function isReceiveByteArrayParam(p: WinRTParam): boolean {
  return p.isOut && p.isByRef && p.isArray && isByteArrayType(p.type);
}

function isPassOrFillByteArrayParam(p: WinRTParam): boolean {
  return !p.isByRef && p.isArray && isByteArrayType(p.type);
}

/** Whether `method` uses WinRT's `void Foo(..., out ref byte[] value)` receive-array pattern. */
function getTrailingReceiveByteArrayParam(method: WinRTMethod): WinRTParam | null {
  if (method.returnType.kind !== "void" || method.params.length === 0) return null;
  const last = method.params[method.params.length - 1];
  return isReceiveByteArrayParam(last) ? last : null;
}

/** Whether a method's parameters + return type are supported by the high-level wrapper generator. */
function isWrappableMethod(ctx: GenerationContext, method: WinRTMethod): boolean {
  const receiveParam = getTrailingReceiveByteArrayParam(method);
  const effectiveParams = receiveParam ? method.params.slice(0, -1) : method.params;

  for (const p of effectiveParams) {
    if (isPassOrFillByteArrayParam(p)) continue;
    if (p.isArray || p.isOut || p.isByRef) return false;
    if (p.type.kind === "genericParam") return false;
  }

  if (method.returnType.kind === "genericParam") return false;
  if (method.returnType.kind === "array") {
    return isByteArrayType(method.returnType);
  }
  if (method.returnType.kind === "genericInst") {
    const fn = method.returnType.fullName;
    if (fn === "Windows.Foundation.IAsyncOperation`1") {
      const inner = method.returnType.args[0];
      if (!inner || inner.kind === "array" || inner.kind === "genericParam") return false;
      try {
        ctx.store.typeSignature(inner);
      } catch {
        return false;
      }
      return true;
    }
    if (fn === "Windows.Foundation.IAsyncOperationWithProgress`2") {
      const [res, prog] = method.returnType.args;
      if (!res || !prog || res.kind === "array" || res.kind === "genericParam" || prog.kind === "genericParam") return false;
      try {
        ctx.store.typeSignature(res);
        ctx.store.typeSignature(prog);
      } catch {
        return false;
      }
      return true;
    }
    if (fn === "Windows.Foundation.IAsyncActionWithProgress`1") {
      const [prog] = method.returnType.args;
      if (!prog || prog.kind === "genericParam") return false;
      try {
        ctx.store.typeSignature(prog);
      } catch {
        return false;
      }
      return true;
    }
    if (fn === "Windows.Foundation.IReference`1") {
      const inner = method.returnType.args[0];
      return Boolean(inner && inner.kind !== "array" && inner.kind !== "genericParam" && inner.kind !== "genericInst");
    }
    if (fn === "Windows.Foundation.Collections.IVectorView`1" || fn === "Windows.Foundation.Collections.IVector`1" || fn === "Windows.Foundation.Collections.IIterable`1") {
      const inner = method.returnType.args[0];
      return Boolean(inner && inner.kind !== "array" && inner.kind !== "genericParam" && inner.kind !== "genericInst");
    }
    if (fn === "Windows.Foundation.Collections.IMapView`2" || fn === "Windows.Foundation.Collections.IMap`2") {
      const [k, v] = method.returnType.args;
      if (!k || !v || k.kind === "array" || k.kind === "genericParam" || k.kind === "genericInst" || v.kind === "array" || v.kind === "genericParam" || v.kind === "genericInst") return false;
      try {
        ctx.store.typeSignature(k);
        ctx.store.typeSignature(v);
      } catch {
        return false;
      }
      return true;
    }
    return true;
  }
  return true;
}

function canAutoBoxReferenceInner(ctx: GenerationContext, inner: WinRTTypeRef | undefined): inner is WinRTTypeRef {
  if (!inner || inner.kind === "array" || inner.kind === "genericParam" || inner.kind === "genericInst" || inner.kind === "void") {
    return false;
  }
  if (inner.kind === "named") {
    const def = ctx.store.getType(inner.fullName);
    if (!def || (def.kind !== "enum" && def.kind !== "struct")) return false;
  }
  try {
    ctx.store.typeSignature(inner);
    return true;
  } catch {
    return false;
  }
}

function isAsyncReturnType(type: WinRTTypeRef): boolean {
  if (type.kind === "named" && type.fullName === "Windows.Foundation.IAsyncAction") return true;
  if (
    type.kind === "genericInst" &&
    (type.fullName === "Windows.Foundation.IAsyncOperation`1" || type.fullName === "Windows.Foundation.IAsyncOperationWithProgress`2" || type.fullName === "Windows.Foundation.IAsyncActionWithProgress`1")
  ) {
    return true;
  }
  return false;
}

function isWrappableCallbackReturnType(ctx: GenerationContext, type: WinRTTypeRef): boolean {
  if (type.kind === "void" || type.kind === "primitive") return true;
  if (isAsyncReturnType(type)) return false;
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (!def) return false;
    if (def.kind === "enum" || def.kind === "struct") return true;
    if (def.kind === "interface" || def.kind === "delegate") {
      return Boolean(def.guid && def.genericParams.length === 0);
    }
    if (def.kind === "class") {
      if (!def.defaultInterface) return true;
      try {
        return Boolean(ctx.store.interfaceIid(def.defaultInterface));
      } catch {
        return false;
      }
    }
    return false;
  }
  if (type.kind === "genericInst") {
    return type.fullName === "Windows.Foundation.IReference`1" && canAutoBoxReferenceInner(ctx, type.args[0]);
  }
  return false;
}

function isWrappableDelegate(
  ctx: GenerationContext,
  def: WinRTDelegateDef,
): def is WinRTDelegateDef & { readonly guid: string; readonly invoke: WinRTMethod } {
  if (!def.guid || !def.invoke || def.genericParams.length > 0) return false;
  if (!def.invoke.params.every((p) => !p.isArray && !p.isOut && !p.isByRef && p.type.kind !== "genericParam")) return false;
  return isWrappableCallbackReturnType(ctx, def.invoke.returnType);
}

function isWrappableOverrideMethod(ctx: GenerationContext, method: WinRTMethod): boolean {
  if (method.isGetter || method.isSetter || method.isAddEvent || method.isRemoveEvent) return false;
  for (const p of method.params) {
    if (p.isArray || p.isOut || p.isByRef) return false;
    if (p.type.kind === "genericParam") return false;
  }
  return isWrappableCallbackReturnType(ctx, method.returnType);
}

function delegateParamNames(params: readonly WinRTParam[]): string[] {
  const seen = new Set<string>();
  return params.map((p, idx) => {
    const base = safeIdent(p.name || `arg${idx}`);
    let name = base;
    let n = 2;
    while (seen.has(name)) name = `${base}_${n++}`;
    seen.add(name);
    return name;
  });
}

function delegateReturnTsType(ctx: GenerationContext, type: WinRTTypeRef): string {
  if (type.kind === "void") return "void";
  if (type.kind === "primitive") {
    if (type.name === "Object") return "winrt$.WinRTBoxableInput";
    if (type.name === "Guid") return "winrt$.comtypes.GUIDLike";
    if (type.name === "Char") return "number | string";
    return primitiveReturnTsType(type.name);
  }
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (def?.kind === "struct") {
      const sRef = ensureStructAvailable(ctx, def.fullName);
      return `${sRef} | ${sRef}Fields`;
    }
    if (def?.kind === "class") {
      const cRef = classRefExpr(ctx, def.fullName);
      if (cRef) return `${cRef} | winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null`;
      return "winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null";
    }
    if (def?.kind === "interface" || def?.kind === "delegate") {
      return "winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null";
    }
  }
  if (type.kind === "genericInst" && type.fullName === "Windows.Foundation.IReference`1") {
    return tsParamType(ctx, type);
  }
  return tsReturnType(ctx, type);
}

function overrideReturnTsType(ctx: GenerationContext, type: WinRTTypeRef): string {
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (def?.kind === "struct") {
      const sRef = ensureStructAvailable(ctx, def.fullName);
      return `${sRef} | ${sRef}Fields`;
    }
  }
  return tsReturnType(ctx, type);
}

function overrideParamTsType(ctx: GenerationContext, type: WinRTTypeRef, rawVar: string, varName: string): string {
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (def?.kind === "struct") {
      const sRef = ensureStructAvailable(ctx, def.fullName);
      return `${sRef} | ${sRef}Fields`;
    }
  }
  return marshalCallbackParam(ctx, type, rawVar, varName).tsType;
}

function tsParamType(ctx: GenerationContext, type: WinRTTypeRef): string {
  if (isByteArrayType(type)) return "Uint8Array";
  switch (type.kind) {
    case "primitive":
      return primitiveTsType(type.name);
    case "named": {
      const def = ctx.store.getType(type.fullName);
      if (!def) return "winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null";
      if (def.kind === "enum") return ensureEnumAvailable(ctx, def.fullName).ref;
      if (def.kind === "struct") {
        const sRef = ensureStructAvailable(ctx, def.fullName);
        return `${sRef} | Partial<${sRef}Fields>`;
      }
      if (def.kind === "delegate") {
        if (isWrappableDelegate(ctx, def)) {
          const pNames = delegateParamNames(def.invoke.params);
          const sigParams = def.invoke.params.map((p, idx) => `${pNames[idx]}: ${marshalCallbackParam(ctx, p.type, `a${idx}$`, `p${idx}$`).tsType}`);
          const retTs = delegateReturnTsType(ctx, def.invoke.returnType);
          return `((${sigParams.join(", ")}) => ${retTs}) | winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null`;
        }
        return "winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null";
      }
      const cRef = classRefExpr(ctx, def.fullName);
      if (cRef) return `${cRef} | winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null`;
      return "winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null";
    }
    case "genericInst": {
      if (type.fullName === "Windows.Foundation.IReference`1" && canAutoBoxReferenceInner(ctx, type.args[0])) {
        const inner = type.args[0];
        if (inner.kind === "primitive") {
          if (inner.name === "Char") {
            return "number | string | winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null | undefined";
          }
          if (inner.name === "Int64" || inner.name === "UInt64" || inner.name === "IntPtr" || inner.name === "UIntPtr") {
            return "bigint | number | winrt$.WinRTObject | winrt$.comtypes.COMPointer | null | undefined";
          }
        }
        if (inner.kind === "named" && inner.fullName === "Windows.Foundation.DateTime") {
          const sRef = ensureStructAvailable(ctx, inner.fullName);
          return `Date | ${sRef} | Partial<${sRef}Fields> | winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null | undefined`;
        }
        if (inner.kind === "named" && inner.fullName === "Windows.Foundation.TimeSpan") {
          const sRef = ensureStructAvailable(ctx, inner.fullName);
          return `${sRef} | Partial<${sRef}Fields> | number | winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null | undefined`;
        }
        const innerTs = tsParamType(ctx, inner);
        return `${innerTs} | winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null | undefined`;
      }
      return "winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null";
    }
    default:
      return "winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null";
  }
}

function tsReturnType(ctx: GenerationContext, type: WinRTTypeRef): string {
  if (isByteArrayType(type)) return "NodeBuffer$";
  switch (type.kind) {
    case "void":
      return "void";
    case "primitive":
      return primitiveReturnTsType(type.name);
    case "named": {
      if (type.fullName === "Windows.Foundation.IAsyncAction") return "Promise<void>";
      const def = ctx.store.getType(type.fullName);
      if (!def) return "winrt$.WinRTObject | null";
      if (def.kind === "enum") return ensureEnumAvailable(ctx, def.fullName).ref;
      if (def.kind === "struct") return ensureStructAvailable(ctx, def.fullName);
      const cRef = classRefExpr(ctx, def.fullName);
      if (cRef) return `${cRef} | null`;
      return "winrt$.WinRTObject | null";
    }
    case "genericInst": {
      if (type.fullName === "Windows.Foundation.IAsyncOperation`1" || type.fullName === "Windows.Foundation.IAsyncOperationWithProgress`2") {
        return `Promise<${tsReturnType(ctx, type.args[0])}>`;
      }
      if (type.fullName === "Windows.Foundation.IAsyncActionWithProgress`1") {
        return "Promise<void>";
      }
      if (type.fullName === "Windows.Foundation.IReference`1") {
        const inner = tsReturnType(ctx, type.args[0]);
        return inner.endsWith(" | null") ? inner : `${inner} | null`;
      }
      if (type.fullName === "Windows.Foundation.Collections.IVectorView`1" || type.fullName === "Windows.Foundation.Collections.IIterable`1") {
        const elem = tsReturnType(ctx, type.args[0]).replace(/ \| null$/, "");
        return `${elem}[]`;
      }
      if (type.fullName === "Windows.Foundation.Collections.IVector`1") {
        const elemOut = tsReturnType(ctx, type.args[0]).replace(/ \| null$/, "");
        const elemIn = tsParamType(ctx, type.args[0]);
        return `winrt$.WinRTVector<${elemOut}, ${elemIn}> | null`;
      }
      if (type.fullName === "Windows.Foundation.Collections.IMapView`2" || type.fullName === "Windows.Foundation.Collections.IMap`2") {
        const k = tsReturnType(ctx, type.args[0]).replace(/ \| null$/, "");
        const v = tsReturnType(ctx, type.args[1]);
        return `Map<${k}, ${v}>`;
      }
      return "winrt$.WinRTObject | null";
    }
    default:
      return "winrt$.WinRTObject | null";
  }
}

/**
 * Canonical cross-namespace signature keys for TypeScript `TS2416` / `TS2417`
 * inheritance verification (independent of whether a type is referenced locally
 * as `Foo` or across namespaces as `ns_Bar$.Foo`).
 */
function canonicalCallbackParamKey(ctx: GenerationContext, type: WinRTTypeRef): string {
  if (type.kind === "primitive") return primitiveReturnTsType(type.name);
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (def?.kind === "enum") return `@enum:${def.fullName}`;
    if (def?.kind === "struct") return `@struct:${def.fullName}`;
    if (def?.kind === "class" && isClassProjectedInPlan(ctx.plan, def.fullName)) return `@class:${def.fullName}|null`;
  }
  return "@obj|null";
}

function canonicalParamKey(ctx: GenerationContext, type: WinRTTypeRef): string {
  if (isByteArrayType(type)) return "Uint8Array";
  if (type.kind === "primitive") return primitiveTsType(type.name);
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (!def) return "@ptr";
    if (def.kind === "enum") return `@enum:${def.fullName}`;
    if (def.kind === "struct") return `@structIn:${def.fullName}`;
    if (def.kind === "delegate") {
      if (isWrappableDelegate(ctx, def)) {
        const ps = def.invoke.params.map((p) => canonicalCallbackParamKey(ctx, p.type)).join(",");
        return `@del:(${ps})=>${canonicalReturnKey(ctx, def.invoke.returnType)}`;
      }
      return "@ptr";
    }
    if (def.kind === "class" && isClassProjectedInPlan(ctx.plan, def.fullName)) return `@classIn:${def.fullName}`;
    return "@ptr";
  }
  if (type.kind === "genericInst" && type.fullName === "Windows.Foundation.IReference`1" && canAutoBoxReferenceInner(ctx, type.args[0])) {
    return `@refIn:${canonicalParamKey(ctx, type.args[0])}`;
  }
  return "@ptr";
}

function canonicalReturnKey(ctx: GenerationContext, type: WinRTTypeRef): string {
  if (isByteArrayType(type)) return "NodeBuffer$";
  if (type.kind === "void") return "void";
  if (type.kind === "primitive") return primitiveReturnTsType(type.name);
  if (type.kind === "named") {
    if (type.fullName === "Windows.Foundation.IAsyncAction") return "Promise<void>";
    const def = ctx.store.getType(type.fullName);
    if (!def) return "@obj|null";
    if (def.kind === "enum") return `@enum:${def.fullName}`;
    if (def.kind === "struct") return `@struct:${def.fullName}`;
    if (def.kind === "class" && isClassProjectedInPlan(ctx.plan, def.fullName)) return `@class:${def.fullName}|null`;
    return "@obj|null";
  }
  if (type.kind === "genericInst") {
    if (type.fullName === "Windows.Foundation.IAsyncOperation`1" || type.fullName === "Windows.Foundation.IAsyncOperationWithProgress`2") {
      return `Promise<${canonicalReturnKey(ctx, type.args[0])}>`;
    }
    if (type.fullName === "Windows.Foundation.IAsyncActionWithProgress`1") return "Promise<void>";
    if (type.fullName === "Windows.Foundation.IReference`1") return `@refOut:${canonicalReturnKey(ctx, type.args[0])}`;
    if (type.fullName === "Windows.Foundation.Collections.IVectorView`1" || type.fullName === "Windows.Foundation.Collections.IIterable`1") {
      return `@arr:${canonicalReturnKey(ctx, type.args[0])}`;
    }
    if (type.fullName === "Windows.Foundation.Collections.IVector`1") {
      return `@vec:${canonicalReturnKey(ctx, type.args[0])}:${canonicalParamKey(ctx, type.args[0])}`;
    }
    if (type.fullName === "Windows.Foundation.Collections.IMapView`2" || type.fullName === "Windows.Foundation.Collections.IMap`2") {
      return `@map:${canonicalReturnKey(ctx, type.args[0])}:${canonicalReturnKey(ctx, type.args[1])}`;
    }
  }
  return "@obj|null";
}

function canonicalMethodSig(ctx: GenerationContext, method: WinRTMethod): string {
  const receiveParam = getTrailingReceiveByteArrayParam(method);
  const effectiveParams = receiveParam ? method.params.slice(0, -1) : method.params;
  const pKeys = effectiveParams.map((p) => canonicalParamKey(ctx, p.type));
  if (!receiveParam && !method.isGetter && !method.isSetter && !method.isAddEvent && !method.isRemoveEvent && isAsyncReturnType(method.returnType)) {
    pKeys.push("@asyncOpts?");
  }
  const retKey = receiveParam ? "NodeBuffer$" : canonicalReturnKey(ctx, method.returnType);
  return `fn:(${pKeys.join(",")})=>${retKey}`;
}

interface MarshalledArg {
  readonly decls: readonly string[];
  readonly setup: readonly string[];
  readonly exprs: readonly string[];
  readonly cleanup: readonly string[];
}

function writeCallbackReturnLines(ctx: GenerationContext, type: WinRTTypeRef, resExpr: string, outAddrExpr: string): string[] {
  if (type.kind === "void") return [];
  if (type.kind === "primitive") {
    switch (type.name) {
      case "Boolean":
        return [`winrt$.ctypes.writeValue(${outAddrExpr}, winrt$.ctypes.c_uint8, ${resExpr} ? 1 : 0);`];
      case "String":
        return [`winrt$.ctypes.writeValue(${outAddrExpr}, winrt$.ctypes.c_void_p, ${resExpr} ? winrt$.createHString(${resExpr}) : 0n);`];
      case "Char":
        return [`winrt$.ctypes.writeValue(${outAddrExpr}, winrt$.ctypes.c_uint16, typeof ${resExpr} === "string" ? (${resExpr}.charCodeAt(0) || 0) : Number(${resExpr}));`];
      case "Int64":
      case "UInt64":
      case "IntPtr":
      case "UIntPtr":
        return [`winrt$.ctypes.writeValue(${outAddrExpr}, ${primitiveCType(type.name)}, BigInt(${resExpr}));`];
      case "Guid":
        return [`winrt$.ctypes.memmove(${outAddrExpr}, winrt$.comtypes.toGUID(${resExpr})._buffer, 16);`];
      case "Object":
        return [`winrt$.writeWinRTOutPointer(${outAddrExpr}, winrt$.marshalInspectableArg(${resExpr}));`];
      default:
        return [`winrt$.ctypes.writeValue(${outAddrExpr}, ${primitiveCType(type.name)}, Number(${resExpr}));`];
    }
  }
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (def?.kind === "enum") {
      const cType = def.underlying === "UInt32" ? "winrt$.ctypes.c_uint32" : "winrt$.ctypes.c_int32";
      return [`winrt$.ctypes.writeValue(${outAddrExpr}, ${cType}, Number(${resExpr}));`];
    }
    if (def?.kind === "struct") {
      const sRef = ensureStructAvailable(ctx, def.fullName);
      if (structHasHString(ctx, def)) {
        return [
          `const rOut$: unknown = ${resExpr};`,
          `const sOut$ = rOut$ instanceof ${sRef} ? rOut$ : rOut$ instanceof winrt$.ctypes.Structure ? winrt$.WinRTStruct.cloneAs(${sRef}, rOut$) : new ${sRef}(rOut$ as any);`,
          `winrt$.WinRTStruct.copyToOut(sOut$, ${outAddrExpr}, ${sRef});`,
        ];
      }
      return [
        `const rOut$: unknown = ${resExpr};`,
        `const sOut$ = rOut$ instanceof ${sRef} ? rOut$ : rOut$ instanceof winrt$.ctypes.Structure ? winrt$.WinRTStruct.viewPlainAs(${sRef}, rOut$) : new ${sRef}(rOut$ as any);`,
        `winrt$.ctypes.memmove(${outAddrExpr}, winrt$.ctypes.addressof(sOut$), ${sRef}.size);`,
      ];
    }
    let expectedIid = "{AF86E2E0-B12D-4C6A-9C5A-D7AA65101E90}";
    if ((def?.kind === "interface" || def?.kind === "delegate") && def.guid) {
      expectedIid = def.guid;
    } else if (def?.kind === "class" && def.defaultInterface) {
      expectedIid = ctx.store.interfaceIid(def.defaultInterface) ?? expectedIid;
    }
    return [`winrt$.writeWinRTOutPointer(${outAddrExpr}, winrt$.queryWinRTArgPointer(${resExpr}, ${JSON.stringify(expectedIid)}));`];
  }
  if (type.kind === "genericInst" && type.fullName === "Windows.Foundation.IReference`1" && canAutoBoxReferenceInner(ctx, type.args[0])) {
    const syntheticParam: WinRTParam = { name: "retRef$", type, isOut: false, isByRef: false, isArray: false };
    const m = marshalArg(ctx, syntheticParam, resExpr);
    return [...m.decls, ...m.setup, `winrt$.writeWinRTOutPointer(${outAddrExpr}, r_${resExpr}$!);`];
  }
  return [`winrt$.writeWinRTOutPointer(${outAddrExpr}, winrt$.marshalInspectableArg(${resExpr}));`];
}

function marshalArg(ctx: GenerationContext, param: WinRTParam, argVar: string): MarshalledArg {
  const type = param.type;
  if (isPassOrFillByteArrayParam(param)) {
    const bVar = `b_${argVar}$`;
    return {
      decls: [],
      setup: [`const ${bVar} = NodeBuffer$.isBuffer(${argVar}) ? ${argVar} : NodeBuffer$.from(${argVar}.buffer, ${argVar}.byteOffset, ${argVar}.byteLength);`],
      exprs: [`${bVar}.length`, bVar],
      cleanup: [],
    };
  }
  if (type.kind === "primitive") {
    switch (type.name) {
      case "Boolean":
        return { decls: [], setup: [], exprs: [`${argVar} ? 1 : 0`], cleanup: [] };
      case "String": {
        const hVar = `h_${argVar}$`;
        return {
          decls: [`let ${hVar} = 0n;`],
          setup: [`${hVar} = winrt$.createHString(${argVar});`],
          exprs: [hVar],
          cleanup: [`if (${hVar}) winrt$.deleteHString(${hVar});`],
        };
      }
      case "Guid":
        return { decls: [], setup: [], exprs: [`winrt$.comtypes.toGUID(${argVar})`], cleanup: [] };
      case "Object": {
        const oVar = `o_${argVar}$`;
        return {
          decls: [`let ${oVar}: winrt$.MarshalledWinRTPointer | null = null;`],
          setup: [`${oVar} = winrt$.marshalInspectableArg(${argVar});`],
          exprs: [`${oVar}.ptr`],
          cleanup: [`${oVar}?.owned?.Release();`],
        };
      }
      default:
        return { decls: [], setup: [], exprs: [argVar], cleanup: [] };
    }
  }
  if (type.kind === "genericInst" && type.fullName === "Windows.Foundation.IReference`1" && canAutoBoxReferenceInner(ctx, type.args[0])) {
    const inner = type.args[0];
    const refPiid = referencePiid(ctx.store.typeSignature(inner));
    const rVar = `r_${argVar}$`;
    let boxExpr: string;
    if (inner.kind === "primitive") {
      switch (inner.name) {
        case "Boolean":
          boxExpr = `(v$: boolean) => winrt$.boxBoolean(v$)`;
          break;
        case "UInt8":
          boxExpr = `(v$: number) => winrt$.boxUInt8(v$)`;
          break;
        case "Int8":
          boxExpr = `(v$: number) => winrt$.boxCustomReference(${JSON.stringify(refPiid)}, (out$) => winrt$.ctypes.writeValue(out$, winrt$.ctypes.c_int8, v$))`;
          break;
        case "Int16":
          boxExpr = `(v$: number) => winrt$.boxInt16(v$)`;
          break;
        case "UInt16":
          boxExpr = `(v$: number) => winrt$.boxUInt16(v$)`;
          break;
        case "Char":
          boxExpr = `(v$: number | string) => winrt$.boxChar16(v$)`;
          break;
        case "Int32":
          boxExpr = `(v$: number) => winrt$.boxInt32(v$)`;
          break;
        case "UInt32":
          boxExpr = `(v$: number) => winrt$.boxUInt32(v$)`;
          break;
        case "Int64":
          boxExpr = `(v$: number | bigint) => winrt$.boxInt64(typeof v$ === "bigint" ? BigInt.asIntN(64, v$) : BigInt(Math.trunc(v$)))`;
          break;
        case "UInt64":
        case "IntPtr":
        case "UIntPtr":
          boxExpr = `(v$: number | bigint) => winrt$.boxUInt64(BigInt.asUintN(64, typeof v$ === "bigint" ? v$ : BigInt(Math.trunc(v$))))`;
          break;
        case "Single":
          boxExpr = `(v$: number) => winrt$.boxSingle(v$)`;
          break;
        case "Double":
          boxExpr = `(v$: number) => winrt$.boxDouble(v$)`;
          break;
        case "String":
          boxExpr = `(v$: string) => winrt$.boxString(v$)`;
          break;
        case "Guid":
          boxExpr = `(v$: winrt$.comtypes.GUIDLike) => winrt$.boxGuid(v$)`;
          break;
        default:
          boxExpr = `(v$: number) => winrt$.boxInt32(v$)`;
          break;
      }
    } else if (inner.kind === "named") {
      const def = ctx.store.getType(inner.fullName)!;
      if (def.kind === "enum") {
        const cType = def.underlying === "UInt32" ? "winrt$.ctypes.c_uint32" : "winrt$.ctypes.c_int32";
        const eRef = ensureEnumAvailable(ctx, def.fullName).ref;
        boxExpr = `(v$: ${eRef}) => winrt$.boxCustomReference(${JSON.stringify(refPiid)}, (out$) => winrt$.ctypes.writeValue(out$, ${cType}, v$))`;
      } else {
        const sRef = ensureStructAvailable(ctx, def.fullName);
        if (def.fullName === "Windows.Foundation.DateTime") {
          boxExpr = `(v$: Date | ${sRef} | Partial<${sRef}Fields>) => winrt$.boxDateTime(v$ instanceof Date ? v$ : BigInt(v$.UniversalTime ?? 0n))`;
        } else if (def.fullName === "Windows.Foundation.TimeSpan") {
          boxExpr = `(v$: ${sRef} | Partial<${sRef}Fields> | number) => winrt$.boxTimeSpan(typeof v$ === "number" ? BigInt(Math.trunc(v$)) : BigInt(v$.Duration ?? 0n))`;
        } else if (def.kind === "struct" && structHasHString(ctx, def)) {
          boxExpr = `(v$: ${sRef} | Partial<${sRef}Fields>) => { const rv$: unknown = v$; const s$ = rv$ instanceof ${sRef} ? rv$ : rv$ instanceof winrt$.ctypes.Structure ? winrt$.WinRTStruct.cloneAs(${sRef}, rv$) : new ${sRef}(rv$ as any); return winrt$.boxCustomReference(${JSON.stringify(refPiid)}, (out$) => winrt$.WinRTStruct.copyToOut(s$, out$)); }`;
        } else {
          boxExpr = `(v$: ${sRef} | Partial<${sRef}Fields>) => { const rv$: unknown = v$; const s$ = rv$ instanceof ${sRef} ? rv$ : rv$ instanceof winrt$.ctypes.Structure ? winrt$.WinRTStruct.copyPlainAs(${sRef}, rv$) : new ${sRef}(rv$ as any); return winrt$.boxCustomReference(${JSON.stringify(refPiid)}, (out$) => { if (!out$) throw new TypeError("IReference::get_Value requires a non-null output pointer"); winrt$.ctypes.memmove(out$, winrt$.ctypes.addressof(s$), ${sRef}.size); }); }`;
        }
      }
    } else {
      boxExpr = `(v$: number) => winrt$.boxInt32(v$)`;
    }
    const boxBigIntOpt = inner.kind === "primitive" && (inner.name === "Int64" || inner.name === "UInt64" || inner.name === "IntPtr" || inner.name === "UIntPtr") ? `, { boxBigInt: true }` : "";
    return {
      decls: [`let ${rVar}: winrt$.MarshalledWinRTPointer | null = null;`],
      setup: [`${rVar} = winrt$.marshalReferenceArg(${argVar}, ${JSON.stringify(refPiid)}, ${boxExpr}${boxBigIntOpt});`],
      exprs: [`${rVar}.ptr`],
      cleanup: [`if (${rVar}?.owned && !${rVar}.owned.released) ${rVar}.owned.Release();`],
    };
  }
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (def?.kind === "enum") return { decls: [], setup: [], exprs: [argVar], cleanup: [] };
    if (def?.kind === "struct") {
      const sRef = ensureStructAvailable(ctx, def.fullName);
      const sVar = `s_${argVar}$`;
      const rawVar = `rv_${argVar}$`;
      const cloneExpr = structHasHString(ctx, def)
        ? `winrt$.WinRTStruct.cloneAs(${sRef}, ${rawVar})`
        : `winrt$.WinRTStruct.viewPlainAs(${sRef}, ${rawVar})`;
      return {
        decls: [],
        setup: [
          `const ${rawVar}: unknown = ${argVar};`,
          `const ${sVar} = ${rawVar} instanceof ${sRef} ? ${rawVar} : ${rawVar} instanceof winrt$.ctypes.Structure ? ${cloneExpr} : new ${sRef}(${rawVar} as any);`,
        ],
        exprs: [sVar],
        cleanup: [],
      };
    }
    if (def?.kind === "delegate") {
      if (isWrappableDelegate(ctx, def)) {
        const dVar = `d_${argVar}$`;
        const qVar = `q_${argVar}$`;
        const mapped = def.invoke.params.map((p, idx) => marshalCallbackParam(ctx, p.type, `a${idx}$`, `p${idx}$`));
        const cleanups = mapped.map((m) => m.cleanupLine).filter((c): c is string => c !== null);
        const abiTypes = def.invoke.params.map((p) => abiCTypeFor(ctx, p.type));
        const hasReturn = def.invoke.returnType.kind !== "void";
        if (hasReturn) abiTypes.push("winrt$.ctypes.c_void_p");
        const abiList = abiTypes.join(", ");
        const rawParams = def.invoke.params.map((_, idx) => `a${idx}$: any`);
        if (hasReturn) rawParams.push("outPtr$: any");
        const pVars = def.invoke.params.map((_, idx) => `p${idx}$`).join(", ");
        const wrapStmts = mapped.map((m) => m.wrapLine).join(" ");
        let cbWrapper: string;
        let optsArg = "";
        if (!hasReturn) {
          const invokeStmt = `(${argVar} as (...args: any[]) => void)(${pVars});`;
          const body = cleanups.length > 0 ? `${wrapStmts} try { ${invokeStmt} } finally { ${cleanups.join(" ")} }` : `${wrapStmts} ${invokeStmt}`;
          cbWrapper = `(${rawParams.join(", ")}) => { ${body} }`;
        } else {
          const retLines = writeCallbackReturnLines(ctx, def.invoke.returnType, "res$", "outAddr$").join(" ");
          const invokeBlock =
            cleanups.length > 0
              ? `let res$: any; try { res$ = (${argVar} as (...args: any[]) => any)(${pVars}); } finally { ${cleanups.join(" ")} }`
              : `const res$ = (${argVar} as (...args: any[]) => any)(${pVars});`;
          cbWrapper = `(${rawParams.join(", ")}) => { const outAddr$ = BigInt(outPtr$ ?? 0n); if (!outAddr$) return -2147467261; ${wrapStmts} ${invokeBlock} ${retLines} return 0; }`;
          optsArg = ", { propagateErrorAsHresult: true }";
        }
        return {
          decls: [
            `let ${dVar}: winrt$.comtypes.InterfacePointer<any> | null = null;`,
            `let ${qVar}: winrt$.MarshalledWinRTPointer | null = null;`,
          ],
          setup: [
            `if (typeof ${argVar} === "function") { ${dVar} = winrt$.createWinRTDelegate(${JSON.stringify(def.guid)}, [${abiList}], ${cbWrapper}${optsArg}); } else { ${qVar} = winrt$.queryWinRTArgPointer(${argVar}, ${JSON.stringify(def.guid)}); }`,
          ],
          exprs: [`${dVar} ? ${dVar}.address : (${qVar}?.ptr ?? 0n)`],
          cleanup: [
            `if (${dVar} && !${dVar}.released) ${dVar}.Release();`,
            `${qVar}?.owned?.Release();`,
          ],
        };
      }
      if (def.guid) {
        const qVar = `q_${argVar}$`;
        return {
          decls: [`let ${qVar}: winrt$.MarshalledWinRTPointer | null = null;`],
          setup: [`${qVar} = winrt$.queryWinRTArgPointer(${argVar}, ${JSON.stringify(def.guid)});`],
          exprs: [`${qVar}.ptr`],
          cleanup: [`${qVar}?.owned?.Release();`],
        };
      }
    }
    let expectedIid: string | null = null;
    if (def?.kind === "interface" && def.guid) {
      expectedIid = def.guid;
    } else if (def?.kind === "class" && def.defaultInterface) {
      try {
        expectedIid = ctx.store.interfaceIid(def.defaultInterface);
      } catch {
        expectedIid = null;
      }
    }
    if (expectedIid) {
      const qVar = `q_${argVar}$`;
      return {
        decls: [`let ${qVar}: winrt$.MarshalledWinRTPointer | null = null;`],
        setup: [`${qVar} = winrt$.queryWinRTArgPointer(${argVar}, ${JSON.stringify(expectedIid)});`],
        exprs: [`${qVar}.ptr`],
        cleanup: [`${qVar}?.owned?.Release();`],
      };
    }
  }
  return { decls: [], setup: [], exprs: [`winrt$.unwrapWinRTPointer(${argVar})`], cleanup: [] };
}

interface OutAllocation {
  readonly allocLines: readonly string[];
  readonly outArgExpr: string;
  readonly readExpr: string;
}

function structHasHString(ctx: GenerationContext, def: WinRTStructDef, seen = new Set<string>()): boolean {
  if (seen.has(def.fullName)) return false;
  seen.add(def.fullName);
  for (const f of def.fields) {
    if (f.type.kind === "primitive" && f.type.name === "String") return true;
    if (f.type.kind === "named") {
      const sub = ctx.store.getType(f.type.fullName);
      if (sub?.kind === "struct" && structHasHString(ctx, sub, seen)) return true;
    }
  }
  return false;
}

function allocateOutValue(ctx: GenerationContext, type: WinRTTypeRef, prefix = "out$", asyncOptionsExpr?: string): OutAllocation {
  if (type.kind === "primitive") {
    switch (type.name) {
      case "Boolean":
        return { allocLines: [`const ${prefix} = new winrt$.ctypes.c_uint8(0);`], outArgExpr: `winrt$.ctypes.byref(${prefix})`, readExpr: `Boolean(${prefix}.value)` };
      case "String":
        return { allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`], outArgExpr: `winrt$.ctypes.byref(${prefix})`, readExpr: `winrt$.readAndDeleteHString(BigInt(${prefix}.value ?? 0n))` };
      case "Int64":
      case "UInt64":
      case "IntPtr":
      case "UIntPtr": {
        const cType = primitiveCType(type.name);
        return { allocLines: [`const ${prefix} = new ${cType}(0n);`], outArgExpr: `winrt$.ctypes.byref(${prefix})`, readExpr: `BigInt(${prefix}.value)` };
      }
      case "Guid":
        return { allocLines: [`const ${prefix} = new winrt$.comtypes.GUID();`], outArgExpr: `${prefix}._buffer`, readExpr: prefix };
      case "Object":
        return {
          allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
          outArgExpr: `winrt$.ctypes.byref(${prefix})`,
          readExpr: `${prefix}.value ? winrt$.WinRTObject.fromAddress(BigInt(${prefix}.value)) : null`,
        };
      default: {
        const cType = primitiveCType(type.name);
        return { allocLines: [`const ${prefix} = new ${cType}(0);`], outArgExpr: `winrt$.ctypes.byref(${prefix})`, readExpr: `Number(${prefix}.value)` };
      }
    }
  }

  if (type.kind === "named") {
    if (type.fullName === "Windows.Foundation.IAsyncAction") {
      const optArg = asyncOptionsExpr ? `, ${asyncOptionsExpr}` : "";
      return {
        allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
        outArgExpr: `winrt$.ctypes.byref(${prefix})`,
        readExpr: `winrt$.awaitWinRTAction(BigInt(${prefix}.value ?? 0n)${optArg})`,
      };
    }
    const def = ctx.store.getType(type.fullName);
    if (def?.kind === "enum") {
      const cType = def.underlying === "UInt32" ? "winrt$.ctypes.c_uint32" : "winrt$.ctypes.c_int32";
      const eRef = ensureEnumAvailable(ctx, def.fullName).ref;
      return { allocLines: [`const ${prefix} = new ${cType}(0);`], outArgExpr: `winrt$.ctypes.byref(${prefix})`, readExpr: `Number(${prefix}.value) as ${eRef}` };
    }
    if (def?.kind === "struct") {
      const sRef = ensureStructAvailable(ctx, def.fullName);
      const hasHstr = structHasHString(ctx, def);
      return {
        allocLines: [`const ${prefix} = new ${sRef}();`],
        outArgExpr: `${prefix}._buffer`,
        readExpr: hasHstr ? `winrt$.WinRTStruct.adoptOut(${prefix})` : prefix,
      };
    }
    const cRef = classRefExpr(ctx, type.fullName, true);
    if (cRef) {
      return {
        allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
        outArgExpr: `winrt$.ctypes.byref(${prefix})`,
        readExpr: `${prefix}.value ? ${cRef}.fromAddress(BigInt(${prefix}.value), ${cRef}.defaultInterface) : null`,
      };
    }
    return {
      allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
      outArgExpr: `winrt$.ctypes.byref(${prefix})`,
      readExpr: `${prefix}.value ? winrt$.WinRTObject.fromAddress(BigInt(${prefix}.value)) : null`,
    };
  }

  if (type.kind === "genericInst") {
    if (type.fullName === "Windows.Foundation.IAsyncOperation`1") {
      const inner = type.args[0];
      const innerSig = ctx.store.typeSignature(inner);
      const handlerIid = asyncOperationCompletedHandlerPiid(innerSig);
      const innerOut = allocateOutValue(ctx, inner, "res$");
      const readerBody = `${innerOut.allocLines.join(" ")} winrt$.comtypes.sync(op$).GetResults(${innerOut.outArgExpr}); return ${innerOut.readExpr};`;
      const optObj = asyncOptionsExpr ? `{ ...${asyncOptionsExpr}, completedHandlerIid: ${JSON.stringify(handlerIid)} }` : `{ completedHandlerIid: ${JSON.stringify(handlerIid)} }`;
      return {
        allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
        outArgExpr: `winrt$.ctypes.byref(${prefix})`,
        readExpr: `winrt$.awaitWinRTAsync(BigInt(${prefix}.value ?? 0n), (op$) => { ${readerBody} }, ${optObj})`,
      };
    }
    if (type.fullName === "Windows.Foundation.IAsyncOperationWithProgress`2") {
      const [res, prog] = type.args;
      const handlerIid = asyncOperationWithProgressCompletedHandlerPiid(ctx.store.typeSignature(res), ctx.store.typeSignature(prog));
      const innerOut = allocateOutValue(ctx, res, "res$");
      const readerBody = `${innerOut.allocLines.join(" ")} winrt$.comtypes.sync(op$).GetResults(${innerOut.outArgExpr}); return ${innerOut.readExpr};`;
      const optObj = asyncOptionsExpr ? `{ ...${asyncOptionsExpr}, completedHandlerIid: ${JSON.stringify(handlerIid)} }` : `{ completedHandlerIid: ${JSON.stringify(handlerIid)} }`;
      return {
        allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
        outArgExpr: `winrt$.ctypes.byref(${prefix})`,
        readExpr: `winrt$.awaitWinRTAsyncWithProgress(BigInt(${prefix}.value ?? 0n), (op$) => { ${readerBody} }, ${optObj})`,
      };
    }
    if (type.fullName === "Windows.Foundation.IAsyncActionWithProgress`1") {
      const handlerIid = asyncActionWithProgressCompletedHandlerPiid(ctx.store.typeSignature(type.args[0]));
      const optObj = asyncOptionsExpr ? `{ ...${asyncOptionsExpr}, completedHandlerIid: ${JSON.stringify(handlerIid)} }` : `{ completedHandlerIid: ${JSON.stringify(handlerIid)} }`;
      return {
        allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
        outArgExpr: `winrt$.ctypes.byref(${prefix})`,
        readExpr: `winrt$.awaitWinRTActionWithProgress(BigInt(${prefix}.value ?? 0n), ${optObj})`,
      };
    }
    if (type.fullName === "Windows.Foundation.IReference`1") {
      const inner = type.args[0];
      const innerOut = allocateOutValue(ctx, inner, "val$");
      const readerBody = `${innerOut.allocLines.join(" ")} winrt$.comtypes.sync(ref$).get_Value(${innerOut.outArgExpr}); return ${innerOut.readExpr};`;
      return {
        allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
        outArgExpr: `winrt$.ctypes.byref(${prefix})`,
        readExpr: `winrt$.readReference(BigInt(${prefix}.value ?? 0n), (ref$) => { ${readerBody} })`,
      };
    }
    if (type.fullName === "Windows.Foundation.Collections.IVectorView`1") {
      const elem = type.args[0];
      const elemOut = allocateOutValue(ctx, elem, "el$");
      const elemTs = tsReturnType(ctx, elem).replace(/ \| null$/, "");
      const readerBody = `${elemOut.allocLines.join(" ")} winrt$.comtypes.sync(view$).GetAt(idx$, ${elemOut.outArgExpr}); return (${elemOut.readExpr}) as ${elemTs};`;
      return {
        allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
        outArgExpr: `winrt$.ctypes.byref(${prefix})`,
        readExpr: `winrt$.readVectorView(BigInt(${prefix}.value ?? 0n), (view$, idx$) => { ${readerBody} })`,
      };
    }
    if (type.fullName === "Windows.Foundation.Collections.IVector`1") {
      const elem = type.args[0];
      const elemCType = abiCTypeFor(ctx, elem);
      const elemOut = allocateOutValue(ctx, elem, "el$");
      const elemTs = tsReturnType(ctx, elem).replace(/ \| null$/, "");
      const elemInTs = tsParamType(ctx, elem);
      const readerBody = `${elemOut.allocLines.join(" ")} winrt$.comtypes.sync(vec$).GetAt(idx$, ${elemOut.outArgExpr}); return (${elemOut.readExpr}) as ${elemTs};`;
      const syntheticParam: WinRTParam = { name: "val$", type: elem, isOut: false, isByRef: false, isArray: false };
      const m = marshalArg(ctx, syntheticParam, "val$");
      const writerBody = m.cleanup.length > 0 ? `${m.decls.join(" ")} try { ${m.setup.join(" ")} invoke$(${m.exprs[0]}); } finally { ${m.cleanup.join(" ")} }` : `${m.setup.join(" ")} invoke$(${m.exprs[0]});`;
      return {
        allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
        outArgExpr: `winrt$.ctypes.byref(${prefix})`,
        readExpr: `winrt$.wrapVector<${elemTs}, ${elemInTs}>(BigInt(${prefix}.value ?? 0n), ${elemCType}, (vec$, idx$) => { ${readerBody} }, (val$, invoke$) => { ${writerBody} })`,
      };
    }
    if (type.fullName === "Windows.Foundation.Collections.IIterable`1") {
      const elem = type.args[0];
      const elemOut = allocateOutValue(ctx, elem, "el$");
      const elemTs = tsReturnType(ctx, elem).replace(/ \| null$/, "");
      const readerBody = `${elemOut.allocLines.join(" ")} winrt$.comtypes.sync(iter$).get_Current(${elemOut.outArgExpr}); return (${elemOut.readExpr}) as ${elemTs};`;
      return {
        allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
        outArgExpr: `winrt$.ctypes.byref(${prefix})`,
        readExpr: `winrt$.readIterable(BigInt(${prefix}.value ?? 0n), (iter$) => { ${readerBody} })`,
      };
    }
    if (type.fullName === "Windows.Foundation.Collections.IMapView`2" || type.fullName === "Windows.Foundation.Collections.IMap`2") {
      const [keyType, valType] = type.args;
      const iterPiid = mapIterablePiid(ctx.store.typeSignature(keyType), ctx.store.typeSignature(valType));
      const keyOut = allocateOutValue(ctx, keyType, "k$");
      const valOut = allocateOutValue(ctx, valType, "v$");
      const keyTs = tsReturnType(ctx, keyType).replace(/ \| null$/, "");
      const keyReader = `${keyOut.allocLines.join(" ")} winrt$.comtypes.sync(pair$).get_Key(${keyOut.outArgExpr}); return (${keyOut.readExpr}) as ${keyTs};`;
      const valReader = `${valOut.allocLines.join(" ")} winrt$.comtypes.sync(pair$).get_Value(${valOut.outArgExpr}); return ${valOut.readExpr};`;
      return {
        allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
        outArgExpr: `winrt$.ctypes.byref(${prefix})`,
        readExpr: `winrt$.readMapView(BigInt(${prefix}.value ?? 0n), ${JSON.stringify(iterPiid)}, (pair$) => { ${keyReader} }, (pair$) => { ${valReader} })`,
      };
    }
  }

  return {
    allocLines: [`const ${prefix} = new winrt$.ctypes.c_void_p(0n);`],
    outArgExpr: `winrt$.ctypes.byref(${prefix})`,
    readExpr: `${prefix}.value ? winrt$.WinRTObject.fromAddress(BigInt(${prefix}.value)) : null`,
  };
}

function emitStructDef(ctx: GenerationContext, def: WinRTStructDef, exportName: string, exported: boolean, includeFieldsInterface = true): string[] {
  const kw = exported ? "export " : "";
  const hstrFields = def.fields.filter((f) => f.type.kind === "primitive" && f.type.name === "String").map((f) => safeIdent(f.name));
  const hasAnyHstr = hstrFields.length > 0 || structHasHString(ctx, def);
  const emitFields = exported || hasAnyHstr || includeFieldsInterface;
  const baseCls = hasAnyHstr ? `winrt$.WinRTStruct<${exportName}Fields>` : "winrt$.ctypes.Structure";
  const lines: string[] = [];
  if (emitFields) {
    lines.push(`${kw}interface ${exportName}Fields {`);
    for (const field of def.fields) {
      lines.push(`  ${safeIdent(field.name)}: ${tsReturnType(ctx, field.type)};`);
    }
    lines.push(`}`);
  }
  lines.push(`${kw}class ${exportName} extends ${baseCls} {`);
  if (hstrFields.length > 0) {
    lines.push(`  static _hstringFields_: readonly string[] = [${hstrFields.map((n) => JSON.stringify(n)).join(", ")}];`);
  }
  lines.push(`  static _fields_: ReadonlyArray<winrt$.ctypes.FieldEntry> = [`);
  for (const field of def.fields) {
    const fieldCType = field.type.kind === "primitive" && field.type.name === "Boolean" ? "winrt$.ctypes.c_bool" : abiCTypeFor(ctx, field.type);
    lines.push(`    [${JSON.stringify(safeIdent(field.name))}, ${fieldCType}],`);
  }
  lines.push(`  ];`);
  for (const field of def.fields) {
    lines.push(`  declare ${safeIdent(field.name)}: ${tsReturnType(ctx, field.type)};`);
  }
  lines.push(`}`);
  return lines;
}

function emitEnumDef(def: WinRTEnumDef, exportName: string, exported: boolean): string[] {
  const seen = new Set<string>();
  const uniqueMembers: Array<{ readonly ident: string; readonly value: number }> = [];
  for (const member of def.members) {
    const ident = safeIdent(member.name);
    if (seen.has(ident)) continue;
    seen.add(ident);
    uniqueMembers.push({ ident, value: member.value });
  }
  if (!exported) {
    const unionType = uniqueMembers.length > 0 ? [...new Set(uniqueMembers.map((m) => String(m.value)))].join(" | ") : "number";
    return [`type ${exportName} = ${unionType};`];
  }
  const typeAnnot = `: { ${uniqueMembers.map((m) => `readonly ${m.ident}: ${m.value}`).join("; ")} }`;
  const lines: string[] = [];
  lines.push(`export const ${exportName}${typeAnnot} = /* @__PURE__ */ Object.freeze({`);
  for (const m of uniqueMembers) {
    lines.push(`  ${m.ident}: ${m.value},`);
  }
  lines.push(`} as const);`);
  lines.push(`export type ${exportName} = (typeof ${exportName})[keyof typeof ${exportName}];`);
  return lines;
}

function emitInterfaceDef(ctx: GenerationContext, def: WinRTInterfaceDef, exportName = safeIdent(def.name), exported = true): string[] {
  if (!def.guid || def.genericParams.length > 0) return [];
  const kw = exported ? "export " : "";
  const ident = exportName;
  const slotNames = uniqueSlotNames(def.methods);
  const slotArgLists = def.methods.map((m) => abiMethodArgTypes(ctx, m));
  const omitKeys = slotNames.map((k) => JSON.stringify(k)).join(" | ");
  const asyncBase = omitKeys ? `Omit<winrt$.comtypes.InterfaceMethods<typeof winrt$.IInspectable>, ${omitKeys}>` : `winrt$.comtypes.InterfaceMethods<typeof winrt$.IInspectable>`;
  const syncBase = omitKeys ? `Omit<winrt$.comtypes.SyncInterfaceMethods<typeof winrt$.IInspectable>, ${omitKeys}>` : `winrt$.comtypes.SyncInterfaceMethods<typeof winrt$.IInspectable>`;
  const lines: string[] = [];
  lines.push(`${kw}interface ${ident}$Methods extends ${asyncBase} {`);
  slotNames.forEach((slotName, idx) => {
    const params = slotArgLists[idx].map((_, i) => `a${i}: any`).join(", ");
    lines.push(`  ${slotName}(${params}): Promise<number>;`);
  });
  lines.push(`}`);
  lines.push(`${kw}interface ${ident}$SyncMethods extends ${syncBase} {`);
  slotNames.forEach((slotName, idx) => {
    const params = slotArgLists[idx].map((_, i) => `a${i}: any`).join(", ");
    lines.push(`  ${slotName}(${params}): number;`);
  });
  lines.push(`}`);
  lines.push(`/** WinRT Interface ${def.fullName} (${def.guid}) */`);
  lines.push(`${kw}const ${ident}: winrt$.comtypes.InterfaceDef<${ident}$Methods, ${ident}$SyncMethods> = /* @__PURE__ */ winrt$.comtypes.COMInterface({`);
  lines.push(`  name: ${JSON.stringify(def.name)},`);
  lines.push(`  iid: ${JSON.stringify(def.guid)},`);
  lines.push(`  extends: winrt$.IInspectable,`);
  lines.push(`  methods: [`);
  slotNames.forEach((slotName, idx) => {
    lines.push(`    winrt$.comtypes.STDMETHOD(winrt$.comtypes.HRESULT, ${JSON.stringify(slotName)}, [${slotArgLists[idx].join(", ")}]),`);
  });
  lines.push(`  ],`);
  lines.push(`}) as unknown as winrt$.comtypes.InterfaceDef<${ident}$Methods, ${ident}$SyncMethods>;`);
  return lines;
}

function uniqueSlotNames(methods: readonly WinRTMethod[]): string[] {
  const seen = new Set<string>();
  return methods.map((m) => {
    let slotName = safeIdent(m.abiName);
    let suffix = 2;
    while (seen.has(slotName)) slotName = `${safeIdent(m.abiName)}_${suffix++}`;
    seen.add(slotName);
    return slotName;
  });
}

function emitMemberBody(ctx: GenerationContext, targetExpr: string, slotName: string, method: WinRTMethod, argNames: readonly string[], asyncOptionsExpr?: string): string[] {
  const receiveParam = getTrailingReceiveByteArrayParam(method);
  const effectiveParams = receiveParam ? method.params.slice(0, -1) : method.params;
  const lines: string[] = [];
  const marshalled = effectiveParams.map((p, i) => marshalArg(ctx, p, argNames[i]));
  const hasCleanup = marshalled.some((m) => m.cleanup.length > 0);
  const callArgs = marshalled.flatMap((m) => m.exprs);

  const invokeAndReturn = (indent: string): string[] => {
    const out: string[] = [];
    if (receiveParam || isByteArrayType(method.returnType)) {
      out.push(`${indent}const len$ = new winrt$.ctypes.c_uint32(0);`);
      out.push(`${indent}const data$ = new winrt$.ctypes.c_void_p(0n);`);
      out.push(`${indent}winrt$.comtypes.sync(${targetExpr}).${slotName}(${[...callArgs, "winrt$.ctypes.byref(len$)", "winrt$.ctypes.byref(data$)"].join(", ")});`);
      out.push(`${indent}return winrt$.takeCoTaskMemBytes(BigInt(data$.value ?? 0n), Number(len$.value));`);
    } else if (method.returnType.kind === "void") {
      out.push(`${indent}winrt$.comtypes.sync(${targetExpr}).${slotName}(${callArgs.join(", ")});`);
    } else {
      const alloc = allocateOutValue(ctx, method.returnType, "out$", asyncOptionsExpr);
      for (const a of alloc.allocLines) out.push(`${indent}${a}`);
      out.push(`${indent}winrt$.comtypes.sync(${targetExpr}).${slotName}(${[...callArgs, alloc.outArgExpr].join(", ")});`);
      out.push(`${indent}return ${alloc.readExpr};`);
    }
    return out;
  };

  if (hasCleanup) {
    for (const m of marshalled) lines.push(...m.decls);
    lines.push(`try {`);
    for (const m of marshalled) {
      for (const s of m.setup) lines.push(`  ${s}`);
    }
    lines.push(...invokeAndReturn("  "));
    lines.push(`} finally {`);
    for (const m of marshalled) {
      for (const c of m.cleanup) lines.push(`  ${c}`);
    }
    lines.push(`}`);
  } else {
    for (const m of marshalled) lines.push(...m.setup);
    lines.push(...invokeAndReturn(""));
  }
  return lines;
}

function methodSignatureParams(ctx: GenerationContext, method: WinRTMethod): { readonly argNames: string[]; readonly paramList: string; readonly returnTs: string; readonly asyncOptName?: string } {
  const receiveParam = getTrailingReceiveByteArrayParam(method);
  const effectiveParams = receiveParam ? method.params.slice(0, -1) : method.params;
  const argNames: string[] = [];
  const seenArgNames = new Set<string>();
  for (let i = 0; i < effectiveParams.length; i++) {
    const base = safeIdent(effectiveParams[i].name || `arg${i}`);
    let name = base;
    let n = 2;
    while (seenArgNames.has(name)) name = `${base}_${n++}`;
    seenArgNames.add(name);
    argNames.push(name);
  }
  const paramEntries = effectiveParams.map((p, i) => `${argNames[i]}: ${tsParamType(ctx, p.type)}`);
  let asyncOptName: string | undefined;
  if (!receiveParam && !method.isGetter && !method.isSetter && !method.isAddEvent && !method.isRemoveEvent && isAsyncReturnType(method.returnType)) {
    asyncOptName = seenArgNames.has("options") ? "options$" : "options";
    paramEntries.push(`${asyncOptName}?: winrt$.WinRTAsyncCallOptions`);
  }
  const paramList = paramEntries.join(", ");
  const returnTs = receiveParam ? "NodeBuffer$" : tsReturnType(ctx, method.returnType);
  return { argNames, paramList, returnTs, asyncOptName };
}

function resolveInterfaceExpr(ctx: GenerationContext, fullName: string): { readonly def: WinRTInterfaceDef; readonly expr: string } | null {
  const def = ctx.store.getType(fullName);
  if (!def || def.kind !== "interface" || !def.guid || def.genericParams.length > 0) return null;
  const ns = namespaceOf(fullName);
  const short = safeIdent(def.name);
  if (ns === ctx.targetNamespace) {
    if (ctx.localInterfaces.has(def.name)) return { def, expr: short };
  } else if (ctx.siblingNamespaces.has(ns)) {
    const sel = getNamespaceSelection(ctx.plan, ns);
    if (sel && sel.ifaceSet.has(def.name)) {
      const alias = ensureSiblingImport(ctx, ns);
      ctx.siblingValueImports.add(ns);
      return { def, expr: `${alias}.${short}` };
    }
  }
  // Inline external non-sibling (or filtered) WinRT interface locally so inherited/implemented
  // members (`Button.onClick` via `IButtonBase`, `Slider.value` via `IRangeBase`, `Panel.measureOverride`
  // via `IFrameworkElementOverrides`) work even when the defining namespace is not generated as a sibling.
  const inlinedIdent = `${fullName.replace(/\./g, "_")}$`;
  if (!ctx.inlinedInterfaces.has(fullName)) {
    ctx.inlinedInterfaces.set(fullName, def);
  }
  return { def, expr: inlinedIdent };
}

interface CallbackParamInfo {
  readonly tsType: string;
  readonly wrapLine: string;
  readonly cleanupLine: string | null;
}

function marshalCallbackParam(ctx: GenerationContext, type: WinRTTypeRef, rawVar: string, varName: string): CallbackParamInfo {
  if (type.kind === "primitive") {
    switch (type.name) {
      case "Boolean":
        return { tsType: "boolean", wrapLine: `const ${varName} = Boolean(${rawVar});`, cleanupLine: null };
      case "String":
        return { tsType: "string", wrapLine: `const ${varName} = winrt$.readHString(BigInt(${rawVar} ?? 0n));`, cleanupLine: null };
      case "Int64":
      case "UInt64":
      case "IntPtr":
      case "UIntPtr":
        return { tsType: "bigint", wrapLine: `const ${varName} = BigInt(${rawVar} ?? 0n);`, cleanupLine: null };
      case "Guid":
        return {
          tsType: "winrt$.comtypes.GUID",
          wrapLine: `const ${varName} = ${rawVar} instanceof winrt$.comtypes.GUID ? ${rawVar} : new winrt$.comtypes.GUID(${rawVar});`,
          cleanupLine: null,
        };
      case "Object":
        return {
          tsType: "winrt$.WinRTObject | null",
          wrapLine: `const ${varName} = ${rawVar} ? winrt$.WinRTObject.fromAddress(BigInt(${rawVar}), winrt$.IInspectable, true) : null;`,
          cleanupLine: `if (${varName} && !${varName}.released) ${varName}.raw.Release();`,
        };
      default:
        return { tsType: "number", wrapLine: `const ${varName} = Number(${rawVar});`, cleanupLine: null };
    }
  }
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (def?.kind === "enum") {
      const eRef = ensureEnumAvailable(ctx, def.fullName).ref;
      return { tsType: eRef, wrapLine: `const ${varName} = Number(${rawVar}) as ${eRef};`, cleanupLine: null };
    }
    if (def?.kind === "struct") {
      const sRef = ensureStructAvailable(ctx, def.fullName);
      const copyFallback = structHasHString(ctx, def)
        ? `winrt$.WinRTStruct.cloneAs(${sRef}, ${rawVar})`
        : `winrt$.WinRTStruct.copyPlainAs(${sRef}, ${rawVar})`;
      return {
        tsType: sRef,
        wrapLine: `const ${varName} = ${rawVar} instanceof ${sRef} ? ${rawVar} : ${rawVar} instanceof winrt$.ctypes.Structure ? ${copyFallback} : new ${sRef}();`,
        cleanupLine: null,
      };
    }
    const cRef = classRefExpr(ctx, type.fullName, true);
    if (cRef) {
      return {
        tsType: `${cRef} | null`,
        wrapLine: `const ${varName} = ${rawVar} ? ${cRef}.fromAddress(BigInt(${rawVar}), ${cRef}.defaultInterface, true) : null;`,
        cleanupLine: `if (${varName} && !${varName}.released) ${varName}.raw.Release();`,
      };
    }
  }
  return {
    tsType: "winrt$.WinRTObject | null",
    wrapLine: `const ${varName} = ${rawVar} ? winrt$.WinRTObject.fromAddress(BigInt(${rawVar}), winrt$.IInspectable, true) : null;`,
    cleanupLine: `if (${varName} && !${varName}.released) ${varName}.raw.Release();`,
  };
}

function ifaceRefKey(ref: WinRTTypeRef): string {
  if (ref.kind === "named") return ref.fullName;
  if (ref.kind === "genericInst") return `${ref.fullName}<${ref.args.map(ifaceRefKey).join(",")}>`;
  return ref.kind;
}

function isWrappableCollectionElem(ctx: GenerationContext, elem: WinRTTypeRef | undefined): elem is WinRTTypeRef {
  if (!elem || elem.kind === "array" || elem.kind === "genericParam" || elem.kind === "genericInst" || elem.kind === "void") {
    return false;
  }
  try {
    ctx.store.typeSignature(elem);
    return true;
  } catch {
    return false;
  }
}

function emitCollectionMembers(
  ctx: GenerationContext,
  ifaces: readonly WinRTTypeRef[],
  emittedInstance: Set<string>,
  emittedGetters: Set<string>,
  emittedSetters: Set<string>,
  instanceSigs: Map<string, string>,
): string[] {
  const lines: string[] = [];
  const canAddMethod = (name: string) => !emittedInstance.has(name) && !emittedGetters.has(name) && !emittedSetters.has(name);
  const canAddGetter = (name: string) => !emittedInstance.has(name) && !emittedGetters.has(name) && !emittedSetters.has(name);

  let handledSequence = false;
  let handledMap = false;

  for (const ref of ifaces) {
    if (ref.kind !== "genericInst") continue;

    if (!handledSequence && ref.fullName === "Windows.Foundation.Collections.IVector`1" && isWrappableCollectionElem(ctx, ref.args[0])) {
      handledSequence = true;
      const elem = ref.args[0];
      const vecPiid = vectorPiid(ctx.store.typeSignature(elem));
      const elemCType = abiCTypeFor(ctx, elem);
      const elemOut = allocateOutValue(ctx, elem, "el$");
      const elemTs = tsReturnType(ctx, elem).replace(/ \| null$/, "");
      const elemInTs = tsParamType(ctx, elem);
      const elemOutKey = canonicalReturnKey(ctx, elem);
      const elemInKey = canonicalParamKey(ctx, elem);
      const readerBody = `${elemOut.allocLines.join(" ")} winrt$.comtypes.sync(vec$).GetAt(idx$, ${elemOut.outArgExpr}); return (${elemOut.readExpr}) as ${elemTs};`;
      const syntheticParam: WinRTParam = { name: "val$", type: elem, isOut: false, isByRef: false, isArray: false };
      const m = marshalArg(ctx, syntheticParam, "val$");
      const writerBody = m.cleanup.length > 0 ? `${m.decls.join(" ")} try { ${m.setup.join(" ")} invoke$(${m.exprs[0]}); } finally { ${m.cleanup.join(" ")} }` : `${m.setup.join(" ")} invoke$(${m.exprs[0]});`;

      if (canAddMethod("asVector")) {
        emittedInstance.add("asVector");
        const retType = `winrt$.WinRTVector<${elemTs}, ${elemInTs}>`;
        instanceSigs.set("asVector", `fn:()=>@vec:${elemOutKey}:${elemInKey}`);
        lines.push(`  asVector(): ${retType} {`);
        lines.push(`    return winrt$.wrapVector<${elemTs}, ${elemInTs}>(this, ${elemCType}, (vec$, idx$) => { ${readerBody} }, (val$, invoke$) => { ${writerBody} }, { iid: ${JSON.stringify(vecPiid)} })!;`);
        lines.push(`  }`);
      }
      if (canAddGetter("size")) {
        emittedGetters.add("size");
        emittedInstance.add("size");
        instanceSigs.set("size", `get:number|set:`);
        lines.push(`  get size(): number {`);
        lines.push(`    using vec$ = this.asVector();`);
        lines.push(`    return vec$.size;`);
        lines.push(`  }`);
      }
      const vecMethods: ReadonlyArray<readonly [string, string, string, string, string]> = [
        ["getAt", "index: number", elemTs, "return vec$.getAt(index);", `fn:(number)=>${elemOutKey}`],
        ["setAt", `index: number, value: ${elemInTs}`, "void", "vec$.setAt(index, value);", `fn:(number,${elemInKey})=>void`],
        ["insertAt", `index: number, value: ${elemInTs}`, "void", "vec$.insertAt(index, value);", `fn:(number,${elemInKey})=>void`],
        ["append", `value: ${elemInTs}`, "void", "vec$.append(value);", `fn:(${elemInKey})=>void`],
        ["removeAt", "index: number", "void", "vec$.removeAt(index);", `fn:(number)=>void`],
        ["removeAtEnd", "", "void", "vec$.removeAtEnd();", `fn:()=>void`],
        ["clear", "", "void", "vec$.clear();", `fn:()=>void`],
        ["toArray", "", `${elemTs}[]`, "return vec$.toArray();", `fn:()=>@arr:${elemOutKey}`],
      ];
      for (const [mName, params, ret, body, sig] of vecMethods) {
        if (!canAddMethod(mName)) continue;
        emittedInstance.add(mName);
        instanceSigs.set(mName, sig);
        lines.push(`  ${mName}(${params}): ${ret} {`);
        lines.push(`    using vec$ = this.asVector();`);
        lines.push(`    ${body}`);
        lines.push(`  }`);
      }
      if (!emittedInstance.has("[Symbol.iterator]")) {
        emittedInstance.add("[Symbol.iterator]");
        instanceSigs.set("[Symbol.iterator]", `fn:()=>@iter:${elemOutKey}`);
        lines.push(`  *[globalThis.Symbol.iterator](): IterableIterator<${elemTs}> {`);
        lines.push(`    using vec$ = this.asVector();`);
        lines.push(`    yield* vec$;`);
        lines.push(`  }`);
      }
      continue;
    }

    if (!handledSequence && ref.fullName === "Windows.Foundation.Collections.IVectorView`1" && isWrappableCollectionElem(ctx, ref.args[0])) {
      handledSequence = true;
      const elem = ref.args[0];
      const viewPiid = vectorViewPiid(ctx.store.typeSignature(elem));
      const elemOut = allocateOutValue(ctx, elem, "el$");
      const elemTs = tsReturnType(ctx, elem).replace(/ \| null$/, "");
      const elemOutKey = canonicalReturnKey(ctx, elem);
      const readerBody = `${elemOut.allocLines.join(" ")} winrt$.comtypes.sync(view$).GetAt(idx$, ${elemOut.outArgExpr}); return (${elemOut.readExpr}) as ${elemTs};`;

      if (canAddGetter("size")) {
        emittedGetters.add("size");
        emittedInstance.add("size");
        instanceSigs.set("size", `get:number|set:`);
        lines.push(`  get size(): number {`);
        lines.push(`    const q$ = winrt$.queryWinRTArgPointer(this, ${JSON.stringify(viewPiid)});`);
        lines.push(`    try {`);
        lines.push(`      using view$ = winrt$.comtypes.COMPointer.fromAddress(q$.ptr, winrt$.IVectorViewRaw, { addRef: true });`);
        lines.push(`      const sz$ = new winrt$.ctypes.c_uint32(0);`);
        lines.push(`      winrt$.comtypes.sync(view$).get_Size(winrt$.ctypes.byref(sz$));`);
        lines.push(`      return Number(sz$.value);`);
        lines.push(`    } finally {`);
        lines.push(`      q$.owned?.Release();`);
        lines.push(`    }`);
        lines.push(`  }`);
      }
      if (canAddMethod("getAt")) {
        emittedInstance.add("getAt");
        instanceSigs.set("getAt", `fn:(number)=>${elemOutKey}`);
        lines.push(`  getAt(index: number): ${elemTs} {`);
        lines.push(`    const q$ = winrt$.queryWinRTArgPointer(this, ${JSON.stringify(viewPiid)});`);
        lines.push(`    try {`);
        lines.push(`      using view$ = winrt$.comtypes.COMPointer.fromAddress(q$.ptr, winrt$.IVectorViewRaw, { addRef: true });`);
        lines.push(`      const idx$ = index;`);
        lines.push(`      ${readerBody}`);
        lines.push(`    } finally {`);
        lines.push(`      q$.owned?.Release();`);
        lines.push(`    }`);
        lines.push(`  }`);
      }
      if (canAddMethod("toArray")) {
        emittedInstance.add("toArray");
        instanceSigs.set("toArray", `fn:()=>@arr:${elemOutKey}`);
        lines.push(`  toArray(): ${elemTs}[] {`);
        lines.push(`    const q$ = winrt$.queryWinRTArgPointer(this, ${JSON.stringify(viewPiid)});`);
        lines.push(`    const ptr$ = q$.owned ? q$.owned.detach() : (this.raw.AddRef(), q$.ptr);`);
        lines.push(`    return winrt$.readVectorView(ptr$, (view$, idx$) => { ${readerBody} });`);
        lines.push(`  }`);
      }
      if (!emittedInstance.has("[Symbol.iterator]")) {
        emittedInstance.add("[Symbol.iterator]");
        instanceSigs.set("[Symbol.iterator]", `fn:()=>@iter:${elemOutKey}`);
        lines.push(`  *[globalThis.Symbol.iterator](): IterableIterator<${elemTs}> {`);
        lines.push(`    const q$ = winrt$.queryWinRTArgPointer(this, ${JSON.stringify(viewPiid)});`);
        lines.push(`    const ptr$ = q$.owned ? q$.owned.detach() : (this.raw.AddRef(), q$.ptr);`);
        lines.push(`    yield* winrt$.iterateVectorView(ptr$, (view$, idx$) => { ${readerBody} });`);
        lines.push(`  }`);
      }
      continue;
    }

    if (!handledMap && ref.fullName === "Windows.Foundation.Collections.IMap`2" && isWrappableCollectionElem(ctx, ref.args[0]) && isWrappableCollectionElem(ctx, ref.args[1])) {
      handledMap = true;
      const [keyType, valType] = ref.args;
      const kSig = ctx.store.typeSignature(keyType);
      const vSig = ctx.store.typeSignature(valType);
      const mPiid = mapPiid(kSig, vSig);
      const iterPiid = mapIterablePiid(kSig, vSig);
      const keyCType = abiCTypeFor(ctx, keyType);
      const valCType = abiCTypeFor(ctx, valType);
      const keyTs = tsReturnType(ctx, keyType).replace(/ \| null$/, "");
      const valTs = tsReturnType(ctx, valType);
      const keyInTs = tsParamType(ctx, keyType);
      const valInTs = tsParamType(ctx, valType);
      const kOutKey = canonicalReturnKey(ctx, keyType);
      const vOutKey = canonicalReturnKey(ctx, valType);
      const kInKey = canonicalParamKey(ctx, keyType);
      const vInKey = canonicalParamKey(ctx, valType);

      const mkWriter = (t: WinRTTypeRef) => {
        const sp: WinRTParam = { name: "x$", type: t, isOut: false, isByRef: false, isArray: false };
        const m = marshalArg(ctx, sp, "x$");
        return m.cleanup.length > 0
          ? `(x$, invoke$) => { ${m.decls.join(" ")} try { ${m.setup.join(" ")} invoke$(${m.exprs[0]}); } finally { ${m.cleanup.join(" ")} } }`
          : `(x$, invoke$) => { ${m.setup.join(" ")} invoke$(${m.exprs[0]}); }`;
      };
      const valOut = allocateOutValue(ctx, valType, "lv$");
      const lookupReader = `(invoke$) => { ${valOut.allocLines.join(" ")} invoke$(${valOut.outArgExpr}); return ${valOut.readExpr}; }`;
      const pairKeyOut = allocateOutValue(ctx, keyType, "pk$");
      const pairValOut = allocateOutValue(ctx, valType, "pv$");
      const pairKeyReader = `(pair$) => { ${pairKeyOut.allocLines.join(" ")} winrt$.comtypes.sync(pair$).get_Key(${pairKeyOut.outArgExpr}); return (${pairKeyOut.readExpr}) as ${keyTs}; }`;
      const pairValReader = `(pair$) => { ${pairValOut.allocLines.join(" ")} winrt$.comtypes.sync(pair$).get_Value(${pairValOut.outArgExpr}); return ${pairValOut.readExpr}; }`;

      const mapRetTs = `winrt$.WinRTMap<${keyTs}, ${valTs}, ${keyInTs}, ${valInTs}>`;
      if (canAddMethod("asMap")) {
        emittedInstance.add("asMap");
        instanceSigs.set("asMap", `fn:()=>@wmap:${kOutKey}:${vOutKey}:${kInKey}:${vInKey}`);
        lines.push(`  asMap(): ${mapRetTs} {`);
        lines.push(`    return winrt$.wrapMap<${keyTs}, ${valTs}, ${keyInTs}, ${valInTs}>(this, ${keyCType}, ${valCType}, ${JSON.stringify(iterPiid)}, ${mkWriter(keyType)}, ${mkWriter(valType)}, ${lookupReader}, ${pairKeyReader}, ${pairValReader}, { iid: ${JSON.stringify(mPiid)} })!;`);
        lines.push(`  }`);
      }
      if (canAddGetter("size")) {
        emittedGetters.add("size");
        emittedInstance.add("size");
        instanceSigs.set("size", `get:number|set:`);
        lines.push(`  get size(): number {`);
        lines.push(`    using map$ = this.asMap();`);
        lines.push(`    return map$.size;`);
        lines.push(`  }`);
      }
      const mapMethods: ReadonlyArray<readonly [string, string, string, string, string]> = [
        ["hasKey", `key: ${keyInTs}`, "boolean", "return map$.hasKey(key);", `fn:(${kInKey})=>boolean`],
        ["lookup", `key: ${keyInTs}`, valTs, "return map$.lookup(key);", `fn:(${kInKey})=>${vOutKey}`],
        ["insert", `key: ${keyInTs}, value: ${valInTs}`, "boolean", "return map$.insert(key, value);", `fn:(${kInKey},${vInKey})=>boolean`],
        ["remove", `key: ${keyInTs}`, "void", "map$.remove(key);", `fn:(${kInKey})=>void`],
        ["clear", "", "void", "map$.clear();", `fn:()=>void`],
        ["toMap", "", `Map<${keyTs}, ${valTs}>`, "return map$.toMap();", `fn:()=>@map:${kOutKey}:${vOutKey}`],
      ];
      for (const [mName, params, ret, body, sig] of mapMethods) {
        if (!canAddMethod(mName)) continue;
        emittedInstance.add(mName);
        instanceSigs.set(mName, sig);
        lines.push(`  ${mName}(${params}): ${ret} {`);
        lines.push(`    using map$ = this.asMap();`);
        lines.push(`    ${body}`);
        lines.push(`  }`);
      }
      if (!emittedInstance.has("[Symbol.iterator]")) {
        emittedInstance.add("[Symbol.iterator]");
        instanceSigs.set("[Symbol.iterator]", `fn:()=>@mapiter:${kOutKey}:${vOutKey}`);
        lines.push(`  *[globalThis.Symbol.iterator](): IterableIterator<[${keyTs}, ${valTs}]> {`);
        lines.push(`    using map$ = this.asMap();`);
        lines.push(`    yield* map$;`);
        lines.push(`  }`);
      }
      continue;
    }

    if (!handledMap && ref.fullName === "Windows.Foundation.Collections.IMapView`2" && isWrappableCollectionElem(ctx, ref.args[0]) && isWrappableCollectionElem(ctx, ref.args[1])) {
      handledMap = true;
      const [keyType, valType] = ref.args;
      const iterPiid = mapIterablePiid(ctx.store.typeSignature(keyType), ctx.store.typeSignature(valType));
      const keyOut = allocateOutValue(ctx, keyType, "pk$");
      const valOut = allocateOutValue(ctx, valType, "pv$");
      const keyTs = tsReturnType(ctx, keyType).replace(/ \| null$/, "");
      const valTs = tsReturnType(ctx, valType);
      const kOutKey = canonicalReturnKey(ctx, keyType);
      const vOutKey = canonicalReturnKey(ctx, valType);
      const keyReader = `${keyOut.allocLines.join(" ")} winrt$.comtypes.sync(pair$).get_Key(${keyOut.outArgExpr}); return (${keyOut.readExpr}) as ${keyTs};`;
      const valReader = `${valOut.allocLines.join(" ")} winrt$.comtypes.sync(pair$).get_Value(${valOut.outArgExpr}); return ${valOut.readExpr};`;

      if (canAddMethod("toMap")) {
        emittedInstance.add("toMap");
        instanceSigs.set("toMap", `fn:()=>@map:${kOutKey}:${vOutKey}`);
        lines.push(`  toMap(): Map<${keyTs}, ${valTs}> {`);
        lines.push(`    this.raw.AddRef();`);
        lines.push(`    return winrt$.readMapView(this.raw.address, ${JSON.stringify(iterPiid)}, (pair$) => { ${keyReader} }, (pair$) => { ${valReader} });`);
        lines.push(`  }`);
      }
      if (!emittedInstance.has("[Symbol.iterator]")) {
        emittedInstance.add("[Symbol.iterator]");
        instanceSigs.set("[Symbol.iterator]", `fn:()=>@mapiter:${kOutKey}:${vOutKey}`);
        lines.push(`  *[globalThis.Symbol.iterator](): IterableIterator<[${keyTs}, ${valTs}]> {`);
        lines.push(`    this.raw.AddRef();`);
        lines.push(`    yield* winrt$.iterateMapView(this.raw.address, ${JSON.stringify(iterPiid)}, (pair$) => { ${keyReader} }, (pair$) => { ${valReader} });`);
        lines.push(`  }`);
      }
    }
  }

  // Fallback IIterable<T> when neither IVector/IVectorView nor IMap/IMapView was present.
  if (!handledSequence && !handledMap) {
    for (const ref of ifaces) {
      if (ref.kind === "genericInst" && ref.fullName === "Windows.Foundation.Collections.IIterable`1" && isWrappableCollectionElem(ctx, ref.args[0])) {
        const elem = ref.args[0];
        const itPiid = iterablePiid(ctx.store.typeSignature(elem));
        const elemOut = allocateOutValue(ctx, elem, "el$");
        const elemTs = tsReturnType(ctx, elem).replace(/ \| null$/, "");
        const elemOutKey = canonicalReturnKey(ctx, elem);
        const readerBody = `${elemOut.allocLines.join(" ")} winrt$.comtypes.sync(iter$).get_Current(${elemOut.outArgExpr}); return (${elemOut.readExpr}) as ${elemTs};`;

        if (canAddMethod("toArray")) {
          emittedInstance.add("toArray");
          instanceSigs.set("toArray", `fn:()=>@arr:${elemOutKey}`);
          lines.push(`  toArray(): ${elemTs}[] {`);
          lines.push(`    const q$ = winrt$.queryWinRTArgPointer(this, ${JSON.stringify(itPiid)});`);
          lines.push(`    const ptr$ = q$.owned ? q$.owned.detach() : (this.raw.AddRef(), q$.ptr);`);
          lines.push(`    return winrt$.readIterable(ptr$, (iter$) => { ${readerBody} });`);
          lines.push(`  }`);
        }
        if (!emittedInstance.has("[Symbol.iterator]")) {
          emittedInstance.add("[Symbol.iterator]");
          instanceSigs.set("[Symbol.iterator]", `fn:()=>@iter:${elemOutKey}`);
          lines.push(`  *[globalThis.Symbol.iterator](): IterableIterator<${elemTs}> {`);
          lines.push(`    const q$ = winrt$.queryWinRTArgPointer(this, ${JSON.stringify(itPiid)});`);
          lines.push(`    const ptr$ = q$.owned ? q$.owned.detach() : (this.raw.AddRef(), q$.ptr);`);
          lines.push(`    yield* winrt$.iterateIterable(ptr$, (iter$) => { ${readerBody} });`);
          lines.push(`  }`);
        }
        break;
      }
    }
  }

  return lines;
}

function findNearestLocalBase(store: WinMdStore, namespace: string, cls: WinRTClassDef, byName: ReadonlyMap<string, WinRTClassDef>): WinRTClassDef | null {
  let anc = cls.baseClass;
  const seen = new Set<string>([cls.fullName]);
  while (anc && !seen.has(anc)) {
    seen.add(anc);
    const b = store.getType(anc);
    if (!b || b.kind !== "class") break;
    if (b.namespace === namespace && byName.has(b.name)) return byName.get(b.name)!;
    anc = b.baseClass;
  }
  return null;
}

function findNearestProjectedBase(plan: ProjectionPlan, cls: WinRTClassDef): WinRTClassDef | null {
  let anc = cls.baseClass;
  const seen = new Set<string>([cls.fullName]);
  while (anc && !seen.has(anc)) {
    seen.add(anc);
    const b = plan.store.getType(anc);
    if (!b || b.kind !== "class") break;
    const sel = getNamespaceSelection(plan, b.namespace);
    if (sel?.classByName.has(b.name)) return sel.classByName.get(b.name)!;
    anc = b.baseClass;
  }
  return null;
}

function collectWinMdAncestorNames(store: WinMdStore, cls: WinRTClassDef): string[] {
  const names: string[] = [];
  let anc = cls.baseClass;
  const seen = new Set<string>([cls.fullName]);
  while (anc && !seen.has(anc)) {
    seen.add(anc);
    names.push(anc);
    const b = store.getType(anc);
    if (!b || b.kind !== "class") break;
    anc = b.baseClass;
  }
  return names;
}

function topoSortLocalClasses(store: WinMdStore, namespace: string, list: readonly WinRTClassDef[]): WinRTClassDef[] {
  const byName = new Map(list.map((c) => [c.name, c]));
  const result: WinRTClassDef[] = [];
  const state = new Map<string, 1 | 2>();

  const visit = (cls: WinRTClassDef) => {
    const st = state.get(cls.name);
    if (st === 2 || st === 1) return;
    state.set(cls.name, 1);
    const localBase = findNearestLocalBase(store, namespace, cls, byName);
    if (localBase) visit(localBase);
    state.set(cls.name, 2);
    result.push(cls);
  };

  for (const cls of list) visit(cls);
  return result;
}

function getOrComputeClassSummary(plan: ProjectionPlan, cls: WinRTClassDef): EmittedClassSummary | null {
  const existing = plan.summaries.get(cls.fullName);
  if (existing) return existing;
  if (plan.summaryVisiting.has(cls.fullName)) return null;
  plan.summaryVisiting.add(cls.fullName);
  try {
    const tempCtx = makeNamespaceContext(plan, cls.namespace);
    return buildClassEmission(tempCtx, cls).summary;
  } finally {
    plan.summaryVisiting.delete(cls.fullName);
  }
}

function buildClassEmission(
  ctx: GenerationContext,
  cls: WinRTClassDef,
): { readonly lines: string[]; readonly summary: EmittedClassSummary } {
  const defaultIfaceInfo = cls.defaultInterface?.kind === "named" ? resolveInterfaceExpr(ctx, cls.defaultInterface.fullName) : null;
  const defaultIfaceExpr = defaultIfaceInfo ? defaultIfaceInfo.expr : "winrt$.IInspectable";
  const clsIdent = safeIdent(cls.name);

  let hasZeroArgPublicComposable = false;
  let hasZeroArgProtectedComposable = false;
  let emittedNonNullZeroArgCreate = false;

  // Collect all interfaces (both named and generic collection interfaces) in inheritance priority order
  // up front so `[Overridable]` hooks colliding with public events/members (`UIElement.onKeyDown` vs
  // `IControlOverrides::OnKeyDown`) disambiguate cleanly as `onKeyDownOverride` without shadowing events.
  const orderedIfaces: WinRTTypeRef[] = [];
  const seenIfaceKeys = new Set<string>();
  const addIface = (ref: WinRTTypeRef | null) => {
    if (!ref || (ref.kind !== "named" && ref.kind !== "genericInst")) return;
    const key = ifaceRefKey(ref);
    if (seenIfaceKeys.has(key)) return;
    seenIfaceKeys.add(key);
    orderedIfaces.push(ref);
  };
  addIface(cls.defaultInterface);
  for (const iface of cls.interfaces) addIface(iface);
  const allOverridableRefs: Array<readonly WinRTTypeRef[]> = [cls.overridableInterfaces];
  {
    let ancestorName = cls.baseClass;
    const seenAnc = new Set<string>([cls.fullName]);
    while (ancestorName && !seenAnc.has(ancestorName)) {
      seenAnc.add(ancestorName);
      const baseDef = ctx.store.getType(ancestorName);
      if (!baseDef || baseDef.kind !== "class") break;
      addIface(baseDef.defaultInterface);
      for (const iface of baseDef.interfaces) addIface(iface);
      allOverridableRefs.push(baseDef.overridableInterfaces);
      ancestorName = baseDef.baseClass;
    }
  }

  const overridableIfaceNames = new Set<string>();
  for (const refs of allOverridableRefs) {
    for (const ref of refs) {
      if (ref.kind === "named") overridableIfaceNames.add(ref.fullName);
    }
  }

  const nonOverrideMemberNames = new Set<string>([
    "raw",
    "address",
    "released",
    "queryInterface",
    "tryQueryInterface",
    "as",
    "tryAs",
    "asWeak",
    "tryAsWeak",
    "getRuntimeClassName",
    "dispose",
    "constructor",
  ]);
  for (const ifaceRef of orderedIfaces) {
    if (ifaceRef.kind !== "named" || ifaceRef.fullName === "Windows.Foundation.IClosable" || overridableIfaceNames.has(ifaceRef.fullName)) continue;
    const iDef = ctx.store.getType(ifaceRef.fullName);
    if (!iDef || iDef.kind !== "interface") continue;
    for (const m of iDef.methods) {
      if (m.isAddEvent) nonOverrideMemberNames.add(`on${m.name.slice(4)}`);
      else if (m.isRemoveEvent) continue;
      else if (m.isGetter || m.isSetter) nonOverrideMemberNames.add(toCamelCase(m.name.slice(4)));
      else nonOverrideMemberNames.add(toCamelCase(m.abiName));
    }
  }

  const resolvedOverrides: Array<{
    readonly expr: string;
    readonly methods: Array<{ readonly slot: string; readonly jsName: string; readonly method: WinRTMethod }>;
  }> = [];
  {
    const visitedOv = new Set<string>();
    const collectOverridables = (refs: readonly WinRTTypeRef[]) => {
      for (const ref of refs) {
        if (ref.kind !== "named" || visitedOv.has(ref.fullName)) continue;
        visitedOv.add(ref.fullName);
        const info = resolveInterfaceExpr(ctx, ref.fullName);
        if (!info) continue;
        const slotNames = uniqueSlotNames(info.def.methods);
        const methods: Array<{ readonly slot: string; readonly jsName: string; readonly method: WinRTMethod }> = [];
        info.def.methods.forEach((method, idx) => {
          if (!isWrappableOverrideMethod(ctx, method)) return;
          const rawJsName = toCamelCase(method.abiName);
          const jsName = nonOverrideMemberNames.has(rawJsName) ? `${rawJsName}Override` : rawJsName;
          methods.push({ slot: slotNames[idx], jsName, method });
        });
        if (methods.length > 0) resolvedOverrides.push({ expr: info.expr, methods });
      }
    };
    for (const refs of allOverridableRefs) collectOverridables(refs);
  }

  // Build static members first so we can verify TS static-side compatibility (`TS2417`) against candidate projected base classes.
  const staticLines: string[] = [];
  const emittedStatic = new Set<string>(["className", "ancestorClassNames", "defaultInterface", "fromAddress", "prototype", "length", "name"]);
  const ownStaticSigs = new Map<string, string>();

  // Default constructor (`RoActivateInstance`).
  if (cls.hasDefaultConstructor && !emittedStatic.has("create")) {
    emittedStatic.add("create");
    emittedNonNullZeroArgCreate = true;
    ownStaticSigs.set("create", "covariant:create0:nonnull");
    staticLines.push(`  static create(): ${clsIdent} {`);
    staticLines.push(`    return new ${clsIdent}(winrt$.activateInstance(${clsIdent}.className, ${defaultIfaceExpr}));`);
    staticLines.push(`  }`);
  }

  // Factory interfaces (`[Activatable(IFactory, ...)]`).
  for (const factoryFullName of cls.factoryInterfaces) {
    const info = resolveInterfaceExpr(ctx, factoryFullName);
    if (!info) continue;
    const slotNames = uniqueSlotNames(info.def.methods);
    info.def.methods.forEach((method, idx) => {
      if (!isWrappableMethod(ctx, method)) return;
      const jsName = toCamelCase(method.abiName);
      if (emittedStatic.has(jsName)) return;
      emittedStatic.add(jsName);
      const { argNames, paramList, returnTs, asyncOptName } = methodSignatureParams(ctx, method);
      if (paramList === "" && jsName === "create" && returnTs === clsIdent) {
        emittedNonNullZeroArgCreate = true;
      }
      const createSig =
        paramList === "" && jsName === "create"
          ? returnTs === clsIdent
            ? "covariant:create0:nonnull"
            : returnTs === `${clsIdent} | null`
              ? "covariant:create0:nullable"
              : canonicalMethodSig(ctx, method)
          : canonicalMethodSig(ctx, method);
      ownStaticSigs.set(jsName, createSig);
      staticLines.push(`  static ${jsName}(${paramList}): ${returnTs} {`);
      staticLines.push(`    using factory$ = winrt$.getActivationFactory(${clsIdent}.className, ${info.expr});`);
      for (const b of emitMemberBody(ctx, "factory$", slotNames[idx], method, argNames, asyncOptName)) {
        staticLines.push(`    ${b}`);
      }
      staticLines.push(`  }`);
    });
  }

  const emitComposableFactoryMethods = (factoryList: readonly string[], isPublic: boolean): void => {
    for (const factoryFullName of factoryList) {
      const info = resolveInterfaceExpr(ctx, factoryFullName);
      if (!info) continue;
      const slotNames = uniqueSlotNames(info.def.methods);
      info.def.methods.forEach((method, idx) => {
        if (method.params.length < 2 || method.returnType.kind === "void") return;
        const userParams = method.params.slice(0, -2);
        const syntheticMethod: WinRTMethod = { ...method, params: userParams };
        if (!isWrappableMethod(ctx, syntheticMethod)) return;
        const isZeroArgCreate = method.abiName === "CreateInstance" && userParams.length === 0;
        const jsName = isZeroArgCreate ? "create" : toCamelCase(method.abiName);
        const { argNames, paramList, returnTs } = methodSignatureParams(ctx, syntheticMethod);
        const marshalled = userParams.map((p, i) => marshalArg(ctx, p, argNames[i]));
        const alloc = allocateOutValue(ctx, method.returnType);

        if (isPublic && !emittedStatic.has(jsName)) {
          emittedStatic.add(jsName);
          if (isZeroArgCreate && returnTs === `${clsIdent} | null`) {
            emittedNonNullZeroArgCreate = true;
            ownStaticSigs.set(jsName, "covariant:create0:nonnull");
            const callArgs = ["0n", "winrt$.ctypes.byref(inner$)"];
            staticLines.push(`  static create(): ${clsIdent} {`);
            staticLines.push(`    using factory$ = winrt$.getActivationFactory(${clsIdent}.className, ${info.expr});`);
            staticLines.push(`    const inner$ = new winrt$.ctypes.c_void_p(0n);`);
            staticLines.push(`    try {`);
            for (const a of alloc.allocLines) staticLines.push(`      ${a}`);
            staticLines.push(`      winrt$.comtypes.sync(factory$).${slotNames[idx]}(${[...callArgs, alloc.outArgExpr].join(", ")});`);
            staticLines.push(`      const inst$ = ${alloc.readExpr};`);
            staticLines.push(`      if (!inst$) throw new Error(${JSON.stringify(`${cls.name}.create() returned NULL`)});`);
            staticLines.push(`      return inst$;`);
            staticLines.push(`    } finally {`);
            staticLines.push(`      if (inner$.value) winrt$.comtypes.COMPointer.fromAddress(BigInt(inner$.value), winrt$.IInspectable).Release();`);
            staticLines.push(`    }`);
            staticLines.push(`  }`);
          } else {
            if (isZeroArgCreate && returnTs === clsIdent) {
              emittedNonNullZeroArgCreate = true;
            }
            const createSig =
              isZeroArgCreate
                ? returnTs === clsIdent
                  ? "covariant:create0:nonnull"
                  : canonicalMethodSig(ctx, syntheticMethod)
                : canonicalMethodSig(ctx, syntheticMethod);
            ownStaticSigs.set(jsName, createSig);
            const callArgs = [...marshalled.flatMap((m) => m.exprs), "0n", "winrt$.ctypes.byref(inner$)"];
            staticLines.push(`  static ${jsName}(${paramList}): ${returnTs} {`);
            staticLines.push(`    using factory$ = winrt$.getActivationFactory(${clsIdent}.className, ${info.expr});`);
            staticLines.push(`    const inner$ = new winrt$.ctypes.c_void_p(0n);`);
            for (const m of marshalled) {
              for (const d of m.decls) staticLines.push(`    ${d}`);
            }
            staticLines.push(`    try {`);
            for (const m of marshalled) {
              for (const s of m.setup) staticLines.push(`      ${s}`);
            }
            for (const a of alloc.allocLines) staticLines.push(`      ${a}`);
            staticLines.push(`      winrt$.comtypes.sync(factory$).${slotNames[idx]}(${[...callArgs, alloc.outArgExpr].join(", ")});`);
            staticLines.push(`      return ${alloc.readExpr};`);
            staticLines.push(`    } finally {`);
            staticLines.push(`      if (inner$.value) winrt$.comtypes.COMPointer.fromAddress(BigInt(inner$.value), winrt$.IInspectable).Release();`);
            for (const m of marshalled) {
              for (const c of m.cleanup) staticLines.push(`      ${c}`);
            }
            staticLines.push(`    }`);
            staticLines.push(`  }`);
          }
        }

        const composedName = jsName === "create" ? "createComposed" : `${jsName}Composed`;
        if (!emittedStatic.has(composedName)) {
          emittedStatic.add(composedName);
          if (composedName === "createComposed" && userParams.length === 0) {
            if (isPublic && emittedNonNullZeroArgCreate) hasZeroArgPublicComposable = true;
            else hasZeroArgProtectedComposable = true;
          }
          const composedParams = paramList ? `outer$: bigint, ${paramList}` : `outer$: bigint`;
          const userPKeys = userParams.map((p) => canonicalParamKey(ctx, p.type));
          const retKey = canonicalReturnKey(ctx, method.returnType);
          const composedSig =
            composedName === "createComposed" && userParams.length === 0
              ? returnTs === clsIdent
                ? "covariant:createComposed0:nonnull"
                : returnTs === `${clsIdent} | null`
                  ? "covariant:createComposed0:nullable"
                  : `fn:(bigint,...)=>${retKey}`
              : `fn:(${["bigint", ...userPKeys].join(",")})=>{instance:${retKey}}`;
          ownStaticSigs.set(composedName, composedSig);
          const composedArgs = [...marshalled.flatMap((m) => m.exprs), "outer$", "winrt$.ctypes.byref(inner$)"];
          staticLines.push(`  static ${composedName}(${composedParams}): { readonly instance: ${returnTs}; readonly inner: bigint } {`);
          staticLines.push(`    using factory$ = winrt$.getActivationFactory(${clsIdent}.className, ${info.expr});`);
          staticLines.push(`    const inner$ = new winrt$.ctypes.c_void_p(0n);`);
          for (const m of marshalled) {
            for (const d of m.decls) staticLines.push(`    ${d}`);
          }
          staticLines.push(`    try {`);
          for (const m of marshalled) {
            for (const s of m.setup) staticLines.push(`      ${s}`);
          }
          for (const a of alloc.allocLines) staticLines.push(`      ${a}`);
          staticLines.push(`      winrt$.comtypes.sync(factory$).${slotNames[idx]}(${[...composedArgs, alloc.outArgExpr].join(", ")});`);
          staticLines.push(`      return { instance: ${alloc.readExpr}, inner: BigInt(inner$.value ?? 0n) };`);
          staticLines.push(`    } finally {`);
          for (const m of marshalled) {
            for (const c of m.cleanup) staticLines.push(`      ${c}`);
          }
          staticLines.push(`    }`);
          staticLines.push(`  }`);
        }
      });
    }
  };

  // Composable factory interfaces (`[Composable(IFactory, Public, ...)]` and `[Composable(IFactory, Protected, ...)]`).
  emitComposableFactoryMethods(cls.composableFactories, true);
  emitComposableFactoryMethods(cls.protectedComposableFactories, false);

  // Static interfaces (`[Static(IStatics, ...)]`).
  for (const staticFullName of cls.staticInterfaces) {
    const info = resolveInterfaceExpr(ctx, staticFullName);
    if (!info) continue;
    const slotNames = uniqueSlotNames(info.def.methods);
    info.def.methods.forEach((method, idx) => {
      if (!isWrappableMethod(ctx, method)) return;
      if (method.isGetter && method.params.length === 0) {
        const propName = toCamelCase(method.name.slice(4));
        if (emittedStatic.has(propName)) return;
        emittedStatic.add(propName);
        const retTs = tsReturnType(ctx, method.returnType);
        ownStaticSigs.set(propName, `get:${canonicalReturnKey(ctx, method.returnType)}`);
        staticLines.push(`  static get ${propName}(): ${retTs} {`);
        staticLines.push(`    using statics$ = winrt$.getActivationFactory(${clsIdent}.className, ${info.expr});`);
        for (const b of emitMemberBody(ctx, "statics$", slotNames[idx], method, [])) {
          staticLines.push(`    ${b}`);
        }
        staticLines.push(`  }`);
        return;
      }
      if (method.isSetter || method.isAddEvent || method.isRemoveEvent) return;
      const jsName = toCamelCase(method.abiName);
      if (emittedStatic.has(jsName)) return;
      emittedStatic.add(jsName);
      const { argNames, paramList, returnTs, asyncOptName } = methodSignatureParams(ctx, method);
      ownStaticSigs.set(jsName, canonicalMethodSig(ctx, method));
      staticLines.push(`  static ${jsName}(${paramList}): ${returnTs} {`);
      staticLines.push(`    using statics$ = winrt$.getActivationFactory(${clsIdent}.className, ${info.expr});`);
      for (const b of emitMemberBody(ctx, "statics$", slotNames[idx], method, argNames, asyncOptName)) {
        staticLines.push(`    ${b}`);
      }
      staticLines.push(`  }`);
    });
  }

  const isStaticSigCompatible = (baseSig: string, derivedSig: string): boolean => {
    if (baseSig === derivedSig) return true;
    if (baseSig === "covariant:create0:nullable" && (derivedSig === "covariant:create0:nonnull" || derivedSig === "covariant:create0:nullable")) return true;
    if (baseSig === "covariant:create0:nonnull" && derivedSig === "covariant:create0:nonnull") return true;
    if (baseSig === "covariant:createComposed0:nullable" && (derivedSig === "covariant:createComposed0:nonnull" || derivedSig === "covariant:createComposed0:nullable")) return true;
    if (baseSig === "covariant:createComposed0:nonnull" && derivedSig === "covariant:createComposed0:nonnull") return true;
    return false;
  };

  const buildInstanceMembers = (activeBase: EmittedClassSummary | null): {
    readonly ok: boolean;
    readonly instanceLines: string[];
    readonly coveredIfaces: Set<string>;
    readonly overridableHooks: Set<string>;
    readonly instanceSigs: Map<string, string>;
  } => {
    const instanceLines: string[] = [];
    const coveredIfaces = new Set<string>(activeBase ? activeBase.allCoveredIfaces : []);
    const overridableHooks = new Set<string>(activeBase ? activeBase.allOverridableHooks : []);
    const instanceSigs = new Map<string, string>(activeBase ? activeBase.allInstanceSigs : []);

    const emittedInstance = new Set<string>(["raw", "address", "released", "queryInterface", "tryQueryInterface", "as", "tryAs", "asWeak", "tryAsWeak", "getRuntimeClassName", "dispose", "constructor"]);
    const emittedGetters = new Set<string>();
    const emittedSetters = new Set<string>();

    // Emit typed overridable hooks (including `super.<hook>(...)` forwarding to `innerUnknown` via `borrowOverrideBaseInterface`).
    for (const ov of resolvedOverrides) {
      for (const m of ov.methods) {
        if (emittedInstance.has(m.jsName) || overridableHooks.has(m.jsName)) continue;
        const pNames = delegateParamNames(m.method.params);
        const paramSigs = m.method.params.map((p, i) => {
          const pTs = overrideParamTsType(ctx, p.type, `a${i}$`, `p${i}$`);
          return `${pNames[i]}: ${pTs}`;
        });
        const retTs = overrideReturnTsType(ctx, m.method.returnType);
        const canonParams = m.method.params.map((p) => canonicalCallbackParamKey(ctx, p.type)).join(",");
        const canonRet = canonicalReturnKey(ctx, m.method.returnType);
        const sig = `ov:(${canonParams})=>${canonRet}`;
        if (activeBase && activeBase.allInstanceSigs.has(m.jsName) && activeBase.allInstanceSigs.get(m.jsName) !== sig) {
          return { ok: false, instanceLines: [], coveredIfaces, overridableHooks, instanceSigs };
        }
        emittedInstance.add(m.jsName);
        overridableHooks.add(m.jsName);
        instanceSigs.set(m.jsName, sig);
        instanceLines.push(`  ${m.jsName}(${paramSigs.join(", ")}): ${retTs} {`);
        instanceLines.push(`    using iface$ = winrt$.borrowOverrideBaseInterface(this, ${ov.expr});`);
        for (const l of emitMemberBody(ctx, "iface$.ptr", m.slot, m.method, pNames)) {
          instanceLines.push(`    ${l}`);
        }
        instanceLines.push(`  }`);
      }
    }

    const deltaIfaces = activeBase ? orderedIfaces.filter((r) => !activeBase.allCoveredIfaces.has(ifaceRefKey(r))) : orderedIfaces;
    let conflict = false;

    for (const ifaceRef of deltaIfaces) {
      coveredIfaces.add(ifaceRefKey(ifaceRef));
      if (ifaceRef.kind !== "named") continue;
      if (ifaceRef.fullName === "Windows.Foundation.IClosable") continue;
      if (overridableIfaceNames.has(ifaceRef.fullName)) continue;
      const info = resolveInterfaceExpr(ctx, ifaceRef.fullName);
      if (!info) continue;
      const slotNames = uniqueSlotNames(info.def.methods);

      const wrapTarget = (bodyFn: (targetVar: string) => string[]): string[] => {
        return [`using iface$ = winrt$.borrowWinRTInterface(this.raw, ${info.expr});`, ...bodyFn("iface$.ptr")];
      };

      const removeByEvent = new Map<string, string>();
      info.def.methods.forEach((m, idx) => {
        if (m.isRemoveEvent) removeByEvent.set(m.name.slice(7), slotNames[idx]);
      });

      info.def.methods.forEach((method, idx) => {
        if (conflict) return;
        if (method.isAddEvent && method.params.length === 1) {
          const eventName = method.name.slice(4);
          const removeSlot = removeByEvent.get(eventName);
          const jsEventMethod = `on${eventName}`;
          if (!removeSlot || emittedInstance.has(jsEventMethod)) return;

          const handlerType = method.params[0].type;
          let handlerIid: string | null = null;
          let eventParamTypes: WinRTTypeRef[] = [];

          if (handlerType.kind === "genericInst" && handlerType.fullName === "Windows.Foundation.TypedEventHandler`2") {
            try {
              handlerIid = typedEventHandlerPiid(ctx.store.typeSignature(handlerType.args[0]), ctx.store.typeSignature(handlerType.args[1]));
              eventParamTypes = [handlerType.args[0], handlerType.args[1]];
            } catch {
              return;
            }
          } else if (handlerType.kind === "genericInst" && handlerType.fullName === "Windows.Foundation.EventHandler`1") {
            try {
              handlerIid = eventHandlerPiid(ctx.store.typeSignature(handlerType.args[0]));
              eventParamTypes = [{ kind: "primitive", name: "Object" }, handlerType.args[0]];
            } catch {
              return;
            }
          } else if (handlerType.kind === "named") {
            const dDef = ctx.store.getType(handlerType.fullName);
            if (dDef?.kind === "delegate" && isWrappableDelegate(ctx, dDef) && dDef.invoke.returnType.kind === "void") {
              handlerIid = dDef.guid;
              eventParamTypes = dDef.invoke.params.map((p) => p.type);
            }
          }

          if (!handlerIid) return;
          const arity = eventParamTypes.length;
          const paramNames = arity === 0 ? [] : arity === 1 ? ["arg"] : arity === 2 ? ["sender", "args"] : eventParamTypes.map((_, i) => `arg${i}`);
          const mappedParams = eventParamTypes.map((t, i) => marshalCallbackParam(ctx, t, `a${i}$`, `p${i}$`));
          const cbSig = `(${mappedParams.map((p, i) => `${paramNames[i]}: ${p.tsType}`).join(", ")}) => void`;
          const evSig = `ev:(${eventParamTypes.map((t) => canonicalCallbackParamKey(ctx, t)).join(",")})=>void`;
          if (activeBase && activeBase.allInstanceSigs.has(jsEventMethod) && activeBase.allInstanceSigs.get(jsEventMethod) !== evSig) {
            conflict = true;
            return;
          }
          emittedInstance.add(jsEventMethod);
          instanceSigs.set(jsEventMethod, evSig);
          const tokenStruct = ensureStructAvailable(ctx, "Windows.Foundation.EventRegistrationToken");
          const cleanups = mappedParams.map((p) => p.cleanupLine).filter((c): c is string => c !== null);
          const abiArgTypes = eventParamTypes.map((t) => abiCTypeFor(ctx, t));
          const rawParamList = eventParamTypes.map((_, i) => `a${i}$: any`).join(", ");
          const pVarList = eventParamTypes.map((_, i) => `p${i}$`).join(", ");
          const wrapStmts = mappedParams.map((p) => p.wrapLine).join(" ");
          const callBody = cleanups.length > 0 ? `${wrapStmts} try { callback(${pVarList}); } finally { ${cleanups.join(" ")} }` : `${wrapStmts} callback(${pVarList});`;
          const guardedCb = `(${rawParamList}) => { if (removed$) return; ${callBody} }`;
          const factoryCall = `winrt$.createWinRTDelegate(${JSON.stringify(handlerIid)}, [${abiArgTypes.join(", ")}], ${guardedCb})`;
          instanceLines.push(`  ${jsEventMethod}(callback: ${cbSig}): Disposable & { readonly token: bigint; remove: () => void } {`);
          instanceLines.push(`    let removed$ = false;`);
          instanceLines.push(`    using handler$ = ${factoryCall};`);
          instanceLines.push(`    const token$ = new ${tokenStruct}();`);
          for (const l of wrapTarget((t) => [`winrt$.comtypes.sync(${t}).${slotNames[idx]}(handler$.address, token$._buffer);`])) {
            instanceLines.push(`    ${l}`);
          }
          instanceLines.push(`    const regToken$ = BigInt(token$.Value);`);
          instanceLines.push(`    const remove = (): void => {`);
          instanceLines.push(`      if (removed$) return;`);
          instanceLines.push(`      removed$ = true;`);
          instanceLines.push(`      if (!this.released) {`);
          for (const l of wrapTarget((t) => [`winrt$.comtypes.sync(${t}).${removeSlot}(token$);`])) {
            instanceLines.push(`        ${l}`);
          }
          instanceLines.push(`      }`);
          instanceLines.push(`    };`);
          instanceLines.push(`    return { token: regToken$, remove, [globalThis.Symbol.dispose]: remove };`);
          instanceLines.push(`  }`);
          return;
        }

        if (method.isAddEvent || method.isRemoveEvent) return;
        if (!isWrappableMethod(ctx, method)) return;

        if (method.isGetter && method.params.length === 0) {
          const propName = toCamelCase(method.name.slice(4));
          if (emittedGetters.has(propName) || (emittedInstance.has(propName) && !emittedSetters.has(propName))) return;
          if (activeBase && activeBase.allInstanceSigs.has(propName)) {
            conflict = true;
            return;
          }
          emittedGetters.add(propName);
          emittedInstance.add(propName);
          const retTs = tsReturnType(ctx, method.returnType);
          const retKey = canonicalReturnKey(ctx, method.returnType);
          const prevSet = instanceSigs.get(propName)?.split("|set:")[1] ?? "";
          instanceSigs.set(propName, `get:${retKey}|set:${prevSet}`);
          instanceLines.push(`  get ${propName}(): ${retTs} {`);
          for (const l of wrapTarget((t) => emitMemberBody(ctx, t, slotNames[idx], method, []))) {
            instanceLines.push(`    ${l}`);
          }
          instanceLines.push(`  }`);
          return;
        }

        if (method.isSetter && method.params.length === 1) {
          const propName = toCamelCase(method.name.slice(4));
          if (emittedSetters.has(propName) || (emittedInstance.has(propName) && !emittedGetters.has(propName))) return;
          if (activeBase && activeBase.allInstanceSigs.has(propName)) {
            conflict = true;
            return;
          }
          emittedSetters.add(propName);
          emittedInstance.add(propName);
          const pTs = tsParamType(ctx, method.params[0].type);
          const pKey = canonicalParamKey(ctx, method.params[0].type);
          const prevGet = instanceSigs.get(propName)?.startsWith("get:") ? instanceSigs.get(propName)!.split("|set:")[0].slice(4) : "";
          instanceSigs.set(propName, `get:${prevGet}|set:${pKey}`);
          instanceLines.push(`  set ${propName}(value: ${pTs}) {`);
          for (const l of wrapTarget((t) => emitMemberBody(ctx, t, slotNames[idx], method, ["value"]))) {
            instanceLines.push(`    ${l}`);
          }
          instanceLines.push(`  }`);
          return;
        }

        const jsName = toCamelCase(method.abiName);
        if (emittedInstance.has(jsName)) return;
        const { argNames, paramList, returnTs, asyncOptName } = methodSignatureParams(ctx, method);
        const fnSig = canonicalMethodSig(ctx, method);
        if (activeBase && activeBase.allInstanceSigs.has(jsName) && activeBase.allInstanceSigs.get(jsName) !== fnSig) {
          conflict = true;
          return;
        }
        emittedInstance.add(jsName);
        instanceSigs.set(jsName, fnSig);
        instanceLines.push(`  ${jsName}(${paramList}): ${returnTs} {`);
        for (const l of wrapTarget((t) => emitMemberBody(ctx, t, slotNames[idx], method, argNames, asyncOptName))) {
          instanceLines.push(`    ${l}`);
        }
        instanceLines.push(`  }`);
      });
      if (conflict) return { ok: false, instanceLines: [], coveredIfaces, overridableHooks, instanceSigs };
    }

    // Seed `emittedInstance`/`emittedGetters`/`emittedSetters` with inherited names before emitting generic collection helpers.
    if (activeBase) {
      for (const [inhName, inhSig] of activeBase.allInstanceSigs) {
        emittedInstance.add(inhName);
        if (inhSig.startsWith("get:")) {
          const [gPart, sPart] = inhSig.split("|set:");
          if (gPart.slice(4)) emittedGetters.add(inhName);
          if (sPart) emittedSetters.add(inhName);
        }
      }
    }
    instanceLines.push(...emitCollectionMembers(ctx, deltaIfaces, emittedInstance, emittedGetters, emittedSetters, instanceSigs));
    return { ok: true, instanceLines, coveredIfaces, overridableHooks, instanceSigs };
  };

  // Walk nearest projected ancestors (both intra-namespace and cross-namespace across `siblingNamespaces`),
  // choosing the closest ancestor whose static (`TS2417`) and instance (`TS2416`) signatures are compatible.
  let baseSummary: EmittedClassSummary | null = null;
  let built: ReturnType<typeof buildInstanceMembers> | null = null;
  let candidateBase = findNearestProjectedBase(ctx.plan, cls);
  while (candidateBase) {
    const candSummary = getOrComputeClassSummary(ctx.plan, candidateBase);
    if (candSummary) {
      let staticOk = true;
      for (const [sName, sSig] of ownStaticSigs) {
        const baseSig = candSummary.allStaticSigs.get(sName);
        if (baseSig !== undefined && !isStaticSigCompatible(baseSig, sSig)) {
          staticOk = false;
          break;
        }
      }
      if (staticOk) {
        // Snapshot side-effect maps before probing `buildInstanceMembers(candSummary)` so a failed probe never leaks unused imports/inlines.
        const savedImports = new Map(ctx.siblingImports);
        const savedValueImports = new Set(ctx.siblingValueImports);
        const savedStructs = new Map(ctx.inlinedStructs);
        const savedEnums = new Map(ctx.inlinedEnums);
        const savedInterfaces = new Map(ctx.inlinedInterfaces);
        const attempt = buildInstanceMembers(candSummary);
        if (attempt.ok) {
          baseSummary = candSummary;
          built = attempt;
          break;
        }
        ctx.siblingImports.clear();
        for (const [k, v] of savedImports) ctx.siblingImports.set(k, v);
        ctx.siblingValueImports.clear();
        for (const v of savedValueImports) ctx.siblingValueImports.add(v);
        ctx.inlinedStructs.clear();
        for (const [k, v] of savedStructs) ctx.inlinedStructs.set(k, v);
        ctx.inlinedEnums.clear();
        for (const [k, v] of savedEnums) ctx.inlinedEnums.set(k, v);
        ctx.inlinedInterfaces.clear();
        for (const [k, v] of savedInterfaces) ctx.inlinedInterfaces.set(k, v);
      }
    }
    candidateBase = findNearestProjectedBase(ctx.plan, candidateBase);
  }
  if (!built) {
    built = buildInstanceMembers(null);
  }

  let extendsExpr = "winrt$.WinRTObject";
  if (baseSummary) {
    if (baseSummary.namespace === ctx.targetNamespace) {
      extendsExpr = baseSummary.ident;
    } else {
      const alias = ensureSiblingImport(ctx, baseSummary.namespace);
      ctx.siblingValueImports.add(baseSummary.namespace);
      extendsExpr = `(/* @__PURE__ */ winrt$.resolveProjectedBase(() => ${alias}.${baseSummary.ident}) as typeof ${alias}.${baseSummary.ident})`;
    }
  }

  const allStaticSigs = new Map<string, string>(baseSummary ? baseSummary.allStaticSigs : []);
  for (const [k, v] of ownStaticSigs) allStaticSigs.set(k, v);

  const summary: EmittedClassSummary = {
    fullName: cls.fullName,
    namespace: cls.namespace,
    name: cls.name,
    ident: clsIdent,
    allCoveredIfaces: built.coveredIfaces,
    allOverridableHooks: built.overridableHooks,
    allStaticSigs,
    allInstanceSigs: built.instanceSigs,
  };
  ctx.plan.summaries.set(cls.fullName, summary);

  const ancestorNames = collectWinMdAncestorNames(ctx.store, cls);
  const lines: string[] = [];
  lines.push(`/** WinRT RuntimeClass ${cls.fullName} */`);
  lines.push(`export class ${clsIdent} extends ${extendsExpr} {`);
  lines.push(`  static readonly className: string = ${JSON.stringify(cls.fullName)};`);
  if (ancestorNames.length > 0) {
    lines.push(`  static readonly ancestorClassNames: ReadonlySet<string> = /* @__PURE__ */ new Set([${ancestorNames.map((n) => JSON.stringify(n)).join(", ")}]);`);
  }
  lines.push(`  static get defaultInterface(): winrt$.comtypes.InterfaceDef<any> { return ${defaultIfaceExpr}; }`);

  // Ergonomic constructor: `new MyClass()` or `class Sub extends MyClass { constructor() { super({ delegates }); } }`.
  if (hasZeroArgPublicComposable || hasZeroArgProtectedComposable) {
    lines.push(`  constructor(pointerOrOptions?: winrt$.comtypes.COMPointer | winrt$.WinRTSubclassOptions, aggregate$?: Disposable | null) {`);
    lines.push(`    if (pointerOrOptions instanceof winrt$.comtypes.COMPointer) {`);
    lines.push(`      super(pointerOrOptions, aggregate$);`);
    lines.push(`      return;`);
    lines.push(`    }`);
    lines.push(`    if (new.target === ${clsIdent}) {`);
    if (hasZeroArgPublicComposable) {
      lines.push(`      const created$ = ${clsIdent}.create();`);
      lines.push(`      super(created$.raw, aggregate$);`);
      lines.push(`      return;`);
    } else if (cls.hasDefaultConstructor) {
      lines.push(`      super(winrt$.activateInstance(${clsIdent}.className, ${defaultIfaceExpr}), aggregate$);`);
      lines.push(`      return;`);
    } else {
      lines.push(
        `      throw new TypeError(${JSON.stringify(`${cls.fullName} has a protected composable constructor and cannot be instantiated directly; subclass it instead`)});`,
      );
    }
    lines.push(`    }`);
    lines.push(`    const prepared$ = winrt$.prepareWinRTSubclass<${clsIdent}>(`);
    lines.push(`      new.target,`);
    lines.push(`      ${clsIdent},`);
    lines.push(`      [`);
    for (const ov of resolvedOverrides) {
      lines.push(`        {`);
      lines.push(`          iface: ${ov.expr},`);
      lines.push(`          methods: [`);
      for (const m of ov.methods) {
        const rawVars = m.method.params.map((_, i) => `a${i}$`);
        const mapped = m.method.params.map((p, i) => marshalCallbackParam(ctx, p.type, rawVars[i], `p${i}$`));
        const cleanups = mapped.map((x) => x.cleanupLine).filter((x): x is string => x !== null);
        const pVars = m.method.params.map((_, i) => `p${i}$`);
        const hasReturn = m.method.returnType.kind !== "void";
        const invokeParams = hasReturn ? ["self$", ...rawVars, "outPtr$"] : ["self$", ...rawVars];
        lines.push(`            {`);
        lines.push(`              slot: ${JSON.stringify(m.slot)},`);
        lines.push(`              jsName: ${JSON.stringify(m.jsName)},`);
        lines.push(`              invoke: (${invokeParams.join(", ")}) => {`);
        if (hasReturn) {
          lines.push(`                const outAddr$ = BigInt(outPtr$ ?? 0n);`);
          lines.push(`                if (!outAddr$) return -2147467261;`);
        }
        for (const x of mapped) lines.push(`                ${x.wrapLine}`);
        if (!hasReturn) {
          if (cleanups.length > 0) {
            lines.push(`                try {`);
            lines.push(`                  self$.${m.jsName}(${pVars.join(", ")});`);
            lines.push(`                } finally {`);
            for (const c of cleanups) lines.push(`                  ${c}`);
            lines.push(`                }`);
          } else {
            lines.push(`                self$.${m.jsName}(${pVars.join(", ")});`);
          }
        } else {
          if (cleanups.length > 0) {
            lines.push(`                let res$: any;`);
            lines.push(`                try {`);
            lines.push(`                  res$ = self$.${m.jsName}(${pVars.join(", ")});`);
            lines.push(`                } finally {`);
            for (const c of cleanups) lines.push(`                  ${c}`);
            lines.push(`                }`);
          } else {
            lines.push(`                const res$ = self$.${m.jsName}(${pVars.join(", ")});`);
          }
          for (const rl of writeCallbackReturnLines(ctx, m.method.returnType, "res$", "outAddr$")) {
            lines.push(`                ${rl}`);
          }
          lines.push(`                return 0;`);
        }
        lines.push(`              },`);
        lines.push(`            },`);
      }
      lines.push(`          ],`);
      lines.push(`        },`);
    }
    lines.push(`      ],`);
    lines.push(`      pointerOrOptions,`);
    lines.push(`    );`);
    lines.push(`    super(prepared$.pointer, prepared$.aggregate);`);
    lines.push(`    prepared$.selfRef.current = this;`);
    lines.push(`  }`);
  } else if (cls.hasDefaultConstructor) {
    lines.push(`  constructor(pointer?: winrt$.comtypes.COMPointer, aggregate$?: Disposable | null) {`);
    lines.push(`    if (!(pointer instanceof winrt$.comtypes.COMPointer) && new.target !== ${clsIdent}) {`);
    lines.push(`      throw new TypeError(${JSON.stringify(`${cls.fullName} is not composable and cannot be subclassed`)});`);
    lines.push(`    }`);
    lines.push(`    super(pointer instanceof winrt$.comtypes.COMPointer ? pointer : winrt$.activateInstance(${clsIdent}.className, ${defaultIfaceExpr}), aggregate$);`);
    lines.push(`  }`);
  } else if (baseSummary) {
    lines.push(`  constructor(pointer: winrt$.comtypes.COMPointer, aggregate$?: Disposable | null) {`);
    lines.push(`    if (!(pointer instanceof winrt$.comtypes.COMPointer)) {`);
    lines.push(`      throw new TypeError(${JSON.stringify(`${cls.fullName} constructor requires a COMPointer instance`)});`);
    lines.push(`    }`);
    lines.push(`    super(pointer, aggregate$);`);
    lines.push(`  }`);
  }

  lines.push(...staticLines);
  lines.push(...built.instanceLines);
  lines.push(`}`);
  return { lines, summary };
}

function expandWinRTIncludeTypes(
  store: WinMdStore,
  includeTypes: Readonly<Record<string, readonly string[]>> | undefined,
  allNamespaces: ReadonlySet<string>,
  transitiveSignatures: boolean,
): Readonly<Record<string, readonly string[]>> | undefined {
  if (!includeTypes) return undefined;
  const expandedSets = new Map<string, Set<string>>();
  for (const [ns, list] of Object.entries(includeTypes)) {
    expandedSets.set(ns, new Set(list));
  }

  const addAllowed = (ns: string, name: string): void => {
    if (!allNamespaces.has(ns)) return;
    const set = expandedSets.get(ns);
    if (set) set.add(name);
  };

  if (!transitiveSignatures) return includeTypes;

  const enqueuedClasses = new Set<string>();
  const classQueue: Array<{ readonly cls: WinRTClassDef; readonly isSeed: boolean }> = [];
  const enqueuedIfaces = new Set<string>();
  const ifaceQueue: WinRTInterfaceDef[] = [];

  const enqueueClass = (cls: WinRTClassDef, isSeed: boolean): void => {
    if (!allNamespaces.has(cls.namespace)) return;
    if (enqueuedClasses.has(cls.fullName)) return;
    enqueuedClasses.add(cls.fullName);
    classQueue.push({ cls, isSeed });
  };

  const enqueueInterface = (iface: WinRTInterfaceDef): void => {
    if (!allNamespaces.has(iface.namespace)) return;
    if (enqueuedIfaces.has(iface.fullName)) return;
    enqueuedIfaces.add(iface.fullName);
    ifaceQueue.push(iface);
  };

  const addAncestors = (cls: WinRTClassDef): WinRTClassDef[] => {
    const ancestors: WinRTClassDef[] = [];
    let anc = cls.baseClass;
    const seen = new Set<string>([cls.fullName]);
    while (anc && !seen.has(anc)) {
      seen.add(anc);
      const b = store.getType(anc);
      if (!b || b.kind !== "class") break;
      addAllowed(b.namespace, b.name);
      ancestors.push(b);
      anc = b.baseClass;
    }
    return ancestors;
  };

  const seedAncestors: WinRTClassDef[] = [];
  for (const [ns, list] of Object.entries(includeTypes)) {
    if (!allNamespaces.has(ns)) continue;
    for (const name of list) {
      const def = store.getType(`${ns}.${name}`);
      if (def?.kind === "class") {
        enqueueClass(def, true);
        seedAncestors.push(...addAncestors(def));
      } else if (def?.kind === "interface") {
        enqueueInterface(def);
      }
    }
  }

  const visitedIfacesOut = new Set<string>();
  const visitedIfacesIn = new Set<string>();
  const visitedDelegatesOut = new Set<string>();
  const visitedDelegatesIn = new Set<string>();

  const visitTypeRef = (ref: WinRTTypeRef | null, isOutput: boolean): void => {
    if (!ref) return;
    if (ref.kind === "array") {
      visitTypeRef(ref.element, isOutput);
      return;
    }
    if (ref.kind === "genericInst") {
      for (const a of ref.args) visitTypeRef(a, isOutput);
      return;
    }
    if (ref.kind === "named") {
      const def = store.getType(ref.fullName);
      if (!def) return;
      if (def.kind === "class") {
        addAllowed(def.namespace, def.name);
        addAncestors(def);
        if (isOutput) enqueueClass(def, false);
      } else if (def.kind === "interface") {
        addAllowed(def.namespace, def.name);
        if (isOutput) enqueueInterface(def);
      } else if (def.kind === "enum" || def.kind === "struct") {
        addAllowed(def.namespace, def.name);
      } else if (def.kind === "delegate") {
        const targetSet = isOutput ? visitedDelegatesOut : visitedDelegatesIn;
        if (!targetSet.has(def.fullName)) {
          targetSet.add(def.fullName);
          if (def.invoke) {
            visitTypeRef(def.invoke.returnType, isOutput);
            for (const p of def.invoke.params) visitTypeRef(p.type, isOutput);
          }
        }
      }
    }
  };

  const inspectInterface = (fullName: string, expandOutputs: boolean): void => {
    if (visitedIfacesOut.has(fullName)) return;
    if (!expandOutputs && visitedIfacesIn.has(fullName)) return;
    if (expandOutputs) visitedIfacesOut.add(fullName);
    else visitedIfacesIn.add(fullName);
    const def = store.getType(fullName);
    if (!def || def.kind !== "interface") return;
    for (const req of def.requiredInterfaces) {
      if (req.kind === "named") inspectInterface(req.fullName, expandOutputs);
      else if (req.kind === "genericInst") visitTypeRef(req, expandOutputs);
    }
    for (const m of def.methods) {
      visitTypeRef(m.returnType, expandOutputs);
      if (m.isAddEvent) {
        for (const p of m.params) visitTypeRef(p.type, expandOutputs);
      } else {
        for (const p of m.params) visitTypeRef(p.type, false);
      }
    }
  };

  // Inspect inherited ancestor interfaces of explicitly requested seed classes at depth 1 (`expandOutputs = false`)
  // so direct ancestor return/collection/event types (e.g. `Panel.children -> UIElementCollection`, `UIElement -> RoutedEventArgs`)
  // are retained without pulling deep transitive graphs off base `UIElement` / `DependencyObject` properties.
  for (const anc of seedAncestors) {
    if (anc.defaultInterface?.kind === "named") inspectInterface(anc.defaultInterface.fullName, false);
    for (const i of anc.interfaces) {
      if (i.kind === "named") inspectInterface(i.fullName, false);
      else if (i.kind === "genericInst") visitTypeRef(i, false);
    }
    for (const o of anc.overridableInterfaces) {
      if (o.kind === "named") inspectInterface(o.fullName, false);
    }
  }

  while (classQueue.length > 0 || ifaceQueue.length > 0) {
    while (classQueue.length > 0) {
      const { cls, isSeed } = classQueue.pop()!;
      if (cls.defaultInterface?.kind === "named") inspectInterface(cls.defaultInterface.fullName, true);
      for (const i of cls.interfaces) {
        if (i.kind === "named") inspectInterface(i.fullName, true);
        else if (i.kind === "genericInst") visitTypeRef(i, true);
      }
      for (const o of cls.overridableInterfaces) {
        if (o.kind === "named") inspectInterface(o.fullName, true);
      }
      if (isSeed) {
        for (const s of cls.staticInterfaces) inspectInterface(s, true);
        for (const f of cls.factoryInterfaces) inspectInterface(f, true);
        for (const c of cls.composableFactories) inspectInterface(c, true);
        for (const pc of cls.protectedComposableFactories) inspectInterface(pc, true);
      }
    }
    while (ifaceQueue.length > 0) {
      const iface = ifaceQueue.pop()!;
      inspectInterface(iface.fullName, true);
    }
  }

  const out: Record<string, readonly string[]> = {};
  for (const [ns, set] of expandedSets) {
    out[ns] = [...set];
  }
  return out;
}

function selectNamespaceTypes(
  store: WinMdStore,
  namespace: string,
  includeTypes?: Readonly<Record<string, readonly string[]>>,
  siblingNamespaces?: ReadonlySet<string>,
): {
  readonly enums: readonly WinRTEnumDef[];
  readonly structs: readonly WinRTStructDef[];
  readonly interfaces: readonly WinRTInterfaceDef[];
  readonly classes: readonly WinRTClassDef[];
} {
  const types = store.getNamespace(namespace);
  const enums = types.filter((t): t is WinRTEnumDef => t.kind === "enum");
  const structs = types.filter((t): t is WinRTStructDef => t.kind === "struct");
  const allInterfaces = types.filter((t): t is WinRTInterfaceDef => t.kind === "interface");
  const allClasses = types.filter((t): t is WinRTClassDef => t.kind === "class");

  const allowList = includeTypes?.[namespace];
  if (!allowList) {
    return { enums, structs, interfaces: allInterfaces, classes: topoSortLocalClasses(store, namespace, allClasses) };
  }

  const allowedSet = new Set(allowList);
  const selectedClassNames = new Set<string>();
  for (const cls of allClasses) {
    if (!allowedSet.has(cls.name)) continue;
    selectedClassNames.add(cls.name);
    let anc = cls.baseClass;
    const seen = new Set<string>([cls.fullName]);
    while (anc && !seen.has(anc)) {
      seen.add(anc);
      const b = store.getType(anc);
      if (!b || b.kind !== "class") break;
      if (b.namespace === namespace) selectedClassNames.add(b.name);
      anc = b.baseClass;
    }
  }
  const classes = topoSortLocalClasses(
    store,
    namespace,
    allClasses.filter((c) => selectedClassNames.has(c.name)),
  );
  const neededIfaces = new Set<string>(allowList);

  const collectClassIfaces = (cls: WinRTClassDef): void => {
    const addRef = (ref: WinRTTypeRef | null) => {
      if (ref?.kind === "named" && namespaceOf(ref.fullName) === namespace) neededIfaces.add(shortNameOf(ref.fullName));
    };
    addRef(cls.defaultInterface);
    for (const i of cls.interfaces) addRef(i);
    for (const o of cls.overridableInterfaces) addRef(o);
    for (const s of cls.staticInterfaces) if (namespaceOf(s) === namespace) neededIfaces.add(shortNameOf(s));
    for (const f of cls.factoryInterfaces) if (namespaceOf(f) === namespace) neededIfaces.add(shortNameOf(f));
    for (const c of cls.composableFactories) if (namespaceOf(c) === namespace) neededIfaces.add(shortNameOf(c));
    for (const pc of cls.protectedComposableFactories) if (namespaceOf(pc) === namespace) neededIfaces.add(shortNameOf(pc));
    let anc = cls.baseClass;
    const seen = new Set<string>([cls.fullName]);
    while (anc && !seen.has(anc)) {
      seen.add(anc);
      const b = store.getType(anc);
      if (!b || b.kind !== "class") break;
      addRef(b.defaultInterface);
      for (const i of b.interfaces) addRef(i);
      for (const o of b.overridableInterfaces) addRef(o);
      anc = b.baseClass;
    }
  };
  for (const cls of classes) collectClassIfaces(cls);

  // Retain interfaces in `namespace` required by classes (or their same-namespace ancestors) emitted in sibling namespaces.
  if (siblingNamespaces) {
    for (const sibNs of siblingNamespaces) {
      if (sibNs === namespace) continue;
      const sibTypes = store.getNamespace(sibNs);
      const sibClasses = sibTypes.filter((t): t is WinRTClassDef => t.kind === "class");
      const sibAllow = includeTypes?.[sibNs];
      if (!sibAllow) {
        for (const c of sibClasses) collectClassIfaces(c);
      } else {
        const sibAllowSet = new Set(sibAllow);
        const sibSelected = new Set<string>();
        for (const c of sibClasses) {
          if (!sibAllowSet.has(c.name)) continue;
          sibSelected.add(c.name);
          let anc = c.baseClass;
          const seen = new Set<string>([c.fullName]);
          while (anc && !seen.has(anc)) {
            seen.add(anc);
            const b = store.getType(anc);
            if (!b || b.kind !== "class") break;
            if (b.namespace === sibNs) sibSelected.add(b.name);
            anc = b.baseClass;
          }
        }
        for (const c of sibClasses) {
          if (sibSelected.has(c.name)) collectClassIfaces(c);
        }
      }
    }
  }

  // Transitively retain required interfaces within `namespace`.
  const ifaceByName = new Map(allInterfaces.map((i) => [i.name, i]));
  const queue = [...neededIfaces];
  while (queue.length > 0) {
    const name = queue.pop()!;
    const def = ifaceByName.get(name);
    if (!def) continue;
    for (const req of def.requiredInterfaces) {
      if (req.kind === "named" && namespaceOf(req.fullName) === namespace) {
        const reqShort = shortNameOf(req.fullName);
        if (!neededIfaces.has(reqShort)) {
          neededIfaces.add(reqShort);
          queue.push(reqShort);
        }
      }
    }
  }

  const interfaces = allInterfaces.filter((i) => neededIfaces.has(i.name));
  return { enums, structs, interfaces, classes };
}

function createProjectionPlan(store: WinMdStore, allNamespaces: ReadonlySet<string>, options: GenerateOptions): ProjectionPlan {
  const effectiveIncludeTypes = expandWinRTIncludeTypes(store, options.includeTypes, allNamespaces, options.transitiveSignatures !== false);
  return {
    store,
    allNamespaces,
    effectiveIncludeTypes,
    selections: new Map(),
    summaries: new Map(),
    summaryVisiting: new Set(),
  };
}

function generateNamespaceWithPlan(plan: ProjectionPlan, namespace: string, importFrom: string): string {
  const sel = getNamespaceSelection(plan, namespace);
  if (!sel) throw new Error(`WinRT namespace not found: "${namespace}"`);

  const ctx = makeNamespaceContext(plan, namespace);
  const { enums, structs, interfaces, classes } = sel;

  const bodyBlocks: string[] = [];

  for (const e of enums) {
    bodyBlocks.push(emitEnumDef(e, safeIdent(e.name), true).join("\n"));
  }
  const localStructMap = new Map(structs.map((s) => [s.fullName, s]));
  const emittedLocalStructs = new Set<string>();
  const orderedLocalStructs: WinRTStructDef[] = [];
  const visitLocalStruct = (sDef: WinRTStructDef) => {
    if (emittedLocalStructs.has(sDef.fullName)) return;
    emittedLocalStructs.add(sDef.fullName);
    for (const f of sDef.fields) {
      if (f.type.kind === "named" && localStructMap.has(f.type.fullName)) {
        visitLocalStruct(localStructMap.get(f.type.fullName)!);
      }
    }
    orderedLocalStructs.push(sDef);
  };
  for (const s of structs) visitLocalStruct(s);
  for (const s of orderedLocalStructs) {
    bodyBlocks.push(emitStructDef(ctx, s, safeIdent(s.name), true).join("\n"));
  }
  for (const iface of interfaces) {
    const code = emitInterfaceDef(ctx, iface);
    if (code.length) bodyBlocks.push(code.join("\n"));
  }
  for (const cls of classes) {
    bodyBlocks.push(buildClassEmission(ctx, cls).lines.join("\n"));
  }
  if (classes.length > 0) {
    bodyBlocks.push(`winrt$.flushProjectedBases();`);
  }

  // Emit any referenced external enums/structs/interfaces inlined for standalone compilation.
  const bodyBlocksText = bodyBlocks.join("\n\n");
  const inlinedIfaceBlocks: string[] = [];
  for (const [fullName, iDef] of ctx.inlinedInterfaces) {
    const inlinedIdent = `${fullName.replace(/\./g, "_")}$`;
    if (!bodyBlocksText.includes(inlinedIdent)) continue;
    const code = emitInterfaceDef(ctx, iDef, inlinedIdent, false);
    if (code.length) inlinedIfaceBlocks.push(code.join("\n"));
  }
  const inlinedBlocks: string[] = [];
  for (const [fullName, eDef] of ctx.inlinedEnums) {
    inlinedBlocks.push(emitEnumDef(eDef, `${fullName.replace(/\./g, "_")}$`, false).join("\n"));
  }
  const emittedInlined = new Set<string>();
  const emitInlinedStruct = (fullName: string, sDef: WinRTStructDef) => {
    if (emittedInlined.has(fullName)) return;
    for (const f of sDef.fields) {
      if (f.type.kind === "named" && ctx.inlinedStructs.has(f.type.fullName)) {
        emitInlinedStruct(f.type.fullName, ctx.inlinedStructs.get(f.type.fullName)!);
      }
    }
    emittedInlined.add(fullName);
    const inlinedIdent = `${fullName.replace(/\./g, "_")}$`;
    const needsFields = bodyBlocksText.includes(`${inlinedIdent}Fields`);
    inlinedBlocks.push(emitStructDef(ctx, sDef, inlinedIdent, false, needsFields).join("\n"));
  };
  for (const [fullName, sDef] of ctx.inlinedStructs) {
    emitInlinedStruct(fullName, sDef);
  }
  inlinedBlocks.push(...inlinedIfaceBlocks);

  const combinedBody = [...inlinedBlocks, ...bodyBlocks].join("\n\n");
  const header: string[] = [`// Generated by @node-ctypes/windows from WinRT metadata for namespace ${namespace}. Do not edit.`];
  if (combinedBody.includes("NodeBuffer$")) {
    header.push(`import { Buffer as NodeBuffer$ } from "node:buffer";`);
  }
  if (combinedBody.includes("winrt$.")) {
    header.push(`import * as winrt$ from ${JSON.stringify(importFrom)};`);
  }
  for (const [sibNs, alias] of [...ctx.siblingImports.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (!combinedBody.includes(`${alias}.`)) continue;
    const importKw = ctx.siblingValueImports.has(sibNs) ? "import" : "import type";
    header.push(`${importKw} * as ${alias} from "./${sibNs}.ts";`);
  }

  return [header.join("\n"), combinedBody, ""].join("\n\n").replace(/\n{3,}/g, "\n\n");
}

/** Generate a strictly-typed TypeScript projection module for a single WinRT namespace. */
export function generateNamespaceModule(store: WinMdStore, namespace: string, options: GenerateOptions = {}): string {
  if (store.getNamespace(namespace).length === 0) throw new Error(`WinRT namespace not found: "${namespace}"`);
  const importFrom = options.importFrom ?? "@node-ctypes/windows";
  const allNamespaces = new Set<string>([namespace, ...(options.siblingNamespaces ?? [])]);
  const plan = createProjectionPlan(store, allNamespaces, options);
  return generateNamespaceWithPlan(plan, namespace, importFrom);
}

const SAFE_NAMESPACE_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

/** Generate and write `.ts` projection files for one or more WinRT namespaces into `outDir`. */
export function writeNamespaceModules(store: WinMdStore, namespaces: readonly string[], outDir: string, options: Omit<GenerateOptions, "siblingNamespaces"> = {}): string[] {
  for (const ns of namespaces) {
    if (!SAFE_NAMESPACE_RE.test(ns)) {
      throw new Error(`Invalid WinRT namespace identifier: ${JSON.stringify(ns)}`);
    }
    if (store.getNamespace(ns).length === 0) {
      throw new Error(`WinRT namespace not found: "${ns}"`);
    }
  }
  mkdirSync(outDir, { recursive: true });
  const importFrom = options.importFrom ?? "@node-ctypes/windows";
  const allNamespaces = new Set(namespaces);
  const plan = createProjectionPlan(store, allNamespaces, options);
  const written: string[] = [];
  for (const ns of namespaces) {
    const code = generateNamespaceWithPlan(plan, ns, importFrom);
    const filePath = join(outDir, `${ns}.ts`);
    writeFileSync(filePath, code, "utf8");
    written.push(filePath);
  }
  return written;
}
