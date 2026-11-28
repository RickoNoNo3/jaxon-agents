param([Parameter(Mandatory=$true)][ValidateSet('Private','Unsafe','Inspect','Identity','Command','Hold')][string]$Action,[Parameter(Mandatory=$true)][string]$Value)
$ErrorActionPreference='Stop'
# Inbox Windows PowerShell / .NET Framework. No module discovery or localized icacls output.
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
switch ($Action) {
 'Private' {
  $a=[Security.AccessControl.DirectorySecurity]::new()
  $a.SetOwner($sid); $a.SetAccessRuleProtection($true,$false)
  $inherit=[Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [Security.AccessControl.InheritanceFlags]::ObjectInherit
  $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,[Security.AccessControl.FileSystemRights]::FullControl,$inherit,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
  [IO.Directory]::SetAccessControl($Value,$a)
 }
 'Unsafe' {
  $a=[IO.Directory]::GetAccessControl($Value)
  $everyone=[Security.Principal.SecurityIdentifier]::new('S-1-1-0')
  $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($everyone,[Security.AccessControl.FileSystemRights]::WriteData,[Security.AccessControl.InheritanceFlags]::None,[Security.AccessControl.PropagationFlags]::None,[Security.AccessControl.AccessControlType]::Allow))
  [IO.Directory]::SetAccessControl($Value,$a)
 }
 'Inspect' {
  $flags=[IO.File]::GetAttributes($Value)
  $a=if($flags -band [IO.FileAttributes]::Directory){[IO.Directory]::GetAccessControl($Value)}else{[IO.File]::GetAccessControl($Value)}
  $rows=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | ForEach-Object {
   @{sid=$_.IdentityReference.Value;type=$_.AccessControlType.ToString();rights=[int]$_.FileSystemRights;inherited=$_.IsInherited;inheritOnly=[bool]($_.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)}
  })
  @{user=$sid.Value;owner=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;protected=$a.AreAccessRulesProtected;readOnly=[bool]($flags -band [IO.FileAttributes]::ReadOnly);reparse=[bool]($flags -band [IO.FileAttributes]::ReparsePoint);rules=$rows} | ConvertTo-Json -Compress -Depth 5
 }
 'Identity' {
  $idValue=[int]$Value; if($idValue -le 1){throw 'Invalid PID'}
  try {$p=[Diagnostics.Process]::GetProcessById($idValue)}catch [ArgumentException]{break}
  try {if(-not $p.HasExited){$p.StartTime.ToUniversalTime().Ticks.ToString()}}catch [InvalidOperationException]{}finally{$p.Dispose()}
 }
 'Command' {
  $idValue=[int]$Value; if($idValue -le 1){throw 'Invalid PID'}
  Add-Type -AssemblyName System.Management
  $q=[System.Management.ManagementObjectSearcher]::new("SELECT CommandLine FROM Win32_Process WHERE ProcessId = $idValue")
  try {foreach($p in $q.Get()){$p.CommandLine}}finally{$q.Dispose()}
 }
 'Hold' {
  $handle=[IO.File]::Open($Value,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None)
  try {[Console]::WriteLine('LOCKED'); [void][Console]::ReadLine()}finally{$handle.Dispose()}
 }
}
