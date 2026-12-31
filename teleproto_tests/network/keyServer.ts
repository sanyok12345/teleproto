import { constants, createHash, generateKeyPairSync, privateDecrypt, randomBytes } from "node:crypto";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { generateKeyDataFromNonce, readBigIntFromBuffer, toSignedLittleBuffer } from "../../teleproto/Helpers";
import { IGE } from "../../teleproto/crypto/IGE";
import { addServerKey, findServerKey, type FindServerKey, type ServerKeys } from "../../teleproto/crypto/RSA";
import Deferred from "../../teleproto/extensions/Deferred";
import type { Connection } from "../../teleproto/network/connection";
import { crypto } from "../../teleproto/platform";
import { Reader } from "../../teleproto/tl/binary/Reader";

const PQ = Buffer.from("17ed48941a08f981", "hex");
const PRIME = Buffer.from(
    "c71caeb9c6b1c9048e6c522f70f13f73980d40238e3e21c14934d037563d930f48198a0aa7c14058229493d22530f4dbfa336f6e0ac925139543aed44cce7c37" +
        "20fd51f69458705ac68cd4fe6b6b13abdc9746512969328454f18faf8c595f642477fe96bb2a941d5bcd1d4ac8cc49880708fa9b378e3c4f3a9060bee67cf9a4" +
        "a4a695811051907e162753b56b0f6b410dba74d8a84b2a14b3144e0ef1284754fd17ed950d5965b4b9dd46582db1178d169c6bc465b0d6ff9ca3928fef5b9ae4" +
        "e418fc15e83ebea0f87fa9ff5eed70050ded2849f47bf959d956850ce929851f0d8115f635b105ee2e4e15d04b2454bf6f4fadf034b10403119cd8e3b92fcc5b",
    "hex"
);
const G = 3;
/** Short, so that tests do not spend their time on arithmetic. */
const SECRET_BYTES = 32;
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });

const sha = (kind: "sha1" | "sha256", ...parts: Buffer[]) => createHash(kind).update(Buffer.concat(parts)).digest();
const padded = (data: Buffer) => Buffer.concat([data, randomBytes((16 - (data.length % 16)) % 16)]);
const toNumber = (bytes: Buffer) => BigInt(`0x${bytes.toString("hex")}`);
const toBytes = (value: bigint) => Buffer.from(value.toString(16).padStart(512, "0"), "hex");
const power = (base: bigint, exponent: Buffer) => crypto.modPow(base, toNumber(exponent), toNumber(PRIME));

type InnerData = Api.PQInnerData | Api.PQInnerDataDc | Api.PQInnerDataTempDc;

interface Exchange {
    serverNonce: bigInt.BigInteger;
    secret: Buffer;
    inner?: InnerData;
}

export interface PlainPacket {
    bytes: Buffer;
    body: Buffer;
    request: any;
}

function decryptInner(encrypted: Buffer): InnerData {
    const plain = privateDecrypt({ key: rsa.privateKey, padding: constants.RSA_NO_PADDING }, encrypted);
    const data = plain.subarray(32);
    const key = Buffer.from(plain.subarray(0, 32).map((byte, index) => byte ^ sha("sha256", data)[index]));
    return new Reader(Buffer.from(new IGE(key, Buffer.alloc(32)).decryptIge(data).subarray(0, 192)).reverse()).tgReadObject();
}

/** The other side of a key exchange. */
export class KeyServer {
    readonly packets: PlainPacket[] = [];
    readonly inner: InnerData[] = [];
    readonly keys: Buffer[] = [];
    pq = PQ;
    fingerprint!: bigInt.BigInteger;
    /** May change the numbers of the server before they are encrypted. */
    changeNumbers: (data: Api.ServerDHInnerData) => void = () => {};
    /** Sees every answer before it leaves: may delay, change or drop it. */
    onAnswer: (answer: Buffer, request: any) => Promise<Buffer | undefined> | Buffer | undefined = (answer) => answer;
    readonly findKey: FindServerKey = (offered) => findServerKey(offered, this.publicKeys);
    private readonly exchanges = new Map<string, Exchange>();

    constructor(private readonly publicKeys: ServerKeys = new Map()) {}

    static async create(publicKeys?: ServerKeys): Promise<KeyServer> {
        const server = new KeyServer(publicKeys);
        server.fingerprint = await addServerKey(rsa.publicKey.export({ type: "pkcs1", format: "pem" }) as string, server.publicKeys);
        return server;
    }

    connection(): Connection {
        const answers: Buffer[] = [];
        const closed = new Deferred<never>();
        closed.promise.catch(() => {});
        let deliver: (answer: Buffer) => void = (answer) => void answers.push(answer);
        return {
            socket: {},
            connect: async () => {},
            send: async (bytes: Buffer) => {
                const answer = await this.receive(bytes);
                if (answer) deliver(answer);
            },
            recv: () => Promise.race([closed.promise, answers.length ? answers.shift()! : new Promise<Buffer>((resolve) => (deliver = resolve))]),
            disconnect: async () => closed.reject(new Error("closed")),
            clone: () => this.connection(),
        } as unknown as Connection;
    }

    async receive(bytes: Buffer): Promise<Buffer | undefined> {
        if (bytes.readBigInt64LE(0) !== 0n) return undefined;
        const body = bytes.subarray(20);
        const request = new Reader(body).tgReadObject();
        this.packets.push({ bytes, body, request });
        const answer = await this.onAnswer((await this.answer(request)).getBytes(), request);
        return answer && Buffer.concat([Buffer.alloc(8), toSignedLittleBuffer(bigInt(Date.now()).shiftLeft(22).or(1), 8), toSignedLittleBuffer(answer.length, 4), answer]);
    }

    private async answer(request: any): Promise<{ getBytes(): Buffer }> {
        const id = `${request.nonce}`;
        const exchange = this.exchanges.get(id) ?? { serverNonce: readBigIntFromBuffer(randomBytes(16), true, true), secret: randomBytes(SECRET_BYTES) };
        this.exchanges.set(id, exchange);
        const nonces = { nonce: request.nonce, serverNonce: exchange.serverNonce };
        if (request instanceof Api.ReqPqMulti) return new Api.ResPQ({ ...nonces, pq: this.pq, serverPublicKeyFingerprints: [this.fingerprint] });
        if (request instanceof Api.ReqDHParams) {
            exchange.inner = decryptInner(request.encryptedData);
            this.inner.push(exchange.inner);
            const gA = toBytes(power(BigInt(G), exchange.secret));
            const numbers = new Api.ServerDHInnerData({ ...nonces, g: G, dhPrime: PRIME, gA, serverTime: Math.floor(Date.now() / 1000) });
            this.changeNumbers(numbers);
            const data = numbers.getBytes();
            return new Api.ServerDHParamsOk({ ...nonces, encryptedAnswer: (await this.aes(exchange)).encryptIge(padded(Buffer.concat([sha("sha1", data), data]))) });
        }
        const data = (await this.aes(exchange)).decryptIge(request.encryptedData).subarray(20);
        const key = toBytes(power(toNumber((new Reader(data).tgReadObject() as Api.ClientDHInnerData).gB), exchange.secret));
        this.keys.push(key);
        const hash = sha("sha1", toSignedLittleBuffer(exchange.inner!.newNonce, 32), Buffer.from([1]), sha("sha1", key).subarray(0, 8));
        return new Api.DhGenOk({ ...nonces, newNonceHash1: readBigIntFromBuffer(hash.subarray(4, 20), true, true) });
    }

    private async aes({ serverNonce, inner }: Exchange): Promise<IGE> {
        const { key, iv } = await generateKeyDataFromNonce(serverNonce, inner!.newNonce);
        return new IGE(key, iv);
    }
}
