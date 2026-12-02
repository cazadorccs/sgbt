param(
  [string]$DllPath = "C:\Users\alexa\Downloads\9774a946c3f659ddf2ae90bc8dadc3eb\ZKFingerSDK_Windows_Standard\ZKFinger Standard SDK 5.3.0.33\C#\lib\x64\libzkfpcsharp.dll"
)
Add-Type -Path $DllPath
$zkfp = [libzkfpcsharp.zkfp]
$zkfp2 = [libzkfpcsharp.zkfp2]
$errdef = [libzkfpcsharp.zkfperrdef]

$ret = $zkfp2::Init()
if ($ret -ne $errdef::ZKFP_ERR_OK) { Write-Output "ERROR:Init:$ret"; exit 1 }
$count = $zkfp2::GetDeviceCount()
if ($count -le 0) { Write-Output "ERROR:NoDevice"; exit 1 }
$dev = $zkfp2::OpenDevice(0)
if ($dev -eq [IntPtr]::Zero) { Write-Output "ERROR:OpenDevice"; exit 1 }
$db = $zkfp2::DBInit()
if ($db -eq [IntPtr]::Zero) { Write-Output "ERROR:DBInit"; exit 1 }

$paramValue = New-Object byte[] 4
$size = 4
$zkfp2::GetParameters($dev, 1, $paramValue, [ref]$size) | Out-Null
$width = 0
$zkfp2::ByteArray2Int($paramValue, [ref]$width) | Out-Null
$size = 4
$zkfp2::GetParameters($dev, 2, $paramValue, [ref]$size) | Out-Null
$height = 0
$zkfp2::ByteArray2Int($paramValue, [ref]$height) | Out-Null

$fpBuffer = New-Object byte[] ($width * $height)
$capTmp = New-Object byte[] 2048
$cbCapTmp = 2048
$captured = $false
for ($i = 0; $i -lt 50; $i++) {
  $ret = $zkfp2::AcquireFingerprint($dev, $fpBuffer, $capTmp, [ref]$cbCapTmp)
  if ($ret -eq $zkfp::ZKFP_ERR_OK) { $captured = $true; break }
  Start-Sleep -Milliseconds 200
}
if (-not $captured) { Write-Output "ERROR:CaptureTimeout"; exit 1 }

$b64 = $zkfp2::BlobToBase64($capTmp, $cbCapTmp)
$result = @{ template = $b64; width = $width; height = $height; size = $cbCapTmp } | ConvertTo-Json -Compress
Write-Output $result
$zkfp2::CloseDevice($dev)
$zkfp2::Terminate()