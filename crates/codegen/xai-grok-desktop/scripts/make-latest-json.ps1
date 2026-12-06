#Requires -Version 5.1
<#
.SYNOPSIS
    Write a Tauri v2 updater static-JSON manifest (latest.json) for an already
    signed NSIS/updater artifact.

.DESCRIPTION
    Tauri's updater reads a static JSON manifest of the shape:

        {
          "version": "0.1.1",
          "notes": "optional release notes",
          "pub_date": "2026-12-06T10:00:00Z",
          "platforms": {
            "windows-x86_64": {
              "signature": "<contents of myapp-setup.exe.sig>",
              "url": "https://example.com/updates/myapp-setup.exe"
            }
          }
        }

    Only version + platforms.<target>.url + platforms.<target>.signature are
    required; notes/pub_date are optional. The signature value is the *content*
    of the .sig file produced by "tauri signer sign" / "tauri build" - never a
    file path and never a URL.

    This script only reads the signature file and writes the manifest. It
    refuses to overwrite an existing output file unless -Force is given.

.PARAMETER Version
    New version, semver, "v" prefix tolerated (e.g. 0.1.1 or v0.1.1).

.PARAMETER SignaturePath
    The .sig file for the single-platform case.

.PARAMETER ArtifactUrl
    Absolute http(s) URL of the signed artifact for the single-platform case.

.PARAMETER OutputPath
    Where to write latest.json. Default .\latest.json in the current directory.

.PARAMETER Notes
    Optional release notes (shown in the updater dialog if the UI renders them).

.PARAMETER PubDate
    Optional RFC3339 timestamp. Default: now (UTC).

.PARAMETER PlatformKey
    Target key for the single-platform case. Default 'windows-x86_64'.
    Use 'windows-x86_64-nsis' if you need to target NSIS bundles specifically
    (Tauri tries "<os>-<arch>-<installer>" before "<os>-<arch>").

.PARAMETER Platforms
    Optional hashtable for multiple platforms, e.g.:
      -Platforms @{
          'windows-x86_64' = @{ SignaturePath = '.\setup.exe.sig'; ArtifactUrl = 'https://...' }
      }

.PARAMETER Force
    Overwrite OutputPath if it already exists.

.EXAMPLE
    .\make-latest-json.ps1 -Version 0.1.1 -SignaturePath .\grok-desktop_0.1.1_x64-setup.exe.sig -ArtifactUrl http://127.0.0.1:8787/grok-desktop_0.1.1_x64-setup.exe -Notes 'local updater test'

.EXAMPLE
    .\make-latest-json.ps1 -Version v0.1.1 -Platforms @{ 'windows-x86_64' = @{ SignaturePath='.\a.sig'; ArtifactUrl='https://cdn/a.exe' } } -Force
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$Version,

    [string]$SignaturePath,

    [string]$ArtifactUrl,

    [string]$OutputPath = (Join-Path (Get-Location).Path 'latest.json'),

    [string]$Notes,

    [string]$PubDate,

    [string]$PlatformKey = 'windows-x86_64',

    [hashtable]$Platforms,

    [switch]$Force
)

$ErrorActionPreference = 'Stop'

# --------------------------------------------------------------- validation
if ($Version -notmatch '^v?\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$') {
    throw "Version '$Version' is not semver-like (expected e.g. 0.1.1 or v0.1.1)."
}

if (-not $Platforms -or $Platforms.Count -eq 0) {
    if (-not $SignaturePath) { throw 'Provide -SignaturePath (or -Platforms).' }
    if (-not $ArtifactUrl) { throw 'Provide -ArtifactUrl (or -Platforms).' }
    $Platforms = @{
        $PlatformKey = @{ SignaturePath = $SignaturePath; ArtifactUrl = $ArtifactUrl }
    }
}

$platformObject = [ordered]@{}
foreach ($key in $Platforms.Keys) {
    $entry = $Platforms[$key]
    if (-not $entry.SignaturePath) { throw "Platform '$key' is missing SignaturePath." }
    if (-not $entry.ArtifactUrl) { throw "Platform '$key' is missing ArtifactUrl." }
    if ($entry.ArtifactUrl -notmatch '^https?://') {
        throw "Platform '$key' ArtifactUrl must be an absolute http(s) URL: $($entry.ArtifactUrl)"
    }
    if (-not (Test-Path -LiteralPath $entry.SignaturePath -PathType Leaf)) {
        throw "Signature file not found: $($entry.SignaturePath)"
    }
    $signature = (Get-Content -LiteralPath $entry.SignaturePath -Raw -ErrorAction Stop).Trim()
    if ([string]::IsNullOrWhiteSpace($signature)) {
        throw "Signature file is empty: $($entry.SignaturePath)"
    }
    $platformObject[$key] = [ordered]@{
        signature = $signature
        url       = $entry.ArtifactUrl
    }
}

if ($PubDate) {
    try {
        $utc = [DateTimeOffset]::Parse($PubDate, [Globalization.CultureInfo]::InvariantCulture).ToUniversalTime()
    } catch {
        throw "PubDate '$PubDate' is not parseable; use RFC3339, e.g. 2026-12-06T10:00:00Z."
    }
} else {
    $utc = [DateTimeOffset]::UtcNow
}

$manifest = [ordered]@{}
$manifest['version'] = $Version
if ($Notes) { $manifest['notes'] = $Notes }
$manifest['pub_date'] = $utc.ToString("yyyy-MM-dd'T'HH:mm:ss'Z'")
$manifest['platforms'] = $platformObject

# ------------------------------------------------------------------- output
$outFull = [IO.Path]::GetFullPath($OutputPath)
$outDir = Split-Path -Parent $outFull
if ($outDir -and -not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
}
if ((Test-Path -LiteralPath $outFull) -and -not $Force) {
    throw "Refusing to overwrite existing file: $outFull (pass -Force to overwrite)."
}

$json = $manifest | ConvertTo-Json -Depth 6
$newline = [Environment]::NewLine
[IO.File]::WriteAllText($outFull, $json + $newline, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "Wrote: $outFull"
Write-Host $json
exit 0
