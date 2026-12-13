import { Session, type StoredUpdateState } from "./Abstract";
import type { AuthKey } from "../crypto/AuthKey";
import { Api } from "../tl";
import bigInt = require("big-integer");

import { getDisplayName, getInputPeer, getPeerId } from "../Utils";
import { isArrayLike, returnBigInt, unionId } from "../Helpers";
import * as utils from "../Utils";
import type { EntityLike } from "../define";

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

    constructor() {
        super();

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
        if (!(e.classType === "constructor")) {
            return;
        }
        let p;
        let markedId;
        try {
            p = getInputPeer(e, false);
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

        let username = e.username;
        if (username) {
            username = username.toLowerCase();
        }
        const phone = e.phone;
        const name = getDisplayName(e);
        return this._entityValuesToRow(markedId, pHash, username, phone, name);
    }

    _entitiesToRows(tlo: any) {
        let entities: any = [];
        if (!(tlo.classType === "constructor") && isArrayLike(tlo)) {
            // This may be a list of users already for instance
            entities = tlo;
        } else {
            if (typeof tlo === "object") {
                if ("user" in tlo) {
                    entities.push(tlo.user);
                }
                if ("chat" in tlo) {
                    entities.push(tlo.chat);
                }
                if ("channel" in tlo) {
                    entities.push(tlo.channel);
                }
                if ("chats" in tlo && isArrayLike(tlo.chats)) {
                    entities = entities.concat(tlo.chats);
                }
                if ("users" in tlo && isArrayLike(tlo.users)) {
                    entities = entities.concat(tlo.users);
                }
            }
        }
        const rows = []; // Rows to add (id, hash, username, phone, name)
        for (const e of entities) {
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
            this._entities.set(e[0].toString(), e);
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
        if (exact) {
            const row = this._entities.get(id.toString());
            if (row) return [row[0], row[1]];
        } else {
            const ids = [
                utils.getPeerId(new Api.PeerUser({ userId: returnBigInt(id) })),
                utils.getPeerId(new Api.PeerChat({ chatId: returnBigInt(id) })),
                utils.getPeerId(
                    new Api.PeerChannel({ channelId: returnBigInt(id) })
                ),
            ];
            for (const e of this._entities.values()) {
                // id, hash, username, phone, name
                if (ids.includes(e[0])) {
                    return [e[0], e[1]];
                }
            }
        }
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
            if (!result) {
                const id = utils.parseID(key);
                if (id) {
                    result = this.getEntityRowsById(id, exact);
                }
            }
            if (!result) {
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
