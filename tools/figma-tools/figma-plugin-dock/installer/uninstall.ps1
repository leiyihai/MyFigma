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
    throw "未找到 Figma 客户端。请用 -FigmaRoot 指定安装目录。"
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

try {
    $root = Find-FigmaRoot -Requested $FigmaRoot
    $resources = Join-Path $root "resources"
    $asar = Join-Path $resources "app.asar"
    $hookDirectory = Join-Path $resources "node_modules\figma-plugin-dock"
    $runtimeDirectory = Join-Path $env:LOCALAPPDATA "figma-plugin-dock"

    $running = Get-Process -Name Figma -ErrorAction SilentlyContinue
    if ($running -and -not $Force) {
        throw "检测到 Figma 正在运行。请先保存工作并完全退出 Figma，然后重新运行卸载器。"
    }

    Write-Step "客户端：$root"
    if (-not (Test-DirectoryWritable -Directory $resources)) {
        if (-not (Test-IsAdmin)) {
            Write-Step "需要管理员权限，正在请求提升…"
            $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -FigmaRoot `"$root`""
            try {
                $elevated = Start-Process -FilePath "powershell.exe" -ArgumentList $arguments -Verb RunAs -Wait -PassThru
                exit $elevated.ExitCode
            } catch {
                throw "需要管理员权限才能修改 Figma 安装目录。请右键以管理员身份运行卸载器。"
            }
        }
        throw "没有写入 $resources 的权限。"
    }
    $summary = Get-AsarSummary -Path $asar
    if ($summary.Patched) {
        $backupDirectory = Join-Path $runtimeDirectory "backups"
        New-Item -ItemType Directory -Force -Path $backupDirectory | Out-Null
        $backup = Join-Path $backupDirectory ("app.asar.before-uninstall." + (Get-Date -Format "yyyyMMdd-HHmmss-fff") + ".bak")
        Copy-Item -LiteralPath $asar -Destination $backup -Force
        Write-Step "已备份当前 app.asar：$backup"
        Write-Step "移除 app.asar 加载钩子"
        Invoke-AsarUnpatch -Path $asar | Out-Null
        if ((Get-AsarSummary -Path $asar).Patched) {
            throw "卸载后校验失败：app.asar 仍包含加载钩子。"
        }
    }

    if (Test-Path -LiteralPath $hookDirectory) {
        Write-Step "移除钩子包 $hookDirectory"
        Remove-Item -LiteralPath $hookDirectory -Recurse -Force
    }

    if (Test-Path -LiteralPath $runtimeDirectory) {
        Write-Step "移除启动栏程序文件（保留 store.json 与备份）"
        foreach ($name in @("boot.js", "renderer.js", "store.js", "constants.js", "local-icons.js", "version.json")) {
            $file = Join-Path $runtimeDirectory $name
            if (Test-Path -LiteralPath $file) {
                Remove-Item -LiteralPath $file -Force
            }
        }
        $infoFile = Join-Path $runtimeDirectory "install.json"
        $info = [ordered]@{ hookInstalled = $false; uninstalledAt = (Get-Date).ToString("o") }
        if (Test-Path -LiteralPath $infoFile) {
            try {
                $existing = Get-Content -LiteralPath $infoFile -Raw | ConvertFrom-Json
                foreach ($property in $existing.PSObject.Properties) {
                    $info[$property.Name] = $property.Value
                }
                $info["hookInstalled"] = $false
                $info["uninstalledAt"] = (Get-Date).ToString("o")
            } catch {
                # Keep the minimal uninstall record if the old file is unreadable.
            }
        }
        $info | ConvertTo-Json -Depth 3 | ForEach-Object {
            [System.IO.File]::WriteAllText(
                $infoFile,
                $_,
                (New-Object System.Text.UTF8Encoding($false))
            )
        }
    }

    Write-Result "卸载完成。已固定的插件清单保留，重新安装后可原样恢复。"
    Write-Result "请重新启动 Figma。"
    exit 0
} catch {
    Write-Host "[figma-plugin-dock] 卸载失败：$($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
