// The HTTP boundary of every page API this installation serves. It knows
// transport and authentication only: loopback, the Host header, native Owner
// admission (again after the body is read), same-origin or the desktop relay,
// a bounded JSON body. What a request means is the dispatcher's business.
const BODY_TIMEOUT_MS = 10000;
const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

const isLoopback = address => ['::1', '127.0.0.1', '::ffff:127.0.0.1'].includes(address);

/**
 * @param {{connection: {admit: Function}, origin: () => string, path: string, maxBytes: number,
 *   dispatch: (request: unknown) => unknown, unavailable: string, code: string,
 *   failure: (error: Error) => {status: number, message: string},
 *   assets?: Map<string, {type: string, body: string}>, isClosed?: () => boolean}} options
 *   path: the one POST path; code: prefix of RPC error codes; failure: what the
 *   Owner may read about an error; assets: static files answered to GET
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function ownerHttp({connection, origin, path, maxBytes, dispatch, unavailable, code, failure, assets = new Map(), isClosed = () => false}) {
  return async (req, res) => {
    const send = (status, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(status, {'content-type': type, ...SECURITY_HEADERS});
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (isClosed()) return send(503, {error: unavailable});
    if (!isLoopback(req.socket.remoteAddress) || req.headers.host !== new URL(origin()).host) return send(403, {error: 'Local access required'});
    const admitted = connection.admit(req);
    if ('rejection' in admitted) return send(admitted.rejection, {error: 'Open the authenticated DSH Web page first'});
    if (admitted.peer?.principal?.kind !== 'owner') return send(403, {error: 'Host owner required'});

    const url = new URL(req.url, origin());
    if (req.method === 'GET' && assets.has(url.pathname)) {
      const asset = assets.get(url.pathname);
      return send(200, asset.body, asset.type);
    }
    if (req.method !== 'POST' || url.pathname !== path) return send(404, {error: 'Not found'});
    // Desktop's owned dsh-app:// relay removes Origin and Sec-Fetch-Site and
    // supplies its private Host cookie; native admission above still applies.
    // Origin: null, a foreign origin or an untrusted browser site never passes.
    const desktopRelay = req.headers.origin === undefined && req.headers['sec-fetch-site'] === undefined;
    if ((req.headers.origin !== origin() && !desktopRelay) || req.headers['content-type']?.split(';')[0] !== 'application/json') {
      return send(403, {error: 'Same-origin JSON required'});
    }

    let rpcId;
    const timer = setTimeout(() => req.destroy(), BODY_TIMEOUT_MS);
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxBytes) return send(413, {error: 'Request too large'});
        chunks.push(chunk);
      }
      if (isClosed()) return send(503, {error: unavailable});
      // The body arrived asynchronously: admit the peer again.
      const fresh = connection.admit(req);
      if ('rejection' in fresh || fresh.peer?.principal?.kind !== 'owner') return send(401, {error: 'Authentication expired'});

      // Native Connection RPC (also used by the Desktop renderer) wraps the request.
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      let request = body;
      if (body?.type === 'client-request') {
        if (body.method !== 'api' || typeof body.rpcId !== 'string' || !body.rpcId || body.rpcId.length > 128) throw new Error('Invalid envelope');
        rpcId = body.rpcId;
        request = body.payload;
      }
      const value = await dispatch(request);
      return send(200, rpcId ? {type: 'server-response', rpcId, result: {ok: true, value}} : value);
    } catch (error) {
      const {status, message} = failure(error);
      return rpcId
        ? send(200, {type: 'server-response', rpcId, result: {ok: false, error: {code: `${code}/${status}`, message}}})
        : send(status, {error: message});
    } finally {
      clearTimeout(timer);
    }
  };
}
