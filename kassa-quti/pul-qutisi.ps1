<#
  AVTODROM - PUL QUTISI YORDAMCHISI (kassa kompyuteri uchun)

  Kassa paneli (https://avtodrom.vercel.app/admin) naqd yoki aralash to'lovli
  chek chiqarganda shu dasturga "och" buyrug'ini yuboradi; dastur chek
  printeriga (Xprinter XP-80 va boshqa ESC/POS printerlar) qutini ochish
  signalini beradi. Karta, qayta chop etish va avtoshkola cheklarida panel
  buyruq yubormaydi - quti ochilmaydi.

  Faqat shu kompyuterning ichida ishlaydi (127.0.0.1:17890). Boshqa saytlar
  qutini ocholmaydi: faqat ruxsat etilgan sayt (Origin) qabul qilinadi.

  O'rnatish: ornatish.bat (Windows ishga tushganda o'zi yonadi).
  Windows PowerShell 5.1 (Windows 10/11 ichida bor) bilan ishlaydi.
#>
param(
  [string]$Printer = '',
  [int]$Port = 17890,
  [string[]]$Origins = @('https://avtodrom.vercel.app'),
  [string]$TestFile = '',
  [string]$LogDir = ''
)

$ErrorActionPreference = 'Stop'
$Version = 1
# -Origins 'a,b' bitta qator bo'lib kelishi mumkin - vergul bo'yicha ajratamiz
$Origins = @($Origins | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().TrimEnd('/') } | Where-Object { $_ })
# ESC p 0 25 250 - 1-ulagichdagi qutini ochish impulsi (ESC/POS standarti)
$Kick = [byte[]](0x1B, 0x70, 0x00, 0x19, 0xFA)

if (-not $LogDir) {
  $base = $env:LOCALAPPDATA
  if (-not $base) { $base = [System.IO.Path]::GetTempPath() }
  $LogDir = Join-Path $base 'AvtodromPulQutisi'
}
try { New-Item -ItemType Directory -Force -Path $LogDir | Out-Null } catch {}
$LogFile = Join-Path $LogDir 'log.txt'

function Write-Log([string]$msg) {
  try {
    if ((Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 1MB)) {
      Move-Item -Force $LogFile ($LogFile + '.old')
    }
    Add-Content -Path $LogFile -Value ('{0}  {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg) -Encoding UTF8
  } catch {}
}

# ---------- Printerga to'g'ridan-to'g'ri (RAW) yuborish ----------
if (-not $TestFile) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AvdRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool OpenPrinter(string name, out IntPtr h, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern int StartDocPrinter(IntPtr h, int level, [In] DOCINFO di);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool WritePrinter(IntPtr h, byte[] buf, int len, out int written);

  public static string Send(string printer, byte[] data) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) return "printer ochilmadi (" + Marshal.GetLastWin32Error() + ")";
    try {
      DOCINFO di = new DOCINFO();
      di.pDocName = "Avtodrom - pul qutisi";
      di.pDataType = "RAW";
      if (StartDocPrinter(h, 1, di) == 0) return "chop navbati ochilmadi (" + Marshal.GetLastWin32Error() + ")";
      try {
        StartPagePrinter(h);
        int written;
        bool ok = WritePrinter(h, data, data.Length, out written);
        EndPagePrinter(h);
        if (!ok || written != data.Length) return "printerga yozilmadi (" + Marshal.GetLastWin32Error() + ")";
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
    return null;
  }
}
'@
}

function Get-PrinterNames {
  $names = @()
  try { $names = @(Get-CimInstance -ClassName Win32_Printer -ErrorAction Stop | ForEach-Object { $_.Name }) } catch {
    try { $names = @(Get-WmiObject -Class Win32_Printer -ErrorAction Stop | ForEach-Object { $_.Name }) } catch {}
  }
  return $names
}

$script:PrinterCache = ''
$script:PrinterCacheAt = [datetime]::MinValue
function Resolve-Printer {
  if ($Printer) { return $Printer }
  if ($script:PrinterCache -and ((Get-Date) - $script:PrinterCacheAt).TotalSeconds -lt 120) { return $script:PrinterCache }
  $found = Find-Printer
  $script:PrinterCache = $found
  $script:PrinterCacheAt = Get-Date
  return $found
}

function Find-Printer {
  $names = Get-PrinterNames
  # Chek printerlari: Xprinter, XP-80/58, POS-80/58, Rongta, Epson TM...
  foreach ($pat in @('XP-?80', 'Xprinter', 'POS-?80', 'XP-?58', 'POS-?58', 'Rongta|RP-?80|RP326', 'TM-')) {
    $hit = $names | Where-Object { $_ -match $pat } | Select-Object -First 1
    if ($hit) { return $hit }
  }
  try {
    $def = Get-CimInstance -ClassName Win32_Printer -Filter 'Default=TRUE' -ErrorAction Stop | Select-Object -First 1
    if ($def) { return $def.Name }
  } catch {}
  return ''
}

function Open-Drawer {
  if ($TestFile) {
    [System.IO.File]::WriteAllBytes($TestFile, $Kick)
    return $null
  }
  $p = Resolve-Printer
  if (-not $p) { return 'chek printeri topilmadi' }
  $err = [AvdRawPrinter]::Send($p, $Kick)
  return $err
}

# ---------- Juda kichik HTTP server (faqat 127.0.0.1) ----------
$enc = New-Object System.Text.UTF8Encoding($false)

function Send-Response($stream, [int]$code, [string]$status, [string]$body, [string]$origin, [bool]$allowed) {
  $h = New-Object System.Text.StringBuilder
  [void]$h.Append("HTTP/1.1 $code $status`r`n")
  [void]$h.Append("Content-Type: application/json; charset=utf-8`r`n")
  [void]$h.Append("Cache-Control: no-store`r`n")
  if ($allowed -and $origin) {
    [void]$h.Append("Access-Control-Allow-Origin: $origin`r`n")
    [void]$h.Append("Vary: Origin`r`n")
    [void]$h.Append("Access-Control-Allow-Methods: GET, POST, OPTIONS`r`n")
    [void]$h.Append("Access-Control-Allow-Headers: Content-Type`r`n")
    [void]$h.Append("Access-Control-Allow-Private-Network: true`r`n")
    [void]$h.Append("Access-Control-Max-Age: 600`r`n")
  }
  $bytes = $enc.GetBytes($body)
  [void]$h.Append("Content-Length: $($bytes.Length)`r`n")
  [void]$h.Append("Connection: close`r`n`r`n")
  $head = $enc.GetBytes($h.ToString())
  $stream.Write($head, 0, $head.Length)
  if ($bytes.Length) { $stream.Write($bytes, 0, $bytes.Length) }
  $stream.Flush()
}

function Esc-Json([string]$s) {
  if ($null -eq $s) { return '' }
  return ($s -replace '\\', '\\' -replace '"', '\"' -replace "`r", ' ' -replace "`n", ' ')
}

function Handle-Client($client) {
  $client.ReceiveTimeout = 3000
  $client.SendTimeout = 3000
  $stream = $client.GetStream()
  try {
    # So'rov boshini o'qish (bo'sh qatorgacha)
    $buf = New-Object byte[] 8192
    $ms = New-Object System.IO.MemoryStream
    $headEnd = -1
    while ($headEnd -lt 0 -and $ms.Length -lt 65536) {
      $n = $stream.Read($buf, 0, $buf.Length)
      if ($n -le 0) { break }
      $ms.Write($buf, 0, $n)
      $text = [System.Text.Encoding]::ASCII.GetString($ms.ToArray())
      $headEnd = $text.IndexOf("`r`n`r`n")
    }
    if ($headEnd -lt 0) { return }
    $lines = $text.Substring(0, $headEnd) -split "`r`n"
    $parts = $lines[0] -split ' '
    if ($parts.Length -lt 2) { return }
    $method = $parts[0].ToUpperInvariant()
    $path = ($parts[1] -split '\?')[0]
    $origin = ''
    foreach ($l in $lines) {
      if ($l -match '^(?i)origin:\s*(.+)$') { $origin = $Matches[1].Trim() }
    }
    $allowed = (-not $origin) -or ($Origins -contains $origin)

    if ($method -eq 'OPTIONS') { Send-Response $stream 204 'No Content' '' $origin $allowed; return }
    if (-not $allowed) {
      Write-Log "RAD ETILDI: begona sayt $origin"
      Send-Response $stream 403 'Forbidden' '{"ok":false,"error":"ruxsat etilmagan sayt"}' $origin $false
      return
    }
    if ($path -eq '/ping' -and $method -eq 'GET') {
      $p = if ($TestFile) { 'TEST' } else { Resolve-Printer }
      $body = '{"ok":true,"app":"avtodrom-pul-qutisi","version":' + $Version + ',"printer":"' + (Esc-Json $p) + '"}'
      Send-Response $stream 200 'OK' $body $origin $true
      return
    }
    if ($path -eq '/open' -and $method -eq 'POST') {
      $err = $null
      try { $err = Open-Drawer } catch { $err = $_.Exception.Message }
      if ($err) {
        Write-Log "XATO: quti ochilmadi - $err"
        Send-Response $stream 500 'Error' ('{"ok":false,"error":"' + (Esc-Json $err) + '"}') $origin $true
      } else {
        Write-Log "Quti ochildi ($origin)"
        Send-Response $stream 200 'OK' '{"ok":true}' $origin $true
      }
      return
    }
    Send-Response $stream 404 'Not Found' '{"ok":false,"error":"topilmadi"}' $origin $true
  } catch {
    Write-Log ("so'rov xatosi: " + $_.Exception.Message)
  } finally {
    try { $stream.Close() } catch {}
    try { $client.Close() } catch {}
  }
}

$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
try { $listener.Start() } catch {
  # Port band - dastur allaqachon ishlayapti
  Write-Log "port $Port band - boshqa nusxa ishlayapti, chiqildi"
  exit 0
}
Write-Log ("ishga tushdi (v$Version), printer: " + $(if ($TestFile) { 'TEST' } else { Resolve-Printer }))
try {
  while ($true) {
    $client = $listener.AcceptTcpClient()
    Handle-Client $client
  }
} finally {
  $listener.Stop()
}
