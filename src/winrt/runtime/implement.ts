import { c_void_p, memmove, sizeof } from "node-ctypes";
import { COMObject, CoTaskMemAlloc, IAgileObject, IWeakReferenceSource, S_OK } from "@node-ctypes/comtypes";
import type { InterfaceDef, Threading } from "@node-ctypes/comtypes";
import { createHString, IInspectable } from "./native.ts";
import { WinRTObject } from "./object.ts";

/** WinRT `TrustLevel` enum returned by `IInspectable::GetTrustLevel`. */
export const TrustLevel = Object.freeze({
  BaseTrust: 0,
  PartialTrust: 1,
  FullTrust: 2,
} as const);

export type TrustLevelValue = (typeof TrustLevel)[keyof typeof TrustLevel];

/** Options for {@link implementWinRT}. */
export interface ImplementWinRTOptions {
  /** Runtime class name returned by `IInspectable::GetRuntimeClassName` (default `""`). */
  readonly className?: string;
  /** Trust level returned by `IInspectable::GetTrustLevel` (default `TrustLevel.BaseTrust`). */
  readonly trustLevel?: TrustLevelValue;
  /** Threading model for COM callbacks (`"free"` default for agile WinRT objects). */
  readonly threading?: Threading;
  /** Expose `IAgileObject` and aggregate the Windows Free-Threaded Marshaler (default `true`). */
  readonly agile?: boolean;
}

const PTR_SIZE = sizeof(c_void_p);
const E_POINTER_HR = -2147467261; // 0x80004003
const E_OUTOFMEMORY_HR = -2147024882; // 0x8007000E

function writeU32(addr: bigint, value: number): void {
  const buf = Buffer.allocUnsafe(4);
  buf.writeUInt32LE(value >>> 0, 0);
  memmove(addr, buf, 4);
}

function writeI32(addr: bigint, value: number): void {
  const buf = Buffer.allocUnsafe(4);
  buf.writeInt32LE(value | 0, 0);
  memmove(addr, buf, 4);
}

function writePtr(addr: bigint, value: bigint): void {
  const buf = Buffer.allocUnsafe(PTR_SIZE);
  if (PTR_SIZE === 8) buf.writeBigUInt64LE(value, 0);
  else buf.writeUInt32LE(Number(value & 0xffffffffn), 0);
  memmove(addr, buf, PTR_SIZE);
}

/** A live WinRT object implemented in JavaScript/TypeScript via {@link implementWinRT}. */
export interface WinRTImplementation extends COMObject {
  /** Wrap this object as a typed {@link WinRTObject} (with an owned `IInspectable` reference). */
  toWinRTObject(): WinRTObject;
}

const winrtImplClassCache = new Map<string, new (methods: Record<string, unknown>, className: string, trustLevel: TrustLevelValue, iids: readonly InterfaceDef<any>[]) => WinRTImplementation>();

function getOrCreateWinRTImplClass(
  interfaces: readonly InterfaceDef<any>[],
  threading: Threading,
  agile: boolean,
): new (methods: Record<string, unknown>, className: string, trustLevel: TrustLevelValue, iids: readonly InterfaceDef<any>[]) => WinRTImplementation {
  const effective: InterfaceDef<any>[] = [...interfaces];
  if (!effective.includes(IInspectable)) effective.unshift(IInspectable);
  if (agile && !effective.includes(IAgileObject)) effective.push(IAgileObject);
  if (!effective.includes(IWeakReferenceSource)) effective.push(IWeakReferenceSource);

  const key = `${threading}|${agile ? 1 : 0}|${effective.map((i) => i.iid.toString()).join(",")}`;
  let Cls = winrtImplClassCache.get(key);
  if (!Cls) {
    class DynamicWinRTImpl extends COMObject implements WinRTImplementation {
      static override _com_interfaces_ = effective;
      static override _threading_ = threading;

      readonly #className: string;
      readonly #trustLevel: TrustLevelValue;
      readonly #publicInterfaces: readonly InterfaceDef<any>[];

      constructor(methods: Record<string, unknown>, className: string, trustLevel: TrustLevelValue, publicInterfaces: readonly InterfaceDef<any>[]) {
        super();
        this.#className = className;
        this.#trustLevel = trustLevel;
        this.#publicInterfaces = publicInterfaces;
        Object.assign(this, methods);
        if (agile) this.enableFreeThreadedMarshaler();
      }

      GetIids(iidCountPtr: bigint | null, iidsPtrPtr: bigint | null): number {
        if (!iidCountPtr || !iidsPtrPtr) return E_POINTER_HR;
        const count = this.#publicInterfaces.length;
        if (count === 0) {
          writeU32(iidCountPtr, 0);
          writePtr(iidsPtrPtr, 0n);
          return S_OK;
        }
        const mem = CoTaskMemAlloc(count * 16);
        if (!mem) {
          writeU32(iidCountPtr, 0);
          writePtr(iidsPtrPtr, 0n);
          return E_OUTOFMEMORY_HR;
        }
        for (let i = 0; i < count; i++) {
          memmove(mem + BigInt(i * 16), this.#publicInterfaces[i].iid._buffer, 16);
        }
        writeU32(iidCountPtr, count);
        writePtr(iidsPtrPtr, mem);
        return S_OK;
      }

      GetRuntimeClassName(classNamePtr: bigint | null): number {
        if (!classNamePtr) return E_POINTER_HR;
        const hs = this.#className ? createHString(this.#className) : 0n;
        writePtr(classNamePtr, hs);
        return S_OK;
      }

      GetTrustLevel(trustLevelPtr: bigint | null): number {
        if (!trustLevelPtr) return E_POINTER_HR;
        writeI32(trustLevelPtr, this.#trustLevel);
        return S_OK;
      }

      toWinRTObject(): WinRTObject {
        return new WinRTObject(this.QueryInterface(IInspectable));
      }
    }
    Cls = DynamicWinRTImpl;
    winrtImplClassCache.set(key, Cls);
  }
  return Cls;
}

/**
 * Create a live WinRT object implementing one or more `IInspectable`-based
 * WinRT interfaces in TypeScript (e.g. `IClosable`, `IStringable`,
 * `INotifyPropertyChanged`, `IValueConverter`, or custom interfaces).
 *
 * Automatically implements `IInspectable` (`GetIids`, `GetRuntimeClassName`,
 * `GetTrustLevel`), `IAgileObject` + Free-Threaded Marshaler (when `agile` is
 * enabled), and `IWeakReferenceSource` (via `COMObject.GetWeakReference()`).
 */
export function implementWinRT(interfaces: readonly InterfaceDef<any>[], methods: Record<string, (...args: any[]) => any>, options: ImplementWinRTOptions = {}): WinRTImplementation {
  const threading = options.threading ?? "free";
  const agile = options.agile ?? true;
  const className = options.className ?? "";
  const trustLevel = options.trustLevel ?? TrustLevel.BaseTrust;
  const Cls = getOrCreateWinRTImplClass(interfaces, threading, agile);
  return new Cls(methods, className, trustLevel, interfaces);
}
