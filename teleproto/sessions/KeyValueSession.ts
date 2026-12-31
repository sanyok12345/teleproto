import type bigInt from "big-integer";
import type { EntityLike } from "../define";
import type { Api } from "../tl";
import { BaseSession } from "./BaseSession";
import type { StoredConnectionState, StoredUpdateState } from "./Session";
import { Autosave } from "./storage/Autosave";
import { BufferedStorage } from "./storage/BufferedStorage";
import { KeyTable, loginOf } from "./storage/KeyTable";
import { rowsFor, unknownPeer } from "./storage/peerLookUp";
import { asInputPeer, toInputPeer } from "./storage/peerRow";
import { PeerTable } from "./storage/PeerTable";

/** Where a {@link KeyValueSession} keeps the values of one account, such as a `Map` or a table. Each function may return a promise. */
export interface KeyValueStorage {
    /** Returns the value saved under the key, if any. */
    get(key: string): string | null | undefined | Promise<string | null | undefined>;
    /** Saves a value under the key, in place of an older one. If it throws, rejects or returns `false`, the session tries again. */
    set(key: string, value: string): unknown;
    /** Removes all values of the account. Called when it logs out. */
    clear(): unknown;
}

/**
 * Session that is kept in a storage of your own: a database, a `Map`, anything with three functions.
 *
 * `client.connect()` waits until the login is saved. Known users and chats and the update state follow within a second,
 * and `client.disconnect()` waits for the last of them. If the storage fails, the client goes on and the session tries again.
 * Users and chats do not fill the memory: they are read when they are needed, by ID, username or phone.
 *
 * @example
 * ```ts
 * const session = new KeyValueSession({
 *     get: (key) => database.get(`main:${key}`),
 *     set: (key, value) => database.set(`main:${key}`, value),
 *     clear: () => database.deleteAll("main:*"),
 * });
 * const client = new TelegramClient(session, apiId, apiHash, {});
 * ```
 */
export class KeyValueSession extends BaseSession {
    readonly #storage: BufferedStorage;
    readonly #keys: KeyTable;
    readonly #peers: PeerTable;
    readonly #autosave = new Autosave(() => this.#write());
    #loading?: Promise<void>;

    /** @param storage - The storage of one account. Two accounts need two of them, for example two prefixes in one database. */
    constructor(storage: KeyValueStorage) {
        super();
        this.#storage = new BufferedStorage(storage);
        this.#keys = new KeyTable(this.#storage);
        this.#peers = new PeerTable(this.#storage);
    }

    load(): Promise<void> {
        this.#loading ??= this.#read().catch((error) => {
            this.#loading = undefined;
            throw error;
        });
        return this.#loading;
    }

    /** Saves the login at once, the rest follows soon. The promise is rejected if the storage does not take the login. */
    save(): any {
        this.#autosave.soon();
        const isSaved = this.#keys.isSaved(loginOf(this));
        return isSaved ? Promise.resolve() : this.#autosave.afterLast(() => this.#keys.writeLogin(loginOf(this)));
    }

    /** Saves everything at once. The promise is rejected if the storage does not take all of it; the rest is saved with the next change. */
    ensureSaved(): Promise<void> {
        return this.#autosave.now();
    }

    delete(): Promise<void> {
        super.delete();
        this.#storage.forget();
        this.#peers.forget();
        return this.#autosave.afterLast(async () => {
            this.#loading = undefined;
            this.#keys.forget();
            await this.#storage.clear();
        });
    }

    setUpdateState(state: StoredUpdateState | undefined) {
        super.setUpdateState(state);
        this.#storage.set("updates", JSON.stringify(state ?? null));
        this.#autosave.soon();
    }

    setConnectionState(state: StoredConnectionState | undefined) {
        super.setConnectionState(state);
        this.#storage.set("connection", JSON.stringify(state ?? null));
        this.#autosave.soon();
    }

    /** Takes users and chats, to be saved soon. Throws if the last attempt to save something has failed. */
    processEntities(tlo: any) {
        for (const row of this._entitiesToRows(tlo)) this.#peers.add(row);
        if (this.#storage.size) this.#autosave.soon();
        this.#autosave.throwFailure();
    }

    getEntityRowsByUsername(username: string): any {
        return this.#peers.findBy("username", username.toLowerCase());
    }

    getEntityRowsByPhone(phone: string): any {
        return this.#peers.findBy("phone", phone);
    }

    /** Names are not looked up: many people share one, and they change it at will. */
    getEntityRowsByName(_name: string): undefined {}

    getEntityRowsById(id: string | bigInt.BigInteger, exact = true): any {
        return this.#peers.findById(id, exact);
    }

    /** Returns a promise of the input peer of a user or chat, found by ID, username or phone. */
    getInputEntity(key: EntityLike): Api.TypeInputPeer & Promise<Api.TypeInputPeer> {
        return this.#findPeer(key) as any;
    }

    async #findPeer(key: EntityLike): Promise<Api.TypeInputPeer> {
        const peer = asInputPeer(key);
        if (peer) return peer;
        for (const found of rowsFor(this, key)) {
            const row = await found;
            if (row) return toInputPeer(row);
        }
        throw unknownPeer(key);
    }

    async #read(): Promise<void> {
        const [login, keys, updates, connection] = await Promise.all([
            this.#keys.readLogin(),
            this.#keys.readKeys(),
            this.#storage.getJson("updates"),
            this.#storage.getJson("connection"),
        ]);
        if (login) {
            this._dcId = login.dcId;
            this._serverAddress = login.serverAddress;
            this._port = login.port;
            this._authKey = login.authKey;
        }
        for (const [dcId, key] of keys) this._dcAuthKeys.set(dcId, key);
        this._updateState = updates ?? this._updateState;
        this._connectionState = connection ?? this._connectionState;
    }

    async #write(): Promise<void> {
        const login = loginOf(this);
        if (!login) return;
        await this.#keys.writeLogin(login);
        this.#keys.setKeys(this._dcAuthKeys);
        await this.#storage.writeAll();
    }
}
