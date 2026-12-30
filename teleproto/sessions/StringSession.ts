import { MemorySession, type MemorySessionOptions } from "./Memory";
import { Reader } from "../tl/binary/Reader";
import { AuthKey } from "../crypto/AuthKey";
import { Buffer } from "../platform";

const CURRENT_VERSION = "1";
const IPV4_SESSION_LENGTH = 352;
const MAX_ADDRESS_LENGTH = 100;

function readIpV4(reader: Reader): string {
    return reader.read(4).join(".");
}

function readIpV6(reader: Reader): string {
    const groups = reader.read(16).toString("hex").match(/.{4}/g)!;
    return groups
        .map((group) => group.replace(/^0+/, ""))
        .join(":")
        .replace(/:{2,}/g, "::");
}

function readAddress(reader: Reader): string {
    const length = reader.read(2).readUInt16BE(0);
    if (length <= MAX_ADDRESS_LENGTH) return reader.read(length).toString();
    reader.offset -= 2;
    return readIpV6(reader);
}

function uint16(value: number): Buffer {
    const bytes = Buffer.alloc(2);
    bytes.writeUInt16BE(value, 0);
    return bytes;
}

/**
 * Session that is saved as a string, for when you don't want to create any files.
 *
 * The string contains only what is needed to connect and to sign in: the data center, its address and the auth key.
 * To store it in another form, assign your own functions to `StringSession.encode` and `StringSession.decode`.
 */
export class StringSession extends MemorySession {
    _key?: Buffer;
    private _loaded = false;

    /**
     * @param session - The string returned by `session.save()`. Omit it to start a new session.
     */
    constructor(session?: string, options?: MemorySessionOptions) {
        super(options);
        if (!session) return;
        if (session[0] !== CURRENT_VERSION) {
            throw new Error("Not a valid string");
        }
        const encoded = session.slice(1);
        const reader = new Reader(StringSession.decode(encoded));
        this._dcId = reader.readByte();
        this._serverAddress = encoded.length === IPV4_SESSION_LENGTH ? readIpV4(reader) : readAddress(reader);
        this._port = reader.read(2).readUInt16BE(0);
        const key = reader.read(-1);
        this._key = Buffer.alloc(key.length, key);
    }

    static encode(x: Buffer) {
        return x.toString("base64");
    }

    static decode(x: string): Buffer {
        return Buffer.from(x, "base64");
    }

    async load() {
        if (this._loaded) return;
        this._loaded = true;
        if (this._key) {
            this._authKey = new AuthKey();
            await this._authKey.setKey(this._key);
        }
    }

    delete() {
        this._loaded = false;
        this._key = undefined;
        super.delete();
    }

    save() {
        const { serverAddress, port } = this;
        const key = this.authKey?.getKey();
        if (!key || !serverAddress || !port) return "";
        const dcId = Buffer.from([this.dcId]);
        const address = Buffer.from(serverAddress);
        const session = Buffer.concat([dcId, uint16(address.length), address, uint16(port), key]);
        return CURRENT_VERSION + StringSession.encode(session);
    }
}
