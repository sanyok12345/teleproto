import type { FutureSalt } from "../../network/mtproto/clock/SaltPool";

export interface ClockReading {
    server: number;
    local: number;
}

export interface SavedDc {
    dcId: number;
    keyId: string;
    salts: FutureSalt[];
}

export interface ConnectionState {
    clock?: ClockReading;
    dcs: SavedDc[];
}

const EARLIEST_S = 1_500_000_000;
const LATEST_S = 2 ** 31;
const MAX_ABSENCE_S = 367 * 24 * 3600;
const SALT = /^-?\d{1,19}$/;

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function readClock(value: unknown): ClockReading[] {
    const { server, local } = isObject(value) ? value : {};
    if (typeof server !== "number" || typeof local !== "number") return [];
    const isPossible = server >= EARLIEST_S && server <= LATEST_S && Date.now() / 1000 - local <= MAX_ABSENCE_S;
    return isPossible ? [{ server, local }] : [];
}

function readSalt(value: unknown): FutureSalt[] {
    const [validSince, validUntil, salt] = Array.isArray(value) ? value : [];
    if (!Number.isFinite(validSince) || !Number.isFinite(validUntil) || !SALT.test(salt)) return [];
    return [{ validSince, validUntil, salt: BigInt.asIntN(64, BigInt(salt)) }];
}

function readDc([dcId, value]: [string, unknown]): SavedDc[] {
    const { keyId, salts } = isObject(value) ? value : {};
    return typeof keyId === "string" && Array.isArray(salts) ? [{ dcId: Number(dcId), keyId, salts: salts.flatMap(readSalt) }] : [];
}

export function readConnectionState(value: unknown): ConnectionState {
    const { clock, dcs } = isObject(value) ? value : {};
    return { clock: readClock(clock)[0], dcs: isObject(dcs) ? Object.entries(dcs).flatMap(readDc) : [] };
}
