import { lookup } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent } from "undici";

// Addresses a webhook must never reach: loopback, private networks, link-local
// (which includes cloud metadata services at 169.254.169.254) and other
// non-routable ranges.
const privateRanges = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["224.0.0.0", 3],
] as const) {
  privateRanges.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 127],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  privateRanges.addSubnet(network, prefix, "ipv6");
}

export function isPrivateAddress(address: string) {
  return privateRanges.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

// Local development and tests deliver to receivers on private addresses.
const privateAllowed = () => process.env.ALLOW_PRIVATE_ENDPOINTS === "true";

/** True when the URL's host is an IP literal in a private range. */
export function hasPrivateHost(url: string) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  return isIP(host) !== 0 && isPrivateAddress(host) && !privateAllowed();
}

// Checking the address inside the connection's own DNS lookup closes the DNS
// rebinding gap: there is no window between "validated" and "connected" in
// which the hostname could start resolving somewhere else.
const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, options, (error, address, family) => {
    if (error) return callback(error, address, family);
    const resolved = Array.isArray(address) ? address : [{ address }];
    if (
      !privateAllowed() &&
      resolved.some((r) => isPrivateAddress(r.address))
    ) {
      error = new Error(`${hostname} resolves to a private address`);
    }
    callback(error, address, family);
  });
};

/** Dispatcher for outbound webhook requests. */
export const webhookAgent = new Agent({ connect: { lookup: guardedLookup } });
