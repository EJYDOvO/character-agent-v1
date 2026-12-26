// The Owner's management page: static files and two read operations behind the
// shared Owner-only HTTP boundary. Memory and characters are read by the page
// from the plugins that own them; nothing here writes.
import fs from 'node:fs';

const TYPES = {html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8'};
const read = name => ({type: TYPES[name.split('.').at(-1)], body: fs.readFileSync(new URL('web/' + name, import.meta.url), 'utf8')});
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const refuse = () => { throw new Error('Invalid request'); };

function operations(service) {
  return request => {
    if (request === null || typeof request !== 'object' || Array.isArray(request)) refuse();
    const {operation, ...args} = request;
    if (operation === 'status' && !Object.keys(args).length) return service.status();
    if (operation !== 'usage' || Object.entries(args).some(([key, value]) => !['from', 'to'].includes(key) || typeof value !== 'string' || !DAY.test(value))) refuse();
    return service.usage(args);
  };
}

/** @param {{ownerHttp: Function, connection: object, origin: () => string, service: object, isClosed?: () => boolean}} options */
export function consoleHttp({ownerHttp, service, ...options}) {
  const page = read('index.html');
  return ownerHttp({
    ...options, path: '/character/api', maxBytes: 4096, dispatch: operations(service), unavailable: 'Character console unavailable', code: 'console',
    failure: () => ({status: 400, message: 'Request could not be answered'}), // error texts can hold local paths
    assets: new Map([['/character', page], ['/character/', page], ...['main.js', 'app.js', 'style.css'].map(name => ['/character/' + name, read(name)])]),
  });
}
