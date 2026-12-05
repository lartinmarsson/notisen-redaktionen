import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const blocked = new BlockList();
// IPv4: this-network, private, CGNAT, loopback, link-local, IETF, benchmarking, multicast, reserved.
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
// IPv6: unspecified, loopback, NAT64, unique-local, link-local, multicast, documentation.
// (IPv4-mapped addresses are unwrapped in isPublicAddress; adding ::ffff:0:0/96 here would
// make Node's BlockList match every IPv4 address.)
blocked.addAddress("::", "ipv6");
blocked.addAddress("::1", "ipv6");
blocked.addSubnet("64:ff9b::", 96, "ipv6");
blocked.addSubnet("fc00::", 7, "ipv6");
blocked.addSubnet("fe80::", 10, "ipv6");
blocked.addSubnet("ff00::", 8, "ipv6");
blocked.addSubnet("2001:db8::", 32, "ipv6");

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

export interface AddressPolicy {
  /** Test-only escape hatch (WEB_FETCH_ALLOW_LOOPBACK): permits 127.0.0.0/8 and ::1. */
  allowLoopback: boolean;
}

/** True if the address is public (not private, loopback, link-local, …). */
export function isPublicAddress(address: string, policy: AddressPolicy): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  const type = family === 4 ? "ipv4" : "ipv6";
  if (policy.allowLoopback && loopback.check(address, type)) return true;
  if (type === "ipv6") {
    // IPv4-mapped (::ffff:a.b.c.d): judge by the embedded IPv4 address.
    const dotted = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (dotted) return isPublicAddress(dotted[1]!, policy);
    const hex = address.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hex) {
      const hi = parseInt(hex[1]!, 16);
      const lo = parseInt(hex[2]!, 16);
      return isPublicAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, policy);
    }
  }
  return !blocked.check(address, type);
}

/** Resolves a hostname and returns its addresses only if every one of them is public. */
export async function resolvePublicAddresses(
  hostname: string,
  policy: AddressPolicy,
): Promise<{ address: string; family: number }[]> {
  const host = hostname.replace(/^\[|\]$/g, "");
  const addrs = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await lookup(host, { all: true, verbatim: true });
  if (addrs.length === 0 || addrs.some((a) => !isPublicAddress(a.address, policy))) {
    throw new SsrfError(`Adressen ${hostname} pekar på ett internt eller privat nät och får inte hämtas.`);
  }
  return addrs;
}

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
  }
}
