import bigInt from "big-integer";
import type { AuthKey } from "../../../crypto/AuthKey";
import type { FindServerKey } from "../../../crypto/RSA";
import { SecurityError } from "../../../errors";
import { generateKeyDataFromNonce, generateRandomBytes, readBigIntFromBuffer, sha1 } from "../../../Helpers";
import { Buffer } from "../../../platform";
import { toNativeBigInt } from "../../../platform/bigInt";
import { Api } from "../../../tl";
import { encryptInnerData, factorize, makeSecret, readHashed, withAes } from "./exchangeCrypto";

const PQ_WITHIN_MS = 6_000;
const DH_PARAMS_WITHIN_MS = 8_000;
export const EXCHANGE_WITHIN_MS = 10_000;

export interface AuthKeyParams {
    dc: number;
    expiresIn?: number;
}

export interface AuthKeyExchangeResult {
    authKey: AuthKey;
    timeOffset: number;
    serverSalt: bigInt.BigInteger;
    expiresAt?: number;
}

export interface Question {
    request: Api.AnyRequest;
    answerWithinMs: number;
}

type Nonces = Pick<Api.ResPQ, "nonce" | "serverNonce">;

function checkNonces(answer: Nonces, { nonce, serverNonce }: Nonces) {
    if (answer.nonce.neq(nonce)) throw new SecurityError("Invalid nonce from server");
    if (answer.serverNonce.neq(serverNonce)) throw new SecurityError("Invalid server nonce from server");
}

function innerData(fields: ConstructorParameters<typeof Api.PQInnerData>[0], params?: AuthKeyParams): Buffer {
    if (!params) return new Api.PQInnerData(fields).getBytes();
    const { dc, expiresIn } = params;
    if (expiresIn === undefined) return new Api.PQInnerDataDc({ ...fields, dc }).getBytes();
    return new Api.PQInnerDataTempDc({ ...fields, dc, expiresIn }).getBytes();
}

export async function* exchangeKey(findKey: FindServerKey, params?: AuthKeyParams): AsyncGenerator<Question, AuthKeyExchangeResult, unknown> {
    const nonce = readBigIntFromBuffer(generateRandomBytes(16), true, true);
    const resPQ = yield { request: new Api.ReqPqMulti({ nonce }), answerWithinMs: PQ_WITHIN_MS };
    if (!(resPQ instanceof Api.ResPQ)) throw new SecurityError(`Step 1 answer was ${resPQ}`);
    if (resPQ.nonce.neq(nonce)) throw new SecurityError("Step 1 invalid nonce from server");
    const nonces = { nonce, serverNonce: resPQ.serverNonce };
    const serverKey = await findKey(resPQ.serverPublicKeyFingerprints);
    if (!serverKey) throw new SecurityError("Could not find a valid key for fingerprints");

    const { p, q } = factorize(resPQ.pq);
    const newNonce = readBigIntFromBuffer(generateRandomBytes(32), true, true);
    const encryptedData = await encryptInnerData(innerData({ pq: resPQ.pq, p, q, ...nonces, newNonce }, params), serverKey);
    const askedAt = performance.now();
    const request = new Api.ReqDHParams({ ...nonces, p, q, publicKeyFingerprint: serverKey.fingerprint, encryptedData });
    const dhParams = yield { request, answerWithinMs: DH_PARAMS_WITHIN_MS };
    const { inner, key, iv } = await openDhParams(dhParams, nonces, newNonce);
    const timeOffset = inner.serverTime - Date.now() / 1000;
    const expiresAt = params?.expiresIn && inner.serverTime + params.expiresIn - (performance.now() - askedAt) / 1000;

    const { authKey, gB } = await makeSecret(inner);
    const clientInner = new Api.ClientDHInnerData({ ...nonces, retryId: bigInt.zero, gB }).getBytes();
    const hashed = Buffer.concat([await sha1(clientInner), clientInner]);
    const ourHalf = withAes(key, iv, (ige) => ige.encryptIge(hashed));
    const verdict = yield { request: new Api.SetClientDHParams({ ...nonces, encryptedData: ourHalf }), answerWithinMs: EXCHANGE_WITHIN_MS };
    if (!(verdict instanceof Api.DhGenOk)) throw new Error(`Answer was ${verdict}`);
    checkNonces(verdict, nonces);
    if (verdict.newNonceHash1.neq(await authKey.calcNewNonceHash(newNonce, 1))) throw new SecurityError("Invalid new nonce hash");
    const serverSalt = bigInt(BigInt.asIntN(64, toNativeBigInt(newNonce) ^ toNativeBigInt(resPQ.serverNonce)));
    return { authKey, timeOffset, serverSalt, expiresAt };
}

async function openDhParams(answer: unknown, nonces: Nonces, newNonce: bigInt.BigInteger) {
    if (!(answer instanceof Api.ServerDHParamsOk)) throw new Error(`Answer was ${answer}`);
    checkNonces(answer, nonces);
    const { key, iv } = await generateKeyDataFromNonce(nonces.serverNonce, newNonce);
    const inner = await readHashed(withAes(key, iv, (ige) => ige.decryptIge(answer.encryptedAnswer)));
    if (!(inner instanceof Api.ServerDHInnerData)) throw new Error(`Answer was ${inner}`);
    checkNonces(inner, nonces);
    return { inner, key, iv };
}
