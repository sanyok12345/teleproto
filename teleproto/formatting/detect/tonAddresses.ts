import type { TextRange } from "../model";
import { codePoints, isAsciiAlphanumeric, skipForward } from "./characters";

const ADDRESS_LENGTH = 48;
const BASE64_SYMBOLS = codePoints("+/-_");
const STANDARD_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function isBase64Character(code: number): boolean {
    return isAsciiAlphanumeric(code) || BASE64_SYMBOLS.has(code);
}

function decodeBase64(text: string, alphabet: string): Uint8Array | undefined {
    const bytes = new Uint8Array((text.length / 4) * 3);
    for (let index = 0; index < text.length; index += 4) {
        let value = 0;
        for (const character of text.slice(index, index + 4)) {
            const digit = alphabet.indexOf(character);
            if (digit < 0) return undefined;
            value = (value << 6) | digit;
        }
        bytes.set([value >> 16, (value >> 8) & 0xff, value & 0xff], (index / 4) * 3);
    }
    return bytes;
}

function crc16(bytes: Uint8Array): number {
    let crc = 0;
    for (const byte of bytes) {
        crc ^= byte << 8;
        for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
    }
    return crc;
}

function isTonAddress(address: string): boolean {
    if (address.length !== ADDRESS_LENGTH) return false;
    const bytes = decodeBase64(address, URL_ALPHABET) ?? decodeBase64(address, STANDARD_ALPHABET);
    if (!bytes) return false;
    return crc16(bytes.subarray(0, 34)) === ((bytes[34] << 8) | bytes[35]) && (bytes[0] & 0x3f) === 0x11;
}

export function findTonAddresses(text: string): TextRange[] {
    const addresses: TextRange[] = [];
    for (let position = 0; ; ) {
        const begin = skipForward(text, position, (code) => !isBase64Character(code));
        if (begin === text.length) return addresses;
        position = skipForward(text, begin, isBase64Character);
        if (isTonAddress(text.slice(begin, position))) addresses.push({ offset: begin, length: position - begin });
    }
}
