'use strict';
const dns = require('dns').promises;
const net = require('net');
const ipaddr = require('ipaddr.js');

const BLOCKED_HOSTNAMES = new Set([
  'localhost', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback',
  'metadata.google.internal', 'metadata', 'instance-data'
]);
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.corp', '.private'];

class ValidationError extends Error {
  constructor(message, code = 'INVALID_URL') { super(message); this.code = code; }
}

function isPublicIp(ip) {
  let addr;
  try { addr = ipaddr.parse(ip); } catch { return false; }
  if (addr.kind() === 'ipv6' && addr.isIPv4MappedAddress()) addr = addr.toIPv4Address();
  // ipaddr.js range() returns 'unicast' only for globally routable addresses
  return addr.range() === 'unicast';
}

async function validateVideoUrl(raw, { resolve = true, lookup = dns.lookup } = {}) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new ValidationError('video_url is required', 'MISSING_URL');
  }
  const value = raw.trim();
  if (value.length > 2048) throw new ValidationError('video_url is too long (max 2048 characters)');

  let url;
  try { url = new URL(value); } catch { throw new ValidationError('video_url is not a valid URL'); }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ValidationError('Only http and https URLs are allowed');
  }
  if (url.username || url.password) throw new ValidationError('URLs with credentials are not allowed');
  if (url.port && !['80', '443', '8080', '8443'].includes(url.port)) {
    throw new ValidationError('Port not allowed');
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) throw new ValidationError('URL has no host');
  if (BLOCKED_HOSTNAMES.has(host) || BLOCKED_SUFFIXES.some(s => host.endsWith(s))) {
    throw new ValidationError('Internal hostnames are not allowed', 'BLOCKED_HOST');
  }

  if (net.isIP(host)) {
    if (!isPublicIp(host)) throw new ValidationError('Private or reserved IP addresses are not allowed', 'BLOCKED_HOST');
    return url.toString();
  }
  // Reject numeric/hex host tricks like 2130706433 or 0x7f.1
  if (/^[0-9x.]+$/i.test(host)) throw new ValidationError('Numeric hostnames are not allowed', 'BLOCKED_HOST');
  if (!host.includes('.')) throw new ValidationError('Hostname must be a fully qualified domain', 'BLOCKED_HOST');

  if (resolve) {
    let records;
    try { records = await lookup(host, { all: true, verbatim: true }); }
    catch { throw new ValidationError('Hostname could not be resolved', 'UNRESOLVABLE_HOST'); }
    if (!records.length || records.some(r => !isPublicIp(r.address))) {
      throw new ValidationError('Hostname resolves to a private or reserved address', 'BLOCKED_HOST');
    }
  }
  return url.toString();
}

module.exports = { validateVideoUrl, isPublicIp, ValidationError };
