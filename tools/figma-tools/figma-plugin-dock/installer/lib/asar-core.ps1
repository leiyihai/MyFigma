# app.asar byte-level hook installer.
# Reads and rewrites only the main.js entry, keeping its byte length unchanged
# so every other file offset in the archive stays valid.

$script:AsarHookText = 'require("figma-plugin-dock");'
$script:AsarAnchorText = 'require("fg01");'
$script:Latin1 = [System.Text.Encoding]::GetEncoding(28591)

function Get-AsarLayout {
    param([Parameter(Mandatory = $true)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "找不到 app.asar：$Path"
    }
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    if ($bytes.Length -lt 64) {
        throw "app.asar 文件过小，可能已损坏"
    }
    $headerSize = [System.BitConverter]::ToUInt32($bytes, 4)
    $jsonLength = [System.BitConverter]::ToUInt32($bytes, 12)
    if ($headerSize -le 0 -or $jsonLength -le 0 -or (8 + [long]$headerSize) -ge $bytes.Length) {
        throw "app.asar 头部长度异常，无法安全修改"
    }
    $jsonText = [System.Text.Encoding]::UTF8.GetString($bytes, 16, [int]$jsonLength)
    try {
        $header = $jsonText | ConvertFrom-Json
    } catch {
        throw "app.asar 头部不是有效 JSON，无法安全修改"
    }
    $dataOffset = 8 + [long]$headerSize
    return [pscustomobject]@{
        Path       = $Path
        Bytes      = $bytes
        Header     = $header
        DataOffset = $dataOffset
        FileSize   = $bytes.Length
    }
}

function Get-MainJsEntry {
    param([Parameter(Mandatory = $true)]$Layout)

    $entry = $Layout.Header.files.'main.js'
    if ($null -eq $entry) {
        throw "app.asar 根目录没有 main.js，当前客户端结构不受支持"
    }
    return $entry
}

function Read-MainJsText {
    param([Parameter(Mandatory = $true)]$Layout)

    $entry = Get-MainJsEntry -Layout $Layout
    $offset = $Layout.DataOffset + [long]$entry.offset
    $size = [long]$entry.size
    if ($offset -lt 0 -or $size -le 0 -or ($offset + $size) -gt $Layout.Bytes.Length) {
        throw "app.asar 中 main.js 的偏移或大小异常"
    }
    $mainBytes = New-Object byte[] $size
    [System.Array]::Copy($Layout.Bytes, $offset, $mainBytes, 0, $size)
    return [pscustomobject]@{
        Entry = $entry
        Bytes = $mainBytes
        Text  = $script:Latin1.GetString($mainBytes)
    }
}

function Test-AsarHook {
    param([Parameter(Mandatory = $true)][string]$Path)

    $layout = Get-AsarLayout -Path $Path
    $main = Read-MainJsText -Layout $layout
    return $main.Text.Contains($script:AsarHookText)
}

function Assert-AsarCommentTail {
    param(
        [Parameter(Mandatory = $true)][string]$Text,
        [Parameter(Mandatory = $true)][int]$CloseIndex
    )

    if ($CloseIndex -lt 1000 -or ($CloseIndex + 2) -gt $Text.Length) {
        throw "main.js 尾部没有可安全缩减的注释空间"
    }
    $suffix = $Text.Substring($CloseIndex + 2)
    if ($suffix.Trim().Length -ne 0) {
        throw "main.js 尾部的 */ 不是文件末尾注释，拒绝修改"
    }
    $openIndex = $Text.LastIndexOf('/*', $CloseIndex, [System.StringComparison]::Ordinal)
    if ($openIndex -lt 0) {
        throw "main.js 尾部注释没有起始标记，拒绝修改"
    }
}

function Invoke-AsarPatch {
    param([Parameter(Mandatory = $true)][string]$Path)

    $layout = Get-AsarLayout -Path $Path
    $main = Read-MainJsText -Layout $layout
    $text = $main.Text
    if ($text.Contains($script:AsarHookText)) {
        return [pscustomobject]@{ Changed = $false; Reason = "already-patched" }
    }
    $anchorIndex = $text.IndexOf($script:AsarAnchorText, [System.StringComparison]::Ordinal)
    if ($anchorIndex -lt 0) {
        throw 'main.js 中找不到 require("fg01"); 注入锚点。这个客户端版本不受支持，请先备份并反馈日志。'
    }
    $insertAt = $anchorIndex + $script:AsarAnchorText.Length
    $hookLength = $script:AsarHookText.Length
    $newText = $text.Insert($insertAt, $script:AsarHookText)
    $closeIndex = $newText.LastIndexOf('*/', [System.StringComparison]::Ordinal)
    if (($closeIndex - $hookLength) -le $insertAt) {
        throw "main.js 尾部注释空间不足，无法保持文件大小不变"
    }
    Assert-AsarCommentTail -Text $newText -CloseIndex $closeIndex
    $newText = $newText.Remove($closeIndex - $hookLength, $hookLength)
    $newBytes = $script:Latin1.GetBytes($newText)
    if ($newBytes.Length -ne $main.Bytes.Length) {
        throw "内部错误：补丁前后 main.js 长度不一致"
    }
    $offset = $layout.DataOffset + [long]$main.Entry.offset
    $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    try {
        $stream.Position = $offset
        $stream.Write($newBytes, 0, $newBytes.Length)
        $stream.Flush($true)
    } finally {
        $stream.Dispose()
    }
    $verified = Test-AsarHook -Path $Path
    if (-not $verified) {
        throw "写入后校验失败：main.js 未包含启动栏加载钩子"
    }
    return [pscustomobject]@{ Changed = $true; Reason = "patched" }
}

function Invoke-AsarUnpatch {
    param([Parameter(Mandatory = $true)][string]$Path)

    $layout = Get-AsarLayout -Path $Path
    $main = Read-MainJsText -Layout $layout
    $text = $main.Text
    $hookIndex = $text.IndexOf($script:AsarHookText, [System.StringComparison]::Ordinal)
    if ($hookIndex -lt 0) {
        return [pscustomobject]@{ Changed = $false; Reason = "not-patched" }
    }
    $hookLength = $script:AsarHookText.Length
    $newText = $text.Remove($hookIndex, $hookLength)
    $closeIndex = $newText.LastIndexOf('*/', [System.StringComparison]::Ordinal)
    Assert-AsarCommentTail -Text $newText -CloseIndex $closeIndex
    $newText = $newText.Insert($closeIndex, (' ' * $hookLength))
    $newBytes = $script:Latin1.GetBytes($newText)
    if ($newBytes.Length -ne $main.Bytes.Length) {
        throw "内部错误：卸载补丁前后 main.js 长度不一致"
    }
    $offset = $layout.DataOffset + [long]$main.Entry.offset
    $stream = [System.IO.File]::Open($Path, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
    try {
        $stream.Position = $offset
        $stream.Write($newBytes, 0, $newBytes.Length)
        $stream.Flush($true)
    } finally {
        $stream.Dispose()
    }
    if (Test-AsarHook -Path $Path) {
        throw "写入后校验失败：main.js 仍包含启动栏加载钩子"
    }
    return [pscustomobject]@{ Changed = $true; Reason = "unpatched" }
}

function Get-AsarSummary {
    param([Parameter(Mandatory = $true)][string]$Path)

    $layout = Get-AsarLayout -Path $Path
    $main = Read-MainJsText -Layout $layout
    return [pscustomobject]@{
        Path        = $Path
        FileSize    = $layout.FileSize
        DataOffset  = $layout.DataOffset
        MainJsSize  = $main.Bytes.Length
        Patched     = $main.Text.Contains($script:AsarHookText)
        Anchor      = $main.Text.Contains($script:AsarAnchorText)
    }
}
