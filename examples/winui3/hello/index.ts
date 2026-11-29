/**
 * Minimal WinUI 3 Hello World app — direct TypeScript counterpart to
 * `pywinrt/samples/winui3/hello_app.py`.
 *
 * Generate projections once:
 *   npm run examples:gen -- winui3/hello
 *
 * Run:
 *   node examples/winui3/hello/index.ts
 */
import { bootstrapWindowsAppRuntime, enablePerMonitorDpiAwareness, RO_INIT_SINGLETHREADED, roInitialize } from "@node-ctypes/windows";
import { Application, FrameworkElement, Window } from "./generated/Microsoft.UI.Xaml.ts";
import { Button, XamlControlsResources } from "./generated/Microsoft.UI.Xaml.Controls.ts";
import { IXamlMetadataProvider, XamlReader } from "./generated/Microsoft.UI.Xaml.Markup.ts";
import { XamlControlsXamlMetaDataProvider } from "./generated/Microsoft.UI.Xaml.XamlTypeInfo.ts";

const XAML = `
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation">
  <StackPanel VerticalAlignment="Center" HorizontalAlignment="Center" Spacing="12">
    <Button Name="click" Content="Click me" HorizontalAlignment="Center" Style="{ThemeResource AccentButtonStyle}"/>
    <Button Name="exit" Content="Exit" HorizontalAlignment="Center"/>
  </StackPanel>
</Window>
`;

class App extends Application {
  window?: Window;

  constructor() {
    using provider = new XamlControlsXamlMetaDataProvider();
    super({ delegates: [{ iface: IXamlMetadataProvider, target: provider }] });
  }

  override onLaunched(): void {
    using resources = new XamlControlsResources();
    using appRes = this.resources!;
    using merged = appRes.mergedDictionaries!;
    merged.append(resources);

    this.window = XamlReader.load(XAML)!.as(Window);

    using content = this.window.content!.as(FrameworkElement);
    using clickBtn = content.findName("click")!.as(Button);
    using exitBtn = content.findName("exit")!.as(Button);
    clickBtn.onClick(() => console.log("Hello, world!"));
    exitBtn.onClick(() => this.exit());

    this.window.activate();
  }
}

enablePerMonitorDpiAwareness();
roInitialize(RO_INIT_SINGLETHREADED);
using _ = bootstrapWindowsAppRuntime();
Application.start(() => {
  new App();
});
