function isEmailUserdata(userdata: string): boolean {
    const parts = userdata.split(/[.+]/);
    const last = parts[parts.length - 1];
    return (
        /^[0-9A-Za-z_.+-]*$/.test(userdata) &&
        parts.length < 12 &&
        parts.slice(0, -1).every((part) => part.length < 27) &&
        last.length > 0 &&
        last.length < 36
    );
}

function isEmailDomain(domain: string): boolean {
    const parts = domain.split(".");
    const tld = parts.pop()!;
    return (
        parts.length >= 1 &&
        parts.length <= 6 &&
        /^[A-Za-z]{2,8}$/.test(tld) &&
        parts.every((part) => /^[0-9A-Za-z]([0-9A-Za-z_-]{0,28}[0-9A-Za-z])?$/.test(part))
    );
}

export function isEmailAddress(text: string): boolean {
    const at = text.indexOf("@");
    return at >= 0 && isEmailUserdata(text.slice(0, at)) && isEmailDomain(text.slice(at + 1));
}
