import { join } from 'node:path';
import { ProcessExecutor } from './processRunner';

/** Center only the emulator process tree created by this launch. */
export async function centerEmulatorWindow(runner: ProcessExecutor, processId: number): Promise<void> {
  if (process.platform !== 'win32') return;
  if (!Number.isSafeInteger(processId) || processId <= 0) throw new Error('Invalid emulator process ID.');
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public class MobileFlowWindowBounds {
 [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
 [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr h,out Rect r);
 public delegate bool Callback(IntPtr h,IntPtr l);
 [DllImport("user32.dll")] private static extern bool EnumWindows(Callback c,IntPtr l);
 [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
 [DllImport("user32.dll",CharSet=CharSet.Unicode)] private static extern int GetWindowText(IntPtr h,StringBuilder text,int count);
 [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr h,int command);
 [DllImport("user32.dll")] private static extern bool ShowWindow(IntPtr h,int command);
 public static void Show(IntPtr h) { ShowWindow(h,5); }
 public static void ShowOwned(int pid) {
  EnumWindows((h,l)=>{uint p;GetWindowThreadProcessId(h,out p);Rect r;
   if(p==pid&&!IsWindowVisible(h)&&GetWindowRect(h,out r)&&r.Right-r.Left>=200&&r.Bottom-r.Top>=200){
    var title=new StringBuilder(512);GetWindowText(h,title,512);
    if(title.ToString().StartsWith("Android Emulator"))ShowWindowAsync(h,9);
   }return true;
  },IntPtr.Zero);
 }
 public static Rect Read(IntPtr window) {
  SetThreadDpiAwarenessContext(new IntPtr(-4));Rect r;
  if(!GetWindowRect(window,out r))throw new InvalidOperationException("Emulator window is unavailable.");
  return r;
 }
}
'@
[MobileFlowWindowBounds]::SetProcessDPIAware() | Out-Null
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
[MobileFlowWindowBounds]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$owned = @(${processId})
$deadline = [DateTime]::UtcNow.AddSeconds(90)
do {
 $processes = @(Get-CimInstance Win32_Process -Filter "Name = 'emulator.exe' OR Name = 'qemu-system-x86_64.exe'")
 do { $children = @($processes | Where-Object { $_.ParentProcessId -in $owned -and $_.ProcessId -notin $owned } | ForEach-Object { [int]$_.ProcessId }); $owned += $children } while ($children.Count)
 $windowIds = @($processes | Where-Object { $_.Name -eq 'qemu-system-x86_64.exe' -and $_.ProcessId -in $owned } | ForEach-Object { [int]$_.ProcessId })
 foreach ($windowId in $windowIds) {
  [MobileFlowWindowBounds]::ShowOwned($windowId)
  $condition = New-Object System.Windows.Automation.PropertyCondition ([System.Windows.Automation.AutomationElement]::ProcessIdProperty),$windowId
  $windows = [System.Windows.Automation.AutomationElement]::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,$condition)
  foreach ($window in $windows) {
   if (-not $window.Current.Name.StartsWith('Android Emulator') -or -not $window.Current.NativeWindowHandle) { continue }
   $pattern = $null
   if (-not $window.TryGetCurrentPattern([System.Windows.Automation.TransformPattern]::Pattern,[ref]$pattern) -or -not $pattern.Current.CanMove) { continue }
   $handle = [IntPtr]$window.Current.NativeWindowHandle
   $bounds = [MobileFlowWindowBounds]::Read($handle)
   $width = $bounds.Right - $bounds.Left; $height = $bounds.Bottom - $bounds.Top
   if ($width -lt 200 -or $height -lt 200) { continue }
   $pattern.Move($area.Left+($area.Width-$width)/2,$area.Top+($area.Height-$height)/2)
   [MobileFlowWindowBounds]::Show($handle)
   Start-Sleep -Milliseconds 500
   $bounds = [MobileFlowWindowBounds]::Read($handle)
   if ([Math]::Abs(($bounds.Left+$bounds.Right)/2-($area.Left+$area.Width/2)) -le 10 -and [Math]::Abs(($bounds.Top+$bounds.Bottom)/2-($area.Top+$area.Height/2)) -le 10) { exit 0 }
  }
 }
 if (-not ($processes | Where-Object { $_.ProcessId -in $owned })) { exit 0 }
 Start-Sleep -Milliseconds 500
} while ([DateTime]::UtcNow -lt $deadline)
throw 'The emulator window could not be centered within 90 seconds.'
`;
  await runner.run(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-OutputFormat', 'Text', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeoutMs: 100_000 });
}
