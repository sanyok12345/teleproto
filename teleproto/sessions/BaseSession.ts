import bigInt = require("big-integer");
import type { AuthKey } from "../crypto/AuthKey";
import type { EntityLike } from "../define";
import { collectEntities } from "../entityCache";
import type { Api } from "../tl";
import { Session, type StoredConnectionState, type StoredUpdateState } from "./Session";
import { rowsFor, unknownPeer } from "./storage/peerLookUp";
import { asInputPeer, findIdAndHash, markedIdsOf, NAME, PHONE, toInputPeer, USERNAME, valuesOf } from "./storage/peerRow";

export interface MemorySessionOptions {
    /** How many users, chats and channels to keep, the ones seen last. `0` or omitted - all of them. */
    maxEntities?: number;
}

/**
 * Keeps the data center, the auth keys, the update state and the known users and chats of an account.
 *
 * Everything is in memory only and lost when the process exits. {@link StringSession} saves the login as a string,
 * {@link StoreSession} saves everything on disk. Extend this class to store a session in your own way.
 */
export class BaseSession extends Session {
    /** The auth keys of the other data centers by their ID. Telegram expects one key for each: too many new ones are refused. */
    protected _dcAuthKeys: Map<number, AuthKey> = new Map();
    protected _serverAddress?: string = undefined;
    protected _dcId = 0;
    protected _port?: number = undefined;
    protected _takeoutId: undefined = undefined;
    private readonly maxEntities: number;
    protected _entities: Map<string, any> = new Map();
    protected _updateState?: StoredUpdateState;
    protected _connectionState?: StoredConnectionState;
    protected _authKey?: AuthKey;

    constructor(options: MemorySessionOptions = {}) {
        super();
        this.maxEntities = options.maxEntities ?? 0;
        if (!Number.isSafeInteger(this.maxEntities) || this.maxEntities < 0) {
            throw new RangeError("maxEntities must be a non-negative safe integer");
        }
    }

    setDC(dcId: number, serverAddress: string, port: number) {
        dcId |= 0;
        if (dcId !== this._dcId) {
            if (this._dcId && this._authKey) this._dcAuthKeys.set(this._dcId, this._authKey);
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
        return dcId === undefined || dcId === this.dcId ? this.authKey : this._dcAuthKeys.get(dcId);
    }

    setAuthKey(authKey?: AuthKey, dcId?: number) {
        if (dcId === undefined || dcId === this.dcId) this.authKey = authKey;
        else if (authKey) this._dcAuthKeys.set(dcId, authKey);
        else this._dcAuthKeys.delete(dcId);
    }

    getUpdateState(): StoredUpdateState | undefined {
        return this._updateState;
    }

    setUpdateState(state: StoredUpdateState | undefined) {
        this._updateState = state;
    }

    getConnectionState(): StoredConnectionState | undefined {
        return this._connectionState;
    }

    setConnectionState(state: StoredConnectionState | undefined): void | Promise<void> {
        this._connectionState = state;
    }

    async load() {}

    save() {}

    close() {}

    delete() {
        this._authKey = undefined;
        this._dcId = 0;
        this._serverAddress = undefined;
        this._port = undefined;
        this._dcAuthKeys.clear();
        this._entities.clear();
        this._updateState = undefined;
        this._connectionState = undefined;
    }

    /** Makes the row that is saved for a user or chat. Override it to save something else. */
    _entityValuesToRow(id: bigInt.BigInteger | string, hash: bigInt.BigInteger | string, username: string, phone: string, name: string) {
        return [id, hash, username, phone, name];
    }

    _entityToRow(e: any) {
        const values = valuesOf(e);
        return values && this._entityValuesToRow(...values);
    }

    _entitiesToRows(tlo: any) {
        const rows = [];
        for (const e of collectEntities(tlo)) {
            const row = this._entityToRow(e);
            if (row) rows.push(row);
        }
        return rows;
    }

    processEntities(tlo: any) {
        for (const row of this._entitiesToRows(tlo)) {
            const key = row[0].toString();
            if (this.maxEntities) this._entities.delete(key);
            this._entities.set(key, row);
            if (this.maxEntities && this._entities.size > this.maxEntities) this._entities.delete(this._entities.keys().next().value!);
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

    getEntityRowsById(id: string | bigInt.BigInteger, exact = true): any[] | undefined {
        const row = markedIdsOf(id, exact).map((markedId) => this._entities.get(markedId)).find(Boolean);
        return row && [row[0], row[1]];
    }

    getInputEntity(key: EntityLike): Api.TypeInputPeer {
        const peer = asInputPeer(key);
        if (peer) return peer;
        for (const row of rowsFor(this, key)) {
            if (row) return toInputPeer(row);
        }
        throw unknownPeer(key);
    }
}
