/**
 * Win32 COM UI Automation — generated purely from `Windows.Win32.winmd` (zero TypeLib!).
 *
 * Demonstrates high-level Win32 COM codegen via `@node-ctypes/windows/win32`:
 *   - `CoClass` activation (`CreateObject(CUIAutomation8, { interface: IUIAutomation })`)
 *   - Automatic `propget` accessors (`CurrentName`, `CurrentClassName`, `CurrentBoundingRectangle`, `Length`)
 *   - `BSTR` auto-free, `VARIANT` unboxing (`GetCurrentPropertyValue`), and `SAFEARRAY` (`GetRuntimeId`)
 *
 * Generate projections once:
 *   npx node-windows fetch-win32
 *   npm run examples:gen -- win32/uiautomation
 *
 * Run:
 *   node examples/win32/uiautomation/index.ts
 */
import { comtypes } from "@node-ctypes/windows/win32";
import { CUIAutomation8, IUIAutomation, TreeScope, UIA_PROPERTY_ID } from "./generated/Windows.Win32.UI.Accessibility.ts";

using uia = await comtypes.CreateObject(CUIAutomation8, { interface: IUIAutomation });
using root = (await uia.GetRootElement())!;

const rect = root.CurrentBoundingRectangle;
const runtimeId = await root.GetRuntimeId();
const nameViaVariant = await root.GetCurrentPropertyValue(UIA_PROPERTY_ID.UIA_NamePropertyId);

console.log(`Desktop root:   "${root.CurrentName}" (via VARIANT: "${String(nameViaVariant)}")`);
console.log(`Bounds:         (${rect.left}, ${rect.top}) -> (${rect.right}, ${rect.bottom})`);
console.log(`RuntimeId:      [${(runtimeId ?? []).join(", ")}]`);

// Enumerate top-level windows using a generated true condition + IUIAutomationElementArray
using trueCondition = (await uia.CreateTrueCondition())!;
using children = await root.FindAll(TreeScope.TreeScope_Children, trueCondition);
const count = children?.Length ?? 0;
console.log(`\nTop-level windows (${count}):`);

for (let i = 0; i < Math.min(count, 15); i++) {
  using el = await children!.GetElement(i);
  if (!el) continue;
  const title = el.CurrentName;
  const cls = el.CurrentClassName;
  const pid = el.CurrentProcessId;
  const r = el.CurrentBoundingRectangle;
  console.log(`  [${String(i + 1).padStart(2)}] PID=${String(pid).padEnd(6)} (${r.right - r.left}x${r.bottom - r.top}) ${cls}: ${title || "(untitled)"}`);
}
if (count > 15) {
  console.log(`  ... and ${count - 15} more`);
}
