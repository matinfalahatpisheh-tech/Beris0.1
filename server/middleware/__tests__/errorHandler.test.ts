import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { apiErrorHandler } from '../errorHandler.ts';

function mockResponse() {
  const status = vi.fn().mockReturnThis();
  const json = vi.fn();
  return {
    response: { status, json } as unknown as Response,
    status,
    json,
  };
}

describe('API error response contract', () => {
  it('returns a JSON 413 message that matches the configured 16 MB body limit', () => {
    const mock = mockResponse();

    apiErrorHandler(
      { type: 'entity.too.large', status: 413 },
      {} as Request,
      mock.response,
      vi.fn() as NextFunction
    );

    expect(mock.status).toHaveBeenCalledWith(413);
    expect(mock.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'PAYLOAD_TOO_LARGE',
      error: expect.stringContaining('۱۶ مگابایت'),
    }));
  });

  it('returns malformed JSON errors as a structured API response', () => {
    const mock = mockResponse();
    const error = new SyntaxError('Unexpected token');

    apiErrorHandler(
      Object.assign(error, { body: '{' }),
      {} as Request,
      mock.response,
      vi.fn() as NextFunction
    );

    expect(mock.status).toHaveBeenCalledWith(400);
    expect(mock.json).toHaveBeenCalledWith(expect.objectContaining({
      code: 'INVALID_JSON',
      error: 'ساختار داده ارسالی به سرور نامعتبر است.',
    }));
  });
});
