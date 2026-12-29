import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { POWERSHELL } from './hardware.ts';

/**
 * Local vision models read pictures, not PDF files, so a PDF becomes one picture per page here,
 * on this computer. Windows 10 and later draw PDF pages themselves; elsewhere poppler's
 * `pdftoppm` does it when it is installed.
 */
export interface PdfPages {
  /** Base64 PNG, in page order, at most as many as asked for. */
  pages: string[];
  totalPages: number;
}

export type PdfRenderer = (pdfBase64: string, maxPages: number) => Promise<PdfPages>;

const RENDER_TIMEOUT_MS = 60_000;
const PAGE_WIDTH = 1600;

// The paths travel in environment variables, so nothing from the file ends up in the command.
const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$methods = [System.WindowsRuntimeSystemExtensions].GetMethods()
$asTask = ($methods | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
$asAction = ($methods | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' })[0]
function Wait-Result($operation, $type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation)); $task.Wait(); $task.Result }
$file = Wait-Result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:BERIS_PDF_IN)) ([Windows.Storage.StorageFile])
$pdf = Wait-Result ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
$count = [Math]::Min([int]$pdf.PageCount, [int]$env:BERIS_PDF_MAX)
for ($i = 0; $i -lt $count; $i++) {
  $page = $pdf.GetPage($i)
  $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
  $options.DestinationWidth = [uint32]$env:BERIS_PDF_WIDTH
  $memory = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  $asAction.Invoke($null, @($page.RenderToStreamAsync($memory, $options))).Wait()
  $reader = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($memory.GetInputStreamAt(0))
  $target = [System.IO.File]::Create((Join-Path $env:BERIS_PDF_OUT ('page-{0:D4}.png' -f ($i + 1))))
  $reader.CopyTo($target)
  $target.Dispose(); $reader.Dispose(); $memory.Dispose(); $page.Dispose()
}
[System.IO.File]::WriteAllText((Join-Path $env:BERIS_PDF_OUT 'total.txt'), [string]$pdf.PageCount)
`;

function run(file: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: RENDER_TIMEOUT_MS, windowsHide: true, env: { ...process.env, ...env }, maxBuffer: 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(stdout))
    );
  });
}

let popplerPresent: Promise<boolean> | null = null;

/** Whether this computer can turn a PDF into pictures. */
export function canRenderPdf(): Promise<boolean> {
  if (process.platform === 'win32') return Promise.resolve(true);
  popplerPresent ??= run('pdftoppm', ['-v']).then(
    () => true,
    () => false
  );
  return popplerPresent;
}

export const pdfToPageImages: PdfRenderer = async (pdfBase64, maxPages) => {
  if (!(await canRenderPdf())) {
    throw new Error('خواندن PDF روی این سرور به برنامهٔ pdftoppm (بستهٔ poppler-utils) نیاز دارد. عکس صفحه را بفرستید.');
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'beris-pdf-'));
  try {
    const input = path.join(dir, 'in.pdf');
    await fs.writeFile(input, Buffer.from(pdfBase64, 'base64'));
    let totalPages: number;
    try {
      if (process.platform === 'win32') {
        await run(
          POWERSHELL(),
          ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64')],
          { BERIS_PDF_IN: input, BERIS_PDF_OUT: dir, BERIS_PDF_MAX: String(maxPages), BERIS_PDF_WIDTH: String(PAGE_WIDTH) }
        );
        totalPages = Number(await fs.readFile(path.join(dir, 'total.txt'), 'utf8'));
      } else {
        totalPages = Number(/^Pages:\s+(\d+)/m.exec(await run('pdfinfo', [input]))?.[1]);
        await run('pdftoppm', ['-png', '-l', String(maxPages), '-scale-to-x', String(PAGE_WIDTH), '-scale-to-y', '-1', input, path.join(dir, 'page')]);
      }
    } catch {
      throw new Error('فایل PDF باز نشد. ممکن است رمز داشته باشد یا خراب باشد؛ عکس صفحه را بفرستید.');
    }
    const names = (await fs.readdir(dir)).filter((name) => name.endsWith('.png')).sort();
    const pages = await Promise.all(names.map(async (name) => (await fs.readFile(path.join(dir, name))).toString('base64')));
    if (pages.length === 0 || !Number.isSafeInteger(totalPages)) throw new Error('صفحه‌ای در فایل PDF پیدا نشد.');
    return { pages, totalPages };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
};
