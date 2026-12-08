# 用企业策略把扩展装进 Edge / Chrome —— 不需要开发者模式，也不需要商店审核。
#
#   powershell -ExecutionPolicy Bypass -File tools\install-policy.ps1                    # 两个浏览器都装
#   powershell -ExecutionPolicy Bypass -File tools\install-policy.ps1 -Browser chrome     # 只装 Chrome
#   powershell -ExecutionPolicy Bypass -File tools\install-policy.ps1 -DryRun            # 只看会写什么
#   powershell -ExecutionPolicy Bypass -File tools\install-policy.ps1 -Machine           # 写 HKLM（所有用户）
#
# 做的事情（对每个目标浏览器各来一遍）：
#   1. 把 .crx 和 updates.xml 拷到 %LOCALAPPDATA%\edge-browser-agent（仓库挪了也不影响）
#   2. ExtensionInstallForcelist            让浏览器静默安装并检查更新
#   3. DeveloperToolsAvailabilityAllowlist  允许「策略安装」的扩展使用 CDP / chrome.debugger
#      （Edge 149 起，策略强装的扩展默认不能用 DevTools/CDP；Chrome 同理有这条策略）
#   4. DeveloperToolsAvailabilityBlocklist  放一条占位，让 allowlist 只对本扩展生效
#
# 权限：正常情况写 HKCU 不需要管理员；但有些机器把 HKCU\Software\Policies 锁成只有管理员可写，
# 这时脚本会自己请求提权（UAC），提权后仍然写 HKCU。
# 注意：本文件必须存成「UTF-8 with BOM」，否则 Windows PowerShell 5.1 会按 ANSI 读中文而解析失败。

param(
    [ValidateSet('edge', 'chrome', 'both')]
    [string]$Browser = 'both',
    [switch]$Machine,
    [switch]$DryRun,
    [switch]$Force
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$xmlSrc = Join-Path $root 'dist\updates.xml'
$crxSrc = Join-Path $root 'dist\edge-browser-agent.crx'

if (-not (Test-Path $xmlSrc)) { throw "找不到 $xmlSrc —— 先跑 node tools\pack.mjs" }
if (-not (Test-Path $crxSrc)) { throw "找不到 $crxSrc —— 先跑 node tools\pack.mjs" }

$id = ([xml](Get-Content $xmlSrc -Raw)).gupdate.app.appid
if (-not $id) { throw 'updates.xml 里没有 appid' }

# ---------------------------------------------------------------- 受管理设备检查
# Chromium 的硬规则：Windows 必须是「加入 AD 域 / Azure AD join / 注册 CBCM」之一，
# 否则拒绝用策略安装商店之外的扩展，chrome://policy 里那条会变成 [BLOCKED]。
$cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue
$domainJoined = [bool]($cs -and $cs.PartOfDomain)
$azureAd = $false
try {
    $azureAd = ((dsregcmd /status 2>$null | Out-String) -match 'AzureAdJoined\s*:\s*YES')
} catch {
    $azureAd = $false
}
$cbcm = $false
try {
    $cm = Get-ItemProperty 'HKLM:\SOFTWARE\Policies\Google\Chrome' -ErrorAction SilentlyContinue
    $cbcm = [bool]($cm -and $cm.CloudManagementEnrollmentToken)
} catch {
    $cbcm = $false
}
$managed = $domainJoined -or $azureAd -or $cbcm

if (-not $managed) {
    Write-Host ''
    Write-Host '  ✗ 这台机器不是「受管理的 Windows」：' -ForegroundColor Red
    Write-Host ("      AD 域: {0}   Azure AD join: {1}   CBCM: {2}" -f $domainJoined, $azureAd, $cbcm)
    Write-Host ''
    Write-Host '  Chromium（Chrome 和 Edge 都一样）只允许受管理的 Windows 用策略安装' -ForegroundColor Yellow
    Write-Host '  「商店之外」的扩展。硬写进去的结果是 chrome://policy 里那条显示' -ForegroundColor Yellow
    Write-Host '  [BLOCKED]，扩展根本装不上。' -ForegroundColor Yellow
    Write-Host ''
    Write-Host '  个人机器请改用商店：Edge Add-ons（免费）或 Chrome Web Store（$5 一次性）。'
    Write-Host '  确实要试，加 -Force。'
    Write-Host ''
    if (-not $Force) { exit 2 }
}

# ---------------------------------------------------------------- 权限
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

if ($Machine -and -not $isAdmin -and -not $DryRun) {
    Write-Host ''
    Write-Host '  -Machine 会写 HKLM，必须管理员权限。' -ForegroundColor Yellow
    Write-Host '  马上弹 UAC，点「是」。' -ForegroundColor Yellow
    $argLine = '-NoProfile -ExecutionPolicy Bypass -NoExit -File "{0}" -Browser {1} -Machine' -f $PSCommandPath, $Browser
    Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine -WorkingDirectory $PWD.Path
    exit 0
}

if (-not $isAdmin -and -not $DryRun) {
    # HKCU\Software\Policies 在很多机器上被系统锁成只读（owner=SYSTEM，用户只有 ReadKey），
    # 这种机器上写策略必须提权。提权后仍然是同一个用户的 HKCU。
    $probe = 'HKCU:\Software\Policies'
    $writable = $false
    try {
        $k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\Policies', $true)
        if ($k) { $k.Close(); $writable = $true }
    } catch {
        $writable = $false
    }
    if (-not $writable) {
        Write-Host ''
        Write-Host '  HKCU\Software\Policies 只有管理员可写（这台机器被锁过）。' -ForegroundColor Yellow
        Write-Host '  马上弹 UAC，点「是」，脚本会在提权后的窗口里继续跑。' -ForegroundColor Yellow
        Write-Host ''
        $argLine = '-NoProfile -ExecutionPolicy Bypass -NoExit -File "{0}" -Browser {1}' -f $PSCommandPath, $Browser
        Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argLine -WorkingDirectory $PWD.Path
        exit 0
    }
}

# ---------------------------------------------------------------- 计算要写什么

$target = Join-Path $env:LOCALAPPDATA 'edge-browser-agent'
$crxDst = Join-Path $target 'edge-browser-agent.crx'
$xmlDst = Join-Path $target 'updates.xml'
$xmlUri = ([uri]$xmlDst).AbsoluteUri

$hive = if ($Machine) { 'HKLM' } else { 'HKCU' }
$policyRoots = [ordered]@{
    edge   = "${hive}:\Software\Policies\Microsoft\Edge"
    chrome = "${hive}:\Software\Policies\Google\Chrome"
}
$targets = if ($Browser -eq 'both') { @('edge', 'chrome') } else { @($Browser) }

Write-Host ''
Write-Host "  运行身份: $($identity.Name)$(if ($isAdmin) { ' (已提权)' })"
Write-Host "  扩展 ID : $id" -ForegroundColor Green
Write-Host "  安装目录: $target"
Write-Host "  更新源  : $xmlUri"
Write-Host "  写入位置: $hive\Software\Policies"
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

# ---------------------------------------------------------------- 写

try {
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
} catch {
    Write-Host ''
    Write-Host "  ✗ 写入失败：$($_.Exception.Message)" -ForegroundColor Red
    Write-Host '    如果已经提权还失败，说明这台机器的策略目录被管理软件接管了，改走商店那条路。'
    Write-Host '    想确认当前状态：reg query "HKCU\Software\Policies\Google\Chrome" /s'
    exit 1
}

# ---------------------------------------------------------------- 回读确认

Write-Host '  回读确认：'
foreach ($name in $targets) {
    $base = $policyRoots[$name]
    $ok = $true
    foreach ($item in $plan) {
        if ($item.Path -notlike "$base\*") { continue }
        $key = Split-Path $item.Path -Parent
        $leaf = Split-Path $item.Path -Leaf
        $v = (Get-ItemProperty -Path $item.Path -Name $item.Name -ErrorAction SilentlyContinue).$($item.Name)
        if (-not $v) { $ok = $false }
    }
    if ($ok) { Write-Host "    [$name] ✓ 三条策略都已写入" -ForegroundColor Green }
    else { Write-Host "    [$name] ✗ 有策略没写进去" -ForegroundColor Red }
}

Write-Host ''
Write-Host '  已完成。接下来：' -ForegroundColor Cyan
Write-Host '    1) 完全退出浏览器（任务栏图标也退出），再打开'
Write-Host '    2) 地址栏输入 chrome://extensions（Edge 也是这个地址）能看到「浏览器助手」，且不能删'
Write-Host '    3) 地址栏输入 chrome://policy 确认策略都显示 OK'
Write-Host ''
Write-Host '  更新扩展：重新 node tools\pack.mjs，再跑一遍本脚本（记得重启浏览器）'
Write-Host '  撤销    ：powershell -ExecutionPolicy Bypass -File tools\uninstall-policy.ps1'
