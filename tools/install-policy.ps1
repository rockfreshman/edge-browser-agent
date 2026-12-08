# 用企业策略把扩展装进 Edge / Chrome —— 不需要开发者模式，也不需要商店审核。
#
#   powershell -ExecutionPolicy Bypass -File tools\install-policy.ps1                    # 两个浏览器都装
#   powershell -ExecutionPolicy Bypass -File tools\install-policy.ps1 -Browser chrome     # 只装 Chrome
#   powershell -ExecutionPolicy Bypass -File tools\install-policy.ps1 -DryRun            # 只看会写什么
#
# 做的事情（对每个目标浏览器各来一遍）：
#   1. 把 .crx 和 updates.xml 拷到 %LOCALAPPDATA%\edge-browser-agent（仓库挪了也不影响）
#   2. ExtensionInstallForcelist            让浏览器静默安装并检查更新
#   3. DeveloperToolsAvailabilityAllowlist  允许「策略安装」的扩展使用 CDP / chrome.debugger
#      （Edge 149 起，策略强装的扩展默认不能用 DevTools/CDP；Chrome 同理有这条策略）
#   4. DeveloperToolsAvailabilityBlocklist  放一条占位，让 allowlist 只对本扩展生效
#
# 只写 HKCU（当前用户），不需要管理员。
# 注意：本文件必须存成「UTF-8 with BOM」，否则 Windows PowerShell 5.1 会按 ANSI 读中文而解析失败。

param(
    [ValidateSet('edge', 'chrome', 'both')]
    [string]$Browser = 'both',
    [switch]$DryRun
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$xmlSrc = Join-Path $root 'dist\updates.xml'
$crxSrc = Join-Path $root 'dist\edge-browser-agent.crx'

if (-not (Test-Path $xmlSrc)) { throw "找不到 $xmlSrc —— 先跑 node tools\pack.mjs" }
if (-not (Test-Path $crxSrc)) { throw "找不到 $crxSrc —— 先跑 node tools\pack.mjs" }

$id = ([xml](Get-Content $xmlSrc -Raw)).gupdate.app.appid
if (-not $id) { throw 'updates.xml 里没有 appid' }

$target = Join-Path $env:LOCALAPPDATA 'edge-browser-agent'
$crxDst = Join-Path $target 'edge-browser-agent.crx'
$xmlDst = Join-Path $target 'updates.xml'
$xmlUri = ([uri]$xmlDst).AbsoluteUri

$policyRoots = [ordered]@{
    edge   = 'HKCU:\Software\Policies\Microsoft\Edge'
    chrome = 'HKCU:\Software\Policies\Google\Chrome'
}
$targets = if ($Browser -eq 'both') { @('edge', 'chrome') } else { @($Browser) }

Write-Host ''
Write-Host "  扩展 ID : $id" -ForegroundColor Green
Write-Host "  安装目录: $target"
Write-Host "  更新源  : $xmlUri"
Write-Host "  目标    : $($targets -join ', ')"
Write-Host ''

$plan = @()
foreach ($name in $targets) {
    $base = $policyRoots[$name]
    $plan += @{ Path = "$base\ExtensionInstallForcelist"; Name = '1'; Value = "$id;$xmlUri"; What = "[$name] 强制安装 + 更新源" }
    $plan += @{ Path = "$base\DeveloperToolsAvailabilityAllowlist"; Name = '1'; Value = "chrome-extension://$id"; What = "[$name] 允许该扩展使用 CDP" }
    $plan += @{ Path = "$base\DeveloperToolsAvailabilityBlocklist"; Name = '1'; Value = 'https://devtools-blocklist.invalid/'; What = "[$name] 占位，限定 allowlist 范围" }
}

if ($DryRun) {
    Write-Host "  [DryRun] 将复制 crx / updates.xml 到 $target" -ForegroundColor DarkGray
    foreach ($item in $plan) {
        Write-Host ("  [DryRun] {0,-40} {1}" -f $item.What, $item.Value) -ForegroundColor DarkGray
    }
    Write-Host ''
    Write-Host '  没有动注册表。去掉 -DryRun 才会真写。' -ForegroundColor Yellow
    exit 0
}

New-Item -ItemType Directory -Path $target -Force | Out-Null
Copy-Item -Path $crxSrc -Destination $crxDst -Force

# 更新清单里的 codebase 指向拷贝后的 crx，别指向仓库
$xml = [xml](Get-Content $xmlSrc -Raw)
$xml.gupdate.app.updatecheck.codebase = ([uri]$crxDst).AbsoluteUri
$xml.Save($xmlDst)

foreach ($item in $plan) {
    New-Item -Path $item.Path -Force | Out-Null
    Set-ItemProperty -Path $item.Path -Name $item.Name -Value $item.Value -Type String
}

Write-Host '  已完成。接下来：' -ForegroundColor Cyan
Write-Host '    1) 完全退出浏览器（任务栏图标也退出），再打开'
Write-Host '    2) 地址栏输入 chrome://extensions（Edge 也是这个地址）能看到「浏览器助手」，且不能删'
Write-Host '    3) 地址栏输入 chrome://policy 确认策略都显示 OK'
Write-Host ''
Write-Host '  更新扩展：重新 node tools\pack.mjs，再跑一遍本脚本（记得重启浏览器）'
Write-Host '  撤销    ：powershell -ExecutionPolicy Bypass -File tools\uninstall-policy.ps1'
