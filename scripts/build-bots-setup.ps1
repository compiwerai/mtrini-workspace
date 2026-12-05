# Build the Mtrini Bots installer (installer\MtriniBots-Setup-<version>.exe) from dist\MtriniBots.
# Run build-bots-exe.ps1 first. Uses the C# compiler that ships with Windows (.NET Framework 4.8), so it needs
# no SDK. The app goes inside the exe as a zip; see scripts\bots-setup\Setup.cs for what the installer does.
#   -Source <folder>   package another app folder (for tests), instead of dist\MtriniBots
param([string]$Source = "dist\MtriniBots")
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)

$version = (Select-String -Path backend\mtrini\bots\__init__.py -Pattern '__version__ = "(.+)"').Matches[0].Groups[1].Value
if (-not (Test-Path (Join-Path $Source "MtriniBots.exe"))) { throw "No MtriniBots.exe in $Source. Run scripts\build-bots-exe.ps1 first." }
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $csc)) { throw "The .NET Framework 4 compiler was not found at $csc." }

$work = Join-Path ([IO.Path]::GetTempPath()) ("mtrini-bots-setup-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
New-Item -ItemType Directory -Force $work | Out-Null
try {
  Write-Host "== 1/3 payload =="
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = Join-Path $work "payload.zip"
  # Leave out the old Inno Setup uninstaller and any runtime data if the source is an installed copy.
  $stage = Join-Path $work "app"
  robocopy $Source $stage /E /NFL /NDL /NJH /NJS /NP /XF unins000.exe unins000.dat uninstall.exe /XD .mtrini __pycache__ | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Copying $Source failed (robocopy $LASTEXITCODE)." }
  [IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [IO.Compression.CompressionLevel]::Optimal, $false)
  Write-Host ("payload: {0:N1} MB" -f ((Get-Item $zip).Length / 1MB))

  Write-Host "== 2/3 compile =="
  $info = Join-Path $work "BuildInfo.cs"
  "namespace MtriniBotsSetup { static class BuildInfo { public const string Version = `"$version`"; } }" | Set-Content -Encoding UTF8 $info
  New-Item -ItemType Directory -Force installer | Out-Null
  $out = "installer\MtriniBots-Setup-$version.exe"
  $wpf = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\WPF"
  & $csc /nologo /target:winexe /platform:anycpu /optimize+ /out:$out `
    /win32icon:assets\bots.ico /win32manifest:scripts\bots-setup\app.manifest /resource:"$zip,payload.zip" `
    /r:"$wpf\PresentationFramework.dll" /r:"$wpf\PresentationCore.dll" /r:"$wpf\WindowsBase.dll" `
    /r:System.Xaml.dll /r:System.IO.Compression.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll `
    scripts\bots-setup\Setup.cs $info
  if ($LASTEXITCODE -ne 0) { throw "The installer did not compile." }

  Write-Host "== 3/3 smoke test =="
  # Install into a throwaway folder (its own uninstall entry, no real shortcuts), check the app is there, remove it.
  $root = Join-Path $work "test"
  $p = Start-Process -FilePath $out -ArgumentList "--silent", "--test-root", "`"$root`"" -PassThru -Wait
  if ($p.ExitCode -ne 0) { throw "Silent install failed (exit $($p.ExitCode))." }
  foreach ($f in "app\MtriniBots.exe", "app\uninstall.exe", "shortcuts\start\Mtrini Bots.lnk", "shortcuts\desktop\Mtrini Bots.lnk") {
    if (-not (Test-Path (Join-Path $root $f))) { throw "Silent install left out $f." }
  }
  $key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\MtriniBots.Test"
  if ((Get-ItemProperty $key).DisplayVersion -ne $version) { throw "The uninstall entry does not say $version." }
  # Update over it while another program holds a folder inside open (as an Explorer window does), and keep a .mtrini.
  $held = (Get-ChildItem (Join-Path $root "app\_internal") -Directory | Select-Object -First 1).FullName
  New-Item -ItemType Directory -Force (Join-Path $root "app\.mtrini") | Out-Null
  "x" | Set-Content (Join-Path $root "app\.mtrini\keep.txt")
  $holder = Start-Process powershell.exe -ArgumentList "-NoProfile", "-Command", "Start-Sleep 60" -WorkingDirectory $held -WindowStyle Hidden -PassThru
  try {
    Start-Sleep -Milliseconds 500
    $p = Start-Process -FilePath $out -ArgumentList "--silent", "--test-root", "`"$root`"" -PassThru -Wait
    if ($p.ExitCode -ne 0) { throw "Updating over a folder in use failed (exit $($p.ExitCode)). See %TEMP%\MtriniBots-setup.log." }
  } finally { Stop-Process -Id $holder.Id -Force -ErrorAction SilentlyContinue; $holder.WaitForExit() }
  foreach ($f in "app\MtriniBots.exe", "app\uninstall.exe", "app\.mtrini\keep.txt") {
    if (-not (Test-Path (Join-Path $root $f))) { throw "Updating left out $f." }
  }
  if ((Test-Path (Join-Path $root "app.new")) -or (Test-Path (Join-Path $root "app.old"))) { throw "Updating left app.new or app.old behind." }
  Remove-Item -Recurse -Force (Join-Path $root "app\.mtrini")
  # The uninstaller hands over to a copy of itself in %TEMP% and returns, so wait for the copy to finish.
  $p = Start-Process -FilePath (Join-Path $root "app\uninstall.exe") -ArgumentList "--uninstall", "--silent", "--test-root", "`"$root`"" -PassThru -Wait
  if ($p.ExitCode -ne 0) { throw "Silent uninstall failed (exit $($p.ExitCode))." }
  for ($i = 0; $i -lt 60 -and ((Test-Path (Join-Path $root "app")) -or (Test-Path $key)); $i++) { Start-Sleep -Milliseconds 500 }
  if ((Test-Path (Join-Path $root "app")) -or (Test-Path $key)) { throw "Uninstall left the app folder or its uninstall entry behind. See %TEMP%\MtriniBots-setup.log." }
  Write-Host "OK: installs, updates over a folder in use, registers and removes itself"

  $h = (Get-FileHash $out -Algorithm SHA256).Hash.ToLower()
  "$h  $(Split-Path $out -Leaf)" | Out-File -Encoding ascii -NoNewline "$out.sha256"
  Write-Host ("Done: {0} ({1:N1} MB)" -f $out, ((Get-Item $out).Length / 1MB))
} finally {
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}
