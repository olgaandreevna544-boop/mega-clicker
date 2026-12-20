param(
  [ValidateSet('start', 'stop', 'status')][string]$Action = 'start',
  [string]$Ssid = 'MegaClicker',
  [string]$Pass = 'clicker12345'
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Networking.Connectivity.NetworkInformation, Windows.Networking.Connectivity, ContentType=WindowsRuntime]
$null = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager, Windows.Networking.NetworkOperators, ContentType=WindowsRuntime]
$null = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringAccessPointConfiguration, Windows.Networking.NetworkOperators, ContentType=WindowsRuntime]

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
$asAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]

function Await($op, $type) {
  $m = $asTaskGeneric.MakeGenericMethod($type)
  $t = $m.Invoke($null, @($op))
  if (-not $t.Wait(20000)) { throw 'timeout waiting for WinRT operation' }
  return $t.Result
}

$internet = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
if ($null -eq $internet) { throw 'No internet connection profile found' }
$mgr = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::CreateFromConnectionProfile($internet)

if ($Action -eq 'status') {
  Write-Output ("Tethering: " + $mgr.TetheringOperationalState)
  $now = $mgr.GetCurrentAccessPointConfiguration()
  Write-Output ("SSID: " + $now.Ssid)
  exit 0
}

if ($Action -eq 'stop') {
  $res = Await ($mgr.StopTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult])
  Write-Output ("Stop: " + $res.Status)
  exit 0
}

$cfg = $mgr.GetCurrentAccessPointConfiguration()
if ($cfg.Ssid -ne $Ssid -or $Pass.Length -ge 8) {
  $cfg.Ssid = $Ssid
  $cfg.Passphrase = $Pass
  $op = $mgr.ConfigureAccessPointAsync($cfg)
  $t = $asAction.Invoke($null, @($op))
  $t.Wait(10000) | Out-Null
}
if ($mgr.TetheringOperationalState -ne 'On') {
  $res = Await ($mgr.StartTetheringAsync()) ([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult])
  Write-Output ("Start: " + $res.Status + " " + $res.AdditionalErrorMessage)
}
Start-Sleep -Seconds 2
$now = $mgr.GetCurrentAccessPointConfiguration()
Write-Output ("Hotspot: " + $mgr.TetheringOperationalState + " | SSID: " + $now.Ssid + " | password: " + $Pass)
