Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
WshShell.CurrentDirectory = scriptDir
WshShell.Run "cmd.exe /c for /f ""tokens=5"" %a in ('netstat -ano ^| findstr "":3000 "" ^| findstr LISTENING') do taskkill /PID %a /F", 0, True
WshShell.Run "cmd.exe /c node server.js", 0, False
