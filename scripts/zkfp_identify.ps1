[CmdletBinding()]
param(
  [string]$SdkPath = $env:ZKFP_SDK_PATH,
  [string]$AssemblyPath = $env:ZKFP_DLL_PATH,
  [int]$TimeoutSeconds = 20
)

$ErrorActionPreference = 'Stop'

function Write-Diagnostic {
  param([string]$Message)
  [Console]::Error.WriteLine("[zkfp_identify] $Message")
}

function Get-ZkfpErrorMessage {
  param([int]$Code)
  switch ($Code) {
    0   { 'OK' }
    -1  { 'ZKFP_ERR_INITLIB: no se pudo inicializar la libreria nativa del sensor. Verifique el controlador ZKTeco (servicio libusb0) y que el ZK4500 este conectado.' }
    -2  { 'ZKFP_ERR_INIT: fallo la inicializacion del SDK.' }
    -3  { 'ZKFP_ERR_NO_DEVICE: no se detecto ningun sensor ZK4500 conectado.' }
    -4  { 'ZKFP_ERR_NOT_SUPPORT: operacion no soportada por el dispositivo.' }
    -5  { 'ZKFP_ERR_INVALID_PARAM: parametro invalido.' }
    -6  { 'ZKFP_ERR_OPEN: no se pudo abrir el dispositivo.' }
    -7  { 'ZKFP_ERR_INVALID_HANDLE: handle de dispositivo invalido.' }
    -8  { 'ZKFP_ERR_CAPTURE: no se pudo capturar la huella.' }
    -10 { 'ZKFP_ERR_ABSORT: no hay dedo sobre el sensor.' }
    -12 { 'ZKFP_ERR_BUSY: el sensor esta ocupado.' }
    -28 { 'ZKFP_ERR_TIMEOUT: tiempo de espera agotado.' }
    default { "Error del SDK ZKFP ($Code)." }
  }
}

function Resolve-ZkfpAssembly {
  param([string]$ExplicitPath, [string]$SdkFolder)
  $candidates = New-Object System.Collections.Generic.List[string]
  if ($ExplicitPath) {
    if (Test-Path -LiteralPath $ExplicitPath -PathType Container) {
      $candidates.Add((Join-Path $ExplicitPath 'libzkfpcsharp.dll'))
    } else {
      $candidates.Add($ExplicitPath)
    }
  }
  if ($SdkFolder) {
    if (Test-Path -LiteralPath $SdkFolder -PathType Container) {
      $candidates.Add((Join-Path $SdkFolder 'libzkfpcsharp.dll'))
    } else {
      $candidates.Add($SdkFolder)
    }
  }
  if (${env:ProgramFiles(x86)}) {
    $candidates.Add((Join-Path ${env:ProgramFiles(x86)} 'FPSensor\Biokey\libzkfpcsharp.dll'))
  }
  if ([Environment]::Is64BitProcess) {
    $candidates.Add('C:\Windows\System32\libzkfpcsharp.dll')
  } else {
    $candidates.Add('C:\Windows\SysWOW64\libzkfpcsharp.dll')
  }
  $candidates.Add((Join-Path $PSScriptRoot '..\vendor\zkfinger\libzkfpcsharp.dll'))

  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate -PathType Leaf)) {
      return (Resolve-Path -LiteralPath $candidate).Path
    }
  }
  throw 'No se encontro libzkfpcsharp.dll. Defina ZKFP_DLL_PATH o instale el SDK ZKTeco.'
}

function Add-NativeSearchPaths {
  $dirs = New-Object System.Collections.Generic.List[string]
  if ($env:ZKFP_NATIVE_PATH) { $dirs.Add($env:ZKFP_NATIVE_PATH) }
  $dirs.Add('C:\Program Files (x86)\FPSensor\Biokey')
  $dirs.Add('C:\Program Files (x86)\FPSensor\Biokey\ZKFPSensors')
  $valid = @($dirs | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Container) })
  if ($valid.Count -gt 0) {
    $env:PATH = ($valid -join ';') + ';' + $env:PATH
  }
}

$deviceHandle = [IntPtr]::Zero
$dbHandle = [IntPtr]::Zero
$initialized = $false

try {
  $rawInput = [Console]::In.ReadToEnd()
  if ([string]::IsNullOrWhiteSpace($rawInput)) {
    throw 'No se recibio el lote de plantillas para identificar la huella.'
  }

  $request = $rawInput | ConvertFrom-Json
  $templates = @($request.templates | Where-Object { $_ -and $_.template_base64 })
  $minScore = if ($null -ne $request.min_score) { [int]$request.min_score } else { 100 }
  $margin = if ($null -ne $request.margin) { [int]$request.margin } else { 20 }

  if ($templates.Count -eq 0) {
    @{ matched = $false; reason = 'NO_TEMPLATES'; score = 0; second_score = 0 } | ConvertTo-Json -Compress
    exit 0
  }

  Add-NativeSearchPaths
  $resolvedAssembly = Resolve-ZkfpAssembly -ExplicitPath $AssemblyPath -SdkFolder $SdkPath
  Write-Diagnostic "Usando wrapper: $resolvedAssembly"
  Add-Type -Path $resolvedAssembly

  $ret = [libzkfpcsharp.zkfp2]::Init()
  if ($ret -ne 0) { throw (Get-ZkfpErrorMessage -Code $ret) }
  $initialized = $true

  $deviceCount = [libzkfpcsharp.zkfp2]::GetDeviceCount()
  if ($deviceCount -le 0) {
    throw 'No se detecto el sensor ZK4500. Conecte el dispositivo, verifique el servicio libusb0 e intente de nuevo.'
  }

  $deviceHandle = [libzkfpcsharp.zkfp2]::OpenDevice(0)
  if ($deviceHandle -eq [IntPtr]::Zero) {
    throw (Get-ZkfpErrorMessage -Code -6)
  }

  $dbHandle = [libzkfpcsharp.zkfp2]::DBInit()
  if ($dbHandle -eq [IntPtr]::Zero) {
    throw 'No se pudo inicializar la cache de plantillas del SDK.'
  }

  $paramValue = New-Object byte[] 4
  $size = 4
  $ret = [libzkfpcsharp.zkfp2]::GetParameters($deviceHandle, 1, $paramValue, [ref]$size)
  if ($ret -ne 0) { throw (Get-ZkfpErrorMessage -Code $ret) }
  $width = 0
  [libzkfpcsharp.zkfp2]::ByteArray2Int($paramValue, [ref]$width) | Out-Null

  $size = 4
  $ret = [libzkfpcsharp.zkfp2]::GetParameters($deviceHandle, 2, $paramValue, [ref]$size)
  if ($ret -ne 0) { throw (Get-ZkfpErrorMessage -Code $ret) }
  $height = 0
  [libzkfpcsharp.zkfp2]::ByteArray2Int($paramValue, [ref]$height) | Out-Null

  if ($width -le 0 -or $height -le 0) {
    throw "Dimensiones de imagen invalidas: ${width}x${height}"
  }

  $imageBuffer = New-Object byte[] ($width * $height)
  $templateBuffer = New-Object byte[] 2048
  $templateSize = 2048
  $captured = $false
  $deadline = (Get-Date).AddSeconds([Math]::Max(1, $TimeoutSeconds))

  while ((Get-Date) -lt $deadline) {
    $templateSize = 2048
    $ret = [libzkfpcsharp.zkfp2]::AcquireFingerprint($deviceHandle, $imageBuffer, $templateBuffer, [ref]$templateSize)
    if ($ret -eq 0) { $captured = $true; break }
    if ($ret -notin @(-8, -10, -28)) { throw (Get-ZkfpErrorMessage -Code $ret) }
    Start-Sleep -Milliseconds 150
  }

  if (-not $captured) {
    throw "Tiempo de espera agotado: coloque el dedo sobre el sensor ZK4500 (${TimeoutSeconds}s)."
  }

  $bestScore = -1
  $secondScore = -1
  $bestTemplateId = $null
  $bestWorkerId = $null

  foreach ($template in $templates) {
    try {
      $decoded = [libzkfpcsharp.zkfp2]::Base64ToBlob([string]$template.template_base64)
      if ($null -eq $decoded -or $decoded.Length -eq 0) { continue }

      $registered = New-Object byte[] 2048
      [Array]::Copy($decoded, $registered, [Math]::Min($decoded.Length, 2048))

      $score = [libzkfpcsharp.zkfp2]::DBMatch($dbHandle, $templateBuffer, $registered)
      if ($score -lt 0) { continue }

      if ($score -gt $bestScore) {
        $secondScore = $bestScore
        $bestScore = $score
        $bestTemplateId = $template.id
        $bestWorkerId = $template.worker_id
      } elseif ($score -gt $secondScore) {
        $secondScore = $score
      }
    } catch {
      Write-Diagnostic "Plantilla $($template.id) omitida: $($_.Exception.Message)"
    }
  }

  $aboveThreshold = $bestScore -ge $minScore
  $hasMargin = ($bestScore - $secondScore) -ge $margin
  $isMatch = $aboveThreshold -and $hasMargin

  @{
    matched       = $isMatch
    ambiguous     = ($aboveThreshold -and -not $hasMargin)
    score         = $bestScore
    second_score  = $secondScore
    threshold     = $minScore
    margin        = $margin
    template_id   = if ($isMatch) { $bestTemplateId } else { $null }
    worker_id     = if ($isMatch) { $bestWorkerId } else { $null }
    captured_size = $templateSize
  } | ConvertTo-Json -Compress
}
catch {
  Write-Diagnostic $_.Exception.Message
  @{
    error = $_.Exception.Message
    code  = 'FINGERPRINT_IDENTIFY_FAILED'
  } | ConvertTo-Json -Compress
  exit 1
}
finally {
  if ($dbHandle -ne [IntPtr]::Zero) {
    try { [libzkfpcsharp.zkfp2]::DBFree($dbHandle) | Out-Null }
    catch { Write-Diagnostic "No se pudo liberar la cache del SDK: $($_.Exception.Message)" }
  }
  if ($deviceHandle -ne [IntPtr]::Zero) {
    try { [libzkfpcsharp.zkfp2]::CloseDevice($deviceHandle) | Out-Null }
    catch { Write-Diagnostic "No se pudo cerrar el dispositivo: $($_.Exception.Message)" }
  }
  if ($initialized) {
    try { [libzkfpcsharp.zkfp2]::Terminate() | Out-Null }
    catch { Write-Diagnostic "No se pudo terminar el SDK: $($_.Exception.Message)" }
  }
}
