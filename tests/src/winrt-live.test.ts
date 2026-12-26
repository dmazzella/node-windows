import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import {
  bootstrapWindowsAppRuntime,
  defaultWinMdPaths,
  enablePerMonitorDpiAwareness,
  getWindowDpiScale,
  IInspectable,
  registerActivationDll,
  RO_INIT_SINGLETHREADED,
  roInitialize,
  startWin32MessageLoop,
  unregisterActivationDll,
  WinMdStore,
  WinRTObject,
  writeNamespaceModules,
} from "../../dist/index.js";

describe("Generated WinRT projections live on Windows", { skip: process.platform !== "win32" }, () => {
  it("generates and executes System32 WinRT + WinUI 3 XAML UI + Windows OCR end-to-end", async () => {
    // Enable Per-Monitor V2 DPI awareness and STA before creating WinUI 3 windows.
    enablePerMonitorDpiAwareness();
    roInitialize(RO_INIT_SINGLETHREADED);

    let appRuntime: ReturnType<typeof bootstrapWindowsAppRuntime> | null = null;
    try {
      appRuntime = bootstrapWindowsAppRuntime();
    } catch {
      // Windows Server CI runners may not ship Microsoft.WindowsAppRuntime; System32 WinRT tests still run.
    }

    const genBase = join(process.cwd(), "tests", ".generated");
    mkdirSync(genBase, { recursive: true });
    const outDir = mkdtempSync(join(genBase, "run-"));
    try {
      const winmdPaths = appRuntime?.packagePath ? [...defaultWinMdPaths(), appRuntime.packagePath] : defaultWinMdPaths();
      const systemNamespaces = [
        "Windows.Data.Json",
        "Windows.Foundation",
        "Windows.Foundation.Collections",
        "Windows.Globalization",
        "Windows.Graphics.Capture",
        "Windows.Graphics.Imaging",
        "Windows.Media.Ocr",
        "Windows.Security.Credentials.UI",
        "Windows.Security.Cryptography",
        "Windows.Storage.Streams",
      ];
      const winUiNamespaces = appRuntime?.packagePath
        ? [
            "Microsoft.UI",
            "Microsoft.UI.Content",
            "Microsoft.UI.Dispatching",
            "Microsoft.UI.Windowing",
            "Microsoft.UI.Xaml",
            "Microsoft.UI.Xaml.Controls",
            "Microsoft.UI.Xaml.Controls.Primitives",
            "Microsoft.UI.Xaml.Hosting",
            "Microsoft.UI.Xaml.Markup",
            "Microsoft.UI.Xaml.Media.Imaging",
          ]
        : [];
      const store = new WinMdStore(winmdPaths);
      writeNamespaceModules(store, [...systemNamespaces, ...winUiNamespaces], outDir, {
        includeTypes: appRuntime?.packagePath
          ? {
              // Note: `UIElementCollection`, `Panel`, `ContentControl`, `Control` are omitted intentionally
              // to verify 0.3.0 smart transitive `--only` + cross-namespace inheritance!
              "Microsoft.UI.Xaml.Controls": ["StackPanel", "Button", "TextBlock"],
              "Microsoft.UI.Xaml.Controls.Primitives": ["ToggleButton"],
            }
          : undefined,
      });

      const glob = await import(pathToFileURL(join(outDir, "Windows.Globalization.ts")).href);
      const foundation = await import(pathToFileURL(join(outDir, "Windows.Foundation.ts")).href);
      const collections = await import(pathToFileURL(join(outDir, "Windows.Foundation.Collections.ts")).href);
      const jsonMod = await import(pathToFileURL(join(outDir, "Windows.Data.Json.ts")).href);
      const imaging = await import(pathToFileURL(join(outDir, "Windows.Graphics.Imaging.ts")).href);
      const ocrMod = await import(pathToFileURL(join(outDir, "Windows.Media.Ocr.ts")).href);
      const helloMod = await import(pathToFileURL(join(outDir, "Windows.Security.Credentials.UI.ts")).href);
      const cryptoMod = await import(pathToFileURL(join(outDir, "Windows.Security.Cryptography.ts")).href);
      const streams = await import(pathToFileURL(join(outDir, "Windows.Storage.Streams.ts")).href);

      // 1. Windows.Globalization.Language (Activatable factory + properties)
      using lang = glob.Language.createLanguage("en-US");
      assert.ok(lang);
      assert.equal(lang.languageTag, "en-US");
      assert.ok(lang.displayName.length > 0);
      assert.equal(lang.getRuntimeClassName(), "Windows.Globalization.Language");

      // 1b. Registration-Free WinRT activation via DllGetActivationFactory
      registerActivationDll("Windows.Globalization.Language", "C:\\Windows\\System32\\Windows.Globalization.dll");
      try {
        using langIt = glob.Language.createLanguage("it-IT");
        assert.ok(langIt);
        assert.equal(langIt.languageTag, "it-IT");
      } finally {
        unregisterActivationDll("Windows.Globalization.Language");
      }

      // 1c. WinRT PassArray + ReceiveArray + FillArray + IAsyncOperationWithProgress<UInt32, UInt32>
      const rawBytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02, 0x03, 0x04]);
      using cryptoBuf = cryptoMod.CryptographicBuffer.createFromByteArray(rawBytes);
      assert.ok(cryptoBuf);
      assert.equal(cryptoMod.CryptographicBuffer.encodeToHexString(cryptoBuf), "deadbeef01020304");
      const copiedBack: Buffer = cryptoMod.CryptographicBuffer.copyToByteArray(cryptoBuf);
      assert.deepEqual(new Uint8Array(copiedBack), rawBytes);

      using reader = streams.DataReader.fromBuffer(cryptoBuf);
      assert.ok(reader);
      const filled = new Uint8Array(rawBytes.length);
      reader.readBytes(filled);
      assert.deepEqual(filled, rawBytes);

      using memStream = new streams.InMemoryRandomAccessStream();
      const writtenCount = await memStream.writeAsync(cryptoBuf);
      assert.equal(writtenCount, rawBytes.length);
      assert.equal(memStream.size, BigInt(rawBytes.length));

      // 1d. Windows.Foundation.Uri & Windows.Data.Json.JsonObject
      using uri = foundation.Uri.createUri("https://example.com:8443/path?foo=bar&lang=it");
      assert.equal(uri.host, "example.com");
      assert.equal(uri.port, 8443);
      // 0.3.0: Raw `WinRTObject.fromAddress` `instanceof` via `[Symbol.hasInstance]` QueryInterface probe
      using rawUriObj = WinRTObject.fromAddress(uri.address, IInspectable, true);
      assert.equal(rawUriObj instanceof foundation.Uri, true);
      assert.equal(rawUriObj instanceof glob.Language, false);
      using query = uri.queryParsed;
      assert.ok(query);
      assert.equal(query.getFirstValueByName("foo"), "bar");
      assert.equal(query.getFirstValueByName("lang"), "it");
      // Generated IVectorView<IWwwFormUrlDecoderEntry> collection methods directly on WwwFormUrlDecoder
      assert.equal(query.size, 2);
      const entries = [...query];
      assert.equal(entries.length, 2);
      for (const e of entries) e?.dispose();

      // Generated IMap<string, Object> collection methods + auto-boxing directly on PropertySet
      using liveProps = new collections.PropertySet();
      liveProps.insert("greeting", "Ciao WinRT");
      liveProps.insert("answer", 42);
      assert.equal(liveProps.size, 2);
      assert.equal(liveProps.hasKey("greeting"), true);
      const propsSnapshot: Map<string, any> = liveProps.toMap();
      assert.equal(propsSnapshot.size, 2);
      for (const v of propsSnapshot.values()) v?.dispose();

      using parsedJson = jsonMod.JsonObject.parse('{"name":"node-windows","version":1}');
      assert.ok(parsedJson);
      assert.equal(parsedJson.getNamedString("name"), "node-windows");
      assert.equal(parsedJson.getNamedNumber("version"), 1);

      // 2. Windows.Security.Credentials.UI.UserConsentVerifier (event-driven IAsyncOperation<Enum> + trailing options?)
      const availability = await helloMod.UserConsentVerifier.checkAvailabilityAsync({ timeoutMs: 10000 });
      assert.equal(typeof availability, "number");
      assert.ok(Object.values(helloMod.UserConsentVerifierAvailability).includes(availability));

      // 3. Windows.Media.Ocr.OcrEngine (Statics + IVectorView<Language>)
      assert.ok(ocrMod.OcrEngine.maxImageDimension >= 2000);
      const availableLangs = ocrMod.OcrEngine.availableRecognizerLanguages;
      assert.ok(Array.isArray(availableLangs));
      for (const l of availableLangs) l.dispose();

      // 4. Full live WinUI 3 XAML UI + RenderTargetBitmap -> SoftwareBitmap -> Windows OCR
      //    (when Microsoft.WindowsAppRuntime + Windows OCR language pack are installed).
      using engine = ocrMod.OcrEngine.tryCreateFromUserProfileLanguages();
      if (appRuntime?.packagePath && engine) {
        const dispatching = await import(pathToFileURL(join(outDir, "Microsoft.UI.Dispatching.ts")).href);
        const windowing = await import(pathToFileURL(join(outDir, "Microsoft.UI.Windowing.ts")).href);
        const xamlHosting = await import(pathToFileURL(join(outDir, "Microsoft.UI.Xaml.Hosting.ts")).href);
        const xamlMod = await import(pathToFileURL(join(outDir, "Microsoft.UI.Xaml.ts")).href);
        const xamlControls = await import(pathToFileURL(join(outDir, "Microsoft.UI.Xaml.Controls.ts")).href);
        const xamlPrimitives = await import(pathToFileURL(join(outDir, "Microsoft.UI.Xaml.Controls.Primitives.ts")).href);
        const xamlMarkup = await import(pathToFileURL(join(outDir, "Microsoft.UI.Xaml.Markup.ts")).href);
        const xamlImaging = await import(pathToFileURL(join(outDir, "Microsoft.UI.Xaml.Media.Imaging.ts")).href);

        // Verify intra- AND cross-namespace TS/JS runtime inheritance (`Button -> ButtonBase -> ContentControl -> Control -> FrameworkElement -> UIElement -> DependencyObject`)
        assert.ok(xamlControls.Button.prototype instanceof xamlPrimitives.ButtonBase);
        assert.ok(xamlPrimitives.ButtonBase.prototype instanceof xamlControls.ContentControl);
        assert.ok(xamlControls.ContentControl.prototype instanceof xamlControls.Control);
        assert.ok(xamlControls.Control.prototype instanceof xamlMod.FrameworkElement);
        assert.ok(xamlControls.StackPanel.prototype instanceof xamlControls.Panel);
        assert.ok(xamlControls.Panel.prototype instanceof xamlMod.FrameworkElement);
        assert.ok(xamlMod.FrameworkElement.prototype instanceof xamlMod.UIElement);
        assert.ok(xamlMod.UIElement.prototype instanceof xamlMod.DependencyObject);

        // Fresh subprocess importing `Microsoft.UI.Xaml.ts` FIRST (reverse circular ESM evaluation order) to verify zero TDZ!
        const xamlFirstScript = [
          `import assert from "node:assert/strict";`,
          `import * as xaml from ${JSON.stringify(pathToFileURL(join(outDir, "Microsoft.UI.Xaml.ts")).href)};`,
          `import * as controls from ${JSON.stringify(pathToFileURL(join(outDir, "Microsoft.UI.Xaml.Controls.ts")).href)};`,
          `import * as prims from ${JSON.stringify(pathToFileURL(join(outDir, "Microsoft.UI.Xaml.Controls.Primitives.ts")).href)};`,
          `assert.equal(controls.Button.prototype instanceof prims.ButtonBase, true);`,
          `assert.equal(prims.ButtonBase.prototype instanceof controls.ContentControl, true);`,
          `assert.equal(controls.Control.prototype instanceof xaml.FrameworkElement, true);`,
          `console.log("XAML_FIRST_TDZ_FREE_OK");`,
        ].join("\n");
        const tdzCheck = spawnSync(process.execPath, ["--input-type=module", "-e", xamlFirstScript], { encoding: "utf8" });
        assert.equal(tdzCheck.status, 0, tdzCheck.stderr);
        assert.match(tdzCheck.stdout, /XAML_FIRST_TDZ_FREE_OK/);

        using dispatcher = dispatching.DispatcherQueueController.createOnCurrentThread();
        assert.ok(dispatcher);
        using xamlManager = xamlHosting.WindowsXamlManager.initializeForCurrentThread();
        assert.ok(xamlManager);

        using appWindow = windowing.AppWindow.create();
        assert.ok(appWindow);
        const dpiScale = getWindowDpiScale(appWindow.id.Value);
        appWindow.resize({ Width: Math.round(520 * dpiScale), Height: Math.round(220 * dpiScale) });

        using xamlSource = xamlHosting.DesktopWindowXamlSource.create();
        assert.ok(xamlSource);
        xamlSource.initialize(appWindow.id);

        using siteBridge = xamlSource.siteBridge;
        assert.ok(siteBridge);
        siteBridge.moveAndResize({ X: 0, Y: 0, Width: Math.round(480 * dpiScale), Height: Math.round(180 * dpiScale) });
        siteBridge.show();

        using uiRoot = xamlMarkup.XamlReader.load(
          `<Grid xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" Background="White" Width="480" Height="180">` + `<TextBlock Text="Hello WinRT Codegen" Foreground="Black" FontSize="28" Margin="24,40,0,0"/>` + `</Grid>`,
        );
        assert.ok(uiRoot);

        // Verify live WinUI 3 UIElementCollection.append() (`IVector<UIElement>`), Object auto-boxing (`btn.content = "..."`), and IReference<bool> auto-boxing (`toggle.isChecked = true | null`)
        using panel = new xamlControls.StackPanel();
        using btn = new xamlControls.Button();
        assert.equal(btn instanceof xamlPrimitives.ButtonBase, true);
        assert.equal(btn instanceof xamlControls.ContentControl, true);
        assert.equal(btn instanceof xamlControls.Control, true);
        assert.equal(btn instanceof xamlMod.FrameworkElement, true);
        assert.equal(btn instanceof xamlMod.UIElement, true);
        assert.equal(btn instanceof xamlMod.DependencyObject, true);
        assert.equal(btn instanceof WinRTObject, true);

        // Finding #4 regression: polymorphic projected base-class wrapper (`UIElement`) `instanceof` derived `Button` vs `StackPanel`
        using btnAsUiElement = xamlMod.UIElement.fromAddress(btn.address, xamlMod.UIElement.defaultInterface, true);
        assert.equal(btnAsUiElement instanceof xamlControls.Button, true);
        assert.equal(btnAsUiElement instanceof xamlPrimitives.ButtonBase, true);
        assert.equal(btnAsUiElement instanceof xamlControls.StackPanel, false);

        // Finding #8 regression: subclassing a sealed WinUI 3 class (`TextBlock`) throws `TypeError`
        assert.throws(() => new (class extends (xamlControls.TextBlock as any) {})(), TypeError);

        // 0.3.0: Protected `[Composable]` `Panel` throws on direct `new Panel()`, while ES6 subclassing + non-void `measureOverride` + `super.measureOverride` works live!
        assert.throws(() => new xamlControls.Panel(), TypeError);
        const PanelBase = xamlControls.Panel as {
          new (): WinRTObject & {
            measureOverride(availableSize: { Width: number; Height: number }): { Width: number; Height: number };
            measure(availableSize: { Width: number; Height: number }): void;
            readonly desiredSize: { Width: number; Height: number };
          };
        };
        class CustomMeasurePanel extends PanelBase {
          measuredCalls = 0;
          override measureOverride(availableSize: { Width: number; Height: number }) {
            this.measuredCalls++;
            const baseSize = super.measureOverride(availableSize);
            return {
              Width: Math.max(baseSize.Width, 177),
              Height: Math.max(baseSize.Height, 63),
            };
          }
        }
        using customPanel = new CustomMeasurePanel();
        assert.equal(customPanel instanceof xamlControls.Panel, true);
        assert.equal(customPanel instanceof xamlMod.FrameworkElement, true);
        customPanel.measure({ Width: 300, Height: 200 });
        assert.ok(customPanel.measuredCalls >= 1, "expected WinUI 3 XAML layout to invoke CustomMeasurePanel.measureOverride");
        assert.equal(customPanel.desiredSize.Width, 177);
        assert.equal(customPanel.desiredSize.Height, 63);
        // Finding #3 live WinUI 3 regression: `asWeak().resolve()` on composed ES6 subclass resolves to the same native COM identity
        using weakPanel = customPanel.asWeak();
        using resolvedPanel = weakPanel.resolve();
        assert.ok(resolvedPanel);
        assert.equal(resolvedPanel.raw.isSameObject(customPanel.raw), true);
        assert.equal(resolvedPanel instanceof xamlControls.Panel, true);
        assert.equal(customPanel instanceof CustomMeasurePanel, true);
        assert.equal(resolvedPanel instanceof CustomMeasurePanel, false, "R2-2: resolved Panel wrapper must not report instanceof user ES6 subclass");
        assert.equal(panel instanceof CustomMeasurePanel, false, "R2-2: StackPanel must not report instanceof user ES6 Panel subclass");
        btn.content = "AutoBoxed"; // Object auto-boxing without manual PropertyValue.createString!
        using toggle = new xamlPrimitives.ToggleButton();
        toggle.isChecked = true; // IReference<bool> auto-boxing!
        assert.equal(toggle.isChecked, true);
        toggle.isChecked = null; // Indeterminate Nullable<bool>
        assert.equal(toggle.isChecked, null);
        using panelChildren = panel.children;
        assert.ok(panelChildren);
        panelChildren.append(btn);
        panelChildren.append(toggle);
        assert.equal(panelChildren.size, 2);
        panelChildren.clear();
        assert.equal(panelChildren.size, 0);

        xamlSource.content = uiRoot;
        appWindow.show();

        using messageLoop = startWin32MessageLoop();
        try {
          // Allow WinUI 3 to complete layout & its initial XAML render pass.
          await new Promise((r) => setTimeout(r, 250));

          using rtb = xamlImaging.RenderTargetBitmap.create();
          await rtb.renderAsync(uiRoot);
          assert.ok(rtb.pixelWidth >= 480 && rtb.pixelHeight >= 180, `Unexpected RenderTargetBitmap size: ${rtb.pixelWidth}x${rtb.pixelHeight}`);

          using pixelBuf = await rtb.getPixelsAsync();
          assert.ok(pixelBuf);

          using bitmap = imaging.SoftwareBitmap.createCopyFromBuffer(pixelBuf, imaging.BitmapPixelFormat.Bgra8, rtb.pixelWidth, rtb.pixelHeight);
          assert.ok(bitmap);
          assert.equal(bitmap.pixelWidth, rtb.pixelWidth);
          assert.equal(bitmap.pixelHeight, rtb.pixelHeight);

          using ocrResult = await engine.recognizeAsync(bitmap);
          assert.ok(ocrResult);
          assert.match(ocrResult.text, /Hello/i);
          assert.match(ocrResult.text, /WinRT/i);
          const angle: number | null = ocrResult.textAngle;
          assert.ok(angle === null || typeof angle === "number");

          const lines = ocrResult.lines;
          assert.ok(lines.length >= 1);
          let foundHello = false;
          for (const line of lines) {
            using ownedLine = line;
            const words = ownedLine.words;
            for (const word of words) {
              using ownedWord = word;
              if (/^hello$/i.test(ownedWord.text)) {
                const rect = ownedWord.boundingRect;
                assert.ok(rect.Width > 20 && rect.Height > 10);
                foundHello = true;
              }
            }
          }
          assert.equal(foundHello, true, `Expected word 'Hello' in OCR output: ${JSON.stringify(ocrResult.text)}`);
        } finally {
          messageLoop.stop();
          appWindow.destroy();
        }
      }
    } finally {
      appRuntime?.dispose();
      rmSync(outDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
