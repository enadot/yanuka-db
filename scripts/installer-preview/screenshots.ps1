# Runs the preview installer and photographs its three screens, once per
# language: welcome, progress (half way) and finish. Clicks the installer's
# own controls by their text, the way a person would.
#
#   pwsh scripts/installer-preview/screenshots.ps1 <preview-setup.exe> <out-dir>
param([Parameter(Mandatory)] [string] $Setup, [Parameter(Mandatory)] [string] $OutDir)
$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class W {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(int f, int x, int y, int d, int e);
  [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int a, out RECT r, int s);
}
'@
[W]::SetProcessDPIAware() | Out-Null

function Shot([IntPtr] $win, [string] $name) {
  [W]::SetForegroundWindow($win) | Out-Null
  Start-Sleep -Milliseconds 400
  $r = New-Object W+RECT
  if ([W]::DwmGetWindowAttribute($win, 9, [ref] $r, 16) -ne 0) { [W]::GetWindowRect($win, [ref] $r) | Out-Null }
  $bmp = New-Object System.Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.CopyFromScreen($r.L, $r.T, 0, 0, $bmp.Size)
  $bmp.Save((Join-Path $OutDir "$name.png"), [System.Drawing.Imaging.ImageFormat]::Png)
  $g.Dispose(); $bmp.Dispose()
  Write-Host "saved $name.png"
}

# The visible page is a #32770 child of the installer window; find a static
# control on it by its exact text.
function Find-Label([IntPtr] $win, [string] $text) {
  $page = [IntPtr]::Zero
  while (($page = [W]::FindWindowEx($win, $page, '#32770', $null)) -ne [IntPtr]::Zero) {
    if (-not [W]::IsWindowVisible($page)) { continue }
    $c = [W]::FindWindowEx($page, [IntPtr]::Zero, 'Static', $text)
    if ($c -ne [IntPtr]::Zero) { return $c }
  }
  return [IntPtr]::Zero
}

function Wait-Label([IntPtr] $win, [string] $text, [int] $seconds = 60) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    $c = Find-Label $win $text
    if ($c -ne [IntPtr]::Zero) { return $c }
    Start-Sleep -Milliseconds 250
  }
  throw "no '$text' on screen after $seconds s"
}

function Click([IntPtr] $ctl) {
  $r = New-Object W+RECT
  [W]::GetWindowRect($ctl, [ref] $r) | Out-Null
  [W]::SetCursorPos([int](($r.L + $r.R) / 2), [int](($r.T + $r.B) / 2)) | Out-Null
  [W]::mouse_event(0x2, 0, 0, 0, 0); [W]::mouse_event(0x4, 0, 0, 0, 0)
}

$runs = @(
  @{ lang = 1037; tag = 'he'; install = 'התקנה'; close = 'סגירה' },
  @{ lang = 1033; tag = 'en'; install = 'Install'; close = 'Close' }
)
foreach ($run in $runs) {
  $p = Start-Process -FilePath $Setup -ArgumentList "/LANG=$($run.lang)" -PassThru
  $deadline = (Get-Date).AddSeconds(30)
  while ($p.MainWindowHandle -eq [IntPtr]::Zero -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 200; $p.Refresh()
  }
  $win = $p.MainWindowHandle
  if ($win -eq [IntPtr]::Zero) { throw 'the installer window never appeared' }

  $install = Wait-Label $win $run.install
  Start-Sleep -Seconds 1
  Shot $win "1-welcome-$($run.tag)"
  Click $install
  Start-Sleep -Milliseconds 2500
  Shot $win "2-progress-$($run.tag)"
  $close = Wait-Label $win $run.close
  Start-Sleep -Seconds 1
  Shot $win "3-finish-$($run.tag)"
  Click $close
  if (-not $p.WaitForExit(15000)) { $p.Kill(); throw 'the installer did not close from the finish page' }
}
