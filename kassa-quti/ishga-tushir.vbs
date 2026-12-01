' Avtodrom pul qutisi - yashirin ishga tushirish (oyna ochilmaydi)
Set sh = CreateObject("WScript.Shell")
dir = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\AvtodromPulQutisi"
sh.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\pul-qutisi.ps1""", 0, False
