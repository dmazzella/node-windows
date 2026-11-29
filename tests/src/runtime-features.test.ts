import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { byref, c_int32, c_void_p, writeValue } from "node-ctypes";
import { COMError, COMObject, COMPointer, CoTaskMemFree, E_ACCESSDENIED, GUID, IAgileObject as ComIAgileObject, IMarshal, IWeakReferenceSource, S_OK, sync } from "@node-ctypes/comtypes";
import {
  activateInstance,
  AsyncStatus,
  awaitWinRTAction,
  awaitWinRTAsync,
  boxBoolean,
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
  createDelegateHandler,
  createTypedEventHandler,
  dateToWinRTDateTime,
  getActivationFactory,
  getPropertyType,
  IAgileObject,
  IAsyncAction,
  IAsyncInfo,
  IAsyncOperationRaw,
  IClosable,
  IInspectable,
  implementWinRT,
  PropertyType,
  pumpWin32Messages,
  roInitialize,
  startWin32MessageLoop,
  TrustLevel,
  unboxValue,
  waitAndPumpWin32Messages,
  winRTDateTimeToDate,
  WinRTObject,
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

  it("delegates Win32 message pump helpers cleanly to @node-ctypes/comtypes", async () => {
    assert.equal(typeof pumpWin32Messages(), "number");
    assert.equal(typeof waitAndPumpWin32Messages(1), "number");
    using loop = startWin32MessageLoop(4);
    await new Promise((r) => setTimeout(r, 15));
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
});
