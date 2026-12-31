import { generateRandomBytes } from "../../../Helpers";
import { Buffer, crypto, system } from "../../../platform";

export const RANDOM_OFFSET = 11;
export const RANDOM_LENGTH = 32;

export function u16(value: number): Buffer {
    return Buffer.from([value >> 8, value & 0xff]);
}

function hex(value: string): Buffer {
    return Buffer.from(value, "hex");
}

function scope(...parts: Buffer[]): Buffer {
    const body = Buffer.concat(parts);
    return Buffer.concat([u16(body.length), body]);
}

function extension(type: number, ...body: Buffer[]): Buffer {
    return Buffer.concat([u16(type), scope(...body)]);
}

function shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
}

function oncePerProcess<T>(pick: () => T): () => T {
    let picked: { value: T } | undefined;
    return () => (picked ??= { value: pick() }).value;
}

function oneOf<T>(...values: T[]): T {
    return values[crypto.randomInt(values.length)];
}

function greaseValues(): Buffer[] {
    const grease = generateRandomBytes(7);
    for (let i = 0; i < grease.length; i++) grease[i] = (grease[i] & 0xf0) + 0x0a;
    for (let i = 1; i < grease.length; i += 2) {
        if (grease[i] === grease[i - 1]) grease[i] ^= 0x10;
    }
    return Array.from(grease, (value) => Buffer.from([value, value]));
}

function mlKem768Key(): Buffer {
    const key = Buffer.alloc(384 * 3 + 32);
    for (let i = 0; i < 384; i++) {
        const a = crypto.randomInt(3329);
        const b = crypto.randomInt(3329);
        key[i * 3] = a & 0xff;
        key[i * 3 + 1] = (a >> 8) + ((b & 0x0f) << 4);
        key[i * 3 + 2] = b >> 4;
    }
    generateRandomBytes(32).copy(key, 384 * 3);
    return key;
}

const serverName = (domain: Buffer) => extension(0x0000, scope(hex("00"), scope(domain)));
const supportedGroups = (grease: Buffer, groups: string) => extension(0x000a, scope(grease, hex(groups)));
const supportedVersions = (grease: Buffer) => extension(0x002b, hex("06"), grease, hex("03040303"));
const keyShare = (grease: Buffer) =>
    extension(
        0x0033,
        scope(grease, hex("000100"), hex("11ec04c0"), mlKem768Key(), crypto.x25519PublicKey(), hex("001d0020"), crypto.x25519PublicKey())
    );

const darwinSuites = oncePerProcess(() =>
    oneOf(
        "130213011303c02cc030c02bcca9c02fcca8c00ac009c014c013",
        "130213031301c02cc02bcca9c030c02fcca8c00ac009c014c013009d009c0035002fc008c012000a"
    )
);
const darwinProtocols = oncePerProcess(() => oneOf("08687474702f312e31", "02683208687474702f312e31"));
const echPayloadLength = oncePerProcess(() => oneOf(144, 176, 208, 240));

const darwinExtensions = (domain: Buffer, grease: Buffer[]) => [
    serverName(domain),
    extension(0x0017),
    extension(0xff01, hex("00")),
    supportedGroups(grease[4], "11ec001d001700180019"),
    extension(0x000b, hex("0100")),
    extension(0x0010, scope(hex(darwinProtocols()))),
    extension(0x0005, hex("0100000000")),
    extension(0x000d, scope(hex("0403080404010503080508050501080606010201"))),
    extension(0x0012),
    keyShare(grease[4]),
    extension(0x002d, hex("0101")),
    supportedVersions(grease[6]),
    extension(0x001b, hex("020001")),
];

const commonExtensions = (domain: Buffer, grease: Buffer[]) =>
    shuffle([
        serverName(domain),
        extension(0x0005, hex("0100000000")),
        supportedGroups(grease[4], "11ec001d00170018"),
        extension(0x000b, hex("0100")),
        extension(0x000d, scope(hex("09040905090604030804040105030805050108060601"))),
        extension(0x0010, scope(hex("02683208687474702f312e31"))),
        extension(0x0012),
        extension(0x0017),
        extension(0x001b, hex("020002")),
        extension(0x0023),
        supportedVersions(grease[6]),
        extension(0x002d, hex("0101")),
        keyShare(grease[4]),
        extension(0x44cd, hex("0003026832")),
        extension(
            0xfe0d,
            hex("0000010001"),
            generateRandomBytes(1),
            scope(crypto.x25519PublicKey()),
            scope(generateRandomBytes(echPayloadLength()))
        ),
        extension(0xff01, hex("00")),
    ]);

const COMMON_SUITES = "130113021303c02bc02fc02cc030cca9cca8c013c014009c009d002f0035";

export function buildClientHello(domain: Buffer): Buffer {
    const grease = greaseValues();
    const [suites, extensions] = system.isDarwin()
        ? [darwinSuites(), darwinExtensions(domain, grease)]
        : [COMMON_SUITES, commonExtensions(domain, grease)];
    const body = scope(
        hex("0303"),
        Buffer.alloc(RANDOM_LENGTH),
        hex("20"),
        generateRandomBytes(32),
        scope(grease[0], hex(suites)),
        hex("0100"),
        scope(grease[2], hex("0000"), ...extensions, grease[3], hex("000100"))
    );
    return Buffer.concat([hex("160301"), scope(hex("0100"), body)]);
}
