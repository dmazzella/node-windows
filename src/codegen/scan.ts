import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, normalize, resolve } from "node:path";

export interface ScanProjectOptions {
  /** Additional directories to exclude from scanning (resolved automatically). */
  readonly excludeDirs?: readonly string[];
  /**
   * Allowed top-level namespace prefixes for WinRT modules when `winrtStore` is not provided
   * (default `["Windows.", "Microsoft."]`). Ignored when `winrtStore` is provided or `allowCustomNamespaces` is `true`.
   */
  readonly namespacePrefixes?: readonly string[];
  /** Accept any PascalCase dotted relative import (`Foo.Bar`) as a WinRT namespace when `winrtStore` is not provided. */
  readonly allowCustomNamespaces?: boolean;
  /** Optional loaded `WinMdStore` used to validate discovered WinRT namespaces against `.winmd` metadata. */
  readonly winrtStore?: { getNamespace(ns: string): readonly unknown[] };
  /** Optional loaded `Win32MdStore` used to validate discovered Win32 namespaces against `Windows.Win32.winmd`. */
  readonly win32Store?: { listNamespaces(): readonly string[] };
}

export interface ScannedProjectImports {
  /** Sorted list of discovered WinRT namespaces (excluding `Windows.Win32.*`). */
  readonly winrtNamespaces: readonly string[];
  /** Per-namespace imported symbols for WinRT namespaces (omits namespaces imported via unbounded wildcard). */
  readonly winrtIncludeTypes: Readonly<Record<string, readonly string[]>>;
  /** Unique resolved target directories inferred from relative WinRT import specifiers. */
  readonly winrtDirs: readonly string[];
  /** Sorted list of discovered `Windows.Win32.*` namespaces. */
  readonly win32Namespaces: readonly string[];
  /** Per-namespace imported symbols for Win32 namespaces (omits namespaces imported via unbounded wildcard). */
  readonly win32IncludeTypes: Readonly<Record<string, readonly string[]>>;
  /** Unique resolved target directories inferred from relative Win32 import specifiers. */
  readonly win32Dirs: readonly string[];
  /** Number of user source files scanned. */
  readonly filesScanned: number;
}

const DEFAULT_IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  ".cache",
  ".scratch",
  ".winrt-gen",
  "release",
]);

const SOURCE_FILE_RE = /\.(?:[mc]?[tj]s|[tj]sx)$/i;
const DECLARATION_FILE_RE = /\.d\.[mc]?ts$/i;
const MODULE_EXT_RE = /(?:\.d\.[mc]?ts|\.[mc]?[tj]s|\.[tj]sx)$/i;
const PASCAL_DOTTED_NS_RE = /^[A-Z][A-Za-z0-9_]*(?:\.[A-Z][A-Za-z0-9_]*)+$/;

const REGEX_PREFIX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "delete",
  "void",
  "typeof",
  "instanceof",
  "in",
  "of",
  "yield",
  "await",
  "else",
  "do",
  "export",
  "default",
]);

interface Token {
  readonly kind: "ident" | "string" | "punct";
  readonly value: string;
  readonly isMemberAccess?: boolean;
  readonly isPostfixBang?: boolean;
  readonly regexAfterClose?: boolean;
}

function isIdentStart(ch: number): boolean {
  return (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95 || ch === 36 || ch > 127;
}

function isIdentPart(ch: number): boolean {
  return isIdentStart(ch) || (ch >= 48 && ch <= 57);
}

function canEndPrimaryExpression(prev: Token | null): boolean {
  if (!prev) return false;
  if (prev.kind === "ident") return prev.isMemberAccess ? true : !REGEX_PREFIX_KEYWORDS.has(prev.value);
  if (prev.kind === "string") return true;
  if (prev.value === ")") return !prev.regexAfterClose;
  return prev.value === "]" || prev.value === "++" || prev.value === "--" || Boolean(prev.isPostfixBang);
}

function canStartRegex(prev: Token | null): boolean {
  return !canEndPrimaryExpression(prev);
}

const CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

function tokenizeSource(source: string): Token[] {
  const tokens: Token[] = [];
  const len = source.length;
  let i = 0;
  const templateBraceStack: number[] = [];
  const parenStack: boolean[] = [];
  let braceDepth = 0;

  const readString = (quote: number): string => {
    i++; // skip opening quote
    let out = "";
    while (i < len) {
      const ch = source.charCodeAt(i);
      if (ch === quote) {
        i++;
        return out;
      }
      // Single- and double-quoted JS/TS string literals cannot span unescaped newlines;
      // terminating here ensures JSX text apostrophes (`<div>Don't</div>`) never swallow subsequent lines.
      if (ch === 10 /* \n */ || ch === 13 /* \r */) {
        return out;
      }
      if (ch === 92 /* \ */) {
        i++;
        if (i < len) {
          const esc = source.charCodeAt(i);
          if (esc === 13 /* \r */ && i + 1 < len && source.charCodeAt(i + 1) === 10 /* \n */) {
            i += 2;
          } else {
            out += source[i++];
          }
        }
      } else {
        out += source[i++];
      }
    }
    return out;
  };

  const skipTemplateChunk = (): void => {
    while (i < len) {
      const ch = source.charCodeAt(i);
      if (ch === 96 /* ` */) {
        i++;
        tokens.push({ kind: "string", value: "" });
        return;
      }
      if (ch === 92 /* \ */) {
        i += 2;
        continue;
      }
      if (ch === 36 /* $ */ && i + 1 < len && source.charCodeAt(i + 1) === 123 /* { */) {
        i += 2;
        templateBraceStack.push(braceDepth);
        braceDepth++;
        tokens.push({ kind: "punct", value: "${" });
        return;
      }
      i++;
    }
  };

  while (i < len) {
    const ch = source.charCodeAt(i);

    // Whitespace & BOM
    if (ch <= 32 || ch === 0xfeff) {
      i++;
      continue;
    }

    // Line comment `//` or block comment `/* ... */` or regex / division `/`
    if (ch === 47 /* / */) {
      const next = i + 1 < len ? source.charCodeAt(i + 1) : 0;
      if (next === 47 /* / */) {
        i += 2;
        while (i < len && source.charCodeAt(i) !== 10 && source.charCodeAt(i) !== 13) i++;
        continue;
      }
      if (next === 42 /* * */) {
        i += 2;
        while (i + 1 < len && !(source.charCodeAt(i) === 42 && source.charCodeAt(i + 1) === 47)) i++;
        i += 2;
        continue;
      }
      const prev = tokens.length > 0 ? tokens[tokens.length - 1] : null;
      const isJsxClosingOrSelfClosing =
        (prev?.kind === "punct" && prev.value === "<") ||
        (next === 62 /* > */ &&
          prev !== null &&
          (prev.value === "}" || prev.value === ">" || prev.kind === "ident" || prev.kind === "string") &&
          source.charCodeAt(i + 2) !== 47 /* / */);
      if (!isJsxClosingOrSelfClosing && canStartRegex(prev)) {
        i++; // consume opening `/`
        let inCharClass = false;
        while (i < len) {
          const rc = source.charCodeAt(i);
          if (rc === 10 || rc === 13) break;
          if (rc === 92 /* \ */) {
            i += 2;
            continue;
          }
          if (rc === 91 /* [ */) {
            inCharClass = true;
            i++;
            continue;
          }
          if (rc === 93 /* ] */) {
            inCharClass = false;
            i++;
            continue;
          }
          if (rc === 47 /* / */ && !inCharClass) {
            i++;
            while (i < len && isIdentPart(source.charCodeAt(i))) i++;
            break;
          }
          i++;
        }
        tokens.push({ kind: "string", value: "" });
        continue;
      }
      tokens.push({ kind: "punct", value: "/" });
      i++;
      continue;
    }

    // Single or double quoted string
    if (ch === 34 /* " */ || ch === 39 /* ' */) {
      tokens.push({ kind: "string", value: readString(ch) });
      continue;
    }

    // Template literal start
    if (ch === 96 /* ` */) {
      i++;
      skipTemplateChunk();
      continue;
    }

    // Braces (with template `${ ... }` resumption)
    if (ch === 123 /* { */) {
      braceDepth++;
      tokens.push({ kind: "punct", value: "{" });
      i++;
      continue;
    }
    if (ch === 125 /* } */) {
      braceDepth = Math.max(0, braceDepth - 1);
      i++;
      if (templateBraceStack.length > 0 && templateBraceStack[templateBraceStack.length - 1] === braceDepth) {
        templateBraceStack.pop();
        skipTemplateChunk();
      } else {
        tokens.push({ kind: "punct", value: "}" });
      }
      continue;
    }

    // Numeric literal (skip cleanly so `)` / number regex heuristic works)
    if (ch >= 48 && ch <= 57) {
      const start = i++;
      while (i < len && (isIdentPart(source.charCodeAt(i)) || source.charCodeAt(i) === 46)) i++;
      tokens.push({ kind: "string", value: source.slice(start, i) });
      continue;
    }

    // Identifier / keyword
    if (isIdentStart(ch)) {
      const start = i++;
      while (i < len && isIdentPart(source.charCodeAt(i))) i++;
      const prev = tokens.length > 0 ? tokens[tokens.length - 1] : null;
      const isMemberAccess = Boolean(prev?.kind === "punct" && (prev.value === "." || prev.value === "?."));
      tokens.push({ kind: "ident", value: source.slice(start, i), isMemberAccess });
      continue;
    }

    // `++` / `--`
    if ((ch === 43 || ch === 45) && i + 1 < len && source.charCodeAt(i + 1) === ch) {
      tokens.push({ kind: "punct", value: ch === 43 ? "++" : "--" });
      i += 2;
      continue;
    }

    // Optional chaining `?.` (when not followed by a decimal digit `?.5`)
    if (ch === 63 /* ? */ && i + 1 < len && source.charCodeAt(i + 1) === 46 /* . */) {
      const afterDot = i + 2 < len ? source.charCodeAt(i + 2) : 0;
      if (!(afterDot >= 48 && afterDot <= 57)) {
        tokens.push({ kind: "punct", value: "?." });
        i += 2;
        continue;
      }
    }

    // Parentheses (tracking `if (...)` / `while (...)` / `for (...)` headers where `/` after `)` starts a regex)
    if (ch === 40 /* ( */) {
      const prev = tokens.length > 0 ? tokens[tokens.length - 1] : null;
      parenStack.push(Boolean(prev?.kind === "ident" && !prev.isMemberAccess && CONTROL_PAREN_KEYWORDS.has(prev.value)));
      tokens.push({ kind: "punct", value: "(" });
      i++;
      continue;
    }
    if (ch === 41 /* ) */) {
      const regexAfterClose = parenStack.pop() ?? false;
      tokens.push({ kind: "punct", value: ")", regexAfterClose });
      i++;
      continue;
    }

    // `!` (distinguish postfix TS non-null assertion `x! / 2` from prefix logical NOT `!/re/` and `!=` / `!==`)
    if (ch === 33 /* ! */) {
      if (i + 1 < len && source.charCodeAt(i + 1) === 61 /* = */) {
        if (i + 2 < len && source.charCodeAt(i + 2) === 61) {
          tokens.push({ kind: "punct", value: "!==" });
          i += 3;
        } else {
          tokens.push({ kind: "punct", value: "!=" });
          i += 2;
        }
        continue;
      }
      const prev = tokens.length > 0 ? tokens[tokens.length - 1] : null;
      tokens.push({ kind: "punct", value: "!", isPostfixBang: canEndPrimaryExpression(prev) });
      i++;
      continue;
    }

    tokens.push({ kind: "punct", value: source[i++] });
  }

  return tokens;
}

function addSymbolWithCompanionBases(target: Set<string>, name: string): void {
  if (!name) return;
  target.add(name);
  if (name.length > 6 && name.endsWith("Fields")) {
    target.add(name.slice(0, -6));
  } else if (name.length > 12 && name.endsWith("$SyncMethods")) {
    target.add(name.slice(0, -12));
  } else if (name.length > 11 && name.endsWith("SyncMethods")) {
    target.add(name.slice(0, -11));
  } else if (name.length > 8 && name.endsWith("$Methods")) {
    target.add(name.slice(0, -8));
  } else if (name.length > 7 && name.endsWith("Methods")) {
    target.add(name.slice(0, -7));
  }
}

function normalizeCmpPath(p: string): string {
  const norm = normalize(resolve(p));
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}

function isPathUnder(childCmp: string, parentCmp: string): boolean {
  if (childCmp === parentCmp) return true;
  const sep = process.platform === "win32" ? "\\" : "/";
  const prefix = parentCmp.endsWith(sep) ? parentCmp : `${parentCmp}${sep}`;
  return childCmp.startsWith(prefix);
}

function parseNamedBraces(tokens: readonly Token[], startIdx: number): { readonly symbols: string[]; readonly endIdx: number } | null {
  if (tokens[startIdx]?.kind !== "punct" || tokens[startIdx]?.value !== "{") return null;
  const symbols: string[] = [];
  let idx = startIdx + 1;
  while (idx < tokens.length) {
    const tok = tokens[idx];
    if (tok.kind === "punct" && tok.value === "}") {
      return { symbols, endIdx: idx + 1 };
    }
    if (tok.kind === "punct" && tok.value === ",") {
      idx++;
      continue;
    }
    // Optional inline `type` modifier: `type Foo` or `type Foo as Bar`
    if (
      tok.kind === "ident" &&
      tok.value === "type" &&
      idx + 1 < tokens.length &&
      (tokens[idx + 1].kind === "ident" || tokens[idx + 1].kind === "string") &&
      !(tokens[idx + 1].kind === "ident" && tokens[idx + 1].value === "as" && !(tokens[idx + 2]?.kind === "ident" && tokens[idx + 2]?.value === "as"))
    ) {
      idx++;
    }
    const nameTok = tokens[idx];
    if (!nameTok || (nameTok.kind !== "ident" && nameTok.kind !== "string")) {
      idx++;
      continue;
    }
    symbols.push(nameTok.value);
    idx++;
    if (tokens[idx]?.kind === "ident" && tokens[idx]?.value === "as") {
      idx += 2; // skip `as <Alias>`
    }
  }
  return null;
}

/**
 * Scan TypeScript/JavaScript source files or directories to automatically discover
 * all imported WinRT and Win32 namespaces, tree-shaken symbol lists, and output directories.
 *
 * Skips `node_modules`, `dist`, `excludeDirs`, and files previously generated by `@node-ctypes/windows`.
 */
export function scanProjectImports(scanTargets: string | readonly string[], options: ScanProjectOptions = {}): ScannedProjectImports {
  const targets = typeof scanTargets === "string" ? [scanTargets] : [...scanTargets];
  const excludedCmp = (options.excludeDirs ?? []).map(normalizeCmpPath);
  const prefixes = options.namespacePrefixes ?? ["Windows.", "Microsoft."];
  const win32KnownSet = options.win32Store ? new Set(options.win32Store.listNamespaces()) : null;

  const classifyModuleSpecifier = (filePath: string, spec: string): { readonly kind: "winrt" | "win32"; readonly namespace: string; readonly resolvedDir: string } | null => {
    if (!spec.startsWith("./") && !spec.startsWith("../")) return null;
    const cleanSpec = spec.split(/[?#]/, 1)[0];
    const base = basename(cleanSpec);
    const stem = base.replace(MODULE_EXT_RE, "");
    if (!PASCAL_DOTTED_NS_RE.test(stem)) return null;
    const resolvedDir = resolve(dirname(filePath), dirname(cleanSpec));

    if (stem.startsWith("Windows.Win32.")) {
      if (win32KnownSet && !win32KnownSet.has(stem)) return null;
      return { kind: "win32", namespace: stem, resolvedDir };
    }
    if (options.winrtStore) {
      if (options.winrtStore.getNamespace(stem).length === 0) return null;
      return { kind: "winrt", namespace: stem, resolvedDir };
    }
    if (!options.allowCustomNamespaces && !prefixes.some((p) => stem.startsWith(p))) {
      return null;
    }
    return { kind: "winrt", namespace: stem, resolvedDir };
  };

  const winrtSymbols = new Map<string, Set<string>>();
  const winrtWildcards = new Set<string>();
  const winrtDirSet = new Set<string>();

  const win32Symbols = new Map<string, Set<string>>();
  const win32Wildcards = new Set<string>();
  const win32DirSet = new Set<string>();

  let filesScanned = 0;

  const recordImport = (
    classified: { readonly kind: "winrt" | "win32"; readonly namespace: string; readonly resolvedDir: string },
    symbols: readonly string[] | null,
  ): void => {
    const map = classified.kind === "winrt" ? winrtSymbols : win32Symbols;
    const wild = classified.kind === "winrt" ? winrtWildcards : win32Wildcards;
    const dirs = classified.kind === "winrt" ? winrtDirSet : win32DirSet;
    dirs.add(classified.resolvedDir);
    let set = map.get(classified.namespace);
    if (!set) {
      set = new Set();
      map.set(classified.namespace, set);
    }
    if (symbols === null) {
      wild.add(classified.namespace);
    } else {
      for (const s of symbols) addSymbolWithCompanionBases(set, s);
    }
  };

  const scanFile = (filePath: string): void => {
    let content: string;
    try {
      content = readFileSync(filePath, "utf8");
    } catch {
      return;
    }
    const trimmedStart = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
    if (trimmedStart.startsWith("// Generated by @node-ctypes/windows") || /(?:^|\r?\n)\/\/ Generated by @node-ctypes\/windows\b/.test(trimmedStart.slice(0, 2048))) {
      return;
    }
    filesScanned++;
    const tokens = tokenizeSource(content);
    const nsAliasBindings: Array<{
      readonly alias: string;
      readonly declIdx: number;
      readonly classified: { readonly kind: "winrt" | "win32"; readonly namespace: string; readonly resolvedDir: string };
    }> = [];

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];

      // Dynamic `import("./...")`
      if (tok.kind === "ident" && tok.value === "import" && tokens[i + 1]?.kind === "punct" && tokens[i + 1]?.value === "(") {
        const argTok = tokens[i + 2];
        if (argTok?.kind === "string" && tokens[i + 3]?.kind === "punct" && tokens[i + 3]?.value === ")") {
          const classified = classifyModuleSpecifier(filePath, argTok.value);
          if (classified) recordImport(classified, null);
          i += 3;
          continue;
        }
      }

      // Static `import ...` or `export ... from "..."`
      if (tok.kind === "ident" && (tok.value === "import" || tok.value === "export")) {
        const isExport = tok.value === "export";
        let cursor = i + 1;
        if (
          tokens[cursor]?.kind === "ident" &&
          tokens[cursor]?.value === "type" &&
          ((tokens[cursor + 1]?.kind === "punct" && (tokens[cursor + 1]?.value === "{" || tokens[cursor + 1]?.value === "*")) ||
            (!isExport &&
              tokens[cursor + 1]?.kind === "ident" &&
              ((tokens[cursor + 2]?.kind === "ident" && tokens[cursor + 2]?.value === "from") ||
                (tokens[cursor + 2]?.kind === "punct" && tokens[cursor + 2]?.value === ","))))
        ) {
          cursor++;
        }

        // Side-effect `import "./..."`
        if (!isExport && tokens[cursor]?.kind === "string") {
          const classified = classifyModuleSpecifier(filePath, tokens[cursor].value);
          if (classified) recordImport(classified, null);
          i = cursor;
          continue;
        }

        let namedSymbols: string[] | null = null;
        let namespaceAlias: string | null = null;
        let namespaceAliasDeclIdx = -1;
        let isWildcard = false;

        // Optional default import before comma: `import Foo, { Bar } from "..."` or `import Foo from "..."`
        if (!isExport && tokens[cursor]?.kind === "ident" && tokens[cursor]?.value !== "from") {
          cursor++;
          if (tokens[cursor]?.kind === "punct" && tokens[cursor]?.value === ",") {
            cursor++;
          } else if (tokens[cursor]?.kind === "ident" && tokens[cursor]?.value === "from" && tokens[cursor + 1]?.kind === "string") {
            const classified = classifyModuleSpecifier(filePath, tokens[cursor + 1].value);
            if (classified) recordImport(classified, null);
            i = cursor + 1;
            continue;
          }
        }

        if (tokens[cursor]?.kind === "punct" && tokens[cursor]?.value === "*") {
          cursor++;
          if (tokens[cursor]?.kind === "ident" && tokens[cursor]?.value === "as" && tokens[cursor + 1]?.kind === "ident") {
            if (isExport) {
              isWildcard = true;
            } else {
              namespaceAlias = tokens[cursor + 1].value;
              namespaceAliasDeclIdx = cursor + 1;
            }
            cursor += 2;
          } else {
            isWildcard = true;
          }
        } else if (tokens[cursor]?.kind === "punct" && tokens[cursor]?.value === "{") {
          const parsed = parseNamedBraces(tokens, cursor);
          if (parsed) {
            namedSymbols = parsed.symbols;
            cursor = parsed.endIdx;
          }
        }

        if (tokens[cursor]?.kind === "ident" && tokens[cursor]?.value === "from" && tokens[cursor + 1]?.kind === "string") {
          const spec = tokens[cursor + 1].value;
          const classified = classifyModuleSpecifier(filePath, spec);
          if (classified) {
            if (isWildcard) {
              recordImport(classified, null);
            } else if (namespaceAlias) {
              nsAliasBindings.push({ alias: namespaceAlias, declIdx: namespaceAliasDeclIdx, classified });
            } else if (namedSymbols) {
              recordImport(classified, namedSymbols);
            }
          }
          i = cursor + 1;
        }
      }
    }

    // Resolve `import * as ns from "..."` member accesses (`ns.Button`, `ns?.Button`, `el as ns.Button`),
    // falling back to wildcard if `ns` is destructured, indexed dynamically, or passed around as an object.
    for (const binding of nsAliasBindings) {
      const members: string[] = [];
      let dynamicAccess = false;
      for (let i = 0; i < tokens.length; i++) {
        if (i === binding.declIdx) continue;
        if (tokens[i].kind === "ident" && tokens[i].value === binding.alias) {
          const prev = i >= 1 ? tokens[i - 1] : null;
          // Ignore `otherObj.ns` property accesses
          if (prev?.kind === "punct" && (prev.value === "." || prev.value === "?.")) continue;
          // Ignore `{ ns: value }` object literal keys
          if (
            prev?.kind === "punct" &&
            (prev.value === "{" || prev.value === ",") &&
            tokens[i + 1]?.kind === "punct" &&
            tokens[i + 1]?.value === ":"
          ) {
            continue;
          }
          const next = tokens[i + 1];
          if (next?.kind === "punct" && (next.value === "." || next.value === "?.") && tokens[i + 2]?.kind === "ident") {
            members.push(tokens[i + 2].value);
          } else {
            dynamicAccess = true;
          }
        }
      }
      if (dynamicAccess || members.length === 0) {
        recordImport(binding.classified, null);
      } else {
        recordImport(binding.classified, members);
      }
    }
  };

  const walk = (targetPath: string): void => {
    const abs = resolve(targetPath);
    if (!existsSync(abs)) {
      throw new Error(`Scan path does not exist: ${targetPath}`);
    }
    const cmp = normalizeCmpPath(abs);
    if (excludedCmp.some((ex) => isPathUnder(cmp, ex))) return;
    let st;
    try {
      st = statSync(abs);
    } catch {
      return;
    }
    if (st.isFile()) {
      if (SOURCE_FILE_RE.test(abs) && !DECLARATION_FILE_RE.test(abs)) {
        scanFile(abs);
      }
      return;
    }
    if (!st.isDirectory()) return;
    const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORED_DIRS.has(entry.name)) continue;
        walk(join(abs, entry.name));
      } else if (entry.isFile()) {
        if (SOURCE_FILE_RE.test(entry.name) && !DECLARATION_FILE_RE.test(entry.name)) {
          const childAbs = join(abs, entry.name);
          const childCmp = normalizeCmpPath(childAbs);
          if (!excludedCmp.some((ex) => isPathUnder(childCmp, ex))) {
            scanFile(childAbs);
          }
        }
      }
    }
  };

  for (const target of targets) {
    walk(target);
  }

  const buildIncludeRecord = (map: ReadonlyMap<string, ReadonlySet<string>>, wildcards: ReadonlySet<string>): Record<string, readonly string[]> => {
    const out: Record<string, readonly string[]> = {};
    for (const ns of [...map.keys()].sort((a, b) => a.localeCompare(b))) {
      if (wildcards.has(ns)) continue;
      const syms = [...(map.get(ns) ?? [])].sort((a, b) => a.localeCompare(b));
      if (syms.length > 0) out[ns] = syms;
    }
    return out;
  };

  return {
    winrtNamespaces: [...winrtSymbols.keys()].sort((a, b) => a.localeCompare(b)),
    winrtIncludeTypes: buildIncludeRecord(winrtSymbols, winrtWildcards),
    winrtDirs: [...winrtDirSet].sort((a, b) => a.localeCompare(b)),
    win32Namespaces: [...win32Symbols.keys()].sort((a, b) => a.localeCompare(b)),
    win32IncludeTypes: buildIncludeRecord(win32Symbols, win32Wildcards),
    win32Dirs: [...win32DirSet].sort((a, b) => a.localeCompare(b)),
    filesScanned,
  };
}
