import { byref, c_double, c_float, c_int16, c_int32, c_int64, c_uint16, c_uint32, c_uint64, c_uint8, c_void_p, Structure } from "node-ctypes";
import { COMInterface, COMPointer, GUID, HRESULT, STDMETHOD, sync, toGUID } from "@node-ctypes/comtypes";
import type { GUIDLike, InterfacePointer } from "@node-ctypes/comtypes";
import { getActivationFactory, IInspectable, readAndDeleteHString, withHString } from "./native.ts";
import { WinRTObject } from "./object.ts";

/** WinRT `Windows.Foundation.PropertyType` enum values. */
export const PropertyType = Object.freeze({
  Empty: 0,
  UInt8: 1,
  Int16: 2,
  UInt16: 3,
  Int32: 4,
  UInt32: 5,
  Int64: 6,
  UInt64: 7,
  Single: 8,
  Double: 9,
  Char16: 10,
  Boolean: 11,
  String: 12,
  Inspectable: 13,
  DateTime: 14,
  TimeSpan: 15,
  Guid: 16,
  Point: 17,
  Size: 18,
  Rect: 19,
  OtherType: 20,
  UInt8Array: 1025,
  Int16Array: 1026,
  UInt16Array: 1027,
  Int32Array: 1028,
  UInt32Array: 1029,
  Int64Array: 1030,
  UInt64Array: 1031,
  SingleArray: 1032,
  DoubleArray: 1033,
  Char16Array: 1034,
  BooleanArray: 1035,
  StringArray: 1036,
  InspectableArray: 1037,
  DateTimeArray: 1038,
  TimeSpanArray: 1039,
  GuidArray: 1040,
  PointArray: 1041,
  SizeArray: 1042,
  RectArray: 1043,
  OtherTypeArray: 1044,
} as const);

export type PropertyTypeValue = (typeof PropertyType)[keyof typeof PropertyType];

class WinRTDateTime extends Structure {
  static _fields_ = [["UniversalTime", c_int64]] as const;
  declare UniversalTime: bigint;
}

class WinRTTimeSpan extends Structure {
  static _fields_ = [["Duration", c_int64]] as const;
  declare Duration: bigint;
}

class WinRTPoint extends Structure {
  static _fields_ = [
    ["X", c_float],
    ["Y", c_float],
  ] as const;
  declare X: number;
  declare Y: number;
}

class WinRTSize extends Structure {
  static _fields_ = [
    ["Width", c_float],
    ["Height", c_float],
  ] as const;
  declare Width: number;
  declare Height: number;
}

class WinRTRect extends Structure {
  static _fields_ = [
    ["X", c_float],
    ["Y", c_float],
    ["Width", c_float],
    ["Height", c_float],
  ] as const;
  declare X: number;
  declare Y: number;
  declare Width: number;
  declare Height: number;
}

/** WinRT `Windows.Foundation.IPropertyValue` (`{4BD682DD-7554-40E9-9A9B-82654EDE7E62}`). */
export const IPropertyValue = COMInterface({
  name: "IPropertyValue",
  iid: "{4BD682DD-7554-40E9-9A9B-82654EDE7E62}",
  extends: IInspectable,
  methods: [
    STDMETHOD(HRESULT, "get_Type", [c_void_p]),
    STDMETHOD(HRESULT, "get_IsNumericScalar", [c_void_p]),
    STDMETHOD(HRESULT, "GetUInt8", [c_void_p]),
    STDMETHOD(HRESULT, "GetInt16", [c_void_p]),
    STDMETHOD(HRESULT, "GetUInt16", [c_void_p]),
    STDMETHOD(HRESULT, "GetInt32", [c_void_p]),
    STDMETHOD(HRESULT, "GetUInt32", [c_void_p]),
    STDMETHOD(HRESULT, "GetInt64", [c_void_p]),
    STDMETHOD(HRESULT, "GetUInt64", [c_void_p]),
    STDMETHOD(HRESULT, "GetSingle", [c_void_p]),
    STDMETHOD(HRESULT, "GetDouble", [c_void_p]),
    STDMETHOD(HRESULT, "GetChar16", [c_void_p]),
    STDMETHOD(HRESULT, "GetBoolean", [c_void_p]),
    STDMETHOD(HRESULT, "GetString", [c_void_p]),
    STDMETHOD(HRESULT, "GetGuid", [c_void_p]),
    STDMETHOD(HRESULT, "GetDateTime", [c_void_p]),
    STDMETHOD(HRESULT, "GetTimeSpan", [c_void_p]),
    STDMETHOD(HRESULT, "GetPoint", [c_void_p]),
    STDMETHOD(HRESULT, "GetSize", [c_void_p]),
    STDMETHOD(HRESULT, "GetRect", [c_void_p]),
  ],
});

/** WinRT `Windows.Foundation.IPropertyValueStatics` (`{629BDBC8-D932-4FF4-96B9-8D96C5C1E858}`). */
export const IPropertyValueStatics = COMInterface({
  name: "IPropertyValueStatics",
  iid: "{629BDBC8-D932-4FF4-96B9-8D96C5C1E858}",
  extends: IInspectable,
  methods: [
    STDMETHOD(HRESULT, "CreateEmpty", [c_void_p]),
    STDMETHOD(HRESULT, "CreateUInt8", [c_uint8, c_void_p]),
    STDMETHOD(HRESULT, "CreateInt16", [c_int16, c_void_p]),
    STDMETHOD(HRESULT, "CreateUInt16", [c_uint16, c_void_p]),
    STDMETHOD(HRESULT, "CreateInt32", [c_int32, c_void_p]),
    STDMETHOD(HRESULT, "CreateUInt32", [c_uint32, c_void_p]),
    STDMETHOD(HRESULT, "CreateInt64", [c_int64, c_void_p]),
    STDMETHOD(HRESULT, "CreateUInt64", [c_uint64, c_void_p]),
    STDMETHOD(HRESULT, "CreateSingle", [c_float, c_void_p]),
    STDMETHOD(HRESULT, "CreateDouble", [c_double, c_void_p]),
    STDMETHOD(HRESULT, "CreateChar16", [c_uint16, c_void_p]),
    STDMETHOD(HRESULT, "CreateBoolean", [c_uint8, c_void_p]),
    STDMETHOD(HRESULT, "CreateString", [c_void_p, c_void_p]),
    STDMETHOD(HRESULT, "CreateInspectable", [c_void_p, c_void_p]),
    STDMETHOD(HRESULT, "CreateGuid", [GUID, c_void_p]),
    STDMETHOD(HRESULT, "CreateDateTime", [WinRTDateTime, c_void_p]),
    STDMETHOD(HRESULT, "CreateTimeSpan", [WinRTTimeSpan, c_void_p]),
    STDMETHOD(HRESULT, "CreatePoint", [WinRTPoint, c_void_p]),
    STDMETHOD(HRESULT, "CreateSize", [WinRTSize, c_void_p]),
    STDMETHOD(HRESULT, "CreateRect", [WinRTRect, c_void_p]),
  ],
});

const PROPERTY_VALUE_CLASS = "Windows.Foundation.PropertyValue";
// 100-nanosecond ticks between 1601-01-01T00:00:00Z (WinRT DateTime epoch) and 1970-01-01T00:00:00Z (Unix epoch).
const WINRT_EPOCH_OFFSET_TICKS = 116444736000000000n;

/** Convert a JavaScript `Date` to WinRT `DateTime.UniversalTime` (100ns ticks since 1601-01-01 UTC). */
export function dateToWinRTDateTime(date: Date): bigint {
  return BigInt(date.getTime()) * 10000n + WINRT_EPOCH_OFFSET_TICKS;
}

/** Convert WinRT `DateTime.UniversalTime` (100ns ticks since 1601-01-01 UTC) to a JavaScript `Date`. */
export function winRTDateTimeToDate(ticks: bigint): Date {
  return new Date(Number((ticks - WINRT_EPOCH_OFFSET_TICKS) / 10000n));
}

function createBoxed(invoke: (statics: InterfacePointer<typeof IPropertyValueStatics>, outRef: Buffer) => void): WinRTObject {
  using statics = getActivationFactory(PROPERTY_VALUE_CLASS, IPropertyValueStatics);
  const out = new c_void_p(0n);
  invoke(statics, byref(out));
  const addr = BigInt(out.value ?? 0n);
  if (!addr) throw new Error("Windows.Foundation.PropertyValue factory returned NULL");
  return WinRTObject.fromAddress(addr, IInspectable);
}

/** Box a `string` into a WinRT `IPropertyValue` (`PropertyType.String`), e.g. for `Button.content` or `ResourceDictionary`. */
export function boxString(value: string): WinRTObject {
  return withHString(value, (hstr) => createBoxed((s, out) => sync(s).CreateString(hstr, out)));
}

/** Box a `boolean` into a WinRT `IPropertyValue` (`PropertyType.Boolean`). */
export function boxBoolean(value: boolean): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateBoolean(value ? 1 : 0, out));
}

/** Box an unsigned 8-bit integer into a WinRT `IPropertyValue` (`PropertyType.UInt8`). */
export function boxUInt8(value: number): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateUInt8(value, out));
}

/** Box a signed 16-bit integer into a WinRT `IPropertyValue` (`PropertyType.Int16`). */
export function boxInt16(value: number): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateInt16(value, out));
}

/** Box an unsigned 16-bit integer into a WinRT `IPropertyValue` (`PropertyType.UInt16`). */
export function boxUInt16(value: number): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateUInt16(value, out));
}

/** Box a signed 32-bit integer into a WinRT `IPropertyValue` (`PropertyType.Int32`). */
export function boxInt32(value: number): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateInt32(value, out));
}

/** Box an unsigned 32-bit integer into a WinRT `IPropertyValue` (`PropertyType.UInt32`). */
export function boxUInt32(value: number): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateUInt32(value, out));
}

/** Box a signed 64-bit integer into a WinRT `IPropertyValue` (`PropertyType.Int64`). */
export function boxInt64(value: bigint): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateInt64(value, out));
}

/** Box an unsigned 64-bit integer into a WinRT `IPropertyValue` (`PropertyType.UInt64`). */
export function boxUInt64(value: bigint): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateUInt64(value, out));
}

/** Box a 32-bit float into a WinRT `IPropertyValue` (`PropertyType.Single`). */
export function boxSingle(value: number): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateSingle(value, out));
}

/** Box a 64-bit float into a WinRT `IPropertyValue` (`PropertyType.Double`). */
export function boxDouble(value: number): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateDouble(value, out));
}

/** Box a `GUID` into a WinRT `IPropertyValue` (`PropertyType.Guid`). */
export function boxGuid(value: GUIDLike): WinRTObject {
  return createBoxed((s, out) => sync(s).CreateGuid(toGUID(value), out));
}

/** Box a `Date` or raw 100ns WinRT `UniversalTime` tick count into a WinRT `IPropertyValue` (`PropertyType.DateTime`). */
export function boxDateTime(value: Date | bigint): WinRTObject {
  const dt = new WinRTDateTime();
  dt.UniversalTime = value instanceof Date ? dateToWinRTDateTime(value) : value;
  return createBoxed((s, out) => sync(s).CreateDateTime(dt, out));
}

/** Box a WinRT `TimeSpan` duration (100ns ticks) into a WinRT `IPropertyValue` (`PropertyType.TimeSpan`). */
export function boxTimeSpan(durationTicks: bigint): WinRTObject {
  const ts = new WinRTTimeSpan();
  ts.Duration = durationTicks;
  return createBoxed((s, out) => sync(s).CreateTimeSpan(ts, out));
}

/** Box a WinRT `Point` (`{ X, Y }`) into a WinRT `IPropertyValue` (`PropertyType.Point`). */
export function boxPoint(point: { readonly X: number; readonly Y: number }): WinRTObject {
  const p = new WinRTPoint();
  p.X = point.X;
  p.Y = point.Y;
  return createBoxed((s, out) => sync(s).CreatePoint(p, out));
}

/** Box a WinRT `Size` (`{ Width, Height }`) into a WinRT `IPropertyValue` (`PropertyType.Size`). */
export function boxSize(size: { readonly Width: number; readonly Height: number }): WinRTObject {
  const sz = new WinRTSize();
  sz.Width = size.Width;
  sz.Height = size.Height;
  return createBoxed((s, out) => sync(s).CreateSize(sz, out));
}

/** Box a WinRT `Rect` (`{ X, Y, Width, Height }`) into a WinRT `IPropertyValue` (`PropertyType.Rect`). */
export function boxRect(rect: { readonly X: number; readonly Y: number; readonly Width: number; readonly Height: number }): WinRTObject {
  const r = new WinRTRect();
  r.X = rect.X;
  r.Y = rect.Y;
  r.Width = rect.Width;
  r.Height = rect.Height;
  return createBoxed((s, out) => sync(s).CreateRect(r, out));
}

/**
 * Box a JavaScript value into a WinRT `IInspectable` / `IPropertyValue` object
 * (for WinRT APIs taking `Object`, such as `Button.content`, `FrameworkElement.tag`,
 * `PropertySet`, or `ResourceDictionary`):
 *
 * - `null` / `undefined` -> `null`
 * - `string` -> `PropertyType.String`
 * - `boolean` -> `PropertyType.Boolean`
 * - `number` -> `PropertyType.Int32` when a 32-bit signed integer, else `PropertyType.Double`
 * - `bigint` -> `PropertyType.Int64` (or `PropertyType.UInt64` above `2^63 - 1`)
 * - `Date` -> `PropertyType.DateTime`
 * - `GUID` -> `PropertyType.Guid`
 * - `WinRTObject` -> returns a new owned `WinRTObject` (`AddRef`)
 */
export function boxValue(value: string | boolean | number | bigint | Date | GUID | WinRTObject | null | undefined): WinRTObject | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return boxString(value);
  if (typeof value === "boolean") return boxBoolean(value);
  if (typeof value === "number") {
    return Number.isInteger(value) && value >= -0x80000000 && value <= 0x7fffffff ? boxInt32(value) : boxDouble(value);
  }
  if (typeof value === "bigint") {
    return value > 0x7fffffffffffffffn ? boxUInt64(value) : boxInt64(value);
  }
  if (value instanceof Date) return boxDateTime(value);
  if (value instanceof GUID) return boxGuid(value);
  if (value instanceof WinRTObject) {
    return new WinRTObject(COMPointer.fromAddress(value.address, IInspectable, { addRef: true }));
  }
  throw new TypeError(`Cannot box value of type ${typeof value} as WinRT PropertyValue`);
}

/** Return the `PropertyType` of a WinRT `IPropertyValue`, or `null` if the object is not an `IPropertyValue`. */
export function getPropertyType(object: WinRTObject | COMPointer | null | undefined): PropertyTypeValue | null {
  if (!object) return null;
  const raw = object instanceof WinRTObject ? object.raw : object;
  const prop = raw.tryQueryInterface(IPropertyValue);
  if (!prop) return null;
  using owned = prop;
  const typeBox = new c_int32(0);
  sync(owned).get_Type(byref(typeBox));
  return Number(typeBox.value) as PropertyTypeValue;
}

/**
 * Unbox a WinRT `IPropertyValue` into its corresponding JavaScript value
 * (`string`, `boolean`, `number`, `bigint`, `GUID`, `Date`, `{ X, Y }`,
 * `{ Width, Height }`, `{ X, Y, Width, Height }`, or `null` for `Empty`).
 *
 * If `object` does not implement `IPropertyValue` (e.g. a regular WinRT object
 * such as a `TextBlock` stored in `Button.content`), returns `object` unchanged.
 */
export function unboxValue(object: WinRTObject | COMPointer | null | undefined): unknown {
  if (!object) return null;
  const raw = object instanceof WinRTObject ? object.raw : object;
  const prop = raw.tryQueryInterface(IPropertyValue);
  if (!prop) return object;
  using owned = prop;
  const pv = sync(owned);
  const typeBox = new c_int32(0);
  pv.get_Type(byref(typeBox));
  switch (Number(typeBox.value)) {
    case PropertyType.Empty:
      return null;
    case PropertyType.UInt8: {
      const out = new c_uint8(0);
      pv.GetUInt8(byref(out));
      return Number(out.value);
    }
    case PropertyType.Int16: {
      const out = new c_int16(0);
      pv.GetInt16(byref(out));
      return Number(out.value);
    }
    case PropertyType.UInt16: {
      const out = new c_uint16(0);
      pv.GetUInt16(byref(out));
      return Number(out.value);
    }
    case PropertyType.Int32: {
      const out = new c_int32(0);
      pv.GetInt32(byref(out));
      return Number(out.value);
    }
    case PropertyType.UInt32: {
      const out = new c_uint32(0);
      pv.GetUInt32(byref(out));
      return Number(out.value);
    }
    case PropertyType.Int64: {
      const out = new c_int64(0n);
      pv.GetInt64(byref(out));
      return BigInt(out.value);
    }
    case PropertyType.UInt64: {
      const out = new c_uint64(0n);
      pv.GetUInt64(byref(out));
      return BigInt(out.value);
    }
    case PropertyType.Single: {
      const out = new c_float(0);
      pv.GetSingle(byref(out));
      return Number(out.value);
    }
    case PropertyType.Double: {
      const out = new c_double(0);
      pv.GetDouble(byref(out));
      return Number(out.value);
    }
    case PropertyType.Char16: {
      const out = new c_uint16(0);
      pv.GetChar16(byref(out));
      return String.fromCharCode(Number(out.value));
    }
    case PropertyType.Boolean: {
      const out = new c_uint8(0);
      pv.GetBoolean(byref(out));
      return out.value !== 0;
    }
    case PropertyType.String: {
      const out = new c_void_p(0n);
      pv.GetString(byref(out));
      return readAndDeleteHString(BigInt(out.value ?? 0n));
    }
    case PropertyType.Guid: {
      const out = new GUID();
      pv.GetGuid(out._buffer);
      return out;
    }
    case PropertyType.DateTime: {
      const out = new WinRTDateTime();
      pv.GetDateTime(out._buffer);
      return winRTDateTimeToDate(out.UniversalTime);
    }
    case PropertyType.TimeSpan: {
      const out = new WinRTTimeSpan();
      pv.GetTimeSpan(out._buffer);
      return BigInt(out.Duration);
    }
    case PropertyType.Point: {
      const out = new WinRTPoint();
      pv.GetPoint(out._buffer);
      return { X: out.X, Y: out.Y };
    }
    case PropertyType.Size: {
      const out = new WinRTSize();
      pv.GetSize(out._buffer);
      return { Width: out.Width, Height: out.Height };
    }
    case PropertyType.Rect: {
      const out = new WinRTRect();
      pv.GetRect(out._buffer);
      return { X: out.X, Y: out.Y, Width: out.Width, Height: out.Height };
    }
    default:
      return object;
  }
}
