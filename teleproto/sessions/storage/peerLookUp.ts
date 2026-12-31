import bigInt = require("big-integer");
import type { EntityLike } from "../../define";
import { getPeerId, parseID, parsePhone, parseUsername } from "../../Utils";

interface PeerSource {
    getEntityRowsByPhone(phone: string): any;
    getEntityRowsByUsername(username: string): any;
    getEntityRowsByName(name: string): any;
    getEntityRowsById(id: bigInt.BigInteger, exact: boolean): any;
}

const USERNAME_OR_LINK = /^\s*(?:@|tg:)|\b(?:t\.me|telegram\.(?:me|dog))\b/i;
const SEARCHABLE = ["string", "number", "bigint"];

function* rowsByText(source: PeerSource, text: string): Generator<any> {
    const phone = parsePhone(text);
    if (phone) {
        yield source.getEntityRowsByPhone(phone);
        return;
    }
    const { username, isInvite } = parseUsername(text);
    if (username && !isInvite) yield source.getEntityRowsByUsername(username);
    const id = parseID(text);
    if (id) yield source.getEntityRowsById(id, false);
    else if (text && !USERNAME_OR_LINK.test(text)) yield source.getEntityRowsByName(text);
}

export function* rowsFor(source: PeerSource, key: EntityLike): Generator<any> {
    if (typeof key === "object") yield source.getEntityRowsById(bigInt(getPeerId(key)), true);
    else if (SEARCHABLE.includes(typeof key)) yield* rowsByText(source, String(key));
}

export function unknownPeer(key: EntityLike): Error {
    return new Error("Could not find input entity with key " + (typeof key === "object" ? getPeerId(key) : key));
}
