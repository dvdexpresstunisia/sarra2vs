Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
rootDir = fso.GetParentFolderName(WScript.ScriptFullName)

fvaScript = rootDir & "\free-voice-api\launch-silent.vbs"
If fso.FileExists(fvaScript) Then
  WshShell.Run "wscript.exe //NoLogo """ & fvaScript & """", 0, False
  WScript.Sleep 1500
End If

desktopScript = rootDir & "\desktop\launch.vbs"
If fso.FileExists(desktopScript) Then
  WshShell.Run "wscript.exe //NoLogo """ & desktopScript & """", 0, False
End If
