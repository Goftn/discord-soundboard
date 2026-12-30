' Spusti Discord Soundboard + Herni Overlay zcela potichu BEZ okna terminalu.
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")

rootDir = fso.GetParentFolderName(WScript.ScriptFullName)
electronExe = rootDir & "\node_modules\electron\dist\electron.exe"
indexHtml = rootDir & "\dist-web\index.html"

shell.CurrentDirectory = rootDir
If fso.FileExists(electronExe) And fso.FileExists(indexHtml) Then
    shell.Run """" & electronExe & """ .", 1, False
Else
    shell.Run """" & rootDir & "\Start-Soundboard.bat""", 1, False
End If
