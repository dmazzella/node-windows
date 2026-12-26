export * as ctypes from "node-ctypes";
export * as comtypes from "@node-ctypes/comtypes";

export {
  activateInstance,
  AsyncStatus,
  coTaskMemFree,
  createHString,
  deleteHString,
  duplicateHString,
  EventRegistrationToken,
  getActivationFactory,
  getActivationFactoryFromDll,
  getRuntimeClassName,
  IActivationFactory,
  IAgileObject,
  IAsyncAction,
  IAsyncActionCompletedHandler,
  IAsyncActionWithProgressRaw,
  IAsyncInfo,
  IAsyncOperationRaw,
  IAsyncOperationWithProgressRaw,
  IClosable,
  IInspectable,
  IIterableRaw,
  IIteratorRaw,
  IKeyValuePairRaw,
  IReferenceRaw,
  IVectorViewRaw,
  readAndDeleteHString,
  readHString,
  registerActivationDll,
  RO_INIT_MULTITHREADED,
  RO_INIT_SINGLETHREADED,
  roInitialize,
  tryClose,
  unregisterActivationDll,
  withHString,
} from "./runtime/native.ts";
export type { AsyncStatusValue, EventRegistrationTokenFields } from "./runtime/native.ts";

export {
  awaitWinRTAction,
  awaitWinRTActionWithProgress,
  awaitWinRTAsync,
  awaitWinRTAsyncWithProgress,
  createDelegateHandler,
  createTypedEventHandler,
  createWinRTDelegate,
  iterateIterable,
  iterateMapView,
  iterateVectorView,
  readIterable,
  readMapView,
  readReference,
  readVectorView,
  takeCoTaskMemBytes,
  WinRTMap,
  WinRTVector,
  wrapMap,
  wrapVector,
} from "./runtime/async.ts";
export type { AwaitAsyncOptions, CreateWinRTDelegateOptions, WinRTAsyncCallOptions, WrapCollectionOptions } from "./runtime/async.ts";

export { composeWinRTClass, createWinRTAggregate, prepareWinRTSubclass } from "./runtime/aggregate.ts";
export type { ComposableWinRTClass, ComposedWinRTInstance, PreparedWinRTSubclass, WinRTAggregate, WinRTAggregateOptions, WinRTDelegateSpec, WinRTOverrideBinding, WinRTOverrideSpec, WinRTSubclassOptions } from "./runtime/aggregate.ts";

export {
  bootstrapWindowsAppRuntime,
  enablePerMonitorDpiAwareness,
  getWindowDpiScale,
  initializeWindowsAppSdk,
  packPackageVersion,
  pumpWin32Messages,
  shutdownWindowsAppSdk,
  startWin32MessageLoop,
  waitAndPumpWin32Messages,
  windowsAppSdk,
  WindowsAppSdkOptions,
} from "./runtime/bootstrap.ts";
export type { WindowsAppRuntimeBootstrapOptions, WindowsAppRuntimeHandle, WindowsAppSdkInitOptions } from "./runtime/bootstrap.ts";

export {
  borrowOverrideBaseInterface,
  borrowWinRTInterface,
  flushProjectedBases,
  isWinRTInstanceOf,
  queryWinRTArgPointer,
  resolveProjectedBase,
  unwrapWinRTPointer,
  WinRTObject,
  WinRTStruct,
  WinRTWeakRef,
  writeWinRTOutPointer,
} from "./runtime/object.ts";
export type { MarshalledWinRTPointer } from "./runtime/object.ts";

export { implementWinRT, TrustLevel } from "./runtime/implement.ts";
export type { ImplementWinRTOptions, TrustLevelValue, WinRTImplementation } from "./runtime/implement.ts";

export {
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
  dateToWinRTDateTime,
  getPropertyType,
  IPropertyValue,
  IPropertyValueStatics,
  marshalInspectableArg,
  marshalReferenceArg,
  PropertyType,
  unboxValue,
  winRTDateTimeToDate,
} from "./runtime/boxing.ts";
export type { MarshalReferenceOptions, PropertyTypeValue, WinRTBoxableInput } from "./runtime/boxing.ts";

export {
  asyncActionWithProgressCompletedHandlerPiid,
  asyncOperationCompletedHandlerPiid,
  asyncOperationPiid,
  asyncOperationWithProgressCompletedHandlerPiid,
  asyncOperationWithProgressPiid,
  computePiid,
  delegateSignature,
  enumSignature,
  eventHandlerPiid,
  iterablePiid,
  keyValuePairSignature,
  mapIterablePiid,
  mapPiid,
  mapViewPiid,
  normalizeGuidLower,
  normalizeGuidUpper,
  pinterfaceSignature,
  referencePiid,
  runtimeClassSignature,
  structSignature,
  typedEventHandlerPiid,
  vectorPiid,
  vectorViewPiid,
  WINRT_GENERIC_GUIDS,
} from "./runtime/piid.ts";

export { defaultWinMdPaths, WinMdStore } from "./metadata.ts";
export type { WinRTClassDef, WinRTDelegateDef, WinRTEnumDef, WinRTInterfaceDef, WinRTMethod, WinRTParam, WinRTSearchMatch, WinRTStructDef, WinRTStructField, WinRTTypeDef, WinRTTypeRef } from "./metadata.ts";

export { generateNamespaceModule, writeNamespaceModules } from "./codegen.ts";
export type { GenerateOptions } from "./codegen.ts";
