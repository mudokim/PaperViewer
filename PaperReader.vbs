' PaperReader launcher (Windows) - runs the server in the background, no console window
Option Explicit
Dim ws, fso, wmi, procs, appDir, ollamaPath, i
Dim candidates

Set ws = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
ws.CurrentDirectory = appDir

' 1) start Ollama tray app if not running
Set wmi = GetObject("winmgmts:\\.\root\cimv2")
Set procs = wmi.ExecQuery("SELECT * FROM Win32_Process WHERE Name='ollama app.exe' OR Name='ollama.exe'")
If procs.Count = 0 Then
  ollamaPath = ws.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\Ollama\ollama app.exe"
  If fso.FileExists(ollamaPath) Then ws.Run """" & ollamaPath & """", 0, False
End If

' 2) start the PaperReader server hidden (server.py exits by itself if already running)
'    try pythonw/python from PATH, then common install locations
candidates = Array( _
  "pythonw.exe", _
  "python.exe", _
  ws.ExpandEnvironmentStrings("%USERPROFILE%") & "\anaconda3\pythonw.exe", _
  ws.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\Python\Python312\pythonw.exe")

On Error Resume Next
For i = 0 To UBound(candidates)
  Err.Clear
  ws.Run """" & candidates(i) & """ server.py", 0, False
  If Err.Number = 0 Then Exit For
Next
On Error GoTo 0

' 3) open the app in the default browser
WScript.Sleep 1500
ws.Run "http://localhost:8917", 1, False
