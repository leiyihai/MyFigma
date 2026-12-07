[CmdletBinding()]
param(
    [ValidateSet('Export', 'Restore', 'Check', 'StartMatting')]
    [string]$Action = 'Check',
    [string]$BackupPath,
    [string]$ModelPath,
    [switch]$DataOnly
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
if ($env:OS -ne 'Windows_NT') { throw 'This entry point is for Windows.' }

$repo = $PSScriptRoot
$toolbox = Join-Path $repo 'tools/figma-tools'
$local = Join-Path $repo '.myfigma-local'
$figwrightVersion = '0.8.1'
$figwrightDir = Join-Path $local 'figwright'
$figwrightPackage = Join-Path $figwrightDir 'node_modules/@figwright/mcp'
$venv = Join-Path $local 'matting-venv'
$venvPython = Join-Path $venv 'Scripts/python.exe'
$dockStore = Join-Path $env:LOCALAPPDATA 'figma-plugin-dock/store.json'
$modelName = 'isnet-general-use.onnx'
if (-not $ModelPath) { $ModelPath = $env:MYFIGMA_MATTING_MODEL }
if (-not $ModelPath) { $ModelPath = Join-Path $env:USERPROFILE ".u2net/$modelName" }
$ModelPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ModelPath)

$plugins = @('figwright-plugin-v0.8.1', 'nine-slice-plugin', 'image-matting-plugin',
    'icon-cutout-plugin', 'selection-html-export-plugin')
$script:incomplete = $false

function Warn-Incomplete([string]$Message) {
    $script:incomplete = $true
    Write-Warning $Message
}

function Read-Json([string]$Path) {
    Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Write-Json([string]$Path, $Value) {
    [IO.File]::WriteAllText($Path, ($Value | ConvertTo-Json -Depth 10), [Text.UTF8Encoding]::new($false))
}

function Hash-File([string]$Path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $stream = [IO.File]::OpenRead($Path)
        try { [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
        finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
}

function Get-BackupPath {
    if (-not $BackupPath) { throw 'Specify -BackupPath with a private folder outside the clone.' }
    $path = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($BackupPath)
    $path = [IO.Path]::GetFullPath($path).TrimEnd('\', '/')
    $clone = $repo.TrimEnd('\', '/')
    if ($path.Equals($clone, 'OrdinalIgnoreCase') -or $path.StartsWith("$clone\", 'OrdinalIgnoreCase')) {
        throw 'Do not put the private backup inside this repository.'
    }
    $path
}

function Get-PortableDock($Store) {
    if ($Store.version -ne 1 -or $Store.pinned -isnot [array] -or $Store.pinned.Count -gt 100) {
        throw 'Unsupported Dock store, expected version 1 and at most 100 pins.'
    }
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $pins = @(foreach ($pin in $Store.pinned) {
        if ($pin.id -isnot [string] -or $pin.name -isnot [string] -or
            -not $pin.id.Trim() -or -not $pin.name.Trim() -or
            $pin.id.Length -gt 200 -or $pin.name.Length -gt 200 -or -not $seen.Add($pin.id)) {
            throw 'Invalid or duplicate Dock pin.'
        }
        # Cached icon URLs can contain signed query strings. Refresh them in Figma instead.
        $item = [ordered]@{ id = $pin.id; name = $pin.name; iconUrl = '' }
        foreach ($key in @('development', 'command', 'addedAt', 'lastSeenAt')) {
            $property = $pin.PSObject.Properties[$key]
            if (-not $property) { continue }
            if (($key -eq 'development' -and $property.Value -is [bool]) -or
                ($key -eq 'command' -and $property.Value -is [string] -and $property.Value.Length -le 120) -or
                ($key -in @('addedAt', 'lastSeenAt') -and ($property.Value -is [long] -or $property.Value -is [int]))) {
                $item[$key] = $property.Value
            }
        }
        $item
    })
    return [ordered]@{
        version = 1; pinned = $pins; catalog = @{ updatedAt = 0; plugins = @() }
        hidden = ($Store.hidden -eq $true); exclusive = ($Store.exclusive -ne $false); updatedAt = 0
    }
}

function Export-Backup {
    $path = Get-BackupPath
    if (Test-Path -LiteralPath $path) { throw 'The backup folder already exists; choose a new folder.' }
    $portable = Get-PortableDock (Read-Json $dockStore)
    if (-not (Test-Path -LiteralPath $ModelPath -PathType Leaf) -or (Get-Item -LiteralPath $ModelPath).Length -eq 0) {
        throw 'ISNet model missing or empty. Use -ModelPath to select your existing model.'
    }
    $stage = "$path.partial-$([Guid]::NewGuid().ToString('N'))"
    try {
        $null = [IO.Directory]::CreateDirectory($stage)
        $store = Join-Path $stage 'store.json'
        $model = Join-Path $stage $modelName
        Write-Json $store $portable
        [IO.File]::Copy($ModelPath, $model)
        Write-Json (Join-Path $stage 'backup.json') @{
            version = 1; dockSha256 = (Hash-File $store); modelSha256 = (Hash-File $model)
        }
        [IO.Directory]::Move($stage, $path)
    } finally {
        if ([IO.Directory]::Exists($stage)) { [IO.Directory]::Delete($stage, $true) }
    }
    Write-Host "Private backup: $path ($($portable.pinned.Count) Dock pins and ISNet model)"
}

function Confirm-Choice([string]$Message) {
    (Read-Host "$Message [y/N]") -match '^(y|yes)$'
}

function Copy-LocalData([string]$Source, [string]$Destination, [string]$Label, [switch]$Dock) {
    $existed = [IO.File]::Exists($Destination)
    if ($existed) {
        $same = (Hash-File $Source) -eq (Hash-File $Destination)
        if (-not $same -and $Dock) {
            try {
                $existing = Get-PortableDock (Read-Json $Destination)
                $incoming = Get-PortableDock (Read-Json $Source)
                $same = ($existing | ConvertTo-Json -Depth 10 -Compress) -ceq ($incoming | ConvertTo-Json -Depth 10 -Compress)
            } catch { $same = $false }
        }
        if ($same) {
            Write-Host "$Label already matches."
            return
        }
        if (-not (Confirm-Choice "Back up and replace the existing $Label")) {
            Warn-Incomplete "$Label kept unchanged."
            return
        }
    }
    $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($Destination))
    $id = [Guid]::NewGuid().ToString('N')
    $temp = "$Destination.$id.tmp"
    try {
        [IO.File]::Copy($Source, $temp)
        if ($existed) {
            $previous = "$Destination.before-restore-$id.bak"
            [IO.File]::Replace($temp, $Destination, $previous)
            Write-Host "Previous $Label backed up to: $previous"
        } else {
            [IO.File]::Move($temp, $Destination)
        }
    } finally {
        [IO.File]::Delete($temp)
    }
    Write-Host "$Label restored to: $Destination"
}

function Restore-Backup {
    $path = Get-BackupPath
    $info = Read-Json (Join-Path $path 'backup.json')
    $store = Join-Path $path 'store.json'
    $model = Join-Path $path $modelName
    if ($info.version -ne 1 -or (Hash-File $store) -ne $info.dockSha256 -or
        (Hash-File $model) -ne $info.modelSha256 -or (Get-Item -LiteralPath $model).Length -eq 0) {
        throw 'Backup version or file integrity check failed; no backup data was restored.'
    }
    $portable = Get-PortableDock (Read-Json $store)
    if (Get-Process -Name 'Figma*' -ErrorAction SilentlyContinue) {
        Warn-Incomplete 'Figma is running. Quit it completely, then retry with -DataOnly to restore the Dock.'
    } else {
        $clean = Join-Path ([IO.Path]::GetTempPath()) "myfigma-$([Guid]::NewGuid().ToString('N')).json"
        try {
            Write-Json $clean $portable
            Copy-LocalData $clean $dockStore "Dock layout ($($portable.pinned.Count) pins)" -Dock
        } catch { Warn-Incomplete "Dock: $_" } finally { [IO.File]::Delete($clean) }
    }
    try { Copy-LocalData $model $ModelPath 'ISNet model' } catch { Warn-Incomplete "ISNet: $_" }
}

function Invoke-Native([string]$Program, [string[]]$Arguments, [string]$Directory = $repo) {
    Push-Location -LiteralPath $Directory
    try {
        & $Program @Arguments
        if ($LASTEXITCODE -ne 0) { throw "$Program exited with code $LASTEXITCODE." }
    } finally { Pop-Location }
}

function Get-Executable([string]$Name) {
    $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { $command.Source }
}

function Test-Figwright {
    $meta = Join-Path $figwrightPackage 'package.json'
    (Test-Path -LiteralPath (Join-Path $figwrightPackage 'dist/index.mjs') -PathType Leaf) -and
        (Test-Path -LiteralPath $meta -PathType Leaf) -and ((Read-Json $meta).version -eq $figwrightVersion)
}

function Test-Manifest([string]$Path) {
    $manifest = Read-Json $Path
    foreach ($key in @('main', 'ui')) {
        $property = $manifest.PSObject.Properties[$key]
        if ($property -and -not (Test-Path -LiteralPath (Join-Path (Split-Path $Path) $property.Value) -PathType Leaf)) {
            return $false
        }
    }
    return $true
}

function Show-NextSteps {
    Write-Host "`nFigma development manifests (import manually; READY only checks build files):"
    foreach ($plugin in $plugins) {
        $path = Join-Path $toolbox "$plugin/manifest.json"
        try { $ready = Test-Manifest $path } catch { $ready = $false }
        if ($ready) { Write-Host "  READY   $path" } else { Write-Warning "NOT BUILT: $path" }
    }
    Write-Host 'Open Pi at the clone root, trust the project only if you trust its code, and check /mcp.'
    Write-Host 'Log in to Figma, import the 5 manifests, and run Figwright in the target file.'
    Write-Host 'If needed, install the Dock separately per its README and verify client compatibility.'
    Write-Host 'Open a Design file, refresh the Dock, and verify each pinned plugin in order.'
    Write-Host 'Run this script with StartMatting to start the assistant manually.'
    Write-Host 'Pi skills, browser preview, Figma canvas, Dock launches and real inference need manual verification.'
}

function Restore-Tools([bool]$CheckOnly) {
    $node = Get-Executable 'node.exe'
    $npm = Get-Executable 'npm.cmd'
    $python = Get-Executable 'python.exe'
    $py = Get-Executable 'py.exe'
    $nodeOK = $node -and ((& $node -p 'process.versions.node') -match '^(20\.(19|[2-9][0-9])\.|22\.(1[2-9]|[2-9][0-9])\.|(2[3-9]|[3-9][0-9]|[1-9][0-9]{2,})\.)')
    $pythonArgs = @()
    $pythonProbe = @('-c', 'import sys; sys.exit(not ((3,11) <= sys.version_info[:2] <= (3,14) and sys.maxsize > 2**32))')
    $pythonOK = $false
    if ($python) {
        try { & $python @pythonProbe 2>$null; $pythonOK = $LASTEXITCODE -eq 0 } catch { $pythonOK = $false }
    }
    if (-not $pythonOK -and $py) {
        $python = $py
        $pythonArgs = @('-3')
        try { & $python @pythonArgs @pythonProbe 2>$null; $pythonOK = $LASTEXITCODE -eq 0 } catch { $pythonOK = $false }
    }
    foreach ($name in @('git', 'pi')) {
        if (-not (Get-Executable $name)) { Warn-Incomplete "$name not found on PATH; install or configure it yourself." }
    }
    $figmaPaths = @(
        (Join-Path $env:LOCALAPPDATA 'Figma/Figma.exe'),
        (Join-Path $env:LOCALAPPDATA 'Programs/Figma/Figma.exe'),
        (Join-Path $env:ProgramFiles 'Figma/Figma.exe')
    )
    if (-not (Get-Executable 'Figma.exe') -and -not (Get-Process -Name 'Figma*' -ErrorAction SilentlyContinue) -and
        -not ($figmaPaths | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })) {
        Write-Warning 'Figma Desktop not detected in common locations. If installed elsewhere, verify it yourself.'
    }
    if (-not ($nodeOK -and $npm)) { Warn-Incomplete 'Install Node.js 22.12+ LTS (or compatible 20.19+) with npm and put it on PATH.' }
    if (-not $pythonOK -and -not (Test-Path -LiteralPath $venvPython -PathType Leaf)) {
        Warn-Incomplete 'Install 64-bit Python 3.11-3.14; Python 3.12 or 3.13 recommended.'
    }
    $figwrightReady = Test-Figwright
    Write-Host "Project Figwright $figwrightVersion present: $figwrightReady"
    Write-Host "Local matting venv present: $(Test-Path -LiteralPath $venvPython -PathType Leaf)"
    Write-Host "ISNet model present: $(Test-Path -LiteralPath $ModelPath -PathType Leaf)"
    Write-Host "Dock layout present: $(Test-Path -LiteralPath $dockStore -PathType Leaf)"
    if ($CheckOnly) { return }

    if (-not (($nodeOK -and $npm) -or $pythonOK -or (Test-Path -LiteralPath $venvPython -PathType Leaf))) { return }
    if (-not (Confirm-Choice 'Install project-only npm/Python dependencies and build the plugins (no Figma client changes)')) {
        Warn-Incomplete 'Dependency installation and build skipped.'
        return
    }
    if ($nodeOK -and $npm) {
        if (-not $figwrightReady) {
            try {
                $null = [IO.Directory]::CreateDirectory($figwrightDir)
                Invoke-Native $npm @('--prefix', $figwrightDir, 'install', '--no-save', '--no-package-lock', '--no-audit', '--no-fund', "@figwright/mcp@$figwrightVersion") $figwrightDir
                if (-not (Test-Figwright)) { throw 'Expected MCP entry not found.' }
            } catch { Warn-Incomplete "Figwright: $_" }
        }
        foreach ($plugin in $plugins[1..($plugins.Count - 1)] + @('figma-plugin-dock')) {
            try {
                $directory = Join-Path $toolbox $plugin
                if (Test-Path -LiteralPath (Join-Path $directory 'package-lock.json') -PathType Leaf) {
                    Invoke-Native $npm @('ci', '--include=dev', '--no-audit', '--no-fund') $directory
                }
                Invoke-Native $npm @('run', 'build') $directory
                if ($plugin -ne 'figma-plugin-dock' -and -not (Test-Manifest (Join-Path $directory 'manifest.json'))) {
                    throw 'Expected manifest entry file not found.'
                }
                Write-Host "Built: $plugin"
            } catch { Warn-Incomplete "${plugin}: $_" }
        }
    }
    if ($pythonOK -or (Test-Path -LiteralPath $venvPython -PathType Leaf)) {
        try {
            if (-not (Test-Path -LiteralPath $venvPython -PathType Leaf)) {
                Invoke-Native $python ($pythonArgs + @('-m', 'venv', $venv))
            }
            Invoke-Native $venvPython @('-m', 'pip', 'install', 'rembg[cpu]==2.0.76')
            Invoke-Native $venvPython @('-c', 'import rembg, pymatting, onnxruntime, scipy, numpy, PIL')
            Write-Host 'Matting Python dependencies imported successfully.'
        } catch { Warn-Incomplete "Matting dependencies: $_" }
    }
}

switch ($Action) {
    'Export' { Export-Backup }
    'Check' { Restore-Tools $true; Show-NextSteps }
    'Restore' {
        if ($DataOnly -and -not $BackupPath) { throw '-DataOnly requires -BackupPath.' }
        if ($BackupPath) {
            try { Restore-Backup } catch { Warn-Incomplete "Private backup: $_" }
        } else { Warn-Incomplete 'No private backup selected; Dock layout and model were not restored.' }
        if (-not $DataOnly) { Restore-Tools $false; Show-NextSteps }
    }
    'StartMatting' {
        if (-not (Test-Path -LiteralPath $venvPython -PathType Leaf)) { throw 'Run Restore to prepare the project Python environment first.' }
        Invoke-Native $venvPython @('-m', 'myfigma_matting', '--model', $ModelPath) (Join-Path $toolbox 'matting-helper')
    }
}
if ($script:incomplete) { exit 1 }
