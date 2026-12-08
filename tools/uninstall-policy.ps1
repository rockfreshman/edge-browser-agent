# 撤销策略安装，并清掉 %LOCALAPPDATA%\edge-browser-agent 里的副本。
#   powershell -ExecutionPolicy Bypass -File tools\uninstall-policy.ps1              # 两个浏览器都撤
#   powershell -ExecutionPolicy Bypass -File tools\uninstall-policy.ps1 -Browser chrome
# 注意：本文件必须存成「UTF-8 with BOM」（PowerShell 5.1 按 ANSI 读无 BOM 的中文会解析失败）。

param(
    [ValidateSet('edge', 'chrome', 'both')]
    [string]$Browser = 'both',
    [switch]$KeepFiles
)

$ErrorActionPreference = 'Stop'

$policyRoots = [ordered]@{
    edge   = 'HKCU:\Software\Policies\Microsoft\Edge'
    chrome = 'HKCU:\Software\Policies\Google\Chrome'
}
$targets = if ($Browser -eq 'both') { @('edge', 'chrome') } else { @($Browser) }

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
