// Addresses that may be opened: public ones only. The Host's own web tool has the
// same rule; a link in a message must not reach into the home network. 198.18.0.0/15
// is left out: local proxies answer every name with an address from it.
import dns from 'node:dns/promises';
import {BlockList, isIP} from 'node:net';

const inner = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['224.0.0.0', 3]]) inner.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) inner.addSubnet(net, bits, 'ipv6');
export const isInner = address => { const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1] ?? address; return inner.check(v4, isIP(v4) === 6 ? 'ipv6' : 'ipv4'); };

/** A URL of a public http(s) host, else an error the character can pass on. */
export async function publicUrl(value, lookup = host => dns.lookup(host, {all: true})) {
  let url; try { url = new URL(value); } catch { throw Error('这不是完整的网址'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw Error('只能打开普通的 http 或 https 网址');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let found; try { found = isIP(host) ? [{address: host}] : await lookup(host); } catch { throw Error('找不到这个网站：' + host); }
  if (!found.length || found.some(({address}) => isInner(address))) throw Error('不能打开本机或内网的地址');
  return url;
}

/** Follows a short link (b23.tv and others) to the page it stands for; each stop must be public. */
export async function finalUrl(value, {signal, lookup, get = fetch} = {}) {
  let url = await publicUrl(value, lookup);
  for (let hop = 0; hop < 5; hop++) {
    let response; try { response = await get(url, {redirect: 'manual', signal: AbortSignal.any([AbortSignal.timeout(10000), ...(signal ? [signal] : [])])}); } catch { signal?.throwIfAborted(); return url; }
    await response.body?.cancel().catch(() => {});
    const next = response.status >= 300 && response.status < 400 && response.headers.get('location');
    if (!next) return url;
    url = await publicUrl(new URL(next, url).href, lookup);
  }
  return url;
}
