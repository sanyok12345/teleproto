import bigInt = require("big-integer");
import { AuthKey } from "../crypto/AuthKey";
import { Buffer, fs, storage } from "../platform";
import { Api } from "../tl";
import { getPeerId, resolveId } from "../Utils";
import { BaseSession } from "./BaseSession";
import type { StoredConnectionState, StoredUpdateState } from "./Session";
import { JsonStore } from "./storage/JsonStore";
import { PeerIndex } from "./storage/PeerIndex";
import { NAME, PHONE, USERNAME } from "./storage/peerRow";

function isObject(value: unknown): value is Record<string, any> {
    return typeof value === "object" && value !== null;
}

async function restoreKeys(saved: unknown, keys: Map<number, AuthKey>): Promise<void> {
    if (!isObject(saved)) return;
    for (const [dcId, savedKey] of Object.entries(saved)) {
        const bytes = Buffer.isBuffer(savedKey) ? savedKey : savedKey?.data;
        if (!bytes || !Number.isFinite(Number(dcId))) continue;
        const key = new AuthKey();
        await key.setKey(Buffer.from(bytes));
        keys.set(Number(dcId), key);
    }
}

/**
 * Session that is kept in a folder, each value in a file of its own, and in browsers in `localStorage`.
 *
 * The name is an absolute path or a folder in the working directory. If the folder of an absolute path does not exist
 * but the same path inside the working directory does, that one is used: earlier versions have created it.
 *
 * @example
 * ```ts
 * const session = new StoreSession("my_session");
 * const client = new TelegramClient(session, apiId, apiHash, {});
 * ```
 */
export class StoreSession extends BaseSession {
    private readonly sessionName: string;
    private store: JsonStore;
    private peerIndex?: PeerIndex;

    constructor(sessionName: string, divider = ":") {
        super();
        if (sessionName === "session") throw new Error("Session name can't be 'session'. Please use a different name.");
        const directory = fs.resolve(sessionName);
        const legacyDirectory = fs.resolve("./" + sessionName);
        const isLegacy = fs.isAbsolute(sessionName) && !fs.exists(directory) && fs.exists(legacyDirectory);
        this.store = new JsonStore(storage.open(isLegacy ? legacyDirectory : directory));
        this.sessionName = sessionName + (divider ?? ":");
    }

    async load() {
        const read = (name: string) => this.store.get(this.sessionName + name);
        const authKey = read("authKey");
        if (isObject(authKey)) {
            this._authKey = new AuthKey();
            await this._authKey.setKey("data" in authKey ? Buffer.from(authKey.data) : (authKey as Buffer));
        }
        const updateState = read("updateState");
        if (isObject(updateState)) this._updateState = updateState as StoredUpdateState;
        this._dcId = read("dcId") || this._dcId;
        this._port = read("port") || this._port;
        this._serverAddress = read("serverAddress") || this._serverAddress;
        const testServers = read("testServers");
        if (testServers != null) super.testServers = !!testServers;
        await restoreKeys(read("dcAuthKeys"), this._dcAuthKeys);
    }

    setAuthKey(authKey?: AuthKey, dcId?: number) {
        super.setAuthKey(authKey, dcId);
        if (dcId !== undefined && dcId !== this._dcId) this._saveDcAuthKeys();
    }

    setDC(dcId: number, serverAddress: string, port: number) {
        super.setDC(dcId, serverAddress, port);
        this.store.set(this.sessionName + "dcId", dcId);
        this.store.set(this.sessionName + "port", port);
        this.store.set(this.sessionName + "serverAddress", serverAddress);
        this.store.set(this.sessionName + "authKey", this._authKey?.getKey());
        this._saveDcAuthKeys();
    }

    set testServers(value: boolean) {
        super.testServers = value;
        this.store.set(this.sessionName + "testServers", value);
    }

    get testServers() {
        return super.testServers;
    }

    set authKey(value: AuthKey | undefined) {
        this._authKey = value;
        this.store.set(this.sessionName + "authKey", value?.getKey());
    }

    get authKey() {
        return this._authKey;
    }

    private _saveDcAuthKeys() {
        const keys = [...this._dcAuthKeys].map(([dcId, key]) => [dcId, key.getKey()]);
        this.store.set(this.sessionName + "dcAuthKeys", Object.fromEntries(keys));
    }

    setUpdateState(state: StoredUpdateState | undefined) {
        super.setUpdateState(state);
        if (state) this.store.set(this.sessionName + "updateState", state, false);
        else this.store.remove(this.sessionName + "updateState");
    }

    getConnectionState(): StoredConnectionState | undefined {
        const state = this.store.get(this.sessionName + "connectionState");
        return isObject(state) ? state : undefined;
    }

    setConnectionState(state: StoredConnectionState | undefined) {
        if (state) this.store.set(this.sessionName + "connectionState", state, false);
        else this.store.remove(this.sessionName + "connectionState");
    }

    delete() {
        for (const key of this.store.keys(this.sessionName)) this.store.remove(key);
        this.peerIndex = undefined;
        super.delete();
    }

    processEntities(tlo: any) {
        for (const row of this._entitiesToRows(tlo) ?? []) {
            const isNew = this.store.set(this.sessionName + row[0], row, false);
            if (isNew) this.peerIndex?.add(row);
        }
    }

    getEntityRowsById(id: string | bigInt.BigInteger, exact: boolean = true): any {
        const key = id.toString();
        const row = this.store.get(this.sessionName + key);
        if (row) return row;
        if (key.startsWith("-")) {
            const [channelId, kind] = resolveId(bigInt(key));
            return kind === Api.PeerChannel ? this.getChannelRow(channelId) : row;
        }
        if (exact) return row;
        return this.store.get(this.sessionName + "-" + key) ?? this.getChannelRow(bigInt(key));
    }

    private getChannelRow(channelId: bigInt.BigInteger): any {
        const markedId = getPeerId(new Api.PeerChannel({ channelId }));
        return this.store.get(this.sessionName + markedId) ?? this.store.get(this.sessionName + "-100" + channelId);
    }

    getEntityRowsByPhone(phone: string) {
        return this.findEntityRow(PHONE, phone);
    }

    getEntityRowsByUsername(username: string) {
        return this.findEntityRow(USERNAME, username.toLowerCase());
    }

    getEntityRowsByName(name: string) {
        return this.findEntityRow(NAME, name);
    }

    private findEntityRow(field: number, value: string): string[] | undefined {
        this.peerIndex ??= new PeerIndex(this.store, this.sessionName);
        return this.peerIndex.find(field, value);
    }
}
