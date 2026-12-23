import { BlockList, isIP } from "node:net";
import type { GuardrailConfig } from "./config";

type Platform = GuardrailConfig["platform"];

const MAPPED_V4_DOTTED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/;
const MAPPED_V4_HEX = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/;

function family(address: string): "ipv4" | "ipv6" | null {
  const kind = isIP(address);
  return kind === 4 ? "ipv4" : kind === 6 ? "ipv6" : null;
}

function unmapV4(address: string): string {
  const dotted = MAPPED_V4_DOTTED.exec(address);
  if (dotted) return dotted[1];
  const hex = MAPPED_V4_HEX.exec(address);
  if (!hex) return address;
  const high = parseInt(hex[1], 16);
  const low = parseInt(hex[2], 16);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/**
 * Lower-cased host as a resolver would see it: brackets and trailing dot stripped, IPv4 shorthand
 * (integer, hex, octal) expanded by the WHATWG parser, IPv4-mapped IPv6 unwrapped. Null when unparseable.
 */
export function canonicalHost(raw: string): string | null {
  let value = raw.trim().toLowerCase();
  if (value.startsWith("[") && value.endsWith("]")) value = value.slice(1, -1);
  if (!value) return null;
  try {
    const hostname = new URL(`http://${isIP(value) === 6 ? `[${value}]` : value}/`).hostname;
    const bare = hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
    return bare ? unmapV4(bare) : null;
  } catch {
    return null;
  }
}

function expand(pattern: string, project: string): string {
  return pattern.replaceAll("{project}", project).toLowerCase();
}

function globMatch(pattern: string, value: string): boolean {
  const source = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${source}$`, "i").test(value);
}

function namePatterns(platform: Platform): string[] {
  const patterns = platform.names.map((pattern) => expand(pattern, platform.project));
  for (const service of platform.services) {
    const svc = service.toLowerCase();
    const project = platform.project.toLowerCase();
    patterns.push(`${project}-${svc}`, `${project}-${svc}-*`, `${project}_${svc}_*`, svc);
  }
  return patterns;
}

function splitCidr(cidr: string): { address: string; prefix: number; type: "ipv4" | "ipv6" } | null {
  const [address, rawPrefix] = cidr.split("/");
  const type = family(address ?? "");
  const prefix = Number(rawPrefix);
  if (!type || !Number.isInteger(prefix) || prefix < 0 || prefix > (type === "ipv4" ? 32 : 128)) return null;
  return { address, prefix, type };
}

function blockOf(cidr: { address: string; prefix: number; type: "ipv4" | "ipv6" }): BlockList {
  const list = new BlockList();
  list.addSubnet(cidr.address, cidr.prefix, cidr.type);
  return list;
}

function addressDenied(address: string, platform: Platform): string | null {
  const type = family(address);
  if (!type) return null;
  for (const raw of platform.cidrs) {
    const deny = splitCidr(raw);
    if (deny && deny.type === type && blockOf(deny).check(address, type)) return raw;
  }
  return null;
}

/** Why `host` names a platform service or reserved address, or null when it may be a target. */
export function platformDenyReason(host: string, config: Pick<GuardrailConfig, "platform">): string | null {
  const canonical = canonicalHost(host);
  if (!canonical) return `unparseable host: ${host}`;
  const cidr = addressDenied(canonical, config.platform);
  if (cidr) return `reserved address range ${cidr}`;
  if (family(canonical)) return null;
  const pattern = namePatterns(config.platform).find((candidate) => globMatch(candidate, canonical));
  return pattern ? `platform name ${pattern}` : null;
}

const MAPPED_V4_RANGE = { address: "::ffff:0:0", prefix: 96, type: "ipv6" as const };

/** Why a CIDR asset overlaps a reserved range, or null. */
export function platformCidrDenyReason(cidr: string, config: Pick<GuardrailConfig, "platform">): string | null {
  const asset = splitCidr(cidr.trim().toLowerCase());
  if (!asset) return `unparseable cidr: ${cidr}`;
  const assetBlock = blockOf(asset);
  const ranges = [...config.platform.cidrs.map(splitCidr), MAPPED_V4_RANGE];
  for (const deny of ranges) {
    if (!deny || deny.type !== asset.type) continue;
    if (blockOf(deny).check(asset.address, asset.type) || assetBlock.check(deny.address, deny.type)) {
      return `overlaps reserved range ${deny.address}/${deny.prefix}`;
    }
  }
  return null;
}

/** First network in `networks` that belongs to the platform, or null. */
export function platformNetworkDenied(networks: string[], config: Pick<GuardrailConfig, "platform">): string | null {
  const patterns = config.platform.networks.map((pattern) => expand(pattern, config.platform.project));
  return networks.find((network) => patterns.some((pattern) => globMatch(pattern, network))) ?? null;
}
