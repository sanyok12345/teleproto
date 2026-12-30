import { expect, test } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { File } from "../../teleproto/tl/custom/file";

const document = (...attributes: Api.TypeDocumentAttribute[]) =>
    new File(new Api.Document({ id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, mimeType: "a/b", size: bigInt(9), dcId: 1, attributes }));
const name = new Api.DocumentAttributeFilename({ fileName: "a" });

test.each<[string, File, unknown[]]>([
    ["video", document(name, new Api.DocumentAttributeVideo({ duration: 7.5, w: 640, h: 480 })), ["a", 640, 480, 7.5]],
    ["picture", document(new Api.DocumentAttributeImageSize({ w: 20, h: 10 }), name), ["a", 20, 10, undefined]],
    ["song", document(new Api.DocumentAttributeAudio({ duration: 60 })), [undefined, undefined, undefined, 60]],
    ["text", document(), [undefined, undefined, undefined, undefined]],
])("the size and duration of a %s", (_, { name, width, height, duration }, expected) => {
    expect([name, width, height, duration]).toEqual(expected);
});
