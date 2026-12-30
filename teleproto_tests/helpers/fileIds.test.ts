import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { packBotFileId, resolveBotFileId } from "../../teleproto/Utils";

const id = bigInt("7123456789123456789");
const accessHash = bigInt("-3555555555555555555");
const fileReference = Buffer.from("52367a6622b19f08825e915fad80c542ad4f4c34dbcebad9f5", "hex");

test.each([
    ["document", "BQACAgQAAxlSNnpmIrGfCIJekV-tgMVCrU9MNNvOutn1AAIVX4xANZrbYh3H8XMPIajONAQ", Api.InputDocument],
    ["photo", "AgACAgIAAxlSNnpmIrGfCIJekV-tgMVCrU9MNNvOutn1AAIVX4xANZrbYh3H8XMPIajOAQADAgADeQADNAQ", Api.InputPhoto],
    ["photo to be seen once", "FgACAgIAAxlSNnpmIrGfCIJekV-tgMVCrU9MNNvOutn1AAIVX4xANZrbYh3H8XMPIajOAQADFgADeQADNAQ", Api.InputPhoto],
] as const)("a file_id of the Bot API gives the %s with its reference", (_, fileId, Type) => {
    expect(resolveBotFileId(fileId)).toEqual(new Type({ id, accessHash, fileReference }));
});

test("an old file_id without a reference is still read", () => {
    expect(resolveBotFileId("CAADAQADegAD997LEUiQZafDlhIeAg")).toEqual(
        new Api.InputDocument({
            id: bigInt("1282363671355326586"),
            accessHash: bigInt("2166960137789870152"),
            fileReference: Buffer.alloc(0),
        })
    );
});

test("what packBotFileId wrote is still read, with references of any length", () => {
    expect(resolveBotFileId("BQACAQAEGVI2emYisZ8Igl6RX62AxUKtT0w028662fUVX4xANZrbYh3H8XMPIajO")).toEqual(
        new Api.InputDocument({ id, accessHash, fileReference })
    );
    for (const length of [0, 1, 25, 33, 255]) {
        const media = new Api.InputDocument({ id, accessHash, fileReference: Buffer.alloc(length, 7) });
        expect(resolveBotFileId(packBotFileId(media)!)).toEqual(media);
    }
});

test.each([
    ["the ID of a web page", "AgACAQQAAx9odHRwczovL2V4YW1wbGUuY29tL3BpY3R1cmUuanBnHcfxcw8hqM40BA"],
    ["the ID of a web page with a reference", "AgACAwQAAxlSNnpmIrGfCIJekV-tgMVCrU9MNNvOutn1AAIfaHR0cHM6Ly9leGFtcGxlLmNvbS9waWN0dXJlLmpwZx3H8XMPIajONAQ"],
    ["an ID of an unknown version", "BQACAgQAAxlSNnpmIrGfCIJekV-tgMVCrU9MNNvOutn1AAIVX4xANZrbYh3H8XMPIajONAk"],
    ["a cut ID", "BQACAgQAAxlSNnpm"],
    ["a file name", "IMG_123456789_final_version_987654321.jpg"],
    ["a user name", "durov"],
    ["an empty string", ""],
])("%s gives nothing", (_, text) => {
    expect(resolveBotFileId(text)).toBeUndefined();
});
