import { BlobReader, decodeFieldSig, decodeMethodSig, Ecma335File, ElementType, readSigType, TableId } from "../ecma335/reader.ts";
import type { CodedIndex, CustomAttributeRow, ImplMapRow, SigType, TypeDefRow } from "../ecma335/reader.ts";
import { defaultWin32WinMdPath } from "./fetch.ts";

/** Target Windows CPU architecture for filtering `[SupportedArchitecture]` Win32 metadata. */
export type Win32Arch = "x64" | "arm64" | "x86";

/** `[SupportedArchitecture]` bitmask values in `Windows.Win32.winmd`. */
export const Win32ArchFlag = Object.freeze({
  None: 0,
  X86: 1,
  X64: 2,
  Arm64: 4,
  All: 7,
} as const);

/** Default `Win32Arch` matching the current Node.js process architecture. */
export function defaultWin32Arch(): Win32Arch {
  if (process.arch === "arm64") return "arm64";
  if (process.arch === "ia32") return "x86";
  return "x64";
}

function archToFlag(arch: Win32Arch): number {
  return arch === "arm64" ? Win32ArchFlag.Arm64 : arch === "x86" ? Win32ArchFlag.X86 : Win32ArchFlag.X64;
}

/** Resolved Win32 metadata type reference. */
export type Win32TypeRef =
  | { readonly kind: "void" }
  | { readonly kind: "primitive"; readonly name: "Boolean" | "Char" | "Int8" | "UInt8" | "Int16" | "UInt16" | "Int32" | "UInt32" | "Int64" | "UInt64" | "Single" | "Double" | "IntPtr" | "UIntPtr" | "Guid" }
  | { readonly kind: "ptr"; readonly inner: Win32TypeRef }
  | { readonly kind: "fixedArray"; readonly element: Win32TypeRef; readonly length: number }
  | { readonly kind: "named"; readonly fullName: string }
  | { readonly kind: "fnPtr" };

export interface Win32Param {
  readonly name: string;
  readonly type: Win32TypeRef;
  readonly isIn: boolean;
  readonly isOut: boolean;
  readonly isConst: boolean;
  readonly isOptional: boolean;
  readonly isRetVal: boolean;
  readonly isComOutPtr: boolean;
  /** True when the parameter carries `[NativeArrayInfo]` or `[MemorySize]` (caller-supplied C array/byte buffer). */
  readonly isBuffer: boolean;
}

export interface Win32FunctionDef {
  readonly kind: "function";
  readonly namespace: string;
  readonly name: string;
  readonly dll: string;
  readonly entryPoint: string;
  readonly callingConvention: "winapi" | "cdecl" | "stdcall" | "fastcall" | "thiscall";
  readonly setLastError: boolean;
  readonly returnType: Win32TypeRef;
  readonly params: readonly Win32Param[];
  readonly archMask: number;
}

export interface Win32ConstantDef {
  readonly kind: "constant";
  readonly namespace: string;
  readonly name: string;
  readonly type: Win32TypeRef;
  readonly value: number | bigint | string;
  readonly isGuid?: boolean;
  /** Present for composite `PROPERTYKEY` / `DEVPROPKEY` constants (`{fmtid}, pid`). */
  readonly propertyKey?: { readonly fmtid: string; readonly pid: number };
}

export interface Win32EnumDef {
  readonly kind: "enum";
  readonly namespace: string;
  readonly name: string;
  readonly fullName: string;
  readonly underlying: "Int8" | "UInt8" | "Int16" | "UInt16" | "Int32" | "UInt32" | "Int64" | "UInt64";
  readonly isFlags: boolean;
  readonly members: readonly { readonly name: string; readonly value: number | bigint }[];
}

export interface Win32TypedefDef {
  readonly kind: "typedef";
  readonly namespace: string;
  readonly name: string;
  readonly fullName: string;
  readonly underlying: Win32TypeRef;
  /** `"utf16"` for `PWSTR`/`BSTR`, `"ansi"` for `PSTR`, else `null`. */
  readonly stringKind: "utf16" | "ansi" | null;
  readonly isBool: boolean;
  readonly isHresult: boolean;
}

export interface Win32Bitfield {
  readonly name: string;
  readonly offset: number;
  readonly length: number;
}

export interface Win32StructField {
  readonly name: string;
  readonly type: Win32TypeRef;
  /** Explicit byte offset from `FieldLayout` table when `isExplicitLayout` is true. */
  readonly offset: number | null;
  /** Bitfield members attached via `[NativeBitfieldAttribute]` on this backing integer field. */
  readonly bitfields?: readonly Win32Bitfield[];
}

export interface Win32StructDef {
  readonly kind: "struct";
  readonly namespace: string;
  readonly name: string;
  readonly fullName: string;
  readonly isUnion: boolean;
  readonly isExplicitLayout: boolean;
  readonly packingSize: number;
  readonly classSize: number;
  readonly fields: readonly Win32StructField[];
  readonly nestedStructs: readonly Win32StructDef[];
  readonly archMask: number;
}

export interface Win32DelegateDef {
  readonly kind: "delegate";
  readonly namespace: string;
  readonly name: string;
  readonly fullName: string;
  readonly callingConvention: "winapi" | "cdecl";
  readonly returnType: Win32TypeRef;
  readonly params: readonly Win32Param[];
  readonly archMask: number;
}

export interface Win32ComMethod {
  readonly name: string;
  readonly returnType: Win32TypeRef;
  readonly params: readonly Win32Param[];
}

export interface Win32ComInterfaceDef {
  readonly kind: "interface";
  readonly namespace: string;
  readonly name: string;
  readonly fullName: string;
  readonly guid: string | null;
  readonly base: string | null;
  readonly methods: readonly Win32ComMethod[];
  readonly archMask: number;
}

export interface Win32CoClassDef {
  readonly kind: "coclass";
  readonly namespace: string;
  readonly name: string;
  readonly fullName: string;
  readonly guid: string;
}

export type Win32TypeDef = Win32EnumDef | Win32TypedefDef | Win32StructDef | Win32DelegateDef | Win32ComInterfaceDef | Win32CoClassDef;

export interface Win32NamespaceContent {
  readonly namespace: string;
  readonly functions: readonly Win32FunctionDef[];
  readonly constants: readonly Win32ConstantDef[];
  readonly enums: readonly Win32EnumDef[];
  readonly typedefs: readonly Win32TypedefDef[];
  readonly structs: readonly Win32StructDef[];
  readonly delegates: readonly Win32DelegateDef[];
  readonly interfaces: readonly Win32ComInterfaceDef[];
  readonly coclasses: readonly Win32CoClassDef[];
}

/** Result entry returned by {@link Win32MdStore.search}. */
export interface Win32SearchMatch {
  readonly namespace: string;
  readonly kind: "function" | "constant" | "struct" | "union" | "enum" | "enumMember" | "typedef" | "interface" | "coclass" | "delegate";
  readonly name: string;
  readonly fullName: string;
  readonly detail?: string;
}

const TYPE_SEMANTICS_INTERFACE = 0x00000020;
const TYPE_LAYOUT_MASK = 0x00000018;
const TYPE_LAYOUT_EXPLICIT = 0x00000010;
const FIELD_STATIC = 0x0010;
const FIELD_LITERAL = 0x0040;
const PARAM_FLAG_IN = 0x0001;
const PARAM_FLAG_OUT = 0x0002;
const IMPL_SUPPORTS_LAST_ERROR = 0x0040;
const IMPL_CALLCONV_MASK = 0x0700;

function decodeCallingConv(mappingFlags: number): Win32FunctionDef["callingConvention"] {
  switch (mappingFlags & IMPL_CALLCONV_MASK) {
    case 0x0200:
      return "cdecl";
    case 0x0300:
      return "stdcall";
    case 0x0400:
      return "thiscall";
    case 0x0500:
      return "fastcall";
    default:
      return "winapi";
  }
}

function keyOfCoded(token: CodedIndex): string {
  return `${token.table}:${token.row}`;
}

function formatGuidFromAttrBlob(blob: Buffer): string | null {
  if (blob.length < 18 || blob.readUInt16LE(0) !== 0x0001) return null;
  const a = blob.readUInt32LE(2).toString(16).padStart(8, "0");
  const b = blob.readUInt16LE(6).toString(16).padStart(4, "0");
  const c = blob.readUInt16LE(8).toString(16).padStart(4, "0");
  const d = blob.subarray(10, 12).toString("hex");
  const e = blob.subarray(12, 18).toString("hex");
  return `{${a}-${b}-${c}-${d}-${e}}`.toUpperCase();
}

function readConstantBlob(elemType: number, blob: Buffer): number | bigint | string | null {
  switch (elemType) {
    case ElementType.BOOLEAN:
      return blob.length >= 1 ? (blob[0] !== 0 ? 1 : 0) : 0;
    case ElementType.I1:
      return blob.length >= 1 ? blob.readInt8(0) : 0;
    case ElementType.U1:
      return blob.length >= 1 ? blob.readUInt8(0) : 0;
    case ElementType.I2:
      return blob.length >= 2 ? blob.readInt16LE(0) : 0;
    case ElementType.U2:
    case ElementType.CHAR:
      return blob.length >= 2 ? blob.readUInt16LE(0) : 0;
    case ElementType.I4:
      return blob.length >= 4 ? blob.readInt32LE(0) : 0;
    case ElementType.U4:
      return blob.length >= 4 ? blob.readUInt32LE(0) : 0;
    case ElementType.I8:
      return blob.length >= 8 ? blob.readBigInt64LE(0) : 0n;
    case ElementType.U8:
      return blob.length >= 8 ? blob.readBigUInt64LE(0) : 0n;
    case ElementType.R4:
      return blob.length >= 4 ? blob.readFloatLE(0) : 0;
    case ElementType.R8:
      return blob.length >= 8 ? blob.readDoubleLE(0) : 0;
    case ElementType.STRING:
      return blob.toString("utf16le");
    default:
      return null;
  }
}

function parseFirstStringAttr(blob: Buffer): string | null {
  if (blob.length < 3 || blob.readUInt16LE(0) !== 0x0001) return null;
  return new BlobReader(blob, 2).readSerString();
}

function parsePropertyKeyConstant(text: string): { readonly fmtid: string; readonly pid: number } | null {
  const m = /^\{\s*(-?\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\}\s*,\s*(\d+)\s*$/.exec(text.trim());
  if (!m) return null;
  const d1 = (Number(m[1]) >>> 0).toString(16).padStart(8, "0").toUpperCase();
  const d2 = (Number(m[2]) & 0xffff).toString(16).padStart(4, "0").toUpperCase();
  const d3 = (Number(m[3]) & 0xffff).toString(16).padStart(4, "0").toUpperCase();
  const hexByte = (s: string) => (Number(s) & 0xff).toString(16).padStart(2, "0").toUpperCase();
  const b01 = `${hexByte(m[4])}${hexByte(m[5])}`;
  const b27 = `${hexByte(m[6])}${hexByte(m[7])}${hexByte(m[8])}${hexByte(m[9])}${hexByte(m[10])}${hexByte(m[11])}`;
  return { fmtid: `{${d1}-${d2}-${d3}-${b01}-${b27}}`, pid: Number(m[12]) >>> 0 };
}

/**
 * Lazy, architecture-aware metadata store for Microsoft's `Windows.Win32.winmd`.
 *
 * Indexes TypeDef namespaces and nested classes upfront (~30 ms for the full
 * 24 MB `Windows.Win32.winmd`) and decodes individual namespaces, types, P/Invoke
 * functions, constants, and COM interfaces on demand.
 */
export class Win32MdStore {
  readonly file: Ecma335File;
  readonly arch: Win32Arch;
  readonly #archFlag: number;

  // Lightweight upfront indexes built in a single fast pass over TypeDef + NestedClass + ModuleRef.
  readonly #typeDefsByNamespace = new Map<string, number[]>();
  readonly #typeDefRowsByFullName = new Map<string, number[]>();
  readonly #enclosingByNested = new Map<number, number>();
  readonly #nestedByEnclosing = new Map<number, number[]>();
  readonly #fullNameByTypeDef = new Map<number, string>();
  readonly #moduleNames = new Map<number, string>();

  // Lazily populated lookup tables (built on first type/namespace decode).
  #tablesIndexed = false;
  readonly #implMapByMethod = new Map<number, ImplMapRow>();
  readonly #classLayoutByType = new Map<number, { readonly packingSize: number; readonly classSize: number }>();
  readonly #fieldLayoutByField = new Map<number, number>();
  readonly #constantByField = new Map<number, { readonly type: number; readonly value: Buffer }>();
  readonly #interfaceImplsByType = new Map<number, CodedIndex[]>();
  readonly #attrsByParent = new Map<string, CustomAttributeRow[]>();
  readonly #attrNameCache = new Map<number, string>();

  // Decoded caches.
  readonly #typeCache = new Map<string, Win32TypeDef | null>();
  readonly #namespaceCache = new Map<string, Win32NamespaceContent>();

  constructor(winmdPath?: string, arch: Win32Arch = defaultWin32Arch()) {
    const resolved = winmdPath ?? defaultWin32WinMdPath();
    if (!resolved) {
      throw new Error("Windows.Win32.winmd not found. Run `node-windows fetch-win32` or pass `--winmd <path>` (or set WIN32_METADATA_PATH).");
    }
    this.file = new Ecma335File(resolved);
    this.arch = arch;
    this.#archFlag = archToFlag(arch);

    const f = this.file;
    const modCount = f.rowCount(TableId.ModuleRef);
    for (let r = 1; r <= modCount; r++) {
      this.#moduleNames.set(r, f.getModuleRef(r).name);
    }

    const ncCount = f.rowCount(TableId.NestedClass);
    for (let r = 1; r <= ncCount; r++) {
      const nc = f.getNestedClass(r);
      this.#enclosingByNested.set(nc.nestedClass, nc.enclosingClass);
      let list = this.#nestedByEnclosing.get(nc.enclosingClass);
      if (!list) this.#nestedByEnclosing.set(nc.enclosingClass, (list = []));
      list.push(nc.nestedClass);
    }

    const tdCount = f.rowCount(TableId.TypeDef);
    const computeFullName = (row: number, depth = 0): string => {
      if (depth > 64) throw new RangeError("Cyclic NestedClass chain in Win32 metadata");
      const cached = this.#fullNameByTypeDef.get(row);
      if (cached !== undefined) return cached;
      const td = f.getTypeDef(row);
      const enclosing = this.#enclosingByNested.get(row);
      const full = enclosing !== undefined ? `${computeFullName(enclosing, depth + 1)}+${td.name}` : td.namespace ? `${td.namespace}.${td.name}` : td.name;
      this.#fullNameByTypeDef.set(row, full);
      return full;
    };

    for (let r = 1; r <= tdCount; r++) {
      const td = f.getTypeDef(r);
      if (td.name === "<Module>") continue;
      const full = computeFullName(r);
      let rows = this.#typeDefRowsByFullName.get(full);
      if (!rows) this.#typeDefRowsByFullName.set(full, (rows = []));
      rows.push(r);

      if (!this.#enclosingByNested.has(r) && td.namespace) {
        let nsList = this.#typeDefsByNamespace.get(td.namespace);
        if (!nsList) this.#typeDefsByNamespace.set(td.namespace, (nsList = []));
        nsList.push(r);
      }
    }
  }

  /** All sorted Win32 namespaces present in `Windows.Win32.winmd`. */
  listNamespaces(): string[] {
    return [...this.#typeDefsByNamespace.keys()].sort();
  }

  /** Quick count of top-level TypeDefs in a namespace (without full decode). */
  namespaceTypeCount(namespace: string): number {
    return this.#typeDefsByNamespace.get(namespace)?.length ?? 0;
  }

  #ensureTablesIndexed(): void {
    if (this.#tablesIndexed) return;
    this.#tablesIndexed = true;
    const f = this.file;

    const implMapCount = f.rowCount(TableId.ImplMap);
    for (let r = 1; r <= implMapCount; r++) {
      const im = f.getImplMap(r);
      if (im.memberForwarded.table === TableId.MethodDef) {
        this.#implMapByMethod.set(im.memberForwarded.row, im);
      }
    }

    const clCount = f.rowCount(TableId.ClassLayout);
    for (let r = 1; r <= clCount; r++) {
      const cl = f.getClassLayout(r);
      this.#classLayoutByType.set(cl.parent, { packingSize: cl.packingSize, classSize: cl.classSize });
    }

    const flCount = f.rowCount(TableId.FieldLayout);
    for (let r = 1; r <= flCount; r++) {
      const fl = f.getFieldLayout(r);
      this.#fieldLayoutByField.set(fl.field, fl.offset);
    }

    const constCount = f.rowCount(TableId.Constant);
    for (let r = 1; r <= constCount; r++) {
      const c = f.getConstant(r);
      if (c.parent.table === TableId.Field) {
        this.#constantByField.set(c.parent.row, { type: c.type, value: c.value });
      }
    }

    const iiCount = f.rowCount(TableId.InterfaceImpl);
    for (let r = 1; r <= iiCount; r++) {
      const ii = f.getInterfaceImpl(r);
      let list = this.#interfaceImplsByType.get(ii.classRow);
      if (!list) this.#interfaceImplsByType.set(ii.classRow, (list = []));
      list.push(ii.iface);
    }

    const caCount = f.rowCount(TableId.CustomAttribute);
    for (let r = 1; r <= caCount; r++) {
      const ca = f.getCustomAttribute(r);
      const key = keyOfCoded(ca.parent);
      let list = this.#attrsByParent.get(key);
      if (!list) this.#attrsByParent.set(key, (list = []));
      list.push(ca);
    }
  }

  #resolveTypeRefFullName(row: number, depth = 0): string {
    if (depth > 64) throw new RangeError("Cyclic TypeRef resolutionScope in Win32 metadata");
    const tr = this.file.getTypeRef(row);
    if (tr.resolutionScope.table === TableId.TypeRef) {
      return `${this.#resolveTypeRefFullName(tr.resolutionScope.row, depth + 1)}+${tr.name}`;
    }
    return tr.namespace ? `${tr.namespace}.${tr.name}` : tr.name;
  }

  #resolveTypeDefOrRefName(token: CodedIndex): string {
    if (token.row === 0) return "";
    if (token.table === TableId.TypeDef) return this.#fullNameByTypeDef.get(token.row) ?? "";
    if (token.table === TableId.TypeRef) return this.#resolveTypeRefFullName(token.row);
    return "";
  }

  #getAttrName(attr: CustomAttributeRow): string {
    if (attr.type.table !== TableId.MemberRef) return "";
    const cached = this.#attrNameCache.get(attr.type.row);
    if (cached !== undefined) return cached;
    const mr = this.file.getMemberRef(attr.type.row);
    const name = this.#resolveTypeDefOrRefName(mr.parent);
    this.#attrNameCache.set(attr.type.row, name);
    return name;
  }

  #archMaskFor(table: number, row: number, depth = 0): number {
    if (depth > 64) return Win32ArchFlag.All;
    const attrs = this.#attrsByParent.get(`${table}:${row}`);
    if (attrs) {
      for (const ca of attrs) {
        if (this.#getAttrName(ca) === "Windows.Win32.Foundation.Metadata.SupportedArchitectureAttribute" && ca.value.length >= 6) {
          return ca.value.readUInt32LE(2);
        }
      }
    }
    if (table === TableId.TypeDef) {
      const enclosing = this.#enclosingByNested.get(row);
      if (enclosing !== undefined) {
        return this.#archMaskFor(TableId.TypeDef, enclosing, depth + 1);
      }
    }
    return Win32ArchFlag.All;
  }

  #matchesArch(mask: number): boolean {
    return mask === 0 || (mask & this.#archFlag) !== 0;
  }

  #guidFor(table: number, row: number): string | null {
    const attrs = this.#attrsByParent.get(`${table}:${row}`);
    if (!attrs) return null;
    for (const ca of attrs) {
      if (this.#getAttrName(ca).endsWith(".GuidAttribute")) {
        return formatGuidFromAttrBlob(ca.value);
      }
    }
    return null;
  }

  #hasAttr(table: number, row: number, suffix: string): boolean {
    const attrs = this.#attrsByParent.get(`${table}:${row}`);
    if (!attrs) return false;
    return attrs.some((ca) => this.#getAttrName(ca).endsWith(suffix));
  }

  #resolveSigType(sig: SigType, depth = 0): Win32TypeRef {
    if (depth > 64) throw new RangeError("Cyclic or excessively nested Win32 TypeSpec signature");
    switch (sig.kind) {
      case "primitive":
        switch (sig.code) {
          case ElementType.VOID:
            return { kind: "void" };
          case ElementType.BOOLEAN:
            return { kind: "primitive", name: "Boolean" };
          case ElementType.CHAR:
            return { kind: "primitive", name: "Char" };
          case ElementType.I1:
            return { kind: "primitive", name: "Int8" };
          case ElementType.U1:
            return { kind: "primitive", name: "UInt8" };
          case ElementType.I2:
            return { kind: "primitive", name: "Int16" };
          case ElementType.U2:
            return { kind: "primitive", name: "UInt16" };
          case ElementType.I4:
            return { kind: "primitive", name: "Int32" };
          case ElementType.U4:
            return { kind: "primitive", name: "UInt32" };
          case ElementType.I8:
            return { kind: "primitive", name: "Int64" };
          case ElementType.U8:
            return { kind: "primitive", name: "UInt64" };
          case ElementType.R4:
            return { kind: "primitive", name: "Single" };
          case ElementType.R8:
            return { kind: "primitive", name: "Double" };
          case ElementType.I:
            return { kind: "primitive", name: "IntPtr" };
          case ElementType.U:
            return { kind: "primitive", name: "UIntPtr" };
          default:
            return { kind: "primitive", name: "IntPtr" };
        }
      case "type": {
        if (sig.token.table === TableId.TypeSpec) {
          const spec = this.file.getTypeSpec(sig.token.row);
          return this.#resolveSigType(readSigType(new BlobReader(spec.signature)), depth + 1);
        }
        const fullName = this.#resolveTypeDefOrRefName(sig.token);
        if (fullName === "System.Guid") return { kind: "primitive", name: "Guid" };
        return { kind: "named", fullName };
      }
      case "ptr":
      case "byRef":
        return { kind: "ptr", inner: this.#resolveSigType(sig.inner, depth + 1) };
      case "fixedArray":
        return {
          kind: "fixedArray",
          element: this.#resolveSigType(sig.element, depth + 1),
          length: sig.sizes.length > 0 ? sig.sizes.reduce((a, b) => a * b, 1) : 1,
        };
      case "szArray":
        return { kind: "ptr", inner: this.#resolveSigType(sig.element, depth + 1) };
      case "fnPtr":
        return { kind: "fnPtr" };
      case "genericInst":
      case "genericVar":
        return { kind: "primitive", name: "IntPtr" };
    }
  }

  #fieldRange(td: TypeDefRow): { readonly start: number; readonly end: number } {
    const tdCount = this.file.rowCount(TableId.TypeDef);
    const fieldCount = this.file.rowCount(TableId.Field);
    const end = td.row < tdCount ? this.file.getTypeDef(td.row + 1).fieldList : fieldCount + 1;
    return { start: td.fieldList, end };
  }

  #methodRange(td: TypeDefRow): { readonly start: number; readonly end: number } {
    const tdCount = this.file.rowCount(TableId.TypeDef);
    const methodCount = this.file.rowCount(TableId.MethodDef);
    const end = td.row < tdCount ? this.file.getTypeDef(td.row + 1).methodList : methodCount + 1;
    return { start: td.methodList, end };
  }

  #decodeMethodParams(mRow: number): { readonly returnType: Win32TypeRef; readonly params: Win32Param[] } {
    const f = this.file;
    const md = f.getMethodDef(mRow);
    const methodCount = f.rowCount(TableId.MethodDef);
    const paramCount = f.rowCount(TableId.Param);
    const nextParamRow = mRow < methodCount ? f.getMethodDef(mRow + 1).paramList : paramCount + 1;
    const decoded = decodeMethodSig(md.signature);

    const paramInfo = new Map<number, { readonly name: string; readonly flags: number; readonly row: number }>();
    for (let pRow = md.paramList; pRow < nextParamRow; pRow++) {
      const pr = f.getParam(pRow);
      paramInfo.set(pr.sequence, { name: pr.name, flags: pr.flags, row: pRow });
    }

    const params: Win32Param[] = decoded.params.map((sig, idx) => {
      const meta = paramInfo.get(idx + 1);
      const flags = meta?.flags ?? 0;
      const isConst = meta ? this.#hasAttr(TableId.Param, meta.row, ".ConstAttribute") : false;
      const isRetVal = meta ? this.#hasAttr(TableId.Param, meta.row, ".RetValAttribute") : false;
      const isComOutPtr = meta ? this.#hasAttr(TableId.Param, meta.row, ".ComOutPtrAttribute") : false;
      const isBuffer = meta ? this.#hasAttr(TableId.Param, meta.row, ".NativeArrayInfoAttribute") || this.#hasAttr(TableId.Param, meta.row, ".MemorySizeAttribute") : false;
      return {
        name: meta?.name || `arg${idx}`,
        type: this.#resolveSigType(sig),
        isIn: (flags & PARAM_FLAG_IN) !== 0,
        isOut: (flags & PARAM_FLAG_OUT) !== 0,
        isConst,
        isOptional: (flags & 0x0010) !== 0,
        isRetVal,
        isComOutPtr,
        isBuffer,
      };
    });

    return { returnType: this.#resolveSigType(decoded.returnType), params };
  }

  #decodeTypeDefRow(row: number): Win32TypeDef | null {
    const f = this.file;
    const td = f.getTypeDef(row);
    const fullName = this.#fullNameByTypeDef.get(row) ?? (td.namespace ? `${td.namespace}.${td.name}` : td.name);
    const archMask = this.#archMaskFor(TableId.TypeDef, row);
    const baseName = this.#resolveTypeDefOrRefName(td.extends);
    const { start: fStart, end: fEnd } = this.#fieldRange(td);
    const { start: mStart, end: mEnd } = this.#methodRange(td);

    // 1. Enum
    if (baseName === "System.Enum") {
      let underlying: Win32EnumDef["underlying"] = "Int32";
      const members: { readonly name: string; readonly value: number | bigint }[] = [];
      for (let fRow = fStart; fRow < fEnd; fRow++) {
        const fld = f.getField(fRow);
        if (fld.name === "value__") {
          const sig = decodeFieldSig(fld.signature);
          if (sig.kind === "primitive") {
            switch (sig.code) {
              case ElementType.I1:
                underlying = "Int8";
                break;
              case ElementType.U1:
                underlying = "UInt8";
                break;
              case ElementType.I2:
                underlying = "Int16";
                break;
              case ElementType.U2:
                underlying = "UInt16";
                break;
              case ElementType.U4:
                underlying = "UInt32";
                break;
              case ElementType.I8:
                underlying = "Int64";
                break;
              case ElementType.U8:
                underlying = "UInt64";
                break;
              default:
                underlying = "Int32";
            }
          }
          continue;
        }
        const c = this.#constantByField.get(fRow);
        if (c) {
          const val = readConstantBlob(c.type, c.value);
          if (typeof val === "number" || typeof val === "bigint") {
            members.push({ name: fld.name, value: val });
          }
        }
      }
      return {
        kind: "enum",
        namespace: td.namespace,
        name: td.name,
        fullName,
        underlying,
        isFlags: this.#hasAttr(TableId.TypeDef, row, ".FlagsAttribute"),
        members,
      };
    }

    // 2. Delegate (function pointer callback)
    if (baseName === "System.MulticastDelegate" || baseName === "System.Delegate") {
      let returnType: Win32TypeRef = { kind: "void" };
      let params: Win32Param[] = [];
      let callingConvention: "winapi" | "cdecl" = "winapi";
      const tdAttrs = this.#attrsByParent.get(`${TableId.TypeDef}:${row}`);
      if (tdAttrs) {
        for (const ca of tdAttrs) {
          if (this.#getAttrName(ca).endsWith(".UnmanagedFunctionPointerAttribute") && ca.value.length >= 6 && ca.value.readUInt16LE(0) === 0x0001) {
            if (ca.value.readInt32LE(2) === 2) callingConvention = "cdecl";
          }
        }
      }
      for (let mRow = mStart; mRow < mEnd; mRow++) {
        const md = f.getMethodDef(mRow);
        if (md.name === "Invoke") {
          const decoded = this.#decodeMethodParams(mRow);
          returnType = decoded.returnType;
          params = decoded.params;
          break;
        }
      }
      return { kind: "delegate", namespace: td.namespace, name: td.name, fullName, callingConvention, returnType, params, archMask };
    }

    // 3. COM Interface
    if ((td.flags & TYPE_SEMANTICS_INTERFACE) !== 0) {
      const guid = this.#guidFor(TableId.TypeDef, row);
      const impls = this.#interfaceImplsByType.get(row) ?? [];
      const base = impls.length > 0 ? this.#resolveTypeDefOrRefName(impls[0]) : null;
      const methods: Win32ComMethod[] = [];
      for (let mRow = mStart; mRow < mEnd; mRow++) {
        const md = f.getMethodDef(mRow);
        const decoded = this.#decodeMethodParams(mRow);
        methods.push({ name: md.name, returnType: decoded.returnType, params: decoded.params });
      }
      return { kind: "interface", namespace: td.namespace, name: td.name, fullName, guid, base, methods, archMask };
    }

    // 4. ValueType -> [NativeTypedef] or Struct / Union
    if (baseName === "System.ValueType") {
      const isNativeTypedef = this.#hasAttr(TableId.TypeDef, row, ".NativeTypedefAttribute");
      if (isNativeTypedef || fullName === "Windows.Win32.Foundation.PSTR" || fullName === "Windows.Win32.Foundation.PWSTR" || fullName === "Windows.Win32.Foundation.BOOL" || fullName === "Windows.Win32.Foundation.BOOLEAN") {
        let underlying: Win32TypeRef = { kind: "primitive", name: "IntPtr" };
        for (let fRow = fStart; fRow < fEnd; fRow++) {
          const fld = f.getField(fRow);
          if ((fld.flags & FIELD_STATIC) !== 0) continue;
          underlying = this.#resolveSigType(decodeFieldSig(fld.signature));
          break;
        }
        const stringKind: Win32TypedefDef["stringKind"] = fullName === "Windows.Win32.Foundation.PWSTR" || fullName === "Windows.Win32.Foundation.BSTR" ? "utf16" : fullName === "Windows.Win32.Foundation.PSTR" ? "ansi" : null;
        return {
          kind: "typedef",
          namespace: td.namespace,
          name: td.name,
          fullName,
          underlying,
          stringKind,
          isBool: fullName === "Windows.Win32.Foundation.BOOL" || fullName === "Windows.Win32.Foundation.BOOLEAN",
          isHresult: fullName === "Windows.Win32.Foundation.HRESULT",
        };
      }

      const isExplicitLayout = (td.flags & TYPE_LAYOUT_MASK) === TYPE_LAYOUT_EXPLICIT;
      const cl = this.#classLayoutByType.get(row);
      const fields: Win32StructField[] = [];
      for (let fRow = fStart; fRow < fEnd; fRow++) {
        const fld = f.getField(fRow);
        if ((fld.flags & (FIELD_STATIC | FIELD_LITERAL)) !== 0) continue;
        const offset = isExplicitLayout ? (this.#fieldLayoutByField.get(fRow) ?? 0) : null;
        const fieldAttrs = this.#attrsByParent.get(`${TableId.Field}:${fRow}`);
        let bitfields: Win32Bitfield[] | undefined;
        if (fieldAttrs) {
          for (const ca of fieldAttrs) {
            if (this.#getAttrName(ca).endsWith(".NativeBitfieldAttribute") && ca.value.length >= 19 && ca.value.readUInt16LE(0) === 0x0001) {
              const br = new BlobReader(ca.value, 2);
              const bfName = br.readSerString();
              const bfOffset = Number(br.readI64());
              const bfLen = Number(br.readI64());
              if (bfName && bfLen > 0) {
                (bitfields ??= []).push({ name: bfName, offset: bfOffset, length: bfLen });
              }
            }
          }
          if (bitfields) bitfields.sort((a, b) => a.offset - b.offset);
        }
        fields.push({ name: fld.name, type: this.#resolveSigType(decodeFieldSig(fld.signature)), offset, bitfields });
      }
      if (fields.length === 0) {
        const clsid = this.#guidFor(TableId.TypeDef, row);
        if (clsid) {
          return { kind: "coclass", namespace: td.namespace, name: td.name, fullName, guid: clsid };
        }
      }
      const isUnion = isExplicitLayout && fields.length > 0 && fields.every((fld) => fld.offset === 0);
      const nestedRows = this.#nestedByEnclosing.get(row) ?? [];
      const nestedStructs: Win32StructDef[] = [];
      for (const nRow of nestedRows) {
        const decoded = this.#decodeTypeDefRow(nRow);
        if (decoded?.kind === "struct" && this.#matchesArch(decoded.archMask)) {
          nestedStructs.push(decoded);
        }
      }
      return {
        kind: "struct",
        namespace: td.namespace,
        name: td.name,
        fullName,
        isUnion,
        isExplicitLayout,
        packingSize: cl?.packingSize ?? 0,
        classSize: cl?.classSize ?? 0,
        fields,
        nestedStructs,
        archMask,
      };
    }

    return null;
  }

  /** Look up any Win32 type (enum, typedef, struct, union, delegate, COM interface) by full name (including nested `"Outer+Inner"`). */
  getType(fullName: string): Win32TypeDef | undefined {
    const cached = this.#typeCache.get(fullName);
    if (cached !== undefined) return cached ?? undefined;
    this.#ensureTablesIndexed();
    const rows = this.#typeDefRowsByFullName.get(fullName);
    if (!rows || rows.length === 0) {
      this.#typeCache.set(fullName, null);
      return undefined;
    }
    // Select architecture-matching TypeDef when arch-specific variants exist.
    let chosen: Win32TypeDef | null = null;
    for (const r of rows) {
      const mask = this.#archMaskFor(TableId.TypeDef, r);
      if (!this.#matchesArch(mask)) continue;
      chosen = this.#decodeTypeDefRow(r);
      if (chosen) break;
    }
    if (!chosen && rows.length > 0) {
      chosen = this.#decodeTypeDefRow(rows[0]);
    }
    this.#typeCache.set(fullName, chosen);
    return chosen ?? undefined;
  }

  /** Decode all functions, constants, enums, typedefs, structs, delegates, and COM interfaces in `namespace`. */
  getNamespace(namespace: string): Win32NamespaceContent {
    const cached = this.#namespaceCache.get(namespace);
    if (cached) return cached;
    this.#ensureTablesIndexed();

    const rows = this.#typeDefsByNamespace.get(namespace) ?? [];
    const functions: Win32FunctionDef[] = [];
    const constants: Win32ConstantDef[] = [];
    const enums: Win32EnumDef[] = [];
    const typedefs: Win32TypedefDef[] = [];
    const structs: Win32StructDef[] = [];
    const delegates: Win32DelegateDef[] = [];
    const interfaces: Win32ComInterfaceDef[] = [];
    const coclasses: Win32CoClassDef[] = [];

    const seenTypeNames = new Set<string>();
    const seenFuncNames = new Set<string>();

    for (const row of rows) {
      const td = this.file.getTypeDef(row);
      const mask = this.#archMaskFor(TableId.TypeDef, row);
      if (!this.#matchesArch(mask)) continue;

      if (td.name === "Apis") {
        // 1. P/Invoke functions from Apis MethodDefs + ImplMap
        const { start: mStart, end: mEnd } = this.#methodRange(td);
        for (let mRow = mStart; mRow < mEnd; mRow++) {
          const mMask = this.#archMaskFor(TableId.MethodDef, mRow);
          if (!this.#matchesArch(mMask)) continue;
          const im = this.#implMapByMethod.get(mRow);
          if (!im) continue;
          const md = this.file.getMethodDef(mRow);
          if (seenFuncNames.has(md.name)) continue;
          seenFuncNames.add(md.name);
          const dll = this.#moduleNames.get(im.importScope) ?? "";
          if (!dll || dll.toUpperCase() === "FORCEINLINE") continue;
          const decoded = this.#decodeMethodParams(mRow);
          functions.push({
            kind: "function",
            namespace,
            name: md.name,
            dll,
            entryPoint: im.importName || md.name,
            callingConvention: decodeCallingConv(im.mappingFlags),
            setLastError: (im.mappingFlags & IMPL_SUPPORTS_LAST_ERROR) !== 0,
            returnType: decoded.returnType,
            params: decoded.params,
            archMask: mMask,
          });
        }

        // 2. Constants from Apis Fields (Constant table + GuidAttribute + ConstantAttribute)
        const { start: fStart, end: fEnd } = this.#fieldRange(td);
        for (let fRow = fStart; fRow < fEnd; fRow++) {
          const fld = this.file.getField(fRow);
          const fieldType = this.#resolveSigType(decodeFieldSig(fld.signature));

          const guid = this.#guidFor(TableId.Field, fRow);
          if (guid) {
            constants.push({ kind: "constant", namespace, name: fld.name, type: { kind: "primitive", name: "Guid" }, value: guid, isGuid: true });
            continue;
          }

          const c = this.#constantByField.get(fRow);
          if (c) {
            const val = readConstantBlob(c.type, c.value);
            if (val !== null) {
              constants.push({ kind: "constant", namespace, name: fld.name, type: fieldType, value: val });
              continue;
            }
          }

          const attrs = this.#attrsByParent.get(`${TableId.Field}:${fRow}`);
          if (attrs) {
            for (const ca of attrs) {
              if (this.#getAttrName(ca).endsWith(".ConstantAttribute")) {
                const text = parseFirstStringAttr(ca.value);
                if (text !== null) {
                  if (/^-?\d+$/.test(text.trim())) {
                    const n = BigInt(text.trim());
                    const fitsNum = n >= -2147483648n && n <= 4294967295n;
                    constants.push({ kind: "constant", namespace, name: fld.name, type: fieldType, value: fitsNum ? Number(n) : n });
                  } else {
                    const pkey = parsePropertyKeyConstant(text);
                    if (pkey) {
                      constants.push({ kind: "constant", namespace, name: fld.name, type: fieldType, value: `${pkey.fmtid}, ${pkey.pid}`, propertyKey: pkey });
                    }
                  }
                }
              }
            }
          }
        }
        continue;
      }

      if (seenTypeNames.has(td.name)) continue;
      const def = this.#decodeTypeDefRow(row);
      if (!def) continue;
      seenTypeNames.add(td.name);
      this.#typeCache.set(def.fullName, def);

      switch (def.kind) {
        case "enum":
          enums.push(def);
          break;
        case "typedef":
          typedefs.push(def);
          break;
        case "struct":
          structs.push(def);
          break;
        case "delegate":
          delegates.push(def);
          break;
        case "interface":
          interfaces.push(def);
          break;
        case "coclass":
          coclasses.push(def);
          break;
      }
    }

    const content: Win32NamespaceContent = { namespace, functions, constants, enums, typedefs, structs, delegates, interfaces, coclasses };
    this.#namespaceCache.set(namespace, content);
    return content;
  }

  /**
   * Fast symbol search across all Win32 namespaces in `Windows.Win32.winmd`
   * (functions, constants, structs, unions, enums, enum members, typedefs, COM
   * interfaces, coclasses, and delegates). Scans raw ECMA-335 string table names
   * first and decodes metadata only for matching rows.
   */
  search(query: string, options: { readonly namespaceFilter?: string; readonly includeMembers?: boolean; readonly limit?: number } = {}): Win32SearchMatch[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const limit = Math.max(0, options.limit ?? 200);
    if (limit === 0) return [];
    this.#ensureTablesIndexed();

    const nsFilter = options.namespaceFilter?.toLowerCase();
    const includeMembers = options.includeMembers ?? true;
    const isQualified = needle.includes(".");
    const f = this.file;

    const exact: Win32SearchMatch[] = [];
    const partial: Win32SearchMatch[] = [];
    const matchesNeedle = (shortLower: string, fullLower: string): { readonly matched: boolean; readonly isExact: boolean } => {
      if (shortLower.includes(needle)) return { matched: true, isExact: shortLower === needle };
      if (isQualified && fullLower.includes(needle)) return { matched: true, isExact: fullLower === needle };
      return { matched: false, isExact: false };
    };
    const push = (isExact: boolean, item: Win32SearchMatch) => {
      if (isExact) exact.push(item);
      else partial.push(item);
    };

    for (const ns of this.listNamespaces()) {
      if (nsFilter && !ns.toLowerCase().includes(nsFilter)) continue;
      const nsLower = ns.toLowerCase();
      const rows = this.#typeDefsByNamespace.get(ns) ?? [];
      const seenTypes = new Set<string>();
      const seenFuncs = new Set<string>();
      const seenConsts = new Set<string>();

      for (const row of rows) {
        if (!this.#matchesArch(this.#archMaskFor(TableId.TypeDef, row))) continue;
        const td = f.getTypeDef(row);
        if (td.name === "Apis") {
          const mRange = this.#methodRange(td);
          for (let mRow = mRange.start; mRow < mRange.end; mRow++) {
            const md = f.getMethodDef(mRow);
            if (seenFuncs.has(md.name)) continue;
            const mLower = md.name.toLowerCase();
            const mMatch = matchesNeedle(mLower, `${nsLower}.${mLower}`);
            if (!mMatch.matched) continue;
            if (!this.#matchesArch(this.#archMaskFor(TableId.MethodDef, mRow))) continue;
            const im = this.#implMapByMethod.get(mRow);
            if (!im) continue;
            const dll = this.#moduleNames.get(im.importScope) ?? "";
            if (!dll || dll.toUpperCase() === "FORCEINLINE") continue;
            seenFuncs.add(md.name);
            push(mMatch.isExact, {
              namespace: ns,
              kind: "function",
              name: md.name,
              fullName: `${ns}.${md.name}`,
              detail: `${dll}!${im.importName || md.name}`,
            });
          }

          const fRange = this.#fieldRange(td);
          for (let fRow = fRange.start; fRow < fRange.end; fRow++) {
            const fld = f.getField(fRow);
            if ((fld.flags & FIELD_STATIC) === 0 || seenConsts.has(fld.name)) continue;
            const cLower = fld.name.toLowerCase();
            const cMatch = matchesNeedle(cLower, `${nsLower}.${cLower}`);
            if (!cMatch.matched) continue;
            if (!this.#matchesArch(this.#archMaskFor(TableId.Field, fRow))) continue;
            let detail: string | undefined;
            if ((fld.flags & FIELD_LITERAL) !== 0) {
              const cRow = this.#constantByField.get(fRow);
              if (cRow) {
                const val = readConstantBlob(cRow.type, cRow.value);
                if (val !== null) detail = `= ${typeof val === "string" ? JSON.stringify(val) : String(val)}`;
              }
            } else {
              const guid = this.#guidFor(TableId.Field, fRow);
              if (guid) {
                detail = guid;
              } else {
                const attrs = this.#attrsByParent.get(`${TableId.Field}:${fRow}`);
                if (attrs) {
                  for (const ca of attrs) {
                    if (this.#getAttrName(ca).endsWith(".ConstantAttribute")) {
                      const txt = parseFirstStringAttr(ca.value);
                      if (txt !== null && (/^-?\d+$/.test(txt.trim()) || parsePropertyKeyConstant(txt) !== null)) {
                        detail = `= ${txt.trim()}`;
                      }
                    }
                  }
                }
              }
            }
            if (detail === undefined) continue;
            seenConsts.add(fld.name);
            push(cMatch.isExact, {
              namespace: ns,
              kind: "constant",
              name: fld.name,
              fullName: `${ns}.${fld.name}`,
              detail,
            });
          }
          continue;
        }

        if (seenTypes.has(td.name)) continue;
        const tLower = td.name.toLowerCase();
        const tMatch = matchesNeedle(tLower, `${nsLower}.${tLower}`);
        const isEnumTd = includeMembers && this.#resolveTypeDefOrRefName(td.extends) === "System.Enum";
        if (!tMatch.matched && !isEnumTd) continue;

        if (tMatch.matched) {
          const def = this.#decodeTypeDefRow(row);
          if (!def) continue;
          seenTypes.add(td.name);
          this.#typeCache.set(def.fullName, def);
          const kind: Win32SearchMatch["kind"] = def.kind === "struct" ? (def.isUnion ? "union" : "struct") : def.kind;
          const detail =
            def.kind === "interface"
              ? `${def.guid ?? ""} (${def.methods.length} methods)`.trim()
              : def.kind === "coclass"
                ? def.guid
                : def.kind === "struct"
                  ? `${def.fields.length} fields`
                  : def.kind === "enum"
                    ? `${def.members.length} values`
                    : undefined;
          push(tMatch.isExact, { namespace: ns, kind, name: def.name, fullName: def.fullName, detail });
          if (def.kind === "enum" && includeMembers) {
            for (const m of def.members) {
              const memLower = m.name.toLowerCase();
              const qualLower = `${tLower}.${memLower}`;
              const memMatch = matchesNeedle(memLower, `${nsLower}.${qualLower}`);
              if (memMatch.matched || (isQualified && qualLower.includes(needle))) {
                push(memMatch.isExact || qualLower === needle, {
                  namespace: ns,
                  kind: "enumMember",
                  name: `${def.name}.${m.name}`,
                  fullName: `${def.fullName}.${m.name}`,
                  detail: `= ${String(m.value)}`,
                });
              }
            }
          }
        } else if (isEnumTd) {
          const fRange = this.#fieldRange(td);
          for (let fRow = fRange.start; fRow < fRange.end; fRow++) {
            const fld = f.getField(fRow);
            if ((fld.flags & FIELD_LITERAL) === 0) continue;
            const memLower = fld.name.toLowerCase();
            const qualLower = `${tLower}.${memLower}`;
            const memMatch = matchesNeedle(memLower, `${nsLower}.${qualLower}`);
            if (!memMatch.matched && !(isQualified && qualLower.includes(needle))) continue;
            const cRow = this.#constantByField.get(fRow);
            const val = cRow ? readConstantBlob(cRow.type, cRow.value) : null;
            push(memMatch.isExact || qualLower === needle, {
              namespace: ns,
              kind: "enumMember",
              name: `${td.name}.${fld.name}`,
              fullName: `${ns}.${td.name}.${fld.name}`,
              detail: val !== null ? `= ${String(val)}` : undefined,
            });
          }
        }
      }
    }

    return [...exact, ...partial].slice(0, limit);
  }
}
