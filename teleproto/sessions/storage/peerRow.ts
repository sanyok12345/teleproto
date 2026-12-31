import bigInt = require("big-integer");
import type { EntityLike } from "../../define";
import { returnBigInt, unionId } from "../../Helpers";
import { Api } from "../../tl";
import { findInputPeer, getDisplayName, getPeerId, resolveId } from "../../Utils";

type PeerValues = [markedId: string, accessHash: bigInt.BigInteger, username: string, phone: string, name: string];

const ID = 0;
const HASH = 1;
export const USERNAME = 2;
export const PHONE = 3;
export const NAME = 4;

const INPUT_TYPES = new Set(["InputPeer", "InputUser", "InputChannel"].map(unionId));

function usernameOf({ username, usernames }: { username?: string | null; usernames?: Api.TypeUsername[] | null }): string | undefined {
    return (username || usernames?.find(({ active }) => active)?.username)?.toLowerCase();
}

function idAndHashOf(entity: unknown): [markedId: string, accessHash: bigInt.BigInteger] | undefined {
    try {
        const peer = findInputPeer(entity, false);
        if (peer instanceof Api.InputPeerUser || peer instanceof Api.InputPeerChannel) return [getPeerId(peer), peer.accessHash];
        if (peer instanceof Api.InputPeerChat) return [getPeerId(peer), bigInt.zero];
    } catch {}
    return undefined;
}

export function valuesOf(entity: any): PeerValues | undefined {
    const known = entity?.classType === "constructor" ? idAndHashOf(entity) : undefined;
    return known && [...known, usernameOf(entity)!, entity.phone, getDisplayName(entity)];
}

export function markedIdsOf(id: string | bigInt.BigInteger, isExact: boolean): string[] {
    if (isExact) return [id.toString()];
    const bareId = returnBigInt(id);
    if (bareId.isNegative()) return [bareId.toString(), getPeerId(bareId)];
    return [bareId.toString(), `-${bareId}`, getPeerId(new Api.PeerChannel({ channelId: bareId }))];
}

export function findIdAndHash(rows: Iterable<any[]>, field: number, value: string): any[] | undefined {
    for (const row of rows) {
        if (row[field] === value) return [row[ID], row[HASH]];
    }
    return undefined;
}

export function asInputPeer(key: EntityLike): Api.TypeInputPeer | undefined {
    if (typeof key !== "object" || bigInt.isInstance(key) || !key.SUBCLASS_OF_ID) return undefined;
    return INPUT_TYPES.has(key.SUBCLASS_OF_ID) ? (key as Api.TypeInputPeer) : findInputPeer(key);
}

export function toInputPeer(row: any[]): Api.TypeInputPeer {
    const accessHash = bigInt(row[HASH]);
    const [id, kind] = resolveId(returnBigInt(row[ID]));
    if (kind === Api.PeerUser) return new Api.InputPeerUser({ userId: id, accessHash });
    if (kind === Api.PeerChat) return new Api.InputPeerChat({ chatId: id });
    return new Api.InputPeerChannel({ channelId: id, accessHash });
}
