import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WinMdStore, WinRTClassDef, WinRTEnumDef, WinRTInterfaceDef, WinRTMethod, WinRTParam, WinRTStructDef, WinRTTypeRef } from "./metadata.ts";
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

interface GenerationContext {
  readonly store: WinMdStore;
  readonly targetNamespace: string;
  readonly siblingNamespaces: ReadonlySet<string>;
  readonly siblingEmittedClasses: ReadonlyMap<string, ReadonlySet<string>>;
  readonly siblingEmittedInterfaces: ReadonlyMap<string, ReadonlySet<string>>;
  /** Local struct/enum names inlined because they come from external namespaces not in `siblingNamespaces`. */
  readonly inlinedStructs: Map<string, WinRTStructDef>;
  readonly inlinedEnums: Map<string, WinRTEnumDef>;
  /** Cross-namespace imports from sibling files: `namespace -> alias`. */
  readonly siblingImports: Map<string, string>;
  /** All local class names defined in this file (for return wrapping). */
  readonly localClasses: ReadonlySet<string>;
  readonly localStructs: ReadonlySet<string>;
  readonly localEnums: ReadonlySet<string>;
  readonly localInterfaces: ReadonlySet<string>;
}

function aliasForNamespace(ns: string): string {
  return `ns_${ns.replace(/\./g, "_")}$`;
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
  if (ns === ctx.targetNamespace && ctx.localEnums.has(short)) return { ref: short, underlying };
  if (ctx.siblingNamespaces.has(ns)) {
    let alias = ctx.siblingImports.get(ns);
    if (!alias) {
      alias = aliasForNamespace(ns);
      ctx.siblingImports.set(ns, alias);
    }
    return { ref: `${alias}.${short}`, underlying };
  }
  if (def && def.kind === "enum") {
    if (!ctx.inlinedEnums.has(fullName)) ctx.inlinedEnums.set(fullName, def);
    return { ref: `${fullName.replace(/\./g, "_")}$`, underlying };
  }
  return { ref: "number", underlying };
}

function classRefExpr(ctx: GenerationContext, fullName: string): string | null {
  const ns = namespaceOf(fullName);
  const short = shortNameOf(fullName);
  if (ns === ctx.targetNamespace) return ctx.localClasses.has(short) ? short : null;
  if (ctx.siblingNamespaces.has(ns)) {
    const allowed = ctx.siblingEmittedClasses.get(ns);
    if (allowed && !allowed.has(short)) return null;
    const def = ctx.store.getType(fullName);
    if (def && def.kind === "class") {
      let alias = ctx.siblingImports.get(ns);
      if (!alias) {
        alias = aliasForNamespace(ns);
        ctx.siblingImports.set(ns, alias);
      }
      return `${alias}.${short}`;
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

function isWrappableVoidDelegate(def: { readonly guid: string | null; readonly invoke: WinRTMethod | null }): def is { readonly guid: string; readonly invoke: WinRTMethod } {
  if (!def.guid || !def.invoke) return false;
  if (def.invoke.returnType.kind !== "void") return false;
  if (def.invoke.params.length > 2) return false;
  return def.invoke.params.every((p) => !p.isArray && !p.isOut && !p.isByRef && p.type.kind !== "genericParam");
}

function directDelegateParamBinding(ctx: GenerationContext, type: WinRTTypeRef, rawVar: string): { readonly ts: string; readonly abi: string; readonly expr: string } {
  if (type.kind === "primitive") {
    switch (type.name) {
      case "Boolean":
        return { ts: "boolean", abi: "winrt$.ctypes.c_uint8", expr: `Boolean(${rawVar})` };
      case "String":
        return { ts: "string", abi: "winrt$.ctypes.c_void_p", expr: `winrt$.readHString(BigInt(${rawVar} ?? 0n))` };
      case "Single":
      case "Double":
      case "Int8":
      case "UInt8":
      case "Int16":
      case "UInt16":
      case "Int32":
      case "UInt32":
      case "Char":
        return { ts: "number", abi: primitiveCType(type.name), expr: `Number(${rawVar})` };
      case "Guid":
        return { ts: "winrt$.comtypes.GUID", abi: "winrt$.comtypes.GUID", expr: `${rawVar} instanceof winrt$.comtypes.GUID ? ${rawVar} : new winrt$.comtypes.GUID(${rawVar})` };
      default:
        return { ts: "bigint", abi: primitiveCType(type.name), expr: `BigInt(${rawVar} ?? 0n)` };
    }
  }
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (def?.kind === "enum") {
      const eRef = ensureEnumAvailable(ctx, def.fullName).ref;
      return { ts: eRef, abi: abiCTypeFor(ctx, type), expr: `Number(${rawVar}) as ${eRef}` };
    }
    if (def?.kind === "struct") {
      const sRef = ensureStructAvailable(ctx, def.fullName);
      return { ts: sRef, abi: sRef, expr: `${rawVar} instanceof ${sRef} ? ${rawVar} : ${sRef}.from_buffer_copy(${rawVar}._buffer)` };
    }
  }
  return { ts: "bigint", abi: "winrt$.ctypes.c_void_p", expr: `BigInt(${rawVar} ?? 0n)` };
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
        if (isWrappableVoidDelegate(def)) {
          const n = def.invoke.params.length;
          if (n === 0) return `(() => void) | winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null`;
          const names = n === 1 ? ["argAddr"] : ["senderAddr", "argsAddr"];
          const sigParams = def.invoke.params.map((p, idx) => `${names[idx]}: ${directDelegateParamBinding(ctx, p.type, `a${idx}$`).ts}`);
          return `((${sigParams.join(", ")}) => void) | winrt$.WinRTObject | winrt$.comtypes.COMPointer | bigint | null`;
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

interface MarshalledArg {
  readonly decls: readonly string[];
  readonly setup: readonly string[];
  readonly exprs: readonly string[];
  readonly cleanup: readonly string[];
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
          boxExpr = `(v$: ${sRef} | Partial<${sRef}Fields>) => { const s$ = v$ instanceof ${sRef} ? v$ : v$ instanceof winrt$.ctypes.Structure ? winrt$.WinRTStruct.cloneAs(${sRef}, v$) : new ${sRef}(v$); return winrt$.boxCustomReference(${JSON.stringify(refPiid)}, (out$) => winrt$.WinRTStruct.copyToOut(s$, out$)); }`;
        } else {
          boxExpr = `(v$: ${sRef} | Partial<${sRef}Fields>) => { const s$ = v$ instanceof ${sRef} ? v$ : v$ instanceof winrt$.ctypes.Structure ? winrt$.WinRTStruct.copyPlainAs(${sRef}, v$) : new ${sRef}(v$); return winrt$.boxCustomReference(${JSON.stringify(refPiid)}, (out$) => { if (!out$) throw new TypeError("IReference::get_Value requires a non-null output pointer"); winrt$.ctypes.memmove(out$, winrt$.ctypes.addressof(s$), ${sRef}.size); }); }`;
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
      cleanup: [`${rVar}?.owned?.Release();`],
    };
  }
  if (type.kind === "named") {
    const def = ctx.store.getType(type.fullName);
    if (def?.kind === "enum") return { decls: [], setup: [], exprs: [argVar], cleanup: [] };
    if (def?.kind === "struct") {
      const sRef = ensureStructAvailable(ctx, def.fullName);
      const sVar = `s_${argVar}$`;
      const cloneExpr = structHasHString(ctx, def)
        ? `winrt$.WinRTStruct.cloneAs(${sRef}, ${argVar})`
        : `winrt$.WinRTStruct.viewPlainAs(${sRef}, ${argVar})`;
      return {
        decls: [],
        setup: [`const ${sVar} = ${argVar} instanceof ${sRef} ? ${argVar} : ${argVar} instanceof winrt$.ctypes.Structure ? ${cloneExpr} : new ${sRef}(${argVar});`],
        exprs: [sVar],
        cleanup: [],
      };
    }
    if (def?.kind === "delegate") {
      if (isWrappableVoidDelegate(def)) {
        const dVar = `d_${argVar}$`;
        const qVar = `q_${argVar}$`;
        const bindings = def.invoke.params.map((p, idx) => directDelegateParamBinding(ctx, p.type, `a${idx}$`));
        const abiList = bindings.map((b) => b.abi).join(", ");
        const rawList = bindings.map((_, idx) => `a${idx}$: any`).join(", ");
        const callList = bindings.map((b) => b.expr).join(", ");
        const cbWrapper = `(${rawList}) => (${argVar} as (...args: any[]) => void)(${callList})`;
        return {
          decls: [
            `let ${dVar}: winrt$.comtypes.InterfacePointer<any> | null = null;`,
            `let ${qVar}: winrt$.MarshalledWinRTPointer | null = null;`,
          ],
          setup: [
            `if (typeof ${argVar} === "function") { ${dVar} = winrt$.createWinRTDelegate(${JSON.stringify(def.guid)}, [${abiList}], ${cbWrapper}); } else { ${qVar} = winrt$.queryWinRTArgPointer(${argVar}, ${JSON.stringify(def.guid)}); }`,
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
    const cRef = classRefExpr(ctx, type.fullName);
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

function emitStructDef(ctx: GenerationContext, def: WinRTStructDef, exportName: string, exported: boolean): string[] {
  const kw = exported ? "export " : "";
  const hstrFields = def.fields.filter((f) => f.type.kind === "primitive" && f.type.name === "String").map((f) => safeIdent(f.name));
  const hasAnyHstr = hstrFields.length > 0 || structHasHString(ctx, def);
  const baseCls = hasAnyHstr ? `winrt$.WinRTStruct<${exportName}Fields>` : "winrt$.ctypes.Structure";
  const lines: string[] = [];
  lines.push(`${kw}interface ${exportName}Fields {`);
  for (const field of def.fields) {
    lines.push(`  ${safeIdent(field.name)}: ${tsReturnType(ctx, field.type)};`);
  }
  lines.push(`}`);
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
  const kw = exported ? "export " : "";
  const lines: string[] = [];
  lines.push(`${kw}const ${exportName} = /* @__PURE__ */ Object.freeze({`);
  for (const member of def.members) {
    lines.push(`  ${safeIdent(member.name)}: ${member.value},`);
  }
  lines.push(`} as const);`);
  lines.push(`${kw}type ${exportName} = (typeof ${exportName})[keyof typeof ${exportName}];`);
  return lines;
}

function emitInterfaceDef(ctx: GenerationContext, def: WinRTInterfaceDef): string[] {
  if (!def.guid || def.genericParams.length > 0) return [];
  const lines: string[] = [];
  lines.push(`/** WinRT Interface ${def.fullName} (${def.guid}) */`);
  lines.push(`export const ${safeIdent(def.name)} = /* @__PURE__ */ winrt$.comtypes.COMInterface({`);
  lines.push(`  name: ${JSON.stringify(def.name)},`);
  lines.push(`  iid: ${JSON.stringify(def.guid)},`);
  lines.push(`  extends: winrt$.IInspectable,`);
  lines.push(`  methods: [`);
  const seenNames = new Set<string>();
  for (const m of def.methods) {
    let slotName = safeIdent(m.abiName);
    let suffix = 2;
    while (seenNames.has(slotName)) slotName = `${safeIdent(m.abiName)}_${suffix++}`;
    seenNames.add(slotName);
    const argTypes = abiMethodArgTypes(ctx, m);
    lines.push(`    winrt$.comtypes.STDMETHOD(winrt$.comtypes.HRESULT, ${JSON.stringify(slotName)}, [${argTypes.join(", ")}]),`);
  }
  lines.push(`  ],`);
  lines.push(`});`);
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
  if (ns === ctx.targetNamespace) return ctx.localInterfaces.has(def.name) ? { def, expr: short } : null;
  if (ctx.siblingNamespaces.has(ns)) {
    const allowed = ctx.siblingEmittedInterfaces.get(ns);
    if (allowed && !allowed.has(def.name)) return null;
    let alias = ctx.siblingImports.get(ns);
    if (!alias) {
      alias = aliasForNamespace(ns);
      ctx.siblingImports.set(ns, alias);
    }
    return { def, expr: `${alias}.${short}` };
  }
  return null;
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
      return {
        tsType: sRef,
        wrapLine: `const ${varName} = ${rawVar} instanceof ${sRef} ? ${rawVar} : ${rawVar} instanceof winrt$.ctypes.Structure ? ${sRef}.from_buffer_copy(${rawVar}._buffer) : new ${sRef}();`,
        cleanupLine: null,
      };
    }
    const cRef = classRefExpr(ctx, type.fullName);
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

function isSimpleOverrideMethod(method: WinRTMethod): boolean {
  if (method.returnType.kind !== "void") return false;
  if (method.isGetter || method.isSetter || method.isAddEvent || method.isRemoveEvent) return false;
  for (const p of method.params) {
    if (p.isArray || p.isOut || p.isByRef) return false;
    if (p.type.kind === "genericParam") return false;
  }
  return true;
}

interface EmittedClassSummary {
  readonly ident: string;
  readonly allCoveredIfaces: ReadonlySet<string>;
  readonly allOverridableHooks: ReadonlySet<string>;
  readonly allStaticSigs: ReadonlyMap<string, string>;
  readonly allInstanceSigs: ReadonlyMap<string, string>;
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
      const readerBody = `${elemOut.allocLines.join(" ")} winrt$.comtypes.sync(vec$).GetAt(idx$, ${elemOut.outArgExpr}); return (${elemOut.readExpr}) as ${elemTs};`;
      const syntheticParam: WinRTParam = { name: "val$", type: elem, isOut: false, isByRef: false, isArray: false };
      const m = marshalArg(ctx, syntheticParam, "val$");
      const writerBody = m.cleanup.length > 0 ? `${m.decls.join(" ")} try { ${m.setup.join(" ")} invoke$(${m.exprs[0]}); } finally { ${m.cleanup.join(" ")} }` : `${m.setup.join(" ")} invoke$(${m.exprs[0]});`;

      if (canAddMethod("asVector")) {
        emittedInstance.add("asVector");
        const retType = `winrt$.WinRTVector<${elemTs}, ${elemInTs}>`;
        instanceSigs.set("asVector", `fn:()=>${retType}`);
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
      const vecMethods: ReadonlyArray<readonly [string, string, string, string]> = [
        ["getAt", "index: number", elemTs, "return vec$.getAt(index);"],
        ["setAt", `index: number, value: ${elemInTs}`, "void", "vec$.setAt(index, value);"],
        ["insertAt", `index: number, value: ${elemInTs}`, "void", "vec$.insertAt(index, value);"],
        ["append", `value: ${elemInTs}`, "void", "vec$.append(value);"],
        ["removeAt", "index: number", "void", "vec$.removeAt(index);"],
        ["removeAtEnd", "", "void", "vec$.removeAtEnd();"],
        ["clear", "", "void", "vec$.clear();"],
        ["toArray", "", `${elemTs}[]`, "return vec$.toArray();"],
      ];
      for (const [mName, params, ret, body] of vecMethods) {
        if (!canAddMethod(mName)) continue;
        emittedInstance.add(mName);
        instanceSigs.set(mName, `fn:(${params})=>${ret}`);
        lines.push(`  ${mName}(${params}): ${ret} {`);
        lines.push(`    using vec$ = this.asVector();`);
        lines.push(`    ${body}`);
        lines.push(`  }`);
      }
      if (!emittedInstance.has("[Symbol.iterator]")) {
        emittedInstance.add("[Symbol.iterator]");
        instanceSigs.set("[Symbol.iterator]", `fn:()=>IterableIterator<${elemTs}>`);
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
        instanceSigs.set("getAt", `fn:(index: number)=>${elemTs}`);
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
        instanceSigs.set("toArray", `fn:()=>${elemTs}[]`);
        lines.push(`  toArray(): ${elemTs}[] {`);
        lines.push(`    const q$ = winrt$.queryWinRTArgPointer(this, ${JSON.stringify(viewPiid)});`);
        lines.push(`    const ptr$ = q$.owned ? q$.owned.detach() : (this.raw.AddRef(), q$.ptr);`);
        lines.push(`    return winrt$.readVectorView(ptr$, (view$, idx$) => { ${readerBody} });`);
        lines.push(`  }`);
      }
      if (!emittedInstance.has("[Symbol.iterator]")) {
        emittedInstance.add("[Symbol.iterator]");
        instanceSigs.set("[Symbol.iterator]", `fn:()=>IterableIterator<${elemTs}>`);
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
        instanceSigs.set("asMap", `fn:()=>${mapRetTs}`);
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
      const mapMethods: ReadonlyArray<readonly [string, string, string, string]> = [
        ["hasKey", `key: ${keyInTs}`, "boolean", "return map$.hasKey(key);"],
        ["lookup", `key: ${keyInTs}`, valTs, "return map$.lookup(key);"],
        ["insert", `key: ${keyInTs}, value: ${valInTs}`, "boolean", "return map$.insert(key, value);"],
        ["remove", `key: ${keyInTs}`, "void", "map$.remove(key);"],
        ["clear", "", "void", "map$.clear();"],
        ["toMap", "", `Map<${keyTs}, ${valTs}>`, "return map$.toMap();"],
      ];
      for (const [mName, params, ret, body] of mapMethods) {
        if (!canAddMethod(mName)) continue;
        emittedInstance.add(mName);
        instanceSigs.set(mName, `fn:(${params})=>${ret}`);
        lines.push(`  ${mName}(${params}): ${ret} {`);
        lines.push(`    using map$ = this.asMap();`);
        lines.push(`    ${body}`);
        lines.push(`  }`);
      }
      if (!emittedInstance.has("[Symbol.iterator]")) {
        emittedInstance.add("[Symbol.iterator]");
        instanceSigs.set("[Symbol.iterator]", `fn:()=>IterableIterator<[${keyTs}, ${valTs}]>`);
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
      const keyReader = `${keyOut.allocLines.join(" ")} winrt$.comtypes.sync(pair$).get_Key(${keyOut.outArgExpr}); return (${keyOut.readExpr}) as ${keyTs};`;
      const valReader = `${valOut.allocLines.join(" ")} winrt$.comtypes.sync(pair$).get_Value(${valOut.outArgExpr}); return ${valOut.readExpr};`;

      if (canAddMethod("toMap")) {
        emittedInstance.add("toMap");
        instanceSigs.set("toMap", `fn:()=>Map<${keyTs}, ${valTs}>`);
        lines.push(`  toMap(): Map<${keyTs}, ${valTs}> {`);
        lines.push(`    this.raw.AddRef();`);
        lines.push(`    return winrt$.readMapView(this.raw.address, ${JSON.stringify(iterPiid)}, (pair$) => { ${keyReader} }, (pair$) => { ${valReader} });`);
        lines.push(`  }`);
      }
      if (!emittedInstance.has("[Symbol.iterator]")) {
        emittedInstance.add("[Symbol.iterator]");
        instanceSigs.set("[Symbol.iterator]", `fn:()=>IterableIterator<[${keyTs}, ${valTs}]>`);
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
        const readerBody = `${elemOut.allocLines.join(" ")} winrt$.comtypes.sync(iter$).get_Current(${elemOut.outArgExpr}); return (${elemOut.readExpr}) as ${elemTs};`;

        if (canAddMethod("toArray")) {
          emittedInstance.add("toArray");
          instanceSigs.set("toArray", `fn:()=>${elemTs}[]`);
          lines.push(`  toArray(): ${elemTs}[] {`);
          lines.push(`    const q$ = winrt$.queryWinRTArgPointer(this, ${JSON.stringify(itPiid)});`);
          lines.push(`    const ptr$ = q$.owned ? q$.owned.detach() : (this.raw.AddRef(), q$.ptr);`);
          lines.push(`    return winrt$.readIterable(ptr$, (iter$) => { ${readerBody} });`);
          lines.push(`  }`);
        }
        if (!emittedInstance.has("[Symbol.iterator]")) {
          emittedInstance.add("[Symbol.iterator]");
          instanceSigs.set("[Symbol.iterator]", `fn:()=>IterableIterator<${elemTs}>`);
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
  while (anc) {
    const b = store.getType(anc);
    if (!b || b.kind !== "class") break;
    if (b.namespace === namespace && byName.has(b.name)) return byName.get(b.name)!;
    anc = b.baseClass;
  }
  return null;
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

function emitClassDef(ctx: GenerationContext, cls: WinRTClassDef, localByName: ReadonlyMap<string, WinRTClassDef>, emittedSummaries: Map<string, EmittedClassSummary>): string[] {
  const defaultIfaceInfo = cls.defaultInterface?.kind === "named" ? resolveInterfaceExpr(ctx, cls.defaultInterface.fullName) : null;
  const defaultIfaceExpr = defaultIfaceInfo ? defaultIfaceInfo.expr : "winrt$.IInspectable";
  const clsIdent = safeIdent(cls.name);

  // Determine whether this class has a public 0-arg composable factory (`create()` + `createComposed(outer)`).
  let hasZeroArgComposable = false;
  for (const factoryFullName of cls.composableFactories) {
    const info = resolveInterfaceExpr(ctx, factoryFullName);
    if (!info) continue;
    for (const method of info.def.methods) {
      if (method.params.length === 2 && method.returnType.kind !== "void" && method.abiName === "CreateInstance") {
        hasZeroArgComposable = true;
        break;
      }
    }
    if (hasZeroArgComposable) break;
  }

  // Collect overridable interfaces (`[OverridableAttribute]`) across this class and its ancestors
  // (including abstract composable base classes like `Control` / `FrameworkElement` / `UIElement`
  // whose public 0-arg composable factory lives on concrete subclasses).
  const overridableIfaceNames = new Set<string>();
  const resolvedOverrides: Array<{
    readonly expr: string;
    readonly methods: Array<{ readonly slot: string; readonly jsName: string; readonly method: WinRTMethod }>;
  }> = [];
  {
    const collectOverridables = (refs: readonly WinRTTypeRef[]) => {
      for (const ref of refs) {
        if (ref.kind !== "named" || overridableIfaceNames.has(ref.fullName)) continue;
        overridableIfaceNames.add(ref.fullName);
        const info = resolveInterfaceExpr(ctx, ref.fullName);
        if (!info) continue;
        const slotNames = uniqueSlotNames(info.def.methods);
        const methods: Array<{ readonly slot: string; readonly jsName: string; readonly method: WinRTMethod }> = [];
        info.def.methods.forEach((method, idx) => {
          if (!isSimpleOverrideMethod(method)) return;
          methods.push({ slot: slotNames[idx], jsName: toCamelCase(method.abiName), method });
        });
        if (methods.length > 0) resolvedOverrides.push({ expr: info.expr, methods });
      }
    };
    collectOverridables(cls.overridableInterfaces);
    let anc = cls.baseClass;
    while (anc) {
      const b = ctx.store.getType(anc);
      if (!b || b.kind !== "class") break;
      collectOverridables(b.overridableInterfaces);
      anc = b.baseClass;
    }
  }

  // Build static members first so we can verify TS static-side compatibility (`TS2417`) against any candidate local base.
  const staticLines: string[] = [];
  const emittedStatic = new Set<string>(["className", "defaultInterface", "fromAddress", "prototype", "length", "name"]);
  const ownStaticSigs = new Map<string, string>();

  // Default constructor (`RoActivateInstance`).
  if (cls.hasDefaultConstructor && !emittedStatic.has("create")) {
    emittedStatic.add("create");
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
      const createSig =
        paramList === "" && jsName === "create"
          ? returnTs === clsIdent
            ? "covariant:create0:nonnull"
            : returnTs === `${clsIdent} | null`
              ? "covariant:create0:nullable"
              : `fn:()=>${returnTs}`
          : `fn:(${paramList})=>${returnTs}`;
      ownStaticSigs.set(jsName, createSig);
      staticLines.push(`  static ${jsName}(${paramList}): ${returnTs} {`);
      staticLines.push(`    using factory$ = winrt$.getActivationFactory(${clsIdent}.className, ${info.expr});`);
      for (const b of emitMemberBody(ctx, "factory$", slotNames[idx], method, argNames, asyncOptName)) {
        staticLines.push(`    ${b}`);
      }
      staticLines.push(`  }`);
    });
  }

  // Composable factory interfaces (`[Composable(IFactory, Public, ...)]`).
  for (const factoryFullName of cls.composableFactories) {
    const info = resolveInterfaceExpr(ctx, factoryFullName);
    if (!info) continue;
    const slotNames = uniqueSlotNames(info.def.methods);
    info.def.methods.forEach((method, idx) => {
      if (method.params.length < 2 || method.returnType.kind === "void") return;
      const userParams = method.params.slice(0, -2);
      const syntheticMethod: WinRTMethod = { ...method, params: userParams };
      if (!isWrappableMethod(ctx, syntheticMethod)) return;
      const jsName = method.abiName === "CreateInstance" && userParams.length === 0 ? "create" : toCamelCase(method.abiName);
      if (emittedStatic.has(jsName)) return;
      emittedStatic.add(jsName);
      const { argNames, paramList, returnTs } = methodSignatureParams(ctx, syntheticMethod);
      const createSig =
        jsName === "create" && userParams.length === 0
          ? returnTs === clsIdent
            ? "covariant:create0:nonnull"
            : returnTs === `${clsIdent} | null`
              ? "covariant:create0:nullable"
              : `fn:()=>${returnTs}`
          : `fn:(${paramList})=>${returnTs}`;
      ownStaticSigs.set(jsName, createSig);
      const marshalled = userParams.map((p, i) => marshalArg(ctx, p, argNames[i]));
      const callArgs = [...marshalled.flatMap((m) => m.exprs), "0n", "winrt$.ctypes.byref(inner$)"];
      const alloc = allocateOutValue(ctx, method.returnType);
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

      const composedName = jsName === "create" ? "createComposed" : `${jsName}Composed`;
      if (!emittedStatic.has(composedName)) {
        emittedStatic.add(composedName);
        const composedParams = paramList ? `outer$: bigint, ${paramList}` : `outer$: bigint`;
        const composedSig =
          composedName === "createComposed" && userParams.length === 0
            ? returnTs === clsIdent
              ? "covariant:createComposed0:nonnull"
              : returnTs === `${clsIdent} | null`
                ? "covariant:createComposed0:nullable"
                : `fn:(${composedParams})=>{instance:${returnTs}}`
            : `fn:(${composedParams})=>{instance:${returnTs}}`;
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
        ownStaticSigs.set(propName, `get:${retTs}`);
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
      ownStaticSigs.set(jsName, `fn:(${paramList})=>${returnTs}`);
      staticLines.push(`  static ${jsName}(${paramList}): ${returnTs} {`);
      staticLines.push(`    using statics$ = winrt$.getActivationFactory(${clsIdent}.className, ${info.expr});`);
      for (const b of emitMemberBody(ctx, "statics$", slotNames[idx], method, argNames, asyncOptName)) {
        staticLines.push(`    ${b}`);
      }
      staticLines.push(`  }`);
    });
  }

  // Collect all interfaces (both named and generic collection interfaces) in inheritance priority order.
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
  let ancestorName = cls.baseClass;
  while (ancestorName) {
    const baseDef = ctx.store.getType(ancestorName);
    if (!baseDef || baseDef.kind !== "class") break;
    addIface(baseDef.defaultInterface);
    for (const iface of baseDef.interfaces) addIface(iface);
    ancestorName = baseDef.baseClass;
  }

  // Attempt nearest-local-ancestor TS class inheritance (`class Derived extends LocalBase`),
  // verifying both static (`TS2417`) and delta-instance (`TS2416`) compatibility.
  const isStaticSigCompatible = (baseSig: string, derivedSig: string): boolean => {
    if (baseSig === derivedSig) return true;
    if (baseSig === "covariant:create0:nullable" && derivedSig === "covariant:create0:nonnull") return true;
    if (baseSig === "covariant:createComposed0:nullable" && derivedSig === "covariant:createComposed0:nonnull") return true;
    return false;
  };
  const candidateLocalBase = findNearestLocalBase(ctx.store, ctx.targetNamespace, cls, localByName);
  let baseSummary = candidateLocalBase ? (emittedSummaries.get(candidateLocalBase.name) ?? null) : null;
  if (baseSummary) {
    for (const [sName, sSig] of ownStaticSigs) {
      const baseSig = baseSummary.allStaticSigs.get(sName);
      if (baseSig !== undefined && !isStaticSigCompatible(baseSig, sSig)) {
        baseSummary = null;
        break;
      }
    }
  }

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

    // Emit typed overridable hooks not already defined on `activeBase`.
    for (const ov of resolvedOverrides) {
      for (const m of ov.methods) {
        if (emittedInstance.has(m.jsName) || overridableHooks.has(m.jsName)) continue;
        const paramSigs = m.method.params.map((p, i) => {
          const info = marshalCallbackParam(ctx, p.type, `a${i}$`, `p${i}$`);
          return `_${safeIdent(p.name || `arg${i}`)}: ${info.tsType}`;
        });
        const sig = `fn:(${paramSigs.map((s) => s.slice(s.indexOf(": ") + 2)).join(",")})=>void`;
        if (activeBase && activeBase.allInstanceSigs.has(m.jsName) && activeBase.allInstanceSigs.get(m.jsName) !== sig) {
          return { ok: false, instanceLines: [], coveredIfaces, overridableHooks, instanceSigs };
        }
        emittedInstance.add(m.jsName);
        overridableHooks.add(m.jsName);
        instanceSigs.set(m.jsName, sig);
        instanceLines.push(`  ${m.jsName}(${paramSigs.join(", ")}): void {}`);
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
            if (dDef?.kind === "delegate" && isWrappableVoidDelegate(dDef)) {
              handlerIid = dDef.guid;
              eventParamTypes = dDef.invoke.params.map((p) => p.type);
            }
          }

          if (!handlerIid) return;
          const arity = eventParamTypes.length as 0 | 1 | 2;
          const paramNames = arity === 0 ? [] : arity === 1 ? ["arg"] : ["sender", "args"];
          const mappedParams = eventParamTypes.map((t, i) => marshalCallbackParam(ctx, t, `a${i}$`, `p${i}$`));
          const cbSig = `(${mappedParams.map((p, i) => `${paramNames[i]}: ${p.tsType}`).join(", ")}) => void`;
          const evSig = `ev:${cbSig}`;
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
          const prevSet = instanceSigs.get(propName)?.split("|set:")[1] ?? "";
          instanceSigs.set(propName, `get:${retTs}|set:${prevSet}`);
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
          const prevGet = instanceSigs.get(propName)?.startsWith("get:") ? instanceSigs.get(propName)!.split("|set:")[0].slice(4) : "";
          instanceSigs.set(propName, `get:${prevGet}|set:${pTs}`);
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
        const fnSig = `fn:(${paramList})=>${returnTs}`;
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

    // Seed `emittedInstance`/`emittedGetters`/`emittedSetters` with inherited names before emitting generic collection helpers so collection methods never collide with inherited base members.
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

  let built = buildInstanceMembers(baseSummary);
  if (!built.ok && baseSummary !== null) {
    baseSummary = null;
    built = buildInstanceMembers(null);
  }

  const extendsExpr = baseSummary ? baseSummary.ident : "winrt$.WinRTObject";
  const allStaticSigs = new Map<string, string>(baseSummary ? baseSummary.allStaticSigs : []);
  for (const [k, v] of ownStaticSigs) allStaticSigs.set(k, v);

  emittedSummaries.set(cls.name, {
    ident: clsIdent,
    allCoveredIfaces: built.coveredIfaces,
    allOverridableHooks: built.overridableHooks,
    allStaticSigs,
    allInstanceSigs: built.instanceSigs,
  });

  const lines: string[] = [];
  lines.push(`/** WinRT RuntimeClass ${cls.fullName} */`);
  lines.push(`export class ${clsIdent} extends ${extendsExpr} {`);
  lines.push(`  static readonly className: string = ${JSON.stringify(cls.fullName)};`);
  lines.push(`  static get defaultInterface(): winrt$.comtypes.InterfaceDef<any> { return ${defaultIfaceExpr}; }`);

  // Ergonomic constructor: `new MyClass()` or `class Sub extends MyClass { constructor() { super({ delegates }); } }`.
  if (hasZeroArgComposable) {
    lines.push(`  constructor(pointerOrOptions?: winrt$.comtypes.COMPointer | winrt$.WinRTSubclassOptions, aggregate$?: Disposable | null) {`);
    lines.push(`    if (pointerOrOptions instanceof winrt$.comtypes.COMPointer) {`);
    lines.push(`      super(pointerOrOptions, aggregate$);`);
    lines.push(`      return;`);
    lines.push(`    }`);
    lines.push(`    if (new.target === ${clsIdent}) {`);
    lines.push(`      const created$ = ${clsIdent}.create();`);
    lines.push(`      if (!created$) throw new Error(${JSON.stringify(`${cls.name}.create() returned NULL`)});`);
    lines.push(`      super(created$.raw, aggregate$);`);
    lines.push(`      return;`);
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
        lines.push(`            {`);
        lines.push(`              slot: ${JSON.stringify(m.slot)},`);
        lines.push(`              jsName: ${JSON.stringify(m.jsName)},`);
        lines.push(`              invoke: (self$, ${rawVars.join(", ")}) => {`);
        for (const x of mapped) lines.push(`                ${x.wrapLine}`);
        if (cleanups.length > 0) {
          lines.push(`                try {`);
          lines.push(`                  self$.${m.jsName}(${pVars.join(", ")});`);
          lines.push(`                } finally {`);
          for (const c of cleanups) lines.push(`                  ${c}`);
          lines.push(`                }`);
        } else {
          lines.push(`                self$.${m.jsName}(${pVars.join(", ")});`);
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
    lines.push(`    super(pointer instanceof winrt$.comtypes.COMPointer ? pointer : winrt$.activateInstance(${clsIdent}.className, ${defaultIfaceExpr}), aggregate$);`);
    lines.push(`  }`);
  } else if (baseSummary) {
    lines.push(`  constructor(pointer: winrt$.comtypes.COMPointer, aggregate$?: Disposable | null) {`);
    lines.push(`    super(pointer, aggregate$);`);
    lines.push(`  }`);
  }

  lines.push(...staticLines);
  lines.push(...built.instanceLines);
  lines.push(`}`);
  return lines;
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
    while (anc) {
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
    let anc = cls.baseClass;
    while (anc) {
      const b = store.getType(anc);
      if (!b || b.kind !== "class") break;
      addRef(b.defaultInterface);
      for (const i of b.interfaces) addRef(i);
      for (const o of b.overridableInterfaces) addRef(o);
      anc = b.baseClass;
    }
  };
  for (const cls of classes) collectClassIfaces(cls);

  // Retain interfaces in `namespace` required by classes (or their base-class chains) emitted in sibling namespaces.
  if (siblingNamespaces) {
    for (const sibNs of siblingNamespaces) {
      if (sibNs === namespace) continue;
      const sibAllow = includeTypes?.[sibNs];
      const sibAllowSet = sibAllow ? new Set(sibAllow) : null;
      for (const t of store.getNamespace(sibNs)) {
        if (t.kind !== "class") continue;
        if (sibAllowSet && !sibAllowSet.has(t.name)) continue;
        collectClassIfaces(t);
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

/** Generate a strictly-typed TypeScript projection module for a single WinRT namespace. */
export function generateNamespaceModule(store: WinMdStore, namespace: string, options: GenerateOptions = {}): string {
  const types = store.getNamespace(namespace);
  if (types.length === 0) throw new Error(`WinRT namespace not found: "${namespace}"`);

  const importFrom = options.importFrom ?? "@node-ctypes/windows";
  const siblingNamespaces = options.siblingNamespaces ?? new Set<string>();
  const { enums, structs, interfaces, classes } = selectNamespaceTypes(store, namespace, options.includeTypes, siblingNamespaces);

  const siblingEmittedClasses = new Map<string, ReadonlySet<string>>();
  const siblingEmittedInterfaces = new Map<string, ReadonlySet<string>>();
  if (options.includeTypes) {
    for (const sibNs of siblingNamespaces) {
      if (sibNs === namespace || !options.includeTypes[sibNs]) continue;
      const sel = selectNamespaceTypes(store, sibNs, options.includeTypes, siblingNamespaces);
      siblingEmittedClasses.set(sibNs, new Set(sel.classes.map((c) => c.name)));
      siblingEmittedInterfaces.set(sibNs, new Set(sel.interfaces.map((i) => i.name)));
    }
  }

  const ctx: GenerationContext = {
    store,
    targetNamespace: namespace,
    siblingNamespaces,
    siblingEmittedClasses,
    siblingEmittedInterfaces,
    inlinedStructs: new Map(),
    inlinedEnums: new Map(),
    siblingImports: new Map(),
    localClasses: new Set(classes.map((c) => c.name)),
    localStructs: new Set(structs.map((s) => s.name)),
    localEnums: new Set(enums.map((e) => e.name)),
    localInterfaces: new Set(interfaces.map((i) => i.name)),
  };

  // Emit body sections first so `ctx.inlinedStructs`, `ctx.inlinedEnums`, and `ctx.siblingImports` are populated.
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
  const localClassMap = new Map(classes.map((c) => [c.name, c]));
  const emittedSummaries = new Map<string, EmittedClassSummary>();
  for (const cls of classes) {
    bodyBlocks.push(emitClassDef(ctx, cls, localClassMap, emittedSummaries).join("\n"));
  }

  // Emit any referenced external enums/structs inlined for standalone compilation.
  const inlinedBlocks: string[] = [];
  for (const [fullName, eDef] of ctx.inlinedEnums) {
    inlinedBlocks.push(emitEnumDef(eDef, `${fullName.replace(/\./g, "_")}$`, false).join("\n"));
  }
  // Topological order for nested inlined structs (innermost first).
  const emittedInlined = new Set<string>();
  const emitInlinedStruct = (fullName: string, sDef: WinRTStructDef) => {
    if (emittedInlined.has(fullName)) return;
    for (const f of sDef.fields) {
      if (f.type.kind === "named" && ctx.inlinedStructs.has(f.type.fullName)) {
        emitInlinedStruct(f.type.fullName, ctx.inlinedStructs.get(f.type.fullName)!);
      }
    }
    emittedInlined.add(fullName);
    inlinedBlocks.push(emitStructDef(ctx, sDef, `${fullName.replace(/\./g, "_")}$`, false).join("\n"));
  };
  for (const [fullName, sDef] of ctx.inlinedStructs) {
    emitInlinedStruct(fullName, sDef);
  }

  const header: string[] = [`// Generated by @node-ctypes/windows from WinRT metadata for namespace ${namespace}. Do not edit.`, `import { Buffer as NodeBuffer$ } from "node:buffer";`, `import * as winrt$ from ${JSON.stringify(importFrom)};`];

  for (const [sibNs, alias] of [...ctx.siblingImports.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    header.push(`import * as ${alias} from "./${sibNs}.ts";`);
  }

  return [...header, "", ...inlinedBlocks, ...bodyBlocks, ""].join("\n\n").replace(/\n{3,}/g, "\n\n");
}

const SAFE_NAMESPACE_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

/** Generate and write `.ts` projection files for one or more WinRT namespaces into `outDir`. */
export function writeNamespaceModules(store: WinMdStore, namespaces: readonly string[], outDir: string, options: Omit<GenerateOptions, "siblingNamespaces"> = {}): string[] {
  for (const ns of namespaces) {
    if (!SAFE_NAMESPACE_RE.test(ns)) {
      throw new Error(`Invalid WinRT namespace identifier: ${JSON.stringify(ns)}`);
    }
  }
  mkdirSync(outDir, { recursive: true });
  const siblingNamespaces = new Set(namespaces);
  const written: string[] = [];
  for (const ns of namespaces) {
    const code = generateNamespaceModule(store, ns, { ...options, siblingNamespaces });
    const filePath = join(outDir, `${ns}.ts`);
    writeFileSync(filePath, code, "utf8");
    written.push(filePath);
  }
  return written;
}
