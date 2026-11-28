import { describe, expect, it } from '@jest/globals';

import { ApiError } from '../src/public-catalog';
import { createRequester } from '../src/student';

// Feature 004 (research §8): problem `code`, `field` and `items` reach the client so Planning
// can show a translated message next to the right field.
const cookie = { kind: 'cookie', getCsrfToken: async () => 'csrf' } as const;

function failWith(status: number, body: string, type = 'application/problem+json') {
  return (async () =>
    new Response(body, { status, headers: { 'Content-Type': type } })) as unknown as typeof fetch;
}

async function caught(fetcher: typeof fetch): Promise<ApiError> {
  const { send } = createRequester('https://iris.test', cookie, fetcher);
  try {
    await send('POST', '/classes', { body: {} });
  } catch (error) {
    return error as ApiError;
  }
  throw new Error('expected the request to fail');
}

describe('ApiError from a problem response', () => {
  it('exposes code, field and items alongside the detail message', async () => {
    const error = await caught(
      failWith(
        422,
        JSON.stringify({
          status: 422,
          detail: 'Classes must be scheduled in the future',
          code: 'class.start_in_past',
          field: 'startsAt',
          items: [{ position: 2, startsAt: '2026-10-20T16:00:00Z', code: 'class.start_in_past' }],
        }),
      ),
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(422);
    expect(error.message).toBe('Classes must be scheduled in the future');
    expect(error.code).toBe('class.start_in_past');
    expect(error.field).toBe('startsAt');
    expect(error.items).toEqual([
      { position: 2, startsAt: '2026-10-20T16:00:00Z', code: 'class.start_in_past' },
    ]);
  });

  it('leaves code, field and items undefined when the problem has none', async () => {
    const error = await caught(
      failWith(409, JSON.stringify({ status: 409, detail: 'Class is cancelled' })),
    );
    expect(error.message).toBe('Class is cancelled');
    expect(error.code).toBeUndefined();
    expect(error.field).toBeUndefined();
    expect(error.items).toBeUndefined();
  });

  it('ignores members of the wrong type', async () => {
    const error = await caught(
      failWith(422, JSON.stringify({ code: 7, field: ['x'], items: 'no' })),
    );
    expect(error.code).toBeUndefined();
    expect(error.field).toBeUndefined();
    expect(error.items).toBeUndefined();
  });

  it('keeps the status message when the body is not JSON', async () => {
    const error = await caught(failWith(502, '<html>Bad gateway</html>', 'text/html'));
    expect(error.message).toBe('Request failed (502).');
    expect(error.status).toBe(502);
    expect(error.code).toBeUndefined();
  });
});

describe('ApiError remainingMinor (feature 002, FR-066)', () => {
  it('exposes what is still refundable from a refusal', async () => {
    const error = await caught(
      failWith(422, JSON.stringify({ status: 422, detail: 'Too much', remainingMinor: 700 })),
    );
    expect(error.remainingMinor).toBe(700);
  });

  it('ignores a non-integer remainder', async () => {
    const error = await caught(failWith(422, JSON.stringify({ status: 422, remainingMinor: '7' })));
    expect(error.remainingMinor).toBeUndefined();
  });
});
