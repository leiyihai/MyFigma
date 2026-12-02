param(
    [string]$FigmaRoot = "",
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
. (Join-Path $here "lib\asar-core.ps1")

function Write-Step {
    param([string]$Text)
    Write-Host "[figma-plugin-dock] $Text" -ForegroundColor Cyan
}

function Write-Result {
    param([string]$Text)
    Write-Host "[figma-plugin-dock] $Text" -ForegroundColor Green
}

function Find-FigmaRoot {
    param([string]$Requested)

    $candidates = New-Object System.Collections.Generic.List[string]
    if ($Requested) { $candidates.Add($Requested) }
    if ($env:ProgramFiles) {
        $candidates.Add((Join-Path $env:ProgramFiles "Figma+汉化+EX"))
        $candidates.Add((Join-Path $env:ProgramFiles "Figma"))
    }
    if (${env:ProgramFiles(x86)}) {
        $candidates.Add((Join-Path ${env:ProgramFiles(x86)} "Figma"))
    }
    if ($env:LOCALAPPDATA) {
        $candidates.Add((Join-Path $env:LOCALAPPDATA "Figma"))
    }
    foreach ($candidate in $candidates) {
        if ($candidate -and (Test-Path -LiteralPath (Join-Path $candidate "resources\app.asar") -PathType Leaf)) {
            return (Resolve-Path -LiteralPath $candidate).Path
        }
    }
    throw "未找到 Figma 客户端。请用 -FigmaRoot 指定安装目录（例如 C:\Program Files\Figma+汉化+EX）。"
}

function Assert-Writable {
    param([string]$Directory)

    $probe = Join-Path $Directory (".figma-plugin-dock-write-test-" + [System.Guid]::NewGuid().ToString("N"))
    try {
        [System.IO.File]::WriteAllText($probe, "test")
        Remove-Item -LiteralPath $probe -Force
    } catch {
        throw "没有写入 $Directory 的权限。请用管理员身份运行安装器。"
    }
}

function Test-DirectoryWritable {
    param([string]$Directory)

    $probe = Join-Path $Directory (".figma-plugin-dock-write-test-" + [System.Guid]::NewGuid().ToString("N"))
    try {
        [System.IO.File]::WriteAllText($probe, "test")
        Remove-Item -LiteralPath $probe -Force
        return $true
    } catch {
        return $false
    }
}

function Test-IsAdmin {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Backup-Asar {
    param(
        [string]$AsarPath,
        [string]$BackupDirectory
    )

    New-Item -ItemType Directory -Force -Path $BackupDirectory | Out-Null
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss-fff"
    $target = Join-Path $BackupDirectory ("app.asar." + $stamp + ".bak")
    Copy-Item -LiteralPath $AsarPath -Destination $target -Force
    $existing = Get-ChildItem -LiteralPath $BackupDirectory -Filter "app.asar.*.bak" | Sort-Object LastWriteTime -Descending
    if ($existing.Count -gt 5) {
        $existing | Select-Object -Skip 5 | ForEach-Object {
            Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue
        }
    }
    return $target
}

try {
    $payloadRuntime = Join-Path $here "payload\runtime"
    $payloadHook = Join-Path $here "payload\hook"
    if (-not (Test-Path -LiteralPath (Join-Path $payloadRuntime "renderer.js"))) {
        throw "安装包不完整：缺少 payload\runtime\renderer.js。请先运行 npm run build。"
    }

    $root = Find-FigmaRoot -Requested $FigmaRoot
    $resources = Join-Path $root "resources"
    $asar = Join-Path $resources "app.asar"
    $hookDirectory = Join-Path $resources "node_modules\figma-plugin-dock"
    $runtimeDirectory = Join-Path $env:LOCALAPPDATA "figma-plugin-dock"

    $running = Get-Process -Name Figma -ErrorAction SilentlyContinue
    if ($running -and -not $Force) {
        throw "检测到 Figma 正在运行。请先保存工作并完全退出 Figma，然后重新运行安装器。"
    }

    Write-Step "客户端：$root"
    New-Item -ItemType Directory -Force -Path $runtimeDirectory | Out-Null
    if (-not (Test-DirectoryWritable -Directory $resources)) {
        if (-not (Test-IsAdmin)) {
            Write-Step "需要管理员权限，正在请求提升…"
            $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -FigmaRoot `"$root`""
            try {
                $elevated = Start-Process -FilePath "powershell.exe" -ArgumentList $arguments -Verb RunAs -Wait -PassThru
                exit $elevated.ExitCode
            } catch {
                throw "需要管理员权限才能写入 Figma 安装目录。请右键以管理员身份运行安装器。"
            }
        }
        throw "没有写入 $resources 的权限。"
    }
    Assert-Writable -Directory $resources
    Assert-Writable -Directory $runtimeDirectory

    $layout = Get-AsarLayout -Path $asar
    $mainEntry = Get-MainJsEntry -Layout $layout
    if ($null -eq $mainEntry) { throw "app.asar 结构异常" }
    $summaryBefore = Get-AsarSummary -Path $asar
    if (-not $summaryBefore.Anchor -and -not $summaryBefore.Patched) {
        throw '当前 app.asar 的 main.js 中没有 require("fg01"); 锚点，这个客户端版本暂不支持。'
    }

    $backupPath = ""
    $hookChanged = $false
    if (-not $summaryBefore.Patched) {
        $backupPath = Backup-Asar -AsarPath $asar -BackupDirectory (Join-Path $runtimeDirectory "backups")
        Write-Step "已备份 app.asar：$backupPath"
    }

    Write-Step "安装启动栏文件到 $runtimeDirectory"
    New-Item -ItemType Directory -Force -Path $runtimeDirectory | Out-Null
    Copy-Item -Path (Join-Path $payloadRuntime "*") -Destination $runtimeDirectory -Recurse -Force
    New-Item -ItemType Directory -Force -Path $hookDirectory | Out-Null
    Copy-Item -Path (Join-Path $payloadHook "*") -Destination $hookDirectory -Recurse -Force

    if (-not $summaryBefore.Patched) {
        Write-Step "写入 app.asar 加载钩子"
        $patch = Invoke-AsarPatch -Path $asar
        $hookChanged = $patch.Changed
    }

    $summaryAfter = Get-AsarSummary -Path $asar
    if (-not $summaryAfter.Patched) {
        throw "安装后校验失败：app.asar 中没有启动栏加载钩子。"
    }
    if ($summaryAfter.FileSize -ne $summaryBefore.FileSize) {
        throw "安装后校验失败：app.asar 文件大小发生变化。"
    }

    $version = "0.0.0"
    $versionFile = Join-Path $payloadRuntime "version.json"
    if (Test-Path -LiteralPath $versionFile) {
        $version = (Get-Content -LiteralPath $versionFile -Raw | ConvertFrom-Json).version
    }

    $installInfo = [ordered]@{
        version       = $version
        installedAt   = (Get-Date).ToString("o")
        figmaRoot     = $root
        asar          = $asar
        hookInstalled = $true
        hookChanged   = $hookChanged
        backup        = $backupPath
        asarSize      = $summaryAfter.FileSize
    }
    $installJson = $installInfo | ConvertTo-Json -Depth 3
    [System.IO.File]::WriteAllText(
        (Join-Path $runtimeDirectory "install.json"),
        $installJson,
        (New-Object System.Text.UTF8Encoding($false))
    )

    Write-Result "安装完成（版本 $version）。"
    if ($hookChanged -or -not $summaryBefore.Patched) {
        Write-Result "请完全退出并重新启动 Figma，启动栏会出现在编辑器右侧。"
    } else {
        Write-Result "加载钩子已存在，启动栏文件已更新。重启 Figma 后生效。"
    }
    exit 0
} catch {
    Write-Host "[figma-plugin-dock] 安装失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
