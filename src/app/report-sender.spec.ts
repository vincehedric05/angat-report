import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Delivery, deliver, resultMessage } from './report-sender';

const report = { id: 'abc', photo: 'data:image/jpeg;base64,AA==' as string | null };
const answer = (status: number, body: unknown) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

// never answers, like a stalled upload
const stall = (_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_ok, fail) =>
    init!.signal!.addEventListener('abort', () => fail(new Error('aborted'))),
  );

describe('report sender', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const sentBody = (i: number) => JSON.parse(fetchMock.mock.calls[i][1]!.body as string);

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('reports a saved report, and a photo the server could not keep', async () => {
    fetchMock.mockResolvedValueOnce(answer(200, { ok: true, photo_saved: true }));
    expect(await deliver('x', report)).toEqual({ kind: 'sent', photo: 'ok' });
    fetchMock.mockResolvedValueOnce(answer(200, { ok: true, photo_saved: false }));
    expect(await deliver('x', report)).toEqual({ kind: 'sent', photo: 'lost' });
  });

  it.each([
    [400, { error: 'Location is outside Angat' }, 'outside'],
    [400, { error: 'Invalid type' }, 'other'],
    [413, { error: 'Photo too large' }, 'photo'],
    [429, { error: 'Too many reports. Try again later.' }, 'limit'],
  ])('tells the real reason for a refusal: %i %o', async (status, body, reason) => {
    fetchMock.mockResolvedValue(answer(status, body));
    const d = await deliver('x', report);
    expect(d).toEqual({ kind: 'refused', reason });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(resultMessage(d, 'none', true)).not.toMatch(/connection|SMS|config/i);
  });

  it('does not count a server failure or a Wi-Fi login page as sent', async () => {
    fetchMock.mockResolvedValueOnce(answer(500, { error: 'Could not save report' }));
    expect(await deliver('x', report)).toEqual({ kind: 'server-error' });
    fetchMock.mockResolvedValueOnce(answer(200, '<html>Log in</html>'));
    expect(await deliver('x', report)).toEqual({ kind: 'server-error' });
  });

  it('tries a stalled upload again without the photo, under the same id', async () => {
    fetchMock.mockImplementationOnce(stall).mockResolvedValueOnce(answer(200, { ok: true }));
    expect(await deliver('x', report, 10)).toEqual({ kind: 'sent', photo: 'unsure' });
    expect(sentBody(0)).toEqual(report);
    expect(sentBody(1)).toEqual({ id: 'abc', photo: null });
  });

  it('tells a timeout from no connection', async () => {
    fetchMock.mockImplementation(stall);
    expect(await deliver('x', report, 10)).toEqual({ kind: 'no-answer', timedOut: true });
    fetchMock.mockReset().mockRejectedValue(new TypeError('Failed to fetch'));
    expect(await deliver('x', report, 10)).toEqual({ kind: 'no-answer', timedOut: false });
  });

  it('never tells a resident to edit config.ts', () => {
    const d: Delivery = { kind: 'no-answer', timedOut: false };
    expect(resultMessage(d, 'none', false)).toMatch(/try again/);
    expect(resultMessage(d, 'none', false)).not.toMatch(/config/);
    expect(resultMessage(d, 'sms', true)).toMatch(/Press Send there.*Photos cannot/);
  });
});
