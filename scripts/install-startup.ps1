# Optional: start NEXORA when you sign in to Windows (creates a shortcut in your Startup folder).
# Run once:   powershell -ExecutionPolicy Bypass -File scripts\install-startup.ps1 -Exe "C:\NEXORA\NEXORA.exe"
# Remove:     delete "NEXORA.lnk" from shell:startup
param([Parameter(Mandatory = $true)][string]$Exe)
if (-not (Test-Path $Exe)) { Write-Error "Not found: $Exe"; exit 1 }
$startup = [Environment]::GetFolderPath("Startup")
$lnk = Join-Path $startup "NEXORA.lnk"
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($lnk)
$s.TargetPath = $Exe
$s.Arguments = "--no-browser"
$s.WorkingDirectory = Split-Path $Exe
$s.WindowStyle = 7  # minimized
$s.Save()
Write-Host "Created $lnk - NEXORA will start (minimized, no browser) when you sign in."
