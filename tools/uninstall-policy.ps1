# 撤销策略安装，并清掉 %LOCALAPPDATA%\edge-browser-agent 里的副本。
#   powershell -ExecutionPolicy Bypass -File tools\uninstall-policy.ps1
#   powershell -ExecutionPolicy Bypass -File tools\uninstall-policy.ps1 -Browser chrome
#   powershell -ExecutionPolicy Bypass -File tools\uninstall-policy.ps1 -Machine      # 撤销 HKLM 那份
# 注意：本文件必须存成「UTF-8 with BOM」（PowerShell 5.1 按 ANSI 读无 BOM 的中文会解析失败）。

param(
    [ValidateSet('edge', 'chrome', 'both')]
    [string]$Browser = 'both',
    [switch]$Machine,
    [switch]$KeepFiles
)

$ErrorActionPreference = 'Stop'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

$needElevation = $Machine -or -not (Test-Path 'HKCU:\Software\Policies')
if (-not $isAdmin -and -not $Machine) {
    $writable = $false
    try {
        $k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Policies', $true)
        if ($k) { $k.Close(); $writable = $true }
    } catch {
        $writable = $false
    }
    $needElevation = -not $writable
}

if ($needElevation -and -not $isAdmin) {
    Write-Host ''
    Write-Host '  删除策略同样需要管理员权限，马上弹 UAC。' -ForegroundColor Yellow
    $argLine = '-NoProfile -ExecutionPolicy Bypass -NoExit -File "{0}" -Browser {1}' -f $PSCommandPath, $Browser
    if ($Machine) { $argLine += ' -Machine' }
    if ($KeepFiles) { $argLine += ' -KeepFiles' }
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine -WorkingDirectory $PWD.Path
    exit 0
}

$hive = if ($Machine) { 'HKLM' } else { 'HKCU' }
$policyRoots = [ordered]@{
    edge   = "${hive}:\Software\Policies\Microsoft\Edge"
    chrome = "${hive}:\Software\Policies\Google\Chrome"
}
$targets = if ($Browser -eq 'both') { @('edge', 'chrome') } else { @($Browser) }

Write-Host ''
Write-Host "  运行身份: $($identity.Name)$(if ($isAdmin) { ' (已提权)' })"
Write-Host "  清理位置: $hive\Software\Policies"
Write-Host ''

$keys = @('ExtensionInstallForcelist', 'DeveloperToolsAvailabilityAllowlist', 'DeveloperToolsAvailabilityBlocklist')

foreach ($name in $targets) {
    $base = $policyRoots[$name]
    foreach ($key in $keys) {
        $path = Join-Path $base $key
        if (Test-Path $path) {
            Remove-Item -Path $path -Recurse -Force
            Write-Host "  [$name] 已删除 $key"
        }
    }
    # 空的策略根目录顺手清掉（只删空目录）
    if (Test-Path $base) {
        $left = Get-ChildItem $base -ErrorAction SilentlyContinue
        if (-not $left) { Remove-Item $base -Force }
    }
}

$target = Join-Path $env:LOCALAPPDATA 'edge-browser-agent'
if (-not $KeepFiles -and (Test-Path $target)) {
    Remove-Item -Path $target -Recurse -Force
    Write-Host "  已删除 $target"
}

Write-Host ''
Write-Host '  策略已撤销。重启浏览器后：' -ForegroundColor Cyan
Write-Host '    · 扩展不会再被强制安装 / 更新'
Write-Host '    · 已装上的那份会保留，可以在扩展管理页手动删'
Write-Host '    · 想彻底清掉残留文件，删掉 %LOCALAPPDATA%\<浏览器>\User Data\Default\Extensions\<ID>'
