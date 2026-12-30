import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import { addressof, array, byref, c_bool, c_char_p, c_double, c_float, c_int32, c_uint16, c_uint32, c_uint64, c_uint8, c_void_p, c_wchar_p, create_string_buffer, create_unicode_buffer, memmove, sizeof, Structure, WINFUNCTYPE, writeValue } from "node-ctypes";
import { COMError, COMInterface, COMObject, COMPointer, CoTaskMemFree, E_ACCESSDENIED, GUID, HRESULT, IAgileObject as ComIAgileObject, IMarshal, IUnknown, IWeakReference, IWeakReferenceSource, S_OK, STDMETHOD, sync } from "@node-ctypes/comtypes";
import {
  activateInstance,
  AsyncStatus,
  awaitWinRTAction,
  awaitWinRTAsync,
  boxBoolean,
  boxChar16,
  boxCustomReference,
  boxDateTime,
  boxDouble,
  boxGuid,
  boxInt16,
  boxInt32,
  boxInt64,
  boxPoint,
  boxRect,
  boxSingle,
  boxSize,
  boxString,
  boxTimeSpan,
  boxUInt16,
  boxUInt32,
  boxUInt64,
  boxUInt8,
  boxValue,
  composeWinRTClass,
  computePiid,
  createDelegateHandler,
  createHString,
  createStaExecutor,
  createTypedEventHandler,
  createWinRTAggregate,
  createWinRTDelegate,
  dateToWinRTDateTime,
  deleteHString,
  duplicateHString,
  flushProjectedBases,
  getActivationFactory,
  getPropertyType,
  IAgileObject,
  IAsyncAction,
  IAsyncInfo,
  IAsyncOperationRaw,
  IClosable,
  IInspectable,
  implementWinRT,
  IPropertyValue,
  IReferenceRaw,
  iterateVectorView,
  IVectorViewRaw,
  loadWin32Dll,
  mapIterablePiid,
  mapPiid,
  marshalInspectableArg,
  marshalReferenceArg,
  pinterfaceSignature,
  prepareWinRTSubclass,
  PropertyType,
  pumpWin32Messages,
  queryWinRTArgPointer,
  readAndDeleteHString,
  readReference,
  readVectorView,
  referencePiid,
  resolveProjectedBase,
  roInitialize,
  startWin32MessageLoop,
  TrustLevel,
  unboxValue,
  unwrapWin32AnsiString,
  unwrapWin32OutAnsiString,
  unwrapWin32WideString,
  waitAndPumpWin32Messages,
  version,
  WINRT_GENERIC_GUIDS,
  Win32Structure,
  winRTDateTimeToDate,
  WinRTObject,
  WinRTStruct,
  wrapMap,
  wrapVector,
  writeWinRTOutPointer,
} from "../../dist/index.js";

const skip = process.platform !== "win32" && "WinRT requires Windows";

describe("WinRT runtime features (comtypes 0.4 integration, WeakRef, PropertyValue, AbortSignal)", { skip }, () => {
  it("re-exports IAgileObject directly from @node-ctypes/comtypes and enables FTM on delegates", () => {
    roInitialize();
    assert.equal(IAgileObject, ComIAgileObject);

    using typedHandler = createTypedEventHandler("{51A947F7-79CF-5A3E-A3A5-1289CFA6DFE8}", () => {});
    using agile1 = typedHandler.QueryInterface(IAgileObject);
    using marshal1 = typedHandler.QueryInterface(IMarshal);
    assert.ok(agile1.address !== 0n);
    assert.ok(marshal1.address !== 0n);

    using delegate0 = createDelegateHandler("{A4ED5C81-76C9-40BD-8BE6-B1D90FB20AE7}", 0, () => {});
    using agile2 = delegate0.QueryInterface(IAgileObject);
    using marshal2 = delegate0.QueryInterface(IMarshal);
    assert.ok(agile2.address !== 0n);
    assert.ok(marshal2.address !== 0n);
  });

  it("boxes and unboxes every WinRT PropertyValue scalar, GUID, DateTime, TimeSpan, geometry, and WinRTObject", () => {
    roInitialize();

    // Auto-inferred boxValue / unboxValue
    assert.equal(boxValue(null), null);
    assert.equal(boxValue(undefined), null);
    assert.equal(unboxValue(null), null);

    {
      using s = boxValue("Hello WinRT!");
      assert.ok(s);
      assert.equal(getPropertyType(s), PropertyType.String);
      assert.equal(unboxValue(s), "Hello WinRT!");
    }
    {
      using b = boxValue(true);
      assert.ok(b);
      assert.equal(getPropertyType(b), PropertyType.Boolean);
      assert.equal(unboxValue(b), true);
    }
    {
      using i = boxValue(-42);
      assert.ok(i);
      assert.equal(getPropertyType(i), PropertyType.Int32);
      assert.equal(unboxValue(i), -42);
    }
    {
      using d = boxValue(3.5);
      assert.ok(d);
      assert.equal(getPropertyType(d), PropertyType.Double);
      assert.equal(unboxValue(d), 3.5);
    }
    {
      using i64 = boxValue(-9000000000000n);
      assert.ok(i64);
      assert.equal(getPropertyType(i64), PropertyType.Int64);
      assert.equal(unboxValue(i64), -9000000000000n);
    }
    {
      const big = 10000000000000000000n; // > 2^63 - 1
      using u64 = boxValue(big);
      assert.ok(u64);
      assert.equal(getPropertyType(u64), PropertyType.UInt64);
      assert.equal(unboxValue(u64), big);
    }
    {
      const g = new GUID("{12345678-1234-5678-9ABC-DEF012345678}");
      using bg = boxValue(g);
      assert.ok(bg);
      assert.equal(getPropertyType(bg), PropertyType.Guid);
      const out = unboxValue(bg) as GUID;
      assert.ok(out instanceof GUID);
      assert.equal(out.equals(g), true);
    }
    {
      const now = new Date("2026-11-29T10:30:00.000Z");
      assert.equal(winRTDateTimeToDate(dateToWinRTDateTime(now)).getTime(), now.getTime());
      using dt = boxValue(now);
      assert.ok(dt);
      assert.equal(getPropertyType(dt), PropertyType.DateTime);
      const out = unboxValue(dt) as Date;
      assert.ok(out instanceof Date);
      assert.equal(out.getTime(), now.getTime());
    }

    // Explicit typed boxers
    {
      using u8 = boxUInt8(200);
      assert.equal(getPropertyType(u8), PropertyType.UInt8);
      assert.equal(unboxValue(u8), 200);

      using i16 = boxInt16(-1234);
      assert.equal(getPropertyType(i16), PropertyType.Int16);
      assert.equal(unboxValue(i16), -1234);

      using u16 = boxUInt16(54321);
      assert.equal(getPropertyType(u16), PropertyType.UInt16);
      assert.equal(unboxValue(u16), 54321);

      using i32 = boxInt32(123456);
      assert.equal(unboxValue(i32), 123456);

      using u32 = boxUInt32(3000000000);
      assert.equal(getPropertyType(u32), PropertyType.UInt32);
      assert.equal(unboxValue(u32), 3000000000);

      using i64 = boxInt64(-5n);
      assert.equal(unboxValue(i64), -5n);

      using u64 = boxUInt64(99n);
      assert.equal(getPropertyType(u64), PropertyType.UInt64);
      assert.equal(unboxValue(u64), 99n);

      using f32 = boxSingle(1.25);
      assert.equal(getPropertyType(f32), PropertyType.Single);
      assert.equal(unboxValue(f32), 1.25);

      using f64 = boxDouble(2.75);
      assert.equal(unboxValue(f64), 2.75);

      using bool = boxBoolean(false);
      assert.equal(unboxValue(bool), false);

      using str = boxString("explicit");
      assert.equal(unboxValue(str), "explicit");

      using guid = boxGuid("{AABBCCDD-1122-3344-5566-778899AABBCC}");
      assert.equal((unboxValue(guid) as GUID).equals("{AABBCCDD-1122-3344-5566-778899AABBCC}"), true);

      using dt = boxDateTime(dateToWinRTDateTime(new Date("2025-01-01T00:00:00.000Z")));
      assert.equal((unboxValue(dt) as Date).toISOString(), "2025-01-01T00:00:00.000Z");

      using ts = boxTimeSpan(15_000_000n); // 1.5 seconds in 100ns ticks
      assert.equal(getPropertyType(ts), PropertyType.TimeSpan);
      assert.equal(unboxValue(ts), 15_000_000n);

      using pt = boxPoint({ X: 10.5, Y: 20.25 });
      assert.equal(getPropertyType(pt), PropertyType.Point);
      assert.deepEqual(unboxValue(pt), { X: 10.5, Y: 20.25 });

      using sz = boxSize({ Width: 320, Height: 240 });
      assert.equal(getPropertyType(sz), PropertyType.Size);
      assert.deepEqual(unboxValue(sz), { Width: 320, Height: 240 });

      using rc = boxRect({ X: 1, Y: 2, Width: 30, Height: 40 });
      assert.equal(getPropertyType(rc), PropertyType.Rect);
      assert.deepEqual(unboxValue(rc), { X: 1, Y: 2, Width: 30, Height: 40 });
    }

    // Non-IPropertyValue WinRT object passes through boxValue (AddRef) and unboxValue unchanged.
    {
      using propSet = new WinRTObject(activateInstance("Windows.Foundation.Collections.PropertySet"));
      assert.equal(getPropertyType(propSet), null);
      assert.equal(unboxValue(propSet), propSet);
      using boxedRef = boxValue(propSet);
      assert.ok(boxedRef);
      assert.equal(boxedRef.raw.isSameObject(propSet.raw), true);
    }
  });

  it("creates and resolves WinRTWeakRef via WinRTObject.asWeak() and tryAsWeak()", () => {
    roInitialize();

    // Real system WinRT object implementing IWeakReferenceSource: Windows.Foundation.Collections.PropertySet
    const strong = new WinRTObject(activateInstance("Windows.Foundation.Collections.PropertySet"));
    using weak = strong.asWeak();
    assert.ok(weak.address !== 0n);
    assert.equal(weak.released, false);

    {
      using upgraded = weak.resolve();
      assert.ok(upgraded);
      assert.equal(upgraded.raw.isSameObject(strong.raw), true);
      assert.equal(upgraded.getRuntimeClassName(), "Windows.Foundation.Collections.PropertySet");
    }

    // Once the strong reference is released, resolve() returns null cleanly.
    strong.dispose();
    assert.equal(weak.resolve(), null);

    // JS COMObject implementing IWeakReferenceSource also works via WinRTObject.tryAsWeak().
    class WeakServer extends COMObject {
      static _com_interfaces_ = [IInspectable, IWeakReferenceSource];
    }
    const server = new WeakServer();
    const wrapped = new WinRTObject(server.QueryInterface(IInspectable));
    using serverWeak = wrapped.tryAsWeak();
    assert.ok(serverWeak);
    {
      using alive = serverWeak.resolve();
      assert.ok(alive);
    }
    wrapped.dispose();
    assert.equal(serverWeak.resolve(), null);
  });

  it("propagates GetResults() error + IRestrictedErrorInfo and supports AbortSignal cancellation in awaitWinRT*", async () => {
    roInitialize();

    // 1. Failing WinRT async operation: GetResults() originates IRestrictedErrorInfo.
    class FailingAsyncOp extends COMObject {
      static _com_interfaces_ = [IAsyncOperationRaw, IAsyncInfo];
      closed = false;
      get_Status(out: bigint | null): number {
        if (out) writeValue(out, c_int32, AsyncStatus.Error);
        return S_OK;
      }
      get_ErrorCode(out: bigint | null): number {
        if (out) writeValue(out, c_int32, E_ACCESSDENIED);
        return S_OK;
      }
      GetResults(_out: bigint | null): number {
        throw new COMError(E_ACCESSDENIED, { text: "Mock async access denied" });
      }
      Close(): number {
        this.closed = true;
        return S_OK;
      }
    }

    const failing = new FailingAsyncOp();
    const opAddr = failing.QueryInterface(IAsyncOperationRaw).detach();
    await assert.rejects(
      awaitWinRTAsync(opAddr, (op) => {
        const out = new c_void_p(0n);
        sync(op).GetResults(byref(out));
        return out.value;
      }),
      (err: unknown) => err instanceof COMError && err.hresult === E_ACCESSDENIED,
    );
    assert.equal(failing.closed, true);

    // 2. AbortSignal cancellation (pre-aborted and in-flight) cancels IAsyncInfo and rejects with signal.reason.
    class PendingAsyncAction extends COMObject {
      static _com_interfaces_ = [IAsyncAction, IAsyncInfo];
      canceled = false;
      closed = false;
      get_Status(out: bigint | null): number {
        if (out) writeValue(out, c_int32, this.canceled ? AsyncStatus.Canceled : AsyncStatus.Started);
        return S_OK;
      }
      put_Completed(_handler: bigint | null): number {
        return S_OK;
      }
      Cancel(): number {
        this.canceled = true;
        return S_OK;
      }
      Close(): number {
        this.closed = true;
        return S_OK;
      }
    }

    // 2a. Pre-aborted signal
    const pre = new PendingAsyncAction();
    const preCtrl = new AbortController();
    const preReason = new Error("pre-aborted-winrt");
    preCtrl.abort(preReason);
    await assert.rejects(awaitWinRTAction(pre.QueryInterface(IAsyncAction).detach(), { signal: preCtrl.signal }), (err: unknown) => err === preReason);
    assert.equal(pre.canceled, true);
    assert.equal(pre.closed, true);

    // 2b. In-flight abort
    const inflight = new PendingAsyncAction();
    const ctrl = new AbortController();
    const reason = new Error("inflight-aborted-winrt");
    const promise = awaitWinRTAction(inflight.QueryInterface(IAsyncAction).detach(), { timeoutMs: 5000, signal: ctrl.signal });
    setTimeout(() => ctrl.abort(reason), 15);
    await assert.rejects(promise, (err: unknown) => err === reason);
    assert.equal(inflight.canceled, true);
    assert.equal(inflight.closed, true);
  });

  it("delegates Win32 message pump helpers cleanly to @node-ctypes/comtypes without stalling callAsync", async () => {
    assert.equal(typeof pumpWin32Messages(), "number");
    assert.equal(typeof waitAndPumpWin32Messages(1), "number");
    const k32 = loadWin32Dll("kernel32.dll");
    const GetTickCount64 = k32.func("GetTickCount64", c_uint64, []);
    using loop = startWin32MessageLoop(4);
    const t0 = performance.now();
    for (let i = 0; i < 60; i++) {
      await GetTickCount64.callAsync();
    }
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 300, `Expected startWin32MessageLoop not to stall callAsync, took ${elapsed.toFixed(1)}ms`);
    loop.stop();
    // Idempotent stop
    loop.stop();
    void getActivationFactory;
  });

  it("implements custom WinRT interfaces via implementWinRT() with IInspectable, IAgileObject, and WeakRef", () => {
    let closed = false;
    const impl = implementWinRT(
      [IClosable],
      {
        Close() {
          closed = true;
          return S_OK;
        },
      },
      { className: "NodeWindows.TestClosable", trustLevel: TrustLevel.PartialTrust },
    );

    using obj = impl.toWinRTObject();
    assert.equal(obj.getRuntimeClassName(), "NodeWindows.TestClosable");

    // Verify IInspectable::GetTrustLevel & GetIids
    using insp = obj.queryInterface(IInspectable);
    const trustOut = new c_int32(-1);
    sync(insp).GetTrustLevel(byref(trustOut));
    assert.equal(trustOut.value, TrustLevel.PartialTrust);

    const countOut = new c_int32(0);
    const iidsPtrOut = new c_void_p(0n);
    sync(insp).GetIids(byref(countOut), byref(iidsPtrOut));
    assert.equal(countOut.value, 1);
    assert.ok(iidsPtrOut.value && iidsPtrOut.value !== 0n);
    CoTaskMemFree(iidsPtrOut.value);

    // Agile + WeakRef support
    using agile = obj.queryInterface(IAgileObject);
    assert.ok(agile.address !== 0n);
    using weak = obj.asWeak();
    using upgraded = weak.resolve();
    assert.ok(upgraded);
    assert.equal(upgraded.getRuntimeClassName(), "NodeWindows.TestClosable");

    // Custom WinRT interface method dispatch (IClosable::Close)
    using closable = obj.queryInterface(IClosable);
    sync(closable).Close();
    assert.equal(closed, true);
  });

  it("auto-boxes WinRT Object and IReference<T> (scalars, Char16, custom enums/structs) and preserves raw 0n pointers", () => {
    roInitialize();

    // 1. marshalInspectableArg: null/undefined/0n pass as NULL without boxing; small/negative scalar bigints reject with RangeError; scalars box cleanly
    assert.deepEqual(marshalInspectableArg(null), { ptr: 0n, owned: null });
    assert.deepEqual(marshalInspectableArg(undefined), { ptr: 0n, owned: null });
    assert.deepEqual(marshalInspectableArg(0n), { ptr: 0n, owned: null });
    assert.throws(() => marshalInspectableArg(1024n), RangeError);
    assert.throws(() => marshalInspectableArg(-1n), RangeError);

    {
      using ch = boxChar16("A");
      assert.equal(getPropertyType(ch), PropertyType.Char16);
      assert.equal(unboxValue(ch), "A");
    }

    {
      const mStr = marshalInspectableArg("AutoBoxed");
      assert.ok(mStr.ptr !== 0n && mStr.owned !== null);
      try {
        assert.equal(unboxValue(mStr.owned), "AutoBoxed");
      } finally {
        mStr.owned.Release();
      }
    }

    // 2. marshalReferenceArg: native PropertyValue IReference<Boolean> + custom struct IReference<T>
    const boolRefPiid = referencePiid("b1");
    {
      assert.deepEqual(marshalReferenceArg(null, boolRefPiid, (v: boolean) => boxBoolean(v)), { ptr: 0n, owned: null });
      const mBool = marshalReferenceArg(true, boolRefPiid, (v: boolean) => boxBoolean(v));
      assert.ok(mBool.ptr !== 0n && mBool.owned !== null);
      // Detach ownership into readReference to verify exact IReference<bool>::get_Value ABI slot!
      const val = readReference(mBool.owned.detach(), (ref) => {
        const out = new c_int32(0);
        sync(ref).get_Value(byref(out));
        return (out.value & 0xff) !== 0;
      });
      assert.equal(val, true);
    }

    // Custom enum IReference<T> via boxCustomReference (including IPropertyValue contract & E_POINTER check)
    const enumRefPiid = referencePiid("enum(Test.MyEnum;i4)");
    {
      assert.deepEqual(marshalReferenceArg(0n, enumRefPiid, () => boxInt32(0)), { ptr: 0n, owned: null });
      assert.throws(() => marshalReferenceArg(42n, enumRefPiid, () => boxInt32(0)), RangeError);

      const mEnum = marshalReferenceArg(77, enumRefPiid, (v: number) => boxCustomReference(enumRefPiid, (out) => writeValue(out, c_int32, v)));
      assert.ok(mEnum.ptr !== 0n && mEnum.owned !== null);
      {
        assert.equal(IPropertyValue.allMethods.length, 45, "IPropertyValue must expose all 45 ABI vtable slots (6 base + 39 methods)");
        using pv = mEnum.owned.QueryInterface(IPropertyValue);
        const tBox = new c_int32(-1);
        sync(pv).get_Type(byref(tBox));
        assert.equal(tBox.value, PropertyType.OtherType);
        const numBox = new c_uint8(1);
        sync(pv).get_IsNumericScalar(byref(numBox));
        assert.equal(numBox.value, 0);
        // Null out-pointer returns E_POINTER (-2147467261)
        assert.throws(() => sync(pv).get_Type(0n), (err: unknown) => err instanceof COMError && err.hresult === -2147467261);
        // Trailing array slots (slots 26..44, including final slot 44 GetRectArray) return TYPE_E_TYPEMISMATCH (-2147316576) / E_POINTER
        const arrLen = new c_uint32(99);
        const arrData = new c_void_p(123n);
        assert.throws(
          () => sync(pv).GetUInt8Array(byref(arrLen), byref(arrData)),
          (err: unknown) => err instanceof COMError && err.hresult === -2147316576,
        );
        assert.equal(arrLen.value, 0);
        assert.equal(arrData.value, null);
        assert.throws(
          () => sync(pv).GetRectArray(byref(arrLen), byref(arrData)),
          (err: unknown) => err instanceof COMError && err.hresult === -2147316576,
        );
        assert.throws(
          () => sync(pv).GetRectArray(0n, 0n),
          (err: unknown) => err instanceof COMError && err.hresult === -2147467261,
        );
      }
      const val = readReference(mEnum.owned.detach(), (ref) => {
        const out = new c_int32(0);
        sync(ref).get_Value(byref(out));
        return Number(out.value);
      });
      assert.equal(val, 77);
    }
  });

  it("handles wrapVector / wrapMap ownership safely across WinRTObject, COMPointer, MarshalledWinRTPointer, and PropertySet", () => {
    roInitialize();

    // Live Windows.Foundation.Collections.PropertySet implements IMap<string, Object>
    using propSet = new WinRTObject(activateInstance("Windows.Foundation.Collections.PropertySet"));
    const imapPiid = mapPiid("string", "cinterface(IInspectable)");
    const iterPiid = mapIterablePiid("string", "cinterface(IInspectable)");

    using map = wrapMap<string, unknown, string, string | number | boolean>(
      propSet,
      c_void_p,
      c_void_p,
      iterPiid,
      (key, invoke) => {
        using boxedKey = boxString(key);
        // Extract raw HSTRING via IPropertyValue::GetString? Even simpler: createHString via withHString!
        // Here we pass HSTRING directly through IPropertyValue GetString for testing:
        const pv = boxedKey.queryInterface({
          ...IInspectable,
        } as any);
        pv.Release();
        void invoke;
      },
      () => {},
      () => null,
      () => "",
      () => null,
      { iid: imapPiid },
    );
    assert.ok(map);
    assert.equal(map.size, 0);

    // Verify MarshalledWinRTPointer ownership transfer (both QI-owned and fast-path owned === null)
    const qOwned = queryWinRTArgPointer(propSet, imapPiid);
    assert.ok(qOwned.owned !== null);
    using mapFromQi = wrapMap(qOwned, c_void_p, c_void_p, iterPiid, () => {}, () => {}, () => null, () => "", () => null);
    assert.ok(mapFromQi);
    // qOwned.owned was detached cleanly into mapFromQi so disposing both never double-releases!
    assert.equal(qOwned.owned.released, true);

    const qExact = queryWinRTArgPointer(propSet, imapPiid);
    assert.ok(qExact.owned !== null);
    using exactPtr = qExact.owned;
    const qFast = queryWinRTArgPointer(exactPtr, imapPiid);
    assert.equal(qFast.owned, null);
    using mapFromFast = wrapMap(qFast, c_void_p, c_void_p, iterPiid, () => {}, () => {}, () => null, () => "", () => null);
    assert.ok(mapFromFast);

    // Verify wrapVector null safety
    assert.equal(wrapVector(null, c_void_p, () => null, () => {}), null);
    assert.equal(wrapVector(0n, c_void_p, () => null, () => {}), null);
    void pinterfaceSignature;
    void WINRT_GENERIC_GUIDS;
    void computePiid;
    void readAndDeleteHString;
  });

  it("waits without artificial 30s timeout by default in awaitWinRTAction while honoring explicit timeoutMs", async () => {
    roInitialize();

    class ControlledAsyncAction extends COMObject {
      static _com_interfaces_ = [IAsyncAction, IAsyncInfo];
      status: number = AsyncStatus.Started;
      canceled = false;
      closed = false;
      handlerPtr = 0n;
      get_Status(out: bigint | null): number {
        if (out) writeValue(out, c_int32, this.status);
        return S_OK;
      }
      put_Completed(handler: bigint | null): number {
        this.handlerPtr = BigInt(handler ?? 0n);
        return S_OK;
      }
      GetResults(): number {
        return S_OK;
      }
      Cancel(): number {
        this.canceled = true;
        this.status = AsyncStatus.Canceled;
        return S_OK;
      }
      Close(): number {
        this.closed = true;
        return S_OK;
      }
    }

    // Explicit timeoutMs rejects and cancels cleanly
    const timed = new ControlledAsyncAction();
    await assert.rejects(awaitWinRTAction(timed.QueryInterface(IAsyncAction).detach(), { timeoutMs: 20 }), /timed out after 20ms/);
    assert.equal(timed.canceled, true);
    assert.equal(timed.closed, true);

    // Large timeoutMs (> 0x7fffffff, 32-bit signed max) must NOT overflow setTimeout to 1ms
    const hugeTimed = new ControlledAsyncAction();
    const hugeCtrl = new AbortController();
    const hugePromise = awaitWinRTAction(hugeTimed.QueryInterface(IAsyncAction).detach(), {
      timeoutMs: 3_000_000_000,
      signal: hugeCtrl.signal,
    });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(hugeTimed.canceled, false, "timeoutMs > 0x7fffffff must not trigger premature 1ms timeout");
    const abortErr = new Error("abort-huge-timer");
    hugeCtrl.abort(abortErr);
    await assert.rejects(hugePromise, (e: unknown) => e === abortErr);
    assert.equal(hugeTimed.canceled, true);
    assert.equal(hugeTimed.closed, true);
  });

  it("pins strings (including embedded NULs), buffers, and callbacks inside Win32Structure and supports STA executor & MAKEINTRESOURCE", async () => {
    const TestCb = WINFUNCTYPE(c_int32, c_int32);
    interface MockWin32StructFields {
      filter?: string | Buffer | bigint | null;
      fileBuf?: Buffer | bigint | null;
      cb?: { readonly pointer: bigint } | ((x: number) => number) | bigint | null;
    }
    class MockWin32Struct extends Win32Structure<MockWin32StructFields> {
      static _ptrFields_: Readonly<Record<string, "utf16" | "ansi" | "ptr">> = { filter: "utf16", fileBuf: "ptr", cb: "ptr" };
      static _fields_: ReadonlyArray<readonly [string, any]> = [
        ["filter", c_void_p],
        ["fileBuf", c_void_p],
        ["cb", c_void_p],
      ];
      declare filter: bigint | null;
      declare fileBuf: bigint | null;
      declare cb: bigint | null;
    }

    // Assign ephemeral strings/buffers in an inner block so only MockWin32Struct retains them
    let expectedCbPtr = 0n;
    const st = (() => {
      const cb = TestCb((x: number) => x + 1);
      expectedCbPtr = cb.pointer;
      const s = new MockWin32Struct({
        filter: "PKCS#12\0*.p12\0",
        fileBuf: Buffer.from([0x11, 0x22, 0x33, 0x44]),
        cb,
      });
      return s;
    })();

    const filterPtr = (st as unknown as { filter: bigint | null }).filter;
    const bufPtr = (st as unknown as { fileBuf: bigint | null }).fileBuf;
    const cbPtr = (st as unknown as { cb: bigint | null }).cb;
    assert.ok(filterPtr && filterPtr !== 0n);
    assert.ok(bufPtr && bufPtr !== 0n);
    assert.equal(cbPtr, expectedCbPtr);

    // Verify embedded NUL + trailing NUL UTF-16LE code units were preserved accurately
    const filterChars = [...array(c_uint16, 15).from_address(filterPtr)];
    const expectedChars = [..."PKCS#12\0*.p12\0\0"].map((c) => c.charCodeAt(0));
    assert.deepEqual(filterChars, expectedChars);

    // Property setter path also pins and updates cleanly
    (st as unknown as { filter: unknown }).filter = "Updated";
    const updatedPtr = (st as unknown as { filter: bigint | null }).filter;
    assert.ok(updatedPtr && updatedPtr !== 0n && updatedPtr !== filterPtr);
    const updatedChars = [...array(c_uint16, 8).from_address(updatedPtr)];
    assert.deepEqual(
      updatedChars,
      [..."Updated\0"].map((c) => c.charCodeAt(0)),
    );

    // Mirror-mode critical regression test: Win32Structure.from_address(...) & from_buffer_copy(...) must also use patched pointer/string writers!
    const rawBacking = new (array(c_uint8, sizeof(MockWin32Struct)))();
    const backingAddr = addressof(rawBacking);
    const mirrored = MockWin32Struct.from_address(backingAddr);
    (mirrored as unknown as { filter: unknown }).filter = "Mirror\0OK\0";
    const mirroredFilterPtr = (mirrored as unknown as { filter: bigint | null }).filter;
    assert.ok(mirroredFilterPtr && mirroredFilterPtr !== 0n);
    assert.deepEqual(
      [...array(c_uint16, 11).from_address(mirroredFilterPtr)],
      [..."Mirror\0OK\0\0"].map((c) => c.charCodeAt(0)),
    );
    const copiedStruct = MockWin32Struct.from_buffer_copy(mirrored._buffer);
    assert.equal((copiedStruct as unknown as { filter: bigint | null }).filter, mirroredFilterPtr);

    // Subclassing Win32Structure (with or without extra `_fields_`) must inherit `_ptrFields_` and base field order
    class SubNoFields extends MockWin32Struct {}
    const sub1 = new SubNoFields({ filter: "Sub\0One\0" });
    const sub1Ptr = (sub1 as unknown as { filter: bigint | null }).filter;
    assert.ok(sub1Ptr && sub1Ptr !== 0n);
    assert.deepEqual(
      [...array(c_uint16, 9).from_address(sub1Ptr)],
      [..."Sub\0One\0\0"].map((c) => c.charCodeAt(0)),
    );

    class SubWithExtra extends MockWin32Struct {
      static _fields_ = [["extra", c_uint32]] as const;
      declare extra: number;
    }
    const sub2 = new SubWithExtra({ filter: "SubExtra", extra: 777 } as any);
    assert.equal(sub2.extra, 777);
    const sub2Ptr = (sub2 as unknown as { filter: bigint | null }).filter;
    assert.ok(sub2Ptr && sub2Ptr !== 0n);
    (sub2 as unknown as { filter: unknown }).filter = "SubPropSet";
    const sub2Updated = (sub2 as unknown as { filter: bigint | null }).filter;
    assert.ok(sub2Updated && sub2Updated !== 0n && sub2Updated !== sub2Ptr);
    const subPos = new (SubWithExtra as any)("PositionalSub", Buffer.from([9, 8]), null, 456);
    assert.equal(subPos.extra, 456);
    assert.ok(subPos.filter && subPos.filter !== 0n);

    // MAKEINTRESOURCE, slab-safe UTF-16LE Buffer termination, & `[In, Out]` ANSI `PSTR` helpers
    const k32Str = loadWin32Dll("kernel32.dll", "winapi", false);
    const lstrlenW = k32Str.func("lstrlenW", c_int32, [c_wchar_p]);
    const lstrlenA = k32Str.func("lstrlenA", c_int32, [c_char_p]);
    const lstrlenAVoid = k32Str.func("lstrlenA", c_int32, [c_void_p]);

    // Dirty Node Buffer pool slab sandwich around an unterminated UTF-16LE `Buffer.from("Hello", "utf16le")`
    const dirtyBefore = Buffer.allocUnsafe(256).fill(0x41);
    const helloUtf16 = Buffer.from("Hello", "utf16le");
    const dirtyAfter = Buffer.allocUnsafe(256).fill(0x42);
    assert.equal(lstrlenW(unwrapWin32WideString(helloUtf16) as any), 5, "unterminated UTF-16LE Buffer must not over-read adjacent pool slab bytes");
    void [dirtyBefore, dirtyAfter];

    const outAnsiStr = unwrapWin32OutAnsiString("cmd.exe /c echo hi");
    assert.ok(Buffer.isBuffer(outAnsiStr));
    assert.equal(lstrlenA(outAnsiStr), 18);
    assert.equal(lstrlenAVoid(outAnsiStr), 18);
    const inplaceBuf = Buffer.alloc(32);
    assert.equal(unwrapWin32OutAnsiString(inplaceBuf), inplaceBuf, "writable Buffer must pass in-place without copying");

    assert.equal(unwrapWin32WideString(0), null);
    assert.equal(unwrapWin32WideString("Hello"), "Hello");
    assert.ok(unwrapWin32WideString(32512) !== null);
    assert.ok(unwrapWin32WideString(Buffer.alloc(16)) instanceof Uint8Array);
    const uBuf = create_unicode_buffer("WideCharBuf");
    const uUnwrapped = unwrapWin32WideString(uBuf as any);
    assert.ok(uUnwrapped !== null);
    const aBuf = create_string_buffer("AnsiCharBuf");
    const aUnwrapped = unwrapWin32AnsiString(aBuf as any);
    assert.ok(aUnwrapped !== null);
    assert.equal(unwrapWin32AnsiString(0n), null);
    assert.ok(unwrapWin32AnsiString(42) !== null);

    // Partial-read Disposable cleanup in readVectorView & lazy early-break cleanup in iterateVectorView
    class MockVectorView extends COMObject {
      static _com_interfaces_ = [IVectorViewRaw];
      readIndices: number[] = [];
      get_Size(out: bigint | null): number {
        if (out) writeValue(out, c_uint32, 3);
        return S_OK;
      }
      GetAt(index: number, out: bigint | null): number {
        this.readIndices.push(index);
        if (out) writeValue(out, c_int32, index * 10);
        return S_OK;
      }
    }

    let disposedFirst = false;
    const mockView1 = new MockVectorView();
    assert.throws(() => {
      readVectorView(mockView1.QueryInterface(IVectorViewRaw).detach(), (_view, idx) => {
        if (idx === 1) throw new Error("boom-at-1");
        return {
          idx,
          [Symbol.dispose]() {
            disposedFirst = true;
          },
        };
      });
    }, /boom-at-1/);
    assert.equal(disposedFirst, true, "readVectorView must dispose already-read items on partial failure");

    const mockView2 = new MockVectorView();
    const seenLazy: number[] = [];
    for (const v of iterateVectorView(mockView2.QueryInterface(IVectorViewRaw).detach(), (view, idx) => {
      const box = new c_int32(0);
      sync(view).GetAt(idx, byref(box));
      return box.value;
    })) {
      seenLazy.push(v);
      break;
    }
    assert.deepEqual(seenLazy, [0]);
    assert.deepEqual(mockView2.readIndices, [0], "iterateVectorView must stop reading elements immediately on early break");

    // createStaExecutor() initializes COM in STA mode (`APTTYPE_STA` = 0 or `APTTYPE_MAINSTA` = 3)
    const ole32 = loadWin32Dll("ole32.dll", "winapi", false);
    const CoGetApartmentType = ole32.func("CoGetApartmentType", c_int32, [c_void_p, c_void_p]);
    const kernel32 = loadWin32Dll("kernel32.dll", "winapi", false);
    const GetCurrentThreadId = kernel32.func("GetCurrentThreadId", c_uint32, []);

    await using sta = createStaExecutor({ name: "unit-sta-test" });
    assert.equal(sta.closed, false);
    const aptType = new c_int32(-1);
    const aptQualifier = new c_int32(-1);
    const hr = await sta.run((exec) => CoGetApartmentType.callOn(exec, byref(aptType), byref(aptQualifier)) as Promise<number>);
    assert.equal(hr, 0);
    assert.ok(aptType.value === 0 || aptType.value === 3, `expected STA apartment (0 or 3), got ${aptType.value}`);

    // Direct ExecutorTarget compatibility (`fn.callOn(sta, ...)`) + sticky OS thread affinity
    const tid1 = await (GetCurrentThreadId as any).callOn(sta);
    const tid2 = await (GetCurrentThreadId as any).callOn(sta);
    assert.equal(tid1, tid2);
    assert.notEqual(tid1, GetCurrentThreadId());

    await sta.close();
    assert.equal(sta.closed, true);

    // CLI `node-windows search` smoke check
    const cliPath = resolve(import.meta.dirname, "../../dist/cli/index.js");
    const cliRes = spawnSync(process.execPath, [cliPath, "search", "OcrEngine", "--filter", "Media"], { encoding: "utf8" });
    assert.equal(cliRes.status, 0, cliRes.stderr);
    assert.match(cliRes.stdout, /Windows\.Media\.Ocr\s+class\s+OcrEngine/);

    // Standalone top-level `await` process test for `awaitWinRTAction` with default `timeoutMs = 0`:
    // verifies Node.js event loop stays ref'd until background `.unref()`'d COM completion fires!
    const distUrl = new URL("../../dist/index.js", import.meta.url).href;
    const topLevelScript = [
      `import { AsyncStatus, awaitWinRTAction, comtypes, ctypes, IAsyncAction, IAsyncActionCompletedHandler, IAsyncInfo, roInitialize } from ${JSON.stringify(distUrl)};`,
      `const { c_int32, writeValue } = ctypes;`,
      `const { COMObject, COMPointer, S_OK, sync } = comtypes;`,
      `roInitialize();`,
      `class BgAction extends COMObject {`,
      `  static _com_interfaces_ = [IAsyncAction, IAsyncInfo];`,
      `  static _threading_ = "free";`,
      `  status = AsyncStatus.Started;`,
      `  get_Status(out) { if (out) writeValue(out, c_int32, this.status); return S_OK; }`,
      `  put_Completed(hAddr) {`,
      `    const h = COMPointer.fromAddress(BigInt(hAddr), IAsyncActionCompletedHandler, { addRef: true });`,
      `    setTimeout(() => {`,
      `      this.status = AsyncStatus.Completed;`,
      `      sync(h).onCompleted(0n, AsyncStatus.Completed);`,
      `      h.Release();`,
      `    }, 35).unref();`,
      `    return S_OK;`,
      `  }`,
      `  GetResults() { return S_OK; }`,
      `  Cancel() { return S_OK; }`,
      `  Close() { return S_OK; }`,
      `}`,
      `const act = new BgAction();`,
      `await awaitWinRTAction(act.QueryInterface(IAsyncAction).detach());`,
      `console.log("TOP_LEVEL_AWAIT_OK");`,
    ].join("\n");
    const tlaRes = spawnSync(process.execPath, ["--input-type=module", "-e", topLevelScript], { encoding: "utf8" });
    assert.equal(tlaRes.status, 0, `top-level await exited early (${tlaRes.status}): ${tlaRes.stderr}`);
    assert.doesNotMatch(tlaRes.stderr, /Detected unsettled top-level await/);
    assert.match(tlaRes.stdout, /TOP_LEVEL_AWAIT_OK/);

    // `IReference<UInt64 | Int64>` `{ boxBigInt: true }` full 64-bit precision (including `0n` and `> MAX_SAFE_INTEGER`)
    const u64RefPiid = referencePiid("u8");
    for (const bigVal of [0n, 512n, 1048576n, 0x0123_4567_89ab_cdefn]) {
      const mU64 = marshalReferenceArg(bigVal, u64RefPiid, (v: bigint) => boxUInt64(v), { boxBigInt: true });
      assert.ok(mU64.ptr !== 0n && mU64.owned !== null);
      const roundTrip = readReference(mU64.owned.detach(), (ref) => {
        const out = new c_uint64(0n);
        sync(ref).get_Value(byref(out));
        return BigInt(out.value);
      });
      assert.equal(roundTrip, bigVal);
    }

    // `createWinRTDelegate` exact FFI ABI slots (`Boolean` 1-byte `c_uint8`, signed `c_int32`, `XMM` `c_double`, `GUID`, and `Structure`)
    class MockPoint extends Structure {
      static _fields_ = [
        ["X", c_float],
        ["Y", c_float],
      ];
      declare X: number;
      declare Y: number;
    }
    const typedDelIid = "{11223344-5566-7788-99AA-BBCCDDEEFF00}";
    let seenDelArgs: [boolean, number, number, string, number, number] | null = null;
    using delPtr = createWinRTDelegate(typedDelIid, [c_uint8, c_int32, c_double, GUID, MockPoint], (b: number, i: number, d: number, g: GUID, pt: MockPoint) => {
      seenDelArgs = [Boolean(b), i, d, g.toString().toUpperCase(), pt.X, pt.Y];
    });
    const CallerIface = COMInterface({
      name: "CallerIface",
      iid: typedDelIid,
      extends: IUnknown,
      methods: [STDMETHOD(HRESULT, "Invoke", [c_uint8, c_int32, c_double, GUID, MockPoint])],
    });
    using typedCaller = delPtr.QueryInterface(CallerIface);
    const inGuid = new GUID("{AABBCCDD-EEFF-0011-2233-445566778899}");
    const inPt = new MockPoint({ X: 12.5, Y: -7.25 });
    sync(typedCaller).Invoke(0, -42, 3.125, inGuid, inPt);
    assert.deepEqual(seenDelArgs, [false, -42, 3.125, "{AABBCCDD-EEFF-0011-2233-445566778899}", 12.5, -7.25]);

    // `WinRTStruct` (`HSTRING` + `c_bool` fields) in both normal & mirror `from_address` modes
    interface MockSortEntryFields {
      PropertyName?: string;
      AscendingOrder?: boolean;
    }
    class MockSortEntry extends WinRTStruct<MockSortEntryFields> {
      static _hstringFields_ = ["PropertyName"];
      static _fields_ = [
        ["PropertyName", c_void_p],
        ["AscendingOrder", c_bool],
      ];
      declare PropertyName: string;
      declare AscendingOrder: boolean;
    }
    const sortEntry = new MockSortEntry({ PropertyName: "System.ItemNameDisplay", AscendingOrder: true });
    assert.equal(sortEntry.PropertyName, "System.ItemNameDisplay");
    assert.equal(sortEntry.AscendingOrder, true);
    // `from_buffer_copy` & `ctypes.array(MockSortEntry, N)` must share `keptObjects` HSTRING ownership (no UAF when source overwrites or is GC'd)
    const longPropA = `System.Custom.${"A".repeat(80)}`;
    sortEntry.PropertyName = longPropA;
    const copiedSort = MockSortEntry.from_buffer_copy(sortEntry._buffer);
    sortEntry.PropertyName = "System.DateModified";
    sortEntry.AscendingOrder = false;
    // Churn native HSTRING heap to detect any premature WindowsDeleteString on `copiedSort`'s shared HSTRING
    for (let i = 0; i < 64; i++) {
      using tmp = boxString(`CHURN_${String(i).padStart(4, "0")}_${"Z".repeat(70)}`);
      void tmp;
    }
    assert.equal(copiedSort.PropertyName, longPropA, "from_buffer_copy must retain shared HSTRING after source overwrites field");
    assert.equal(sortEntry.PropertyName, "System.DateModified");
    assert.equal(sortEntry.AscendingOrder, false);

    const sortArr = new (array(MockSortEntry, 1))();
    const longPropB = `System.ArrayElem.${"B".repeat(80)}`;
    (() => {
      sortArr[0] = new MockSortEntry({ PropertyName: longPropB, AscendingOrder: true });
    })();
    assert.equal(sortArr[0].PropertyName, longPropB);
    assert.equal(sortArr[0].AscendingOrder, true);

    const rawSortBacking = new (array(c_uint8, sizeof(MockSortEntry)))();
    const mirrorSort = MockSortEntry.from_address(addressof(rawSortBacking));
    mirrorSort.PropertyName = "System.Size";
    mirrorSort.AscendingOrder = true;
    assert.equal(mirrorSort.PropertyName, "System.Size");
    assert.equal(mirrorSort.AscendingOrder, true);
    const mirrorSort2 = MockSortEntry.from_address(addressof(rawSortBacking));
    assert.equal(mirrorSort2.PropertyName, "System.Size");
    assert.equal(mirrorSort2.AscendingOrder, true);

    // `WinRTObject` fail-fast constructor guard + `implementWinRT` `E_POINTER` guard
    assert.throws(() => new WinRTObject(undefined as any), TypeError);
    const guardImpl = implementWinRT([IClosable], { Close: () => S_OK }, { className: "GuardTest" });
    using guardInsp = guardImpl.QueryInterface(IInspectable);
    assert.throws(() => sync(guardInsp).GetIids(0n, 0n), (err: unknown) => err instanceof COMError && err.hresult === -2147467261);
    assert.throws(() => sync(guardInsp).GetRuntimeClassName(0n), (err: unknown) => err instanceof COMError && err.hresult === -2147467261);
    assert.throws(() => sync(guardInsp).GetTrustLevel(0n), (err: unknown) => err instanceof COMError && err.hresult === -2147467261);

    // `composeWinRTClass` external COM reference safety: disposing `composed` while an external COM holder
    // still retains an `IInspectable` / override reference must NOT free libffi closures until final `Release()`!
    const IMockOverride = COMInterface({
      name: "IMockOverride",
      iid: "{CAFEBABE-1234-5678-9ABC-DEF012345678}",
      extends: IInspectable,
      methods: [STDMETHOD(HRESULT, "OnPing", [c_int32])],
    });
    let pingValue = 0;
    const FakeComposable = {
      createComposed(outerAddr: bigint) {
        const inner = implementWinRT([IClosable], { Close: () => S_OK }, { className: "InnerMock" });
        const innerPtr = inner.QueryInterface(IInspectable).detach();
        const outerPtr = COMPointer.fromAddress(outerAddr, IInspectable, { addRef: true });
        return { instance: new WinRTObject(outerPtr), inner: innerPtr };
      },
    };
    const composed = composeWinRTClass(FakeComposable, {
      className: "ComposedMock",
      overrides: [
        {
          iface: IMockOverride,
          impl: {
            OnPing(_self, x: number) {
              pingValue = x;
              return S_OK;
            },
          },
        },
      ],
    });
    // Simulate external XAML holder acquiring an override interface reference BEFORE `composed.dispose()`
    const externalOverrideRef = composed.instance.queryInterface(IMockOverride);
    composed.dispose();
    // External holder invokes override vtable slot AFTER `composed.dispose()` — must still work without UAF!
    sync(externalOverrideRef).OnPing(987);
    assert.equal(pingValue, 987);
    externalOverrideRef.Release();

    // Finding #1 & #3: `duplicateHString`, `WinRTStruct.copyToOut` (`IReference<WinRTStruct>` multi-read without HSTRING UAF/double-free),
    // `WinRTStruct.cloneAs`, and `WinRTStruct.adoptOut` on raw native `from_address` mirror buffers.
    const origHs = createHString("Duplicated_HSTRING_Payload_" + "Q".repeat(60));
    const dupHs = duplicateHString(origHs);
    assert.ok(dupHs !== 0n);
    deleteHString(origHs);
    assert.equal(readAndDeleteHString(dupHs), "Duplicated_HSTRING_Payload_" + "Q".repeat(60));

    const refStructPiid = "{66778899-AABB-CCDD-EEFF-001122334455}";
    const expectedSortProp = "System.ItemNameDisplay_" + "X".repeat(72);
    const boxedSortSource = new MockSortEntry({ PropertyName: expectedSortProp, AscendingOrder: true });
    const marshalledSortRef = marshalReferenceArg(boxedSortSource, refStructPiid, (s: MockSortEntry) =>
      boxCustomReference(refStructPiid, (out$) => WinRTStruct.copyToOut(s, out$)),
    );
    assert.ok(marshalledSortRef.owned !== null);
    for (let pass = 0; pass < 3; pass++) {
      const readCopy = readReference(COMPointer.fromAddress(marshalledSortRef.ptr, IInspectable, { addRef: true }).detach(), (ref) => {
        const outEntry = new MockSortEntry();
        sync(ref).get_Value(addressof(outEntry));
        return WinRTStruct.adoptOut(outEntry);
      })!;
      assert.equal(readCopy.PropertyName, expectedSortProp);
      assert.equal(readCopy.AscendingOrder, true);
    }
    marshalledSortRef.owned.Release();
    for (let i = 0; i < 64; i++) {
      const h = createHString(`OVERWRITE_HEAP_${String(i).padStart(4, "0")}_${"W".repeat(72)}`);
      deleteHString(h);
    }
    assert.equal(boxedSortSource.PropertyName, expectedSortProp, "IReference<WinRTStruct>::get_Value must duplicate HSTRINGs so source never corrupts");

    // Native `[out]` write directly to raw memory + `WinRTStruct.adoptOut(MockSortEntry.from_address(...))` (mirror-mode regression test)
    const rawAdoptBuf = new (array(c_uint8, sizeof(MockSortEntry)))();
    const rawAdoptAddr = addressof(rawAdoptBuf);
    const nativeWrittenHs = createHString("Adopted_From_Mirror_Native_Out_" + "M".repeat(40));
    writeValue(rawAdoptAddr, c_void_p, nativeWrittenHs);
    writeValue(rawAdoptAddr + BigInt(sizeof(c_void_p)), c_uint8, 1);
    const adoptedFromMirror = WinRTStruct.adoptOut(MockSortEntry.from_address(rawAdoptAddr));
    assert.equal(adoptedFromMirror.PropertyName, "Adopted_From_Mirror_Native_Out_" + "M".repeat(40));
    assert.equal(adoptedFromMirror.AscendingOrder, true);
    const clonedFromMirror = WinRTStruct.cloneAs(MockSortEntry, adoptedFromMirror);
    assert.equal(clonedFromMirror.PropertyName, "Adopted_From_Mirror_Native_Out_" + "M".repeat(40));
    assert.equal(clonedFromMirror.AscendingOrder, true);

    // Secondary regression guard for `#1`: incompatible or smaller `Structure` passed to `cloneAs` / `copyToOut` / `copyPlainAs` / `viewPlainAs`
    // must throw `RangeError` / `TypeError` instead of crashing in `WindowsDuplicateString` or over-reading native heap memory.
    class MockRect16 extends Structure {
      static _fields_ = [
        ["X", c_float],
        ["Y", c_float],
        ["Width", c_float],
        ["Height", c_float],
      ];
      declare X: number;
      declare Y: number;
      declare Width: number;
      declare Height: number;
    }
    const smallPt = new MockPoint({ X: 1.5, Y: 2.5 });
    const sameSizePlain = new MockRect16({ X: 1.5, Y: 2.5, Width: 3.5, Height: 4.5 });
    assert.throws(() => WinRTStruct.cloneAs(MockSortEntry, smallPt), RangeError);
    assert.throws(() => WinRTStruct.cloneAs(MockSortEntry, sameSizePlain), TypeError);
    assert.throws(() => WinRTStruct.copyPlainAs(MockRect16, smallPt), RangeError);
    assert.throws(() => WinRTStruct.viewPlainAs(MockRect16, smallPt), RangeError);
    assert.throws(() => WinRTStruct.copyPlainAs(MockRect16, adoptedFromMirror), TypeError);
    assert.throws(() => WinRTStruct.viewPlainAs(MockRect16, adoptedFromMirror), TypeError);
    const copiedPlain = WinRTStruct.copyPlainAs(MockPoint, smallPt);
    assert.equal(copiedPlain.X, 1.5);
    assert.equal(copiedPlain.Y, 2.5);
    const viewedPlain = WinRTStruct.viewPlainAs(MockPoint, smallPt);
    assert.equal(viewedPlain.X, 1.5);
    assert.equal(viewedPlain.Y, 2.5);

    // Finding #2: COM aggregation partial override interface must forward unoverridden slots (including by-value + `[out]` structs) to `innerUnknown`
    const IMockLayoutOverrides = COMInterface({
      name: "IMockLayoutOverrides",
      iid: "{BEEFCAFE-2222-3333-4444-555566667777}",
      extends: IInspectable,
      methods: [
        STDMETHOD(HRESULT, "MeasureOverride", [MockPoint, c_void_p]),
        STDMETHOD(HRESULT, "OnApplyTemplate", []),
      ],
    });
    let innerTemplateCalled = false;
    let outerTemplateCalled = false;
    const PartialComposable = {
      createComposed(outerAddr: bigint) {
        const inner = implementWinRT(
          [IMockLayoutOverrides, IClosable],
          {
            MeasureOverride(avail: MockPoint, outPtr: bigint) {
              const measured = new MockPoint({ X: avail.X * 2, Y: avail.Y * 3 });
              memmove(outPtr, addressof(measured), sizeof(MockPoint));
              return S_OK;
            },
            OnApplyTemplate() {
              innerTemplateCalled = true;
              return S_OK;
            },
            Close: () => S_OK,
          },
          { className: "InnerLayoutMock" },
        );
        const innerPtr = inner.QueryInterface(IInspectable).detach();
        const outerPtr = COMPointer.fromAddress(outerAddr, IInspectable, { addRef: true });
        return { instance: new WinRTObject(outerPtr), inner: innerPtr };
      },
    };
    using partialComposed = composeWinRTClass(PartialComposable, {
      className: "OuterLayoutMock",
      overrides: [
        {
          iface: IMockLayoutOverrides,
          impl: {
            OnApplyTemplate() {
              outerTemplateCalled = true;
              return S_OK;
            },
          },
        },
      ],
    });
    using layoutOv = partialComposed.instance.queryInterface(IMockLayoutOverrides);
    sync(layoutOv).OnApplyTemplate();
    assert.equal(outerTemplateCalled, true);
    assert.equal(innerTemplateCalled, false);
    const measuredOut = new MockPoint();
    sync(layoutOv).MeasureOverride(new MockPoint({ X: 15, Y: 25 }), addressof(measuredOut));
    assert.equal(measuredOut.X, 30, "unoverridden MeasureOverride slot must forward to innerUnknown");
    assert.equal(measuredOut.Y, 75, "unoverridden MeasureOverride slot must populate [out, retval] struct");

    // Finding #4: Disposing `composed.instance.dispose()` directly while an external COM ref remains must keep JS wrapper pinned across V8 `--expose-gc`
    const pinGcScript = [
      `import assert from "node:assert/strict";`,
      `import { composeWinRTClass, comtypes, ctypes, IClosable, IInspectable, implementWinRT, roInitialize, WinRTObject } from ${JSON.stringify(distUrl)};`,
      `const { c_int32 } = ctypes;`,
      `const { COMInterface, COMPointer, HRESULT, S_OK, STDMETHOD, sync } = comtypes;`,
      `roInitialize();`,
      `const IOv = COMInterface({ name: "IOv", iid: "{12344321-ABCD-DCBA-1111-222233334444}", extends: IInspectable, methods: [STDMETHOD(HRESULT, "Ping", [c_int32])] });`,
      `let seen = 0;`,
      `const Fake = { createComposed(outer) { const inner = implementWinRT([IClosable], { Close: () => S_OK }); return { instance: new WinRTObject(COMPointer.fromAddress(outer, IInspectable, { addRef: true })), inner: inner.QueryInterface(IInspectable).detach() }; } };`,
      `const extRef = (() => {`,
      `  const c = composeWinRTClass(Fake, { className: "PinTest", overrides: [{ iface: IOv, impl: { Ping(_self, v) { seen = v; return S_OK; } } }] });`,
      `  const ext = c.instance.queryInterface(IOv);`,
      `  c.instance.dispose();`,
      `  return ext;`,
      `})();`,
      `global.gc(); global.gc();`,
      `sync(extRef).Ping(4321);`,
      `extRef.Release();`,
      `assert.equal(seen, 4321);`,
      `console.log("PIN_GC_OK");`,
    ].join("\n");
    const pinGcRes = spawnSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", pinGcScript], { encoding: "utf8" });
    assert.equal(pinGcRes.status, 0, pinGcRes.stderr);
    assert.match(pinGcRes.stdout, /PIN_GC_OK/);

    // Finding #7: `iterateVectorView` calling `.return()` before first `.next()` releases adopted COM pointer immediately
    let earlyReleased = false;
    class EarlyCloseVector extends COMObject {
      static _com_interfaces_ = [IVectorViewRaw];
      get_Size(out: bigint | null): number {
        if (out) writeValue(out, c_uint32, 2);
        return S_OK;
      }
      GetAt(_i: number, out: bigint | null): number {
        if (out) writeValue(out, c_int32, 1);
        return S_OK;
      }
      override _final_release_(): void {
        earlyReleased = true;
      }
    }
    const earlyVec = new EarlyCloseVector();
    const earlyIt = iterateVectorView(earlyVec.QueryInterface(IVectorViewRaw).detach(), () => 0);
    assert.deepEqual(earlyIt.return?.(), { done: true, value: undefined });
    assert.equal(earlyReleased, true, "iterateVectorView.return() before first .next() must release adopted COM pointer immediately");
    assert.deepEqual(earlyIt.next(), { done: true, value: undefined });

    // 0.3.0+: Node.js 24+ `require(esm)` CommonJS parity across all package exports + `version`
    assert.equal(version, "0.3.1");
    const cjsRequire = createRequire(import.meta.url);
    const pkgJsonPath = resolve(import.meta.dirname, "../../package.json");
    const cjsFromPkg = createRequire(pkgJsonPath);
    const cjsMain = cjsFromPkg("@node-ctypes/windows");
    assert.equal(cjsMain.version, "0.3.1");
    assert.equal(cjsMain.WinRTObject, WinRTObject);
    for (const sub of [
      "@node-ctypes/windows/win32",
      "@node-ctypes/windows/winrt",
      "@node-ctypes/windows/ecma335",
      "@node-ctypes/windows/metadata",
      "@node-ctypes/windows/codegen",
    ]) {
      const mod = cjsFromPkg(sub);
      assert.equal(typeof mod, "object");
    }
    void cjsRequire;

    // 0.3.0: `resolveProjectedBase` + `flushProjectedBases` deferred TDZ resolution & `WinRTObject[Symbol.hasInstance]`
    let deferredParent: typeof WinRTObject | undefined;
    class DeferredChild extends (resolveProjectedBase(() => {
      if (!deferredParent) throw new ReferenceError("Simulated circular ESM TDZ");
      return deferredParent;
    }) as typeof WinRTObject) {
      static readonly className = "Test.DeferredChild";
      static readonly ancestorClassNames = new Set(["Test.DeferredParent", "Test.ExternalBase"]);
    }
    class ActualParent extends WinRTObject {
      static readonly className = "Test.DeferredParent";
      parentPing(): number {
        return 77;
      }
    }
    deferredParent = ActualParent;
    flushProjectedBases();

    using propSetForInst = new WinRTObject(activateInstance("Windows.Foundation.Collections.PropertySet"));
    using childInst = new DeferredChild(COMPointer.fromAddress(propSetForInst.address, IInspectable, { addRef: true }));
    assert.equal(childInst instanceof ActualParent, true);
    assert.equal((childInst as unknown as ActualParent).parentPing(), 77);
    class SeparateExternalBase extends WinRTObject {
      static readonly className = "Test.ExternalBase";
    }
    class UnrelatedProjectedClass extends WinRTObject {
      static readonly className = "Test.UnrelatedClass";
    }
    assert.equal(childInst instanceof SeparateExternalBase, true, "Symbol.hasInstance must match ancestorClassNames across separately generated projections");
    assert.equal(childInst instanceof UnrelatedProjectedClass, false);

    // 0.3.0: Value-returning `createWinRTDelegate(..., { propagateErrorAsHresult: true })` & leak-safe `writeWinRTOutPointer`
    const valDelIid = "{22334455-6677-8899-AABB-CCDDEEFF0011}";
    let shouldThrowDel = false;
    using valDel = createWinRTDelegate(
      valDelIid,
      [c_int32, c_void_p],
      (x: number, outPtr: bigint | null) => {
        const outAddr = BigInt(outPtr ?? 0n);
        if (!outAddr) return -2147467261;
        if (shouldThrowDel) throw new Error("delegate-value-error");
        writeWinRTOutPointer(outAddr, marshalInspectableArg(`Value_${x}`));
        return S_OK;
      },
      { propagateErrorAsHresult: true },
    );
    const IValDelCaller = COMInterface({
      name: "IValDelCaller",
      iid: valDelIid,
      extends: IUnknown,
      methods: [STDMETHOD(HRESULT, "Invoke", [c_int32, c_void_p])],
    });
    using valCaller = valDel.QueryInterface(IValDelCaller);
    const outBoxedPtr = new c_void_p(0n);
    sync(valCaller).Invoke(99, byref(outBoxedPtr));
    assert.ok(outBoxedPtr.value && outBoxedPtr.value !== 0n);
    {
      using adoptedBoxed = COMPointer.fromAddress(BigInt(outBoxedPtr.value), IInspectable);
      assert.equal(unboxValue(adoptedBoxed), "Value_99");
    }
    // Null `[out, retval]` returns E_POINTER and `writeWinRTOutPointer(0n, ...)` releases `owned` without leaking
    assert.throws(() => sync(valCaller).Invoke(1, 0n), (e: unknown) => e instanceof COMError && e.hresult === -2147467261);
    const leakTestMarshalled = marshalInspectableArg("ShouldBeReleasedOnNullOut");
    assert.ok(leakTestMarshalled.owned && !leakTestMarshalled.owned.released);
    assert.throws(() => writeWinRTOutPointer(0n, leakTestMarshalled), (e: unknown) => e instanceof COMError && e.hresult === -2147467261);
    assert.equal(leakTestMarshalled.owned.released, true, "writeWinRTOutPointer must release owned COMPointer when outAddr is 0n");
    // Thrown JS error translates to E_FAIL (-2147467259) without unhandled microtask crash
    shouldThrowDel = true;
    assert.throws(() => sync(valCaller).Invoke(2, byref(outBoxedPtr)), (e: unknown) => e instanceof COMError && e.hresult === -2147467259);

    // 0.3.0: CLI `node-windows generate --scan <dir> --js` fast `.js` + `.d.ts` emission & execution
    const cliScanDir = mkdtempSync(join(tmpdir(), "node-windows-cli-scan-"));
    try {
      const appDir = join(cliScanDir, "src");
      const genOutDir = join(appDir, "winrt");
      mkdirSync(appDir, { recursive: true });
      writeFileSync(join(cliScanDir, "package.json"), JSON.stringify({ type: "module" }), "utf8");
      writeFileSync(
        join(appDir, "main.ts"),
        [
          `import { Uri } from "./winrt/Windows.Foundation.js";`,
          `import { Language } from "./winrt/Windows.Globalization.js";`,
          `using u = Uri.createUri("https://example.org/scan");`,
          `using l = Language.createLanguage("en-US");`,
          `console.log(u.host, l.languageTag);`,
        ].join("\n"),
        "utf8",
      );
      const scanCliRes = spawnSync(process.execPath, [cliPath, "generate", "--scan", appDir, "--import", distUrl, "--js"], {
        encoding: "utf8",
      });
      assert.equal(scanCliRes.status, 0, scanCliRes.stderr);
      assert.equal(existsSync(join(genOutDir, "Windows.Foundation.js")), true);
      assert.equal(existsSync(join(genOutDir, "Windows.Foundation.d.ts")), true);
      assert.equal(existsSync(join(genOutDir, "Windows.Foundation.ts")), false, "--js must remove temporary .ts files");
      assert.equal(existsSync(join(genOutDir, "Windows.Globalization.js")), true);
      assert.equal(existsSync(join(genOutDir, "Windows.Globalization.d.ts")), true);
      assert.equal(
        readFileSync(join(genOutDir, "Windows.Globalization.js"), "utf8").startsWith("// Generated by @node-ctypes/windows"),
        true,
        "[MEDIUM-1]: --js output must preserve // Generated by @node-ctypes/windows header at byte 0",
      );

      // Execute the scanned project directly against the emitted `.js` WinRT modules!
      const runScannedRes = spawnSync(process.execPath, [join(appDir, "main.ts")], { encoding: "utf8" });
      assert.equal(runScannedRes.status, 0, runScannedRes.stderr);
      assert.match(runScannedRes.stdout, /example\.org en-US/);

      // [MEDIUM-1] regression: idempotent second `--scan <dir> --js` run after removing `Windows.Globalization` import
      // must skip previously generated `.js` files in `genOutDir` rather than scanning them as user code!
      rmSync(genOutDir, { recursive: true, force: true });
      mkdirSync(genOutDir, { recursive: true });
      writeFileSync(
        join(genOutDir, "Windows.Globalization.js"),
        `var __addDisposableResource = function() {};\n// Generated by @node-ctypes/windows from WinRT metadata\nimport * as x from "./Windows.Storage.js";\n`,
        "utf8",
      );
      writeFileSync(
        join(appDir, "main.ts"),
        [`import { Uri } from "./winrt/Windows.Foundation.js";`, `using u = Uri.createUri("https://example.org/scan2");`, `console.log(u.host);`].join("\n"),
        "utf8",
      );
      const rescanCliRes = spawnSync(process.execPath, [cliPath, "generate", "--scan", appDir, "--import", distUrl, "--js"], {
        encoding: "utf8",
      });
      assert.equal(rescanCliRes.status, 0, rescanCliRes.stderr);
      assert.equal(existsSync(join(genOutDir, "Windows.Storage.js")), false, "previously generated .js with helper prologue must not be scanned as user source");

      // Finding #10 regression: `--scan <dir> --out <sameDir>` must not exclude the scan directory itself!
      const sameDir = mkdtempSync(join(tmpdir(), "node-windows-cli-samedir-"));
      try {
        writeFileSync(join(sameDir, "entry.ts"), `import { Uri } from "./Windows.Foundation.ts";\nvoid Uri;\n`, "utf8");
        const sameRes = spawnSync(process.execPath, [cliPath, "generate", "--scan", sameDir, "--out", sameDir, "--import", distUrl], {
          encoding: "utf8",
        });
        assert.equal(sameRes.status, 0, sameRes.stderr);
        assert.equal(existsSync(join(sameDir, "Windows.Foundation.ts")), true);
      } finally {
        rmSync(sameDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(cliScanDir, { recursive: true, force: true });
    }

    // Finding #3 regression: `asWeak().resolve()` on an ES6 subclass of a `[Composable]` WinRT class
    // must wrap the resolved `COMPointer` directly without re-running `createComposed`!
    let mockComposeCount = 0;
    const IUnknownQIRaw = COMInterface({
      name: "IUnknownQIRaw",
      iid: "{00000000-0000-0000-C000-000000000046}",
      methods: [STDMETHOD(HRESULT, "QI", [c_void_p, c_void_p]), STDMETHOD(c_uint32, "AR", []), STDMETHOD(c_uint32, "Rel", [])],
    });
    class AggregatedMockWeakRef extends COMObject {
      static _com_interfaces_ = [IWeakReference];
      readonly #outerAddr: bigint;
      constructor(outerAddr: bigint) {
        super();
        this.#outerAddr = outerAddr;
      }
      Resolve(riid: GUID | bigint | Buffer, outPtr: bigint | null): number {
        const outAddr = BigInt(outPtr ?? 0n);
        if (!outAddr) return -2147467261;
        const outerView = COMPointer.fromAddress(this.#outerAddr, IUnknownQIRaw);
        try {
          const riidArg = riid instanceof GUID ? addressof(riid) : riid;
          return sync(outerView).QI(riidArg, outAddr) as number;
        } finally {
          outerView.detach();
        }
      }
    }
    const IWeakReferenceSourceRaw = COMInterface({
      name: "IWeakReferenceSourceRaw",
      iid: "{00000038-0000-0000-C000-000000000046}",
      extends: IUnknown,
      methods: [STDMETHOD(HRESULT, "GetWeakRefRaw", [c_void_p])],
    });
    class AggregatedMockInner extends COMObject {
      static _com_interfaces_ = [IClosable, IWeakReferenceSourceRaw];
      readonly #outerAddr: bigint;
      constructor(outerAddr: bigint) {
        super();
        this.#outerAddr = outerAddr;
      }
      Close(): number {
        return S_OK;
      }
      GetWeakRefRaw(outPtr: bigint | null): number {
        const outAddr = BigInt(outPtr ?? 0n);
        if (!outAddr) return -2147467261;
        const wr = new AggregatedMockWeakRef(this.#outerAddr);
        writeValue(outAddr, c_void_p, wr.QueryInterface(IWeakReference).detach());
        return S_OK;
      }
    }
    class MockComposableBase extends WinRTObject {
      static readonly className = "Test.MockComposableBase";
      static get defaultInterface() {
        return IInspectable;
      }
      static createComposed(outerAddr: bigint) {
        mockComposeCount++;
        const inner = new AggregatedMockInner(outerAddr);
        const innerPtr = inner.QueryInterface(IUnknown).detach();
        const outerPtr = COMPointer.fromAddress(outerAddr, IInspectable, { addRef: true });
        return { instance: new MockComposableBase(outerPtr), inner: innerPtr };
      }
      constructor(pointerOrOptions?: COMPointer, aggregate$?: Disposable | null) {
        if (pointerOrOptions instanceof COMPointer) {
          super(pointerOrOptions, aggregate$);
          return;
        }
        const prepared = prepareWinRTSubclass<MockComposableBase>(new.target, MockComposableBase, []);
        super(prepared.pointer, prepared.aggregate);
        prepared.selfRef.current = this;
      }
    }
    class UserComposableSub extends MockComposableBase {
      constructor() {
        super();
      }
    }
    {
      using subInst = new UserComposableSub();
      assert.equal(mockComposeCount, 1);
      using weakSub = subInst.asWeak();
      using resolvedSub = weakSub.resolve();
      assert.ok(resolvedSub);
      assert.equal(mockComposeCount, 1, "weak.resolve() must not re-invoke createComposed");
      assert.equal(resolvedSub.raw.isSameObject(subInst.raw), true);
      assert.equal(resolvedSub instanceof MockComposableBase, true);
      assert.equal(subInst instanceof UserComposableSub, true);
      assert.equal(resolvedSub instanceof UserComposableSub, false, "R2-2: base wrapper from weak.resolve() must not match user ES6 subclass");
      using plainBase = new MockComposableBase(COMPointer.fromAddress(subInst.address, IInspectable, { addRef: true }));
      assert.equal(plainBase instanceof UserComposableSub, false, "R2-2: base/sibling WinRT wrapper must not match user ES6 subclass via inherited className");
    }

    // Finding #5 regression: `createWinRTAggregate` `releaseCb` resurrection before microtask drain must NOT dispose live vtable closures!
    const IResurrectOv = COMInterface({
      name: "IResurrectOv",
      iid: "{778899AA-BBCC-DDEE-FF00-112233445566}",
      extends: IInspectable,
      methods: [STDMETHOD(HRESULT, "Ping", [c_int32])],
    });
    let resurrectSeen = 0;
    const resAgg = createWinRTAggregate({
      className: "Test.Resurrect",
      overrides: [
        {
          iface: IResurrectOv,
          impl: {
            Ping(x: number) {
              resurrectSeen = x;
              return S_OK;
            },
          },
        },
      ],
    });
    // Drop initial ref `1 -> 0` via COM Release (schedules microtask), then immediately resurrect `0 -> 1` via QI before microtask runs!
    const initialOuter = COMPointer.fromAddress(resAgg.outerAddress, IInspectable);
    initialOuter.Release();
    const resurrectedOv = COMPointer.fromAddress(resAgg.outerAddress, IInspectable, { addRef: true }).QueryInterface(IResurrectOv);
    // Note: temporary AddRef'd IInspectable above must also drop its ref so only `resurrectedOv` holds 1 ref
    COMPointer.fromAddress(resAgg.outerAddress, IInspectable).Release();
    await Promise.resolve();
    await Promise.resolve();
    // Microtasks have drained — vtable closure MUST still be alive!
    sync(resurrectedOv).Ping(777);
    assert.equal(resurrectSeen, 777);
    resurrectedOv.Release();
    await Promise.resolve();

    // Finding #9 regression: synchronous fractional `timeoutMs` expiry in `awaitWinRTAction` must not fall through to `put_Completed`
    let putCompletedAfterExpiry = false;
    class SyncExpireAction extends COMObject {
      static _com_interfaces_ = [IAsyncAction, IAsyncInfo];
      get_Status(out: bigint | null): number {
        // Busy-wait 2ms so `Date.now() + 0.001` is guaranteed expired before `armTimer()` runs
        const start = Date.now();
        while (Date.now() - start < 2) {
          // spin 2ms
        }
        if (out) writeValue(out, c_int32, AsyncStatus.Started);
        return S_OK;
      }
      put_Completed(): number {
        putCompletedAfterExpiry = true;
        return S_OK;
      }
      GetResults(): number {
        return S_OK;
      }
      Cancel(): number {
        return S_OK;
      }
      Close(): number {
        return S_OK;
      }
    }
    const syncExp = new SyncExpireAction();
    await assert.rejects(awaitWinRTAction(syncExp.QueryInterface(IAsyncAction).detach(), { timeoutMs: 0.001 }), /timed out/);
    assert.equal(putCompletedAfterExpiry, false, "put_Completed must never run after synchronous timeout expiry");
  });
});
