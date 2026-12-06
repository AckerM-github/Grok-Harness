#Requires -Version 5.1
<#
.SYNOPSIS
    Sign a Windows executable (grok-desktop.exe / *-setup.exe) with a LOCAL
    self-signed code-signing certificate. Local testing only.

.DESCRIPTION
    This is the "no certificate, no money" path documented in
    design/signing-and-updates.md. It proves the signtool / Tauri
    bundle.windows.* plumbing works, but the resulting signature is NOT
    trusted by Windows and SmartScreen will still warn about the installer.

    Idempotent by design:
      * reuses a still-valid self-signed CodeSigning certificate from
        Cert:\CurrentUser\My when one with the same -Subject exists;
      * reuses the exported .pfx if it is already on disk;
      * only creates new certificates / files when needed.
    It never deletes or overwrites user files.

.PARAMETER ExePath
    File to sign. Any PE: .exe, .msi, .dll.

.PARAMETER Subject
    Certificate subject. Default 'CN=Grok Desktop Local Test'.

.PARAMETER PfxPath
    Where to export the .pfx. Default
    $env:LOCALAPPDATA\grok-desktop-signing\grok-local-<thumbprint8>.pfx

.PARAMETER PfxPassword
    Password used for the exported .pfx (plain text, local test only).
    Default 'grok-local-test'.

.PARAMETER NewCertificate
    Force creation of a fresh self-signed certificate instead of reusing one.

.PARAMETER TimestampUrl
    Optional RFC3161 timestamp server, e.g. http://timestamp.digicert.com.
    Omitted by default: a self-signed test signature does not need one.

.PARAMETER SkipVerify
    Do not run Get-AuthenticodeSignature / signtool verify after signing.

.EXAMPLE
    .\sign-local.ps1 D:\Code\grok-build\target\release\bundle\nsis\grok-desktop_0.1.0_x64-setup.exe

.EXAMPLE
    .\sign-local.ps1 .\build\grok-desktop.exe -NewCertificate -TimestampUrl http://timestamp.digicert.com

.NOTES
    The certificate is created in the CurrentUser store; no admin rights needed.
    The private key is exported on purpose (Exportable) so signtool can use the
    .pfx exactly like a real OV/EV certificate workflow. Keep the .pfx local.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true, Position = 0)]
    [string]$ExePath,

    [string]$Subject = 'CN=Grok Desktop Local Test',

    [string]$PfxPath,

    [string]$PfxPassword = 'grok-local-test',

    [switch]$NewCertificate,

    [string]$TimestampUrl,

    [switch]$SkipVerify
)

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------- target file
if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
    throw "ExePath not found: $ExePath"
}
$exe = (Resolve-Path -LiteralPath $ExePath).Path

# ------------------------------------------------------- locate signtool.exe
function Find-SignTool {
    $candidates = @()
    $cmd = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($cmd) { $candidates += $cmd.Source }

    $roots = @(
        'C:\Program Files (x86)\Windows Kits\10\bin',
        'C:\Program Files\Windows Kits\10\bin'
    )
    foreach ($root in $roots) {
        if (-not (Test-Path -LiteralPath $root)) { continue }
        $versions = Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^\d+(\.\d+){1,3}$' } |
            Sort-Object { [version]$_.Name } -Descending
        foreach ($v in $versions) {
            $p = Join-Path $v.FullName 'x64\signtool.exe'
            if (Test-Path -LiteralPath $p) { $candidates += $p; break }
        }
        if ($candidates.Count -gt 0) { break }
    }
    return $candidates | Select-Object -First 1
}

# Run signtool without letting its stderr / exit code become a terminating error;
# the exit code is returned and printed so the caller can decide.
function Invoke-SignTool {
    param(
        [Parameter(Mandatory = $true)][string]$SignTool,
        [string[]]$Arguments
    )
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $output = & $SignTool @Arguments 2>&1
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevEap
    }
    foreach ($line in $output) { Write-Host ([string]$line) }
    return $exitCode
}

$signtool = Find-SignTool
if (-not $signtool) {
    throw 'signtool.exe not found. Install the Windows 11 SDK (10.0.26100 or newer) or add signtool to PATH.'
}

# --------------------------------------- reuse or create the code-signing cert
$now = Get-Date
$cert = $null
if (-not $NewCertificate) {
    # -CodeSigningCert is a Certificate provider filter, locale independent and
    # cheaper than inspecting EnhancedKeyUsageList ourselves.
    $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
        Where-Object {
            $_.Subject -eq $Subject -and
            $_.HasPrivateKey -and
            $_.NotAfter -gt $now.AddDays(1)
        } |
        Sort-Object NotAfter -Descending |
        Select-Object -First 1
}

$createdCert = $false
if (-not $cert) {
    Write-Host "Creating self-signed code-signing certificate: $Subject"
    $certParams = @{
        Type              = 'CodeSigningCert'
        Subject           = $Subject
        FriendlyName      = 'Grok Desktop local test code signing'
        CertStoreLocation = 'Cert:\CurrentUser\My'
        KeyExportPolicy   = 'Exportable'
        KeyUsage          = 'DigitalSignature'
        KeyAlgorithm      = 'RSA'
        KeyLength         = 2048
        HashAlgorithm     = 'SHA256'
        NotAfter          = $now.AddYears(1)
    }
    $cert = New-SelfSignedCertificate @certParams
    $createdCert = $true
} else {
    Write-Host "Reusing existing certificate: $($cert.Thumbprint)"
}

# ------------------------------------------------------------- export the .pfx
if (-not $PfxPath) {
    $dir = Join-Path $env:LOCALAPPDATA 'grok-desktop-signing'
    $PfxPath = Join-Path $dir ("grok-local-{0}.pfx" -f $cert.Thumbprint.Substring(0, 8))
}
$pfxFull = [IO.Path]::GetFullPath($PfxPath)
$pfxDir = Split-Path -Parent $pfxFull
if ($pfxDir -and -not (Test-Path -LiteralPath $pfxDir)) {
    New-Item -ItemType Directory -Force -Path $pfxDir | Out-Null
}

$secure = ConvertTo-SecureString -String $PfxPassword -AsPlainText -Force
$createdPfx = $false
if (Test-Path -LiteralPath $pfxFull) {
    try {
        $pfxCert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($pfxFull, $PfxPassword)
    } catch {
        throw "Existing .pfx could not be opened with the supplied -PfxPassword: $pfxFull"
    }
    if ($pfxCert.Thumbprint -ne $cert.Thumbprint) {
        throw ("Existing .pfx holds certificate {0} but the selected certificate is {1}. " -f $pfxCert.Thumbprint, $cert.Thumbprint +
            'Use a different -PfxPath (the default path embeds the thumbprint) or pass -NewCertificate.')
    }
    Write-Host "Reusing existing .pfx: $pfxFull"
} else {
    Export-PfxCertificate -Cert $cert -FilePath $pfxFull -Password $secure | Out-Null
    $createdPfx = $true
    Write-Host "Exported .pfx: $pfxFull"
}

# ------------------------------------------------------------------- signtool
$signArgs = @('sign', '/v', '/fd', 'sha256', '/f', $pfxFull, '/p', $PfxPassword)
if ($TimestampUrl) {
    $signArgs += @('/tr', $TimestampUrl, '/td', 'sha256')
}
$signArgs += $exe

Write-Host "Signing: $exe"
$signExit = Invoke-SignTool -SignTool $signtool -Arguments $signArgs
if ($signExit -ne 0) {
    throw "signtool sign failed with exit code $signExit"
}

# -------------------------------------------------------------------- verify
$verifyOk = $null
if (-not $SkipVerify) {
    Write-Host ''
    Write-Host 'Get-AuthenticodeSignature:'
    $sig = Get-AuthenticodeSignature -LiteralPath $exe
    Write-Host ("  Status       : {0}" -f $sig.Status)
    Write-Host ("  Signer       : {0}" -f $sig.SignerCertificate.Subject)
    Write-Host ("  Thumbprint   : {0}" -f $sig.SignerCertificate.Thumbprint)
    if ($sig.Status -eq 'NotSigned') {
        throw 'Signature not present after signing.'
    }
    if ($sig.Status -ne 'Valid') {
        Write-Warning ("Signature present but status is '{0}'. This is expected for a self-signed root: " -f $sig.Status +
            'import the certificate into Trusted Root to make it Valid (see design/signing-and-updates.md).')
    }

    Write-Host ''
    Write-Host ("signtool verify /pa: {0}" -f $signtool)
    $verifyExit = Invoke-SignTool -SignTool $signtool -Arguments @('verify', '/pa', '/v', $exe)
    $verifyOk = ($verifyExit -eq 0)
    if (-not $verifyOk) {
        Write-Warning ("signtool verify returned exit code {0}. For a self-signed certificate this is expected " -f $verifyExit +
            'unless the certificate is trusted (CurrentUser\Root or LocalMachine\Root).')
    }
}

# ------------------------------------------------------------------- summary
Write-Host ''
Write-Host '--- sign-local summary ---'
Write-Host ("Subject        : {0}" -f $cert.Subject)
Write-Host ("Thumbprint     : {0}" -f $cert.Thumbprint)
Write-Host ("PFX            : {0} (created={1})" -f $pfxFull, $createdPfx)
Write-Host ("Certificate    : current-user store (created={0})" -f $createdCert)
Write-Host ("Signed file    : {0}" -f $exe)
Write-Host 'NOTE: self-signed local test only - Windows/SmartScreen will not trust it.'
Write-Host '      To make verification Valid: Import-Certificate -FilePath <exported .cer> -CertStoreLocation Cert:\CurrentUser\Root'
exit 0
