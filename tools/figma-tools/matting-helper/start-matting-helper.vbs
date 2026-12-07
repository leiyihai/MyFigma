Option Explicit

Dim shell, scriptDir, processEnv, launchError
Set shell = CreateObject("WScript.Shell")
scriptDir = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = scriptDir
Set processEnv = shell.Environment("Process")
processEnv("PYTHONUTF8") = "1"
processEnv("PYTHONIOENCODING") = "utf-8"

On Error Resume Next
shell.Run "pythonw.exe -m myfigma_matting", 0, False
launchError = Err.Number
On Error GoTo 0
If launchError <> 0 Then
    MsgBox "Cannot launch MyFigma Matting Helper. Check that pythonw.exe is on PATH. See README.md.", vbExclamation, "MyFigma Matting Helper"
    WScript.Quit 1
End If
