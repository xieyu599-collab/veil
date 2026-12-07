Option Explicit

Dim shell, fso, repositoryRoot, powershellPath, launchScript, command, exitCode, logPath
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

repositoryRoot = fso.GetParentFolderName(WScript.ScriptFullName)
powershellPath = shell.ExpandEnvironmentStrings("%SystemRoot%") & _
  "\System32\WindowsPowerShell\v1.0\powershell.exe"
launchScript = fso.BuildPath(repositoryRoot, "start-veil.ps1")
command = """" & powershellPath & """ -NoProfile -ExecutionPolicy Bypass -File """ & _
  launchScript & """ -Silent"
exitCode = shell.Run(command, 0, True)

If exitCode <> 0 Then
  logPath = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & _
    "\Veil\logs\dev-build.log"
  shell.Popup "Veil " & ChrW(&H542F) & ChrW(&H52A8) & ChrW(&H5931) & ChrW(&H8D25) & _
    vbCrLf & logPath & vbCrLf & vbCrLf & _
    "Silent launch failed. Check the build log above.", 0, "Veil", 48
End If
