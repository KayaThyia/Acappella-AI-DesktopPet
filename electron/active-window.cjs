'use strict';

const { spawn } = require('node:child_process');

/**
 * Ultra-lightweight Windows foreground window title reader (0 Token, <2ms per query).
 * Spawns one silent background PowerShell worker on first query and caches results for 2s.
 * Gracefully returns '' on non-Windows platforms or if unavailable.
 */
function createActiveWindowReader() {
  let proc = null;
  let ready = false;
  let lastTitle = '';
  let lastAt = 0;
  let pending = null;
  let idleKillTimer = null;
  let disposed = false;
  const IDLE_KILL_MS = 120_000;

  function killWorker() {
    clearTimeout(idleKillTimer);
    idleKillTimer = null;
    if (proc && !proc.killed) {
      try { proc.stdin.write('QUIT\n'); } catch {}
      try { proc.kill(); } catch {}
    }
    proc = null;
    ready = false;
  }

  function touchIdleTimer() {
    clearTimeout(idleKillTimer);
    // Reclaim ~40MB background PowerShell worker after 2 minutes of inactivity; respawns on next query!
    idleKillTimer = setTimeout(() => {
      if (!pending) killWorker();
    }, IDLE_KILL_MS);
  }

  const PS_SCRIPT = `
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = $OutputEncoding
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class FgWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
"@
[Console]::Out.WriteLine("__READY__")
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  if ($line -eq "QUIT") { break }
  try {
    $h = [FgWin]::GetForegroundWindow()
    $sb = New-Object System.Text.StringBuilder 256
    [void][FgWin]::GetWindowText($h, $sb, 256)
    [Console]::Out.WriteLine($sb.ToString().Replace([char]13, " ").Replace([char]10, " "))
    [Console]::Out.Flush()
  } catch {
    [Console]::Out.WriteLine("")
    [Console]::Out.Flush()
  }
}
`;

  const ENCODED_PS = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');

  function ensureWorker() {
    if (disposed || process.platform !== 'win32') return false;
    if (proc && !proc.killed) return true;
    ready = false;
    try {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', ENCODED_PS], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
      proc = child;
      let buf = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        buf += chunk;
        let idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).replace(/\r$/, '');
          buf = buf.slice(idx + 1);
          if (!ready && line === '__READY__') {
            ready = true;
            continue;
          }
          if (pending) {
            const p = pending;
            pending = null;
            p.resolve(line.trim());
          }
        }
      });
      child.on('exit', () => {
        if (proc === child) { proc = null; ready = false; }
        if (pending) {
          const p = pending;
          pending = null;
          p.resolve('');
        }
      });
      return true;
    } catch {
      proc = null;
      return false;
    }
  }

  async function getTitle() {
    if (disposed || process.platform !== 'win32') return '';
    const now = Date.now();
    if (now - lastAt < 2000) return lastTitle;
    if (!ensureWorker()) return '';
    if (pending) return lastTitle;
    const title = await new Promise(resolve => {
      const timeoutMs = ready ? 400 : 2800;
      const timer = setTimeout(() => {
        if (pending?.resolve === finish) pending = null;
        resolve(lastTitle);
      }, timeoutMs);
      const finish = val => {
        clearTimeout(timer);
        resolve(typeof val === 'string' ? val : '');
      };
      pending = { resolve: finish };
      try {
        proc.stdin.write('GET\n');
      } catch {
        pending = null;
        clearTimeout(timer);
        resolve('');
      }
    });
    // Ignore our own overlay title
    const clean = title && !/^(DeepSeek\s*桌宠|阿卡贝拉|Acappella)/i.test(title) ? title.slice(0, 140) : '';
    lastTitle = clean;
    lastAt = Date.now();
    touchIdleTimer();
    return clean;
  }

  function dispose() {
    disposed = true;
    killWorker();
  }

  return { getTitle, dispose };
}

module.exports = { createActiveWindowReader };
