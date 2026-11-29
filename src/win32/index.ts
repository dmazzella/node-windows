export * as ctypes from "node-ctypes";
export * as comtypes from "@node-ctypes/comtypes";

export { enablePerMonitorDpiAwareness, getWindowDpiScale, implementCOM, loadWin32Dll, pumpWin32Messages, startWin32MessageLoop, unwrapWin32Pointer, waitAndPumpWin32Messages } from "./runtime.ts";
export type { ImplementCOMOptions, Win32BoundFunction, Win32CallbackArg, Win32PropertyKey } from "./runtime.ts";

export { defaultWin32WinMdPath, fetchWin32Metadata } from "./fetch.ts";
export type { FetchWin32MetadataOptions } from "./fetch.ts";

export { defaultWin32Arch, Win32ArchFlag, Win32MdStore } from "./metadata.ts";
export type {
  Win32Arch,
  Win32Bitfield,
  Win32CoClassDef,
  Win32ComInterfaceDef,
  Win32ComMethod,
  Win32ConstantDef,
  Win32DelegateDef,
  Win32EnumDef,
  Win32FunctionDef,
  Win32NamespaceContent,
  Win32Param,
  Win32StructDef,
  Win32StructField,
  Win32TypeDef,
  Win32TypedefDef,
  Win32TypeRef,
} from "./metadata.ts";

export { generateWin32NamespaceModule, writeWin32NamespaceModules } from "./codegen.ts";
export type { GenerateWin32Options } from "./codegen.ts";
