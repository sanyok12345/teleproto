import { Session, type StoredUpdateState } from "./Abstract";
import type { AuthKey } from "../crypto/AuthKey";
import { Api } from "../tl";
import bigInt = require("big-integer");

import { findInputPeer, getDisplayName, getPeerId } from "../Utils";
import { collectEntities } from "../entityCache";
import { returnBigInt, unionId } from "../Helpers";
import * as utils from "../Utils";
import type { EntityLike } from "../define";

const USERNAME_OR_LINK = /^\s*(?:@|tg:)|\b(?:t\.me|telegram\.(?:me|dog))\b/i;

export interface MemorySessionOptions {
    maxEntities?: number;
}

function usernameOf({ username, usernames }: { username?: string | null; usernames?: Api.TypeUsername[] | null }): string | undefined {
    return (username || usernames?.find(({ active }) => active)?.username)?.toLowerCase();
}

/**
 * In-memory session storage that keeps all auth and entity data in RAM.
 *
 * All data is lost when the process exits. Use {@link StringSession} to export
 * the session to a portable string, or {@link StoreSession} for persistent on-disk storage.
 *
 * Entities are keyed by their peer ID to prevent duplicate accumulation.
 */
export class MemorySession extends Session {
    protected _serverAddress?: string;
    protected _dcId: number;
    protected _port?: number;
    protected _takeoutId: undefined;
    private readonly maxEntities: number;
    protected _entities: Map<string, any>;
    protected _updateState?: StoredUpdateState;
    protected _authKey?: AuthKey;
    /**
     * Auth keys for non-main DCs (file/media). Keyed by DC id. Sharing one
     * key per (account, DC) is what Telegram expects — fresh DH for every
     * connection eventually trips the server's per-account auth-key limit
     * and downloads start getting dropped.
     */
    protected _dcAuthKeys: Map<number, AuthKey> = new Map();

    constructor(options: MemorySessionOptions = {}) {
        super();
        this.maxEntities = options.maxEntities ?? 0;
        if (!Number.isSafeInteger(this.maxEntities) || this.maxEntities < 0) {
            throw new RangeError("maxEntities must be a non-negative safe integer");
        }

        this._serverAddress = undefined;
        this._dcId = 0;
        this._port = undefined;
        this._takeoutId = undefined;

        this._entities = new Map();
    }

    setDC(dcId: number, serverAddress: string, port: number) {
        dcId |= 0;
        if (dcId !== this._dcId) {
            if (this._dcId && this._authKey) {
                this._dcAuthKeys.set(this._dcId, this._authKey);
            }
            this._authKey = this._dcAuthKeys.get(dcId);
            this._dcAuthKeys.delete(dcId);
        }
        this._dcId = dcId;
        this._serverAddress = serverAddress;
        this._port = port;
    }

    get dcId() {
        return this._dcId;
    }

    get serverAddress() {
        return this._serverAddress!;
    }

    get port() {
        return this._port!;
    }

    get authKey() {
        return this._authKey;
    }

    set authKey(value) {
        this._authKey = value;
    }

    get takeoutId() {
        return this._takeoutId;
    }

    set takeoutId(value) {
        this._takeoutId = value;
    }

    getAuthKey(dcId?: number) {
        if (dcId === undefined || dcId === this.dcId) {
            return this.authKey;
        }
        return this._dcAuthKeys.get(dcId);
    }

    setAuthKey(authKey?: AuthKey, dcId?: number) {
        if (dcId === undefined || dcId === this.dcId) {
            this.authKey = authKey;
            return;
        }
        if (authKey) {
            this._dcAuthKeys.set(dcId, authKey);
        } else {
            this._dcAuthKeys.delete(dcId);
        }
    }

    getUpdateState(): StoredUpdateState | undefined {
        return this._updateState;
    }

    setUpdateState(state: StoredUpdateState | undefined) {
        this._updateState = state;
    }

    close() {}

    save() {}

    async load() {}

    delete() {
        this._authKey = undefined;
        this._dcId = 0;
        this._serverAddress = undefined;
        this._port = undefined;
        this._dcAuthKeys.clear();
        this._entities.clear();
        this._updateState = undefined;
    }

    _entityValuesToRow(
        id: bigInt.BigInteger | string,
        hash: bigInt.BigInteger | string,
        username: string,
        phone: string,
        name: string
    ) {
        // While this is a simple implementation it might be overrode by,
        // other classes so they don't need to implement the plural form
        // of the method. Don't remove.
        return [id, hash, username, phone, name];
    }

    _entityToRow(e: any) {
        if (e?.classType !== "constructor") {
            return;
        }
        let p;
        let markedId;
        try {
            p = findInputPeer(e, false);
            if (!p) return;
            markedId = getPeerId(p);
        } catch (e) {
            return;
        }
        let pHash;
        if (
            p instanceof Api.InputPeerUser ||
            p instanceof Api.InputPeerChannel
        ) {
            pHash = p.accessHash;
        } else if (p instanceof Api.InputPeerChat) {
            pHash = bigInt.zero;
        } else {
            return;
        }

        const username = usernameOf(e)!;
        const phone = e.phone;
        const name = getDisplayName(e);
        return this._entityValuesToRow(markedId, pHash, username, phone, name);
    }

    _entitiesToRows(tlo: any) {
        const rows = [];
        for (const e of collectEntities(tlo)) {
            const row = this._entityToRow(e);
            if (row) {
                rows.push(row);
            }
        }
        return rows;
    }

    processEntities(tlo: any) {
        const entitiesSet = this._entitiesToRows(tlo);
        for (const e of entitiesSet) {
            const key = e[0].toString();
            if (this.maxEntities) this._entities.delete(key);
            this._entities.set(key, e);
            if (this.maxEntities && this._entities.size > this.maxEntities) {
                this._entities.delete(this._entities.keys().next().value!);
            }
        }
    }

    getEntityRowsByPhone(phone: string) {
        for (const e of this._entities.values()) {
            // id, hash, username, phone, name
            if (e[3] === phone) {
                return [e[0], e[1]];
            }
        }
    }

    getEntityRowsByUsername(username: string) {
        for (const e of this._entities.values()) {
            // id, hash, username, phone, name
            if (e[2] === username) {
                return [e[0], e[1]];
            }
        }
    }

    getEntityRowsByName(name: string) {
        for (const e of this._entities.values()) {
            // id, hash, username, phone, name
            if (e[4] === name) {
                return [e[0], e[1]];
            }
        }
    }

    getEntityRowsById(id: string | bigInt.BigInteger, exact = true) {
        const key = exact ? id.toString() : returnBigInt(id).toString();
        let row = this._entities.get(key);
        if (!row && !exact) {
            row = key.startsWith("-")
                ? this._entities.get(getPeerId(key))
                : this._entities.get("-" + key) ??
                  this._entities.get(getPeerId(new Api.PeerChannel({ channelId: returnBigInt(key) })));
        }
        if (row) return [row[0], row[1]];
    }

    getInputEntity(key: EntityLike): Api.TypeInputPeer {
        let exact;
        if (
            typeof key === "object" &&
            !bigInt.isInstance(key) &&
            key.SUBCLASS_OF_ID
        ) {
            if (
                key.SUBCLASS_OF_ID == unionId("InputPeer") ||
                key.SUBCLASS_OF_ID == unionId("InputUser") ||
                key.SUBCLASS_OF_ID == unionId("InputChannel")
            ) {
                // @ts-ignore
                return key;
            }
            // Try to early return if this key can be casted as input peer
            try {
                return utils.getInputPeer(key);
            } catch {
                key = utils.getPeerId(key);
                exact = true;
            }
        } else {
            // Not a TLObject or can't be cast into InputPeer
            if (typeof key === "object") {
                key = utils.getPeerId(key);
                exact = true;
            } else {
                exact = false;
            }
        }
        if (
            bigInt.isInstance(key) ||
            typeof key == "bigint" ||
            typeof key == "number"
        ) {
            key = key.toString();
        }
        let result = undefined;
        if (typeof key === "string") {
            const phone = utils.parsePhone(key);
            if (phone) {
                result = this.getEntityRowsByPhone(phone);
            } else {
                const { username, isInvite } = utils.parseUsername(key);
                if (username && !isInvite) {
                    result = this.getEntityRowsByUsername(username);
                }
            }
            const id = utils.parseID(key);
            if (!result && id) {
                result = this.getEntityRowsById(id, exact);
            }
            if (!result && !phone && !id && !USERNAME_OR_LINK.test(key)) {
                result = this.getEntityRowsByName(key);
            }
        }
        if (result) {
            let entityId = result[0]; // unpack resulting tuple
            const entityHash = bigInt(result[1]);
            const resolved = utils.resolveId(returnBigInt(entityId));
            entityId = resolved[0];
            const kind = resolved[1];
            // removes the mark and returns type of entity
            if (kind === Api.PeerUser) {
                return new Api.InputPeerUser({
                    userId: entityId,
                    accessHash: entityHash,
                });
            } else if (kind === Api.PeerChat) {
                return new Api.InputPeerChat({ chatId: entityId });
            } else if (kind === Api.PeerChannel) {
                return new Api.InputPeerChannel({
                    channelId: entityId,
                    accessHash: entityHash,
                });
            }
        } else {
            throw new Error("Could not find input entity with key " + key);
        }
        throw new Error("Could not find input entity with key " + key);
    }
}
