import { Session, type StoredUpdateState } from "./Session";
import type { AuthKey } from "../crypto/AuthKey";
import { Api } from "../tl";
import bigInt = require("big-integer");

import { getDisplayName, getPeerId, parseID, parsePhone, parseUsername } from "../Utils";
import { collectEntities } from "../entityCache";
import { returnBigInt } from "../Helpers";
import type { EntityLike } from "../define";
import { asInputPeer, findIdAndHash, idAndHashOf, NAME, PHONE, toInputPeer, USERNAME, usernameOf } from "./storage/peerRow";

const USERNAME_OR_LINK = /^\s*(?:@|tg:)|\b(?:t\.me|telegram\.(?:me|dog))\b/i;

export interface MemorySessionOptions {
    maxEntities?: number;
}

function findRow(session: BaseSession, key: string, isExact: boolean): any[] | undefined {
    const phone = parsePhone(key);
    if (phone) return session.getEntityRowsByPhone(phone);
    const { username, isInvite } = parseUsername(key);
    const row = username && !isInvite ? session.getEntityRowsByUsername(username) : undefined;
    if (row) return row;
    const id = parseID(key);
    if (id) return session.getEntityRowsById(id, isExact);
    return !key || USERNAME_OR_LINK.test(key) ? undefined : session.getEntityRowsByName(key);
}

/**
 * Keeps the data center, the auth keys, the update state and the known users and chats of an account.
 *
 * Everything is in memory only and lost when the process exits. {@link StringSession} saves the login as a string,
 * {@link StoreSession} saves everything on disk. Extend this class to store a session in your own way.
 */
export class BaseSession extends Session {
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

    /** Custom sessions may override this instead of `_entitiesToRows`. */
    _entityValuesToRow(
        id: bigInt.BigInteger | string,
        hash: bigInt.BigInteger | string,
        username: string,
        phone: string,
        name: string
    ) {
        return [id, hash, username, phone, name];
    }

    _entityToRow(e: any) {
        if (e?.classType !== "constructor") return;
        const saved = idAndHashOf(e);
        if (!saved) return;
        const [markedId, accessHash] = saved;
        return this._entityValuesToRow(markedId, accessHash, usernameOf(e)!, e.phone, getDisplayName(e));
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
        for (const row of this._entitiesToRows(tlo)) {
            const key = row[0].toString();
            if (this.maxEntities) this._entities.delete(key);
            this._entities.set(key, row);
            if (this.maxEntities && this._entities.size > this.maxEntities) {
                this._entities.delete(this._entities.keys().next().value!);
            }
        }
    }

    getEntityRowsByPhone(phone: string) {
        return findIdAndHash(this._entities.values(), PHONE, phone);
    }

    getEntityRowsByUsername(username: string) {
        return findIdAndHash(this._entities.values(), USERNAME, username);
    }

    getEntityRowsByName(name: string) {
        return findIdAndHash(this._entities.values(), NAME, name);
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
        const isObject = typeof key === "object";
        const peer = isObject ? asInputPeer(key) : undefined;
        if (peer) return peer;
        const wanted: unknown = isObject ? getPeerId(key) : key;
        const isSearchable = ["string", "number", "bigint"].includes(typeof wanted);
        const row = isSearchable ? findRow(this, String(wanted), isObject) : undefined;
        if (!row) throw new Error("Could not find input entity with key " + wanted);
        return toInputPeer(row);
    }
}
