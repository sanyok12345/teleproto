import type { SavedSalt, SavedSalts } from "../mtproto/SaltPool";
import type { ClockReading } from "../mtproto/ServerClock";

export interface ConnectionState {
    clock?: ClockReading;
    dcs: Record<string, SavedSalts>;
}

const SALT = /^-?\d{1,19}$/;

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

function isSalt(value: unknown): value is SavedSalt {
    return Array.isArray(value) && Number.isFinite(value[0]) && Number.isFinite(value[1]) && SALT.test(value[2]);
}

function readClock(value: unknown): ClockReading | undefined {
    const { server, local } = isObject(value) ? value : {};
    return Number.isFinite(server) && Number.isFinite(local) ? { server: Number(server), local: Number(local) } : undefined;
}

function readDc([dcId, value]: [string, unknown]): [string, SavedSalts][] {
    const { keyId, salts } = isObject(value) ? value : {};
    return typeof keyId === "string" && Array.isArray(salts) ? [[dcId, { keyId, salts: salts.filter(isSalt) }]] : [];
}

export function readConnectionState(value: unknown): ConnectionState {
    const { clock, dcs } = isObject(value) ? value : {};
    return { clock: readClock(clock), dcs: Object.fromEntries(isObject(dcs) ? Object.entries(dcs).flatMap(readDc) : []) };
}
