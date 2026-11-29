import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

interface ExampleSpec {
  readonly id: string;
  readonly namespaces: readonly string[];
  readonly winapp?: boolean;
  readonly win32?: boolean;
  readonly only?: Readonly<Record<string, readonly string[]>>;
}

const EXAMPLES: readonly ExampleSpec[] = [
  // ── Win32 (Windows.Win32.winmd) ──────────────────────────────────────
  {
    id: "win32/system-info",
    win32: true,
    namespaces: ["Windows.Win32.Foundation", "Windows.Win32.System.Threading", "Windows.Win32.System.SystemInformation", "Windows.Win32.UI.WindowsAndMessaging"],
    only: {
      "Windows.Win32.Foundation": ["RECT", "HWND"],
      "Windows.Win32.System.Threading": ["GetCurrentProcessId", "GetCurrentThreadId"],
      "Windows.Win32.System.SystemInformation": ["GetTickCount64", "GlobalMemoryStatusEx", "MEMORYSTATUSEX", "GetComputerNameExW", "COMPUTER_NAME_FORMAT"],
      "Windows.Win32.UI.WindowsAndMessaging": ["GetSystemMetrics", "GetDesktopWindow", "GetWindowRect", "SYSTEM_METRICS_INDEX"],
    },
  },
  {
    id: "win32/direct2d-wic",
    win32: true,
    namespaces: ["Windows.Win32.Graphics.Direct2D.Common", "Windows.Win32.Graphics.Direct2D", "Windows.Win32.Graphics.Imaging"],
    only: {
      "Windows.Win32.Graphics.Direct2D.Common": ["D2D1_COLOR_F", "D2D1_PIXEL_FORMAT", "D2D_SIZE_F", "D2D_POINT_2F", "D2D_RECT_F", "D2D1_ALPHA_MODE"],
      "Windows.Win32.Graphics.Direct2D": ["D2D1CreateFactory", "D2D1_FACTORY_TYPE", "D2D1_RENDER_TARGET_PROPERTIES", "D2D1_ROUNDED_RECT", "D2D1_ELLIPSE", "ID2D1Factory", "ID2D1RenderTarget", "ID2D1SolidColorBrush", "ID2D1Brush"],
      "Windows.Win32.Graphics.Imaging": [
        "CLSID_WICImagingFactory",
        "GUID_WICPixelFormat32bppPBGRA",
        "GUID_ContainerFormatPng",
        "WICBitmapCreateCacheOption",
        "WICBitmapEncoderCacheOption",
        "IWICImagingFactory",
        "IWICBitmap",
        "IWICStream",
        "IWICBitmapEncoder",
        "IWICBitmapFrameEncode",
      ],
    },
  },
  {
    id: "win32/uiautomation",
    win32: true,
    namespaces: ["Windows.Win32.UI.Accessibility"],
    only: {
      "Windows.Win32.UI.Accessibility": ["CUIAutomation8", "IUIAutomation", "IUIAutomationElement", "IUIAutomationElementArray", "IUIAutomationCondition", "TreeScope", "UIA_PROPERTY_ID", "UIA_CONTROLTYPE_ID"],
    },
  },

  // ── WinRT (C:\Windows\System32\WinMetadata) ──────────────────────────
  {
    id: "winrt/windows-hello",
    namespaces: ["Windows.Security.Credentials.UI"],
  },
  {
    id: "winrt/ocr-image",
    namespaces: ["Windows.Foundation", "Windows.Storage", "Windows.Storage.Streams", "Windows.Graphics.Imaging", "Windows.Media.Ocr"],
    only: {
      "Windows.Storage": ["StorageFile"],
      "Windows.Storage.Streams": ["IRandomAccessStream"],
    },
  },
  {
    id: "winrt/toast-notification",
    namespaces: ["Windows.Foundation", "Windows.Data.Xml.Dom", "Windows.UI.Notifications"],
    only: {
      "Windows.Data.Xml.Dom": ["XmlDocument"],
      "Windows.UI.Notifications": ["ToastNotification", "ToastNotificationManager", "ToastNotifier"],
    },
  },
  {
    id: "winrt/bluetooth-scan",
    namespaces: ["Windows.Foundation", "Windows.Devices.Bluetooth.Advertisement"],
  },

  // ── WinUI 3 (Windows App SDK, --winapp) ──────────────────────────────
  {
    id: "winui3/hello",
    winapp: true,
    namespaces: ["Windows.Foundation", "Microsoft.UI", "Microsoft.UI.Xaml", "Microsoft.UI.Xaml.Controls", "Microsoft.UI.Xaml.Controls.Primitives", "Microsoft.UI.Xaml.Markup", "Microsoft.UI.Xaml.XamlTypeInfo"],
    only: {
      "Microsoft.UI.Xaml": ["Application", "ResourceDictionary", "Window", "UIElement", "FrameworkElement"],
      "Microsoft.UI.Xaml.Controls": ["XamlControlsResources", "Button"],
      "Microsoft.UI.Xaml.Controls.Primitives": ["IButtonBase"],
    },
  },
  {
    id: "winui3/async",
    winapp: true,
    namespaces: [
      "Windows.Foundation",
      "Windows.Security.Credentials.UI",
      "Microsoft.UI",
      "Microsoft.UI.Content",
      "Microsoft.UI.Dispatching",
      "Microsoft.UI.Windowing",
      "Microsoft.UI.Xaml",
      "Microsoft.UI.Xaml.Controls",
      "Microsoft.UI.Xaml.Controls.Primitives",
      "Microsoft.UI.Xaml.Hosting",
      "Microsoft.UI.Xaml.Markup",
    ],
    only: {
      "Microsoft.UI.Xaml": ["UIElement", "FrameworkElement"],
      "Microsoft.UI.Xaml.Controls": ["Button", "TextBlock", "Border"],
      "Microsoft.UI.Xaml.Controls.Primitives": ["IButtonBase"],
    },
  },
  {
    id: "winui3/gallery",
    winapp: true,
    namespaces: [
      "Windows.Foundation",
      "Microsoft.UI",
      "Microsoft.UI.Windowing",
      "Microsoft.UI.Xaml",
      "Microsoft.UI.Xaml.Controls",
      "Microsoft.UI.Xaml.Controls.Primitives",
      "Microsoft.UI.Xaml.Markup",
      "Microsoft.UI.Xaml.Media",
      "Microsoft.UI.Xaml.XamlTypeInfo",
    ],
    only: {
      "Microsoft.UI.Xaml": ["Application", "ResourceDictionary", "Window", "UIElement", "FrameworkElement", "IUIElement", "IFrameworkElement"],
      "Microsoft.UI.Xaml.Media": ["SystemBackdrop", "MicaBackdrop", "ISystemBackdrop", "IMicaBackdrop"],
      "Microsoft.UI.Xaml.Controls": [
        "XamlControlsResources",
        "NavigationView",
        "NavigationViewItem",
        "NavigationViewSelectionChangedEventArgs",
        "ScrollViewer",
        "TextBlock",
        "TextBox",
        "PasswordBox",
        "NumberBox",
        "AutoSuggestBox",
        "Button",
        "CheckBox",
        "RadioButton",
        "ToggleSwitch",
        "Slider",
        "ProgressBar",
        "ProgressRing",
        "RatingControl",
        "InfoBar",
        "Expander",
        "ComboBox",
        "ListView",
        "ColorPicker",
        "MenuFlyoutItem",
        "ToggleMenuFlyoutItem",
        "SplitButton",
      ],
      "Microsoft.UI.Xaml.Controls.Primitives": ["ToggleButton", "RepeatButton", "IButtonBase", "IRangeBase", "IToggleButton", "IRepeatButton", "ISelector"],
    },
  },
];

const filters = process.argv.slice(2).map((arg) => arg.replace(/\\/g, "/").replace(/\/+$/, ""));
const selected = filters.length === 0 ? EXAMPLES : EXAMPLES.filter((ex) => filters.some((f) => ex.id === f || ex.id.startsWith(`${f}/`)));

if (selected.length === 0) {
  console.error(`No examples matched: ${filters.join(", ")}`);
  console.error(`Available: ${EXAMPLES.map((e) => e.id).join(", ")}`);
  process.exit(1);
}

const root = resolve(import.meta.dirname, "..");
const cliPath = join(root, "dist", "cli", "index.js");

for (const ex of selected) {
  const outDir = join(root, "examples", ...ex.id.split("/"), "generated");
  rmSync(outDir, { recursive: true, force: true });

  const args = [cliPath, "generate", ...ex.namespaces];
  if (ex.winapp) args.push("--winapp");
  if (ex.win32) args.push("--win32");
  for (const [ns, types] of Object.entries(ex.only ?? {})) {
    args.push("--only", `${ns}:${types.join(",")}`);
  }
  args.push("--out", outDir);

  console.log(`\n==> Generating examples/${ex.id}/generated`);
  const res = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}
