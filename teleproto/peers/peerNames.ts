import type { EntityLike } from "../define";
import { Api } from "../tl/api";

const USERNAME_RE =
    /^(?:@|tg:\/\/resolve\?domain=|(?:https?:\/\/)?(?:www\.)?(?:telegram\.(?:me|dog)|t\.me)\/(?:s\/)?(@|joinchat\/|\+(?!\d*\/?$))?)/i;
const USERNAME_HOST_RE = /^(?:https?:\/\/)?(\w+)\.t\.me\/?$/i;
const TG_JOIN_RE = /^tg:\/\/(join)\?invite=/i;
const VALID_USERNAME_RE = /^(?:[a-z](?:(?!__)\w){2,30}[a-z\d]|gif|vid|pic|bing|wiki|imdb|bold|vote|like|coub)$/i;
const INVITE_LINK_RE = /(?:https?:\/\/)?(?:www\.)?(?:telegram\.(?:me|dog)|t\.me)\/(?:joinchat\/|\+)([a-zA-Z0-9_-]+)/i;
const TG_INVITE_LINK_RE = /tg:\/\/join\?invite=([a-zA-Z0-9_-]+)/i;

/** Parses a phone number that starts with `+`, which the result leaves out. Returns `undefined` if it is invalid. */
export function parsePhone(phone: string) {
    const number = phone.toString().replace(/[()\s-]/g, "");
    return number.lastIndexOf("+") === 0 && !isNaN(Number(number)) ? number.slice(1) : undefined;
}

/**
 * Parses a Telegram invite link and extracts the hash.
 * Supports formats like:
 * - https://t.me/joinchat/HASH
 * - https://t.me/+HASH
 * - tg://join?invite=HASH
 * @param link The invite link
 * @returns The invite hash, or undefined if not a valid invite link
 */
export function resolveInviteLink(link: string): string | undefined {
    if (!link) return undefined;
    const text = link.trim();
    return (text.match(INVITE_LINK_RE) ?? text.match(TG_INVITE_LINK_RE))?.[1];
}

/**
 * Parses a username, a link to a username or an invite link (`t.me/+hash`, `t.me/joinchat/hash` or
 * `tg://join?invite=hash`).
 *
 * `username` is the username in lower case, or the hash of the invite as it is if `isInvite` is `true`.
 * It is `undefined` if the username or link is not valid.
 */
export function parseUsername(
    username: string
):
    | { username: string; isInvite: true }
    | { username?: string; isInvite: false } {
    const text = username.trim().replace(USERNAME_HOST_RE, "$1");
    const prefix = text.match(USERNAME_RE) ?? text.match(TG_JOIN_RE);
    const name = prefix ? rtrim(text.slice(prefix[0].length), "/") : text;
    if (prefix?.[1]) return { username: name, isInvite: true };
    return { username: VALID_USERNAME_RE.test(name) ? name.toLowerCase() : undefined, isInvite: false };
}

export function rtrim(s: string, mask: string) {
    while (mask.indexOf(s[s.length - 1]) >= 0) s = s.slice(0, -1);
    return s;
}

/**
 * Returns the name of a {@link Api.User} or the title of a {@link Api.Chat}, {@link Api.Channel} or
 * {@link Api.Community}, and an empty string for anything else.
 */
export function getDisplayName(entity: EntityLike) {
    if (entity instanceof Api.User) {
        const { firstName, lastName } = entity;
        return firstName && lastName ? `${firstName} ${lastName}` : firstName || lastName || "";
    }
    const isTitled =
        entity instanceof Api.Chat ||
        entity instanceof Api.Channel ||
        entity instanceof Api.Community ||
        entity instanceof Api.CommunityForbidden;
    return isTitled ? entity.title : "";
}
