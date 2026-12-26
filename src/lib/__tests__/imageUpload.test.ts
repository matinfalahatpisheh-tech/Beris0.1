// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeScaledDimensions,
  isHeicOrHeifFile,
  isPdfFile,
  prepareUploadDocumentDataUrl,
  prepareUploadImageDataUrl,
} from '../imageUpload.ts';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('image upload preparation', () => {
  it('scales large images proportionally and leaves smaller images unchanged', () => {
    expect(computeScaledDimensions(3200, 1600)).toEqual({ width: 1600, height: 800 });
    expect(computeScaledDimensions(1200, 800)).toEqual({ width: 1200, height: 800 });
    expect(computeScaledDimensions(0, 800)).toEqual({ width: 1600, height: 1600 });
  });

  it('detects HEIC and PDF by MIME type or file extension', () => {
    expect(isHeicOrHeifFile(new File(['x'], 'camera-photo.HEIC', { type: 'application/octet-stream' }))).toBe(true);
    expect(isHeicOrHeifFile(new File(['x'], 'camera-photo', { type: 'image/heif' }))).toBe(true);
    expect(isPdfFile(new File(['x'], 'invoice.PDF', { type: 'application/octet-stream' }))).toBe(true);
    expect(isPdfFile(new File(['x'], 'invoice', { type: 'application/pdf' }))).toBe(true);
  });

  it('rejects non-image files before attempting browser image decoding', async () => {
    const file = new File(['not an image'], 'notes.txt', { type: 'text/plain' });
    await expect(prepareUploadImageDataUrl(file)).rejects.toThrow('فایل انتخاب‌شده تصویر معتبر نیست');
  });

  it('resizes and re-encodes a supported image as JPEG, then releases the decoded bitmap', async () => {
    const bitmap = {
      width: 3200,
      height: 1600,
      close: vi.fn(),
    } as unknown as ImageBitmap;
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));

    const context = {
      fillStyle: '',
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/jpeg;base64,ZmFrZQ==');

    const file = new File(['image bytes'], 'invoice.png', { type: 'image/png' });
    const result = await prepareUploadImageDataUrl(file);

    expect(result).toBe('data:image/jpeg;base64,ZmFrZQ==');
    expect(context.drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1600, 800);
    expect(encode).toHaveBeenCalledWith('image/jpeg', 0.85);
    expect(bitmap.close).toHaveBeenCalledTimes(1);
  });

  it('allows a PDF at the inclusive 6 MB limit and returns a PDF data URL', async () => {
    const file = new File(['%PDF-1.4'], 'invoice.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { configurable: true, value: 6 * 1024 * 1024 });

    const result = await prepareUploadDocumentDataUrl(file);

    expect(result).toMatch(/^data:application\/pdf;base64,/);
  });

  it('rejects a PDF above 6 MB before reading it', async () => {
    const file = new File(['%PDF-1.4'], 'invoice.pdf', { type: 'application/pdf' });
    Object.defineProperty(file, 'size', { configurable: true, value: 6 * 1024 * 1024 + 1 });

    await expect(prepareUploadDocumentDataUrl(file)).rejects.toThrow('حجم فایل PDF');
  });

  it('reports an actionable message when the browser cannot decode HEIC', async () => {
    vi.stubGlobal('document', undefined);
    const file = new File(['heic bytes'], 'camera.HEIC', { type: 'image/heic' });

    await expect(prepareUploadImageDataUrl(file)).rejects.toThrow('HEIC/HEIF');
  });
});
