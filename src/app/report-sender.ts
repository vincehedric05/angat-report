// Sends a report to the submit-report function and explains what happened.

// what came back from the server
export type Delivery =
  | { kind: 'sent'; photo: 'ok' | 'lost' | 'unsure' } // the server confirmed the report
  | { kind: 'refused'; reason: 'outside' | 'photo' | 'limit' | 'other' } // sending it again will not help
  | { kind: 'server-error' } // the server answered, but it has a problem
  | { kind: 'no-answer'; timedOut: boolean }; // timedOut: it may have arrived anyway

// what the app did when the report could not be confirmed online
export type Fallback = 'sms' | 'test' | 'none';

interface Sendable {
  photo: string | null;
}

// A slow connection is often too slow for the photo only, so when there is no answer the
// report is sent once more without it. Both tries carry the same id, so the server
// keeps one report even if the first try also arrived.
export async function deliver(url: string, report: Sendable, ms = 15000): Promise<Delivery> {
  const first = await post(url, report, ms);
  if (first.kind !== 'no-answer') return first;

  const second = await post(url, { ...report, photo: null }, ms);
  if (second.kind === 'sent') return { kind: 'sent', photo: report.photo ? 'unsure' : 'ok' };
  if (second.kind === 'no-answer') {
    return { kind: 'no-answer', timedOut: first.timedOut || second.timedOut };
  }
  return second;
}

async function post(url: string, report: Sendable, ms: number): Promise<Delivery> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let body: { ok?: boolean; error?: string; photo_saved?: boolean } | null = null;
    try {
      body = JSON.parse(text);
    } catch {
      // not our server's answer, for example a Wi-Fi login page
    }
    if (res.ok && body?.ok === true) {
      return { kind: 'sent', photo: body.photo_saved === false ? 'lost' : 'ok' };
    }
    // shows the server's reason in the Console (useful while testing)
    console.error('Report request failed:', res.status, text);
    if (res.status === 429) return { kind: 'refused', reason: 'limit' };
    if (res.status === 413) return { kind: 'refused', reason: 'photo' };
    if (res.status === 400) {
      const outside = /outside/i.test(body?.error ?? '');
      return { kind: 'refused', reason: outside ? 'outside' : 'other' };
    }
    return { kind: 'server-error' };
  } catch (e) {
    console.error('Report request error:', e);
    return { kind: 'no-answer', timedOut: ctrl.signal.aborted };
  } finally {
    clearTimeout(timer);
  }
}

export const OUTSIDE_MSG =
  'This location is outside Angat. Use "Set on map" to choose a spot inside Angat.';

// the message for the resident
export function resultMessage(d: Delivery, fallback: Fallback, hasPhoto: boolean): string {
  if (d.kind === 'sent') {
    const sent = 'Report sent. It appears on the map once a responder verifies it.';
    if (d.photo === 'lost') return sent + ' The photo could not be saved.';
    if (d.photo === 'unsure') return sent + ' The connection is slow, so the photo may be missing.';
    return sent;
  }

  if (d.kind === 'refused') {
    switch (d.reason) {
      case 'outside':
        return OUTSIDE_MSG;
      case 'photo':
        return 'Not sent: the photo is too large. Retake or remove it, then press Send report again.';
      case 'limit':
        return (
          'Not sent: this phone has sent too many reports in the past hour. ' +
          'If you need help now, call from Emergency numbers in the menu.'
        );
      default:
        return (
          'Not sent: the server could not accept this report. ' +
          'If you need help now, call from Emergency numbers in the menu.'
        );
    }
  }

  const why =
    d.kind === 'server-error'
      ? 'The server has a problem and did not confirm your report.'
      : d.timedOut
        ? 'The server took too long to answer, so your report may not have arrived.'
        : 'No connection to the server.';

  if (fallback === 'sms') {
    return (
      `${why} Your SMS app opened with the report ready. Press Send there to finish.` +
      (hasPhoto ? ' Photos cannot be sent by SMS.' : '')
    );
  }
  if (fallback === 'test') return `${why} Test mode: the SMS app was not opened.`;
  return (
    `${why} Press Send report to try again; it will not be counted twice. ` +
    'If you need help now, call from Emergency numbers in the menu.'
  );
}
