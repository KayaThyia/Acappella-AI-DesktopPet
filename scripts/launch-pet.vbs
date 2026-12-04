' Silent zero-console launcher for Acappella AI DesktopPet
Option Explicit
Dim fso, sh, scriptDir, appDir, electronExe
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
appDir = fso.GetParentFolderName(scriptDir)
electronExe = fso.BuildPath(appDir, "node_modules\electron\dist\electron.exe")

If Not fso.FileExists(electronExe) Then
  MsgBox "Electron runtime not found. Please run: npm.cmd install && npm.cmd run build", 48, "Acappella"
  WScript.Quit 1
End If

sh.CurrentDirectory = appDir
sh.Run """" & electronExe & """ .", 0, False
