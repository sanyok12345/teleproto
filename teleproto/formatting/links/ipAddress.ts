const IPV6_GROUP = /^[0-9a-fA-F]{1,4}$/;
const IPV4_OCTET = /^(0|[1-9][0-9]{0,2})$/;

export function isIpv4Address(text: string): boolean {
    const octets = text.split(".");
    return octets.length === 4 && octets.every((octet) => IPV4_OCTET.test(octet) && Number(octet) <= 255);
}

export function isIpv6Address(text: string): boolean {
    const halves = text.split("::");
    if (halves.length > 2) return false;
    const groups = halves.flatMap((half) => (half ? half.split(":") : []));
    const last = groups[groups.length - 1];
    const endsWithIpv4 = !!last && !text.endsWith("::") && isIpv4Address(last);
    const hexGroups = endsWithIpv4 ? groups.slice(0, -1) : groups;
    if (!hexGroups.every((group) => IPV6_GROUP.test(group))) return false;
    const count = endsWithIpv4 ? hexGroups.length + 2 : hexGroups.length;
    return halves.length === 2 ? count <= 7 : count === 8;
}
