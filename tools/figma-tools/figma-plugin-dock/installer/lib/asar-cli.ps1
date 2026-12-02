param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("Patch", "Unpatch", "Verify")]
    [string]$Action,
    [Parameter(Mandatory = $true)]
    [string]$AsarPath
)

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "asar-core.ps1")

try {
    switch ($Action) {
        "Patch" {
            $result = Invoke-AsarPatch -Path $AsarPath
            $summary = Get-AsarSummary -Path $AsarPath
        }
        "Unpatch" {
            $result = Invoke-AsarUnpatch -Path $AsarPath
            $summary = Get-AsarSummary -Path $AsarPath
        }
        "Verify" {
            $result = [pscustomobject]@{ Changed = $false; Reason = "verify" }
            $summary = Get-AsarSummary -Path $AsarPath
        }
    }
    [pscustomobject]@{
        Ok      = $true
        Action  = $Action
        Changed = $result.Changed
        Reason  = $result.Reason
        Summary = $summary
    } | ConvertTo-Json -Depth 4 -Compress
    exit 0
} catch {
    [pscustomobject]@{
        Ok     = $false
        Action = $Action
        Error  = $_.Exception.Message
    } | ConvertTo-Json -Compress
    exit 1
}
