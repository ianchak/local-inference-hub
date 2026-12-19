# Run in an elevated PowerShell. No existing unrelated firewall rules are changed.
[CmdletBinding(SupportsShouldProcess=$true)]
param(
    [Parameter(Mandatory=$true)][System.Net.IPAddress]$WorkerIp,
    [Parameter(Mandatory=$true)][System.Net.IPAddress[]]$AllowedRemoteIp,
    [ValidateRange(1,65535)][int]$Port=8787,
    [ValidateSet('Private','Domain')][string]$Profile='Private'
)
$ErrorActionPreference='Stop'
if ($WorkerIp.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or
    $AllowedRemoteIp.Count -eq 0 -or
    @($AllowedRemoteIp | Where-Object { $_.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or $_.Equals([System.Net.IPAddress]::Any) -or $_.Equals([System.Net.IPAddress]::Broadcast) }).Count -gt 0 -or
    $WorkerIp.Equals([System.Net.IPAddress]::Any) -or $WorkerIp.Equals([System.Net.IPAddress]::Broadcast)) {
    throw 'Supply specific IPv4 addresses for the worker and trusted client hosts, not wildcard or broadcast addresses.'
}
if (-not (Get-NetIPAddress -AddressFamily IPv4 -IPAddress $WorkerIp.IPAddressToString -ErrorAction SilentlyContinue)) {
    throw 'WorkerIp must be assigned to this Windows machine.'
}
$name="LocalInferenceHub-TCP-$Port"
$remote=@($AllowedRemoteIp | ForEach-Object { $_.IPAddressToString })
if ($PSCmdlet.ShouldProcess("$WorkerIp port $Port", "Allow TCP from $($remote -join ', ') on $Profile profile")) {
    $old=Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
    if ($old) {
        # Updating the explicit rule does not remove other administrator-managed rules.
        $old | Set-NetFirewallRule -Enabled True -Direction Inbound -Action Allow -Profile $Profile -LocalAddress $WorkerIp.IPAddressToString -RemoteAddress $remote -Protocol TCP -LocalPort $Port
    } else {
        New-NetFirewallRule -Name $name -DisplayName "Local Inference Hub TCP $Port (restricted)" -Direction Inbound -Action Allow -Enabled True -Profile $Profile -Protocol TCP -LocalAddress $WorkerIp.IPAddressToString -LocalPort $Port -RemoteAddress $remote | Out-Null
    }
    Get-NetFirewallRule -Name $name
}
