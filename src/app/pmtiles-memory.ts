// Some Android WebViews answer a "Range" request with the whole file, which PMTiles cannot use.
// This loads the file once and answers range requests from memory instead.
let installed = false;
let size = 0;

// returns the size of the map file in bytes
export async function servePmtilesFromMemory(url: string): Promise<number> {
  if (installed) return size;

  const res = await fetch(url);
  if (!res.ok) throw new Error('map file not found: ' + res.status);
  const data = await res.arrayBuffer();
  const total = data.byteLength;

  const realFetch = window.fetch.bind(window);
  const name = url.split('/').pop() ?? url;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const href =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!href.includes(name)) return realFetch(input, init);

    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const m = /bytes=(\d+)-(\d*)/.exec(headers.get('range') ?? '');

    // no range asked for: the whole file
    if (!m) {
      return new Response(data.slice(0), {
        status: 200,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
    }

    const start = Number(m[1]);
    const end = Math.min(m[2] ? Number(m[2]) : total - 1, total - 1);
    const part = data.slice(start, end + 1);
    return new Response(part, {
      status: 206,
      headers: {
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': String(part.byteLength),
        'Content-Type': 'application/octet-stream',
      },
    });
  };

  installed = true;
  size = total;
  return total;
}