' Hearth: start without a console window (target of the Start menu / desktop shortcuts).
' Argument 0 (optional): full path to node.exe, written into the shortcut by windows-shortcuts.ps1.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
node = "node"
If WScript.Arguments.Count > 0 Then node = WScript.Arguments(0)
sh.CurrentDirectory = repo
sh.Run """" & node & """ """ & repo & "\desktop\scripts\launch.mjs""", 0, False
