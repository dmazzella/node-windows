export { generateNamespaceModule, writeNamespaceModules } from "../winrt/codegen.ts";
export type { GenerateOptions } from "../winrt/codegen.ts";

export { generateWin32NamespaceModule, writeWin32NamespaceModules } from "../win32/codegen.ts";
export type { GenerateWin32Options } from "../win32/codegen.ts";

export { scanProjectImports } from "./scan.ts";
export type { ScannedProjectImports, ScanProjectOptions } from "./scan.ts";
