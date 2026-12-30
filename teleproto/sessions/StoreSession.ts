import { MemorySession } from "./Memory";
import type { StoredUpdateState } from "./Abstract";
import { AuthKey } from "../crypto/AuthKey";
import bigInt = require("big-integer");
import { Buffer, fs, storage, type StorageArea } from "../platform";
import { Api } from "../tl";
import { getPeerId, resolveId } from "../Utils";
import { NAME, PHONE, USERNAME } from "./entityRows";

type EntityRow = [id: string, hash: string, username?: string | null, phone?: string | null, name?: string | null];

const MIN_INDEX_AGE_MS = 1000;
const MAX_SAVED = 1000;

class JsonStore {
    private readonly saved = new Map<string, string>();

    constructor(private readonly area: StorageArea) {}

    get(key: string): any {
        const value = this.area.get(key);
        if (value === null) return null;
        try {
            return JSON.parse(value);
        } catch {
            return value;
        }
    }

    set(key: string, value: unknown): void {
        this.saved.delete(key);
        this.area.set(key, value === undefined || typeof value === "function" ? String(value) : JSON.stringify(value), true);
    }

    update(key: string, value: unknown): void {
        const text = JSON.stringify(value);
        if ((this.saved.get(key) ?? this.area.get(key)) !== text) this.area.set(key, text, false);
        if (this.saved.size >= MAX_SAVED) this.saved.clear();
        this.saved.set(key, text);
    }

    remove(key: string): void {
        this.saved.delete(key);
        this.area.remove(key);
    }

    keys(prefix: string): string[] {
        return this.area.keys().filter((key) => key.startsWith(prefix));
    }
}

function isObject(value: unknown): value is Record<string, any> {
    return typeof value === "object" && value !== null;
}

async function restoreKeys(saved: unknown, keys: Map<number, AuthKey>): Promise<void> {
    if (!isObject(saved)) return;
    for (const [dcId, savedKey] of Object.entries(saved)) {
        if (!Number.isFinite(Number(dcId)) || !isObject(savedKey) || !("data" in savedKey)) continue;
        const key = new AuthKey();
        await key.setKey(Buffer.from(savedKey.data));
        keys.set(Number(dcId), key);
    }
}

/**
 * Persistent session that stores auth keys and entity data on disk, each value in its own file.
 *
 * Accepts an absolute path or a directory relative to the working directory.
 * Reuses an existing legacy directory when the absolute target is absent.
 * Suitable for long-running server applications where session data must survive restarts.
 *
 * @example
 * ```ts
 * const session = new StoreSession("my_session");
 * const client = new TelegramClient(session, apiId, apiHash, {});
 * ```
 */
export class StoreSession extends MemorySession {
    private readonly sessionName: string;
    private store: JsonStore;
    private entityIndex?: Map<string, string>;
    private indexExpiresAt = 0;

    constructor(sessionName: string, divider = ":") {
        super();
        if (sessionName === "session") {
            throw new Error(
                "Session name can't be 'session'. Please use a different name."
            );
        }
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
        if (testServers !== null) super.testServers = !!testServers;
        await restoreKeys(read("dcAuthKeys"), this._dcAuthKeys);
    }

    setAuthKey(authKey?: AuthKey, dcId?: number) {
        super.setAuthKey(authKey, dcId);
        if (dcId !== undefined && dcId !== this._dcId) {
            this._saveDcAuthKeys();
        }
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

    setUpdateState(state: StoredUpdateState | undefined) {
        super.setUpdateState(state);
        if (state) this.store.update(this.sessionName + "updateState", state);
        else this.store.remove(this.sessionName + "updateState");
    }

    private _saveDcAuthKeys() {
        const snapshot: Record<string, Buffer | undefined> = {};
        for (const [id, k] of this._dcAuthKeys) {
            const raw = k.getKey();
            if (raw) snapshot[String(id)] = raw;
        }
        this.store.set(this.sessionName + "dcAuthKeys", snapshot);
    }

    delete() {
        for (const key of this.store.keys(this.sessionName)) this.store.remove(key);
        this.entityIndex = undefined;
        super.delete();
    }

    processEntities(tlo: any) {
        for (const row of this._entitiesToRows(tlo) ?? []) {
            this.store.update(this.sessionName + row[0], row);
            if (this.entityIndex) this.indexEntity(this.entityIndex, row as unknown as EntityRow);
        }
    }

    getEntityRowsById(
        id: string | bigInt.BigInteger,
        exact: boolean = true
    ): any {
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
        return this.store.get(this.sessionName + getPeerId(new Api.PeerChannel({ channelId })))
            ?? this.store.get(this.sessionName + "-100" + channelId);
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
        const key = `${field}:${value}`;
        const row = this.readEntity(this.entityIndex?.get(key));
        if (row?.[field] === value) return row as string[];
        if (row || Date.now() >= this.indexExpiresAt) this.readEntityIndex();
        return this.readEntity(this.entityIndex?.get(key)) as string[] | undefined;
    }

    private readEntity(id: string | undefined): EntityRow | undefined {
        const row = id === undefined ? null : this.store.get(this.sessionName + id);
        return Array.isArray(row) && row.length >= 5 && String(row[0]) === id ? (row as EntityRow) : undefined;
    }

    private readEntityIndex(): void {
        const startedAt = Date.now();
        this.entityIndex = new Map();
        for (const key of this.store.keys(this.sessionName)) {
            const row = this.readEntity(key.slice(this.sessionName.length));
            if (row) this.indexEntity(this.entityIndex, row);
        }
        const now = Date.now();
        this.indexExpiresAt = now + Math.max(MIN_INDEX_AGE_MS, 20 * (now - startedAt));
    }

    private indexEntity(index: Map<string, string>, row: EntityRow): void {
        const id = String(row[0]);
        for (const field of [USERNAME, PHONE, NAME]) {
            const value = row[field];
            if (!value) continue;
            const key = `${field}:${value}`;
            const known = index.get(key);
            if (known !== id && this.readEntity(known)?.[field] !== value) index.set(key, id);
        }
    }
}
