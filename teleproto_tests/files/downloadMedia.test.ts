import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api, TelegramClient } from "../../teleproto";
import { MemorySession } from "../../teleproto/sessions";

const reference = { id: bigInt(1), accessHash: bigInt(1), fileReference: Buffer.alloc(1), date: 1, dcId: 2 };
const size = (type: string, bytes: number) => new Api.PhotoSize({ type, w: 1, h: 1, size: bytes });
const stripped = new Api.PhotoStrippedSize({ type: "i", bytes: Buffer.from([1, 2, 3, 4]) });
const cached = new Api.PhotoCachedSize({ type: "c", w: 1, h: 1, bytes: Buffer.from("cached") });

function serving() {
    const client = new TelegramClient(new MemorySession(), 1, "hash", {});
    vi.spyOn(client, "_getAppConfig").mockResolvedValue({});
    const asked: string[] = [];
    vi.spyOn(client._files, "run").mockImplementation(async (_kind, dcId, build) => {
        const { location } = build() as unknown as { location: Api.InputPhotoFileLocation & Api.InputPeerPhotoFileLocation };
        asked.push(`${location.className} ${location.thumbSize ?? location.photoId} dc ${dcId}`);
        return new Api.upload.File({ type: new Api.storage.FileUnknown(), mtime: 1, bytes: Buffer.from("content") }) as never;
    });
    return { client, asked };
}

test("a size of a photo is chosen by its place, its type or itself, the largest one by default", async () => {
    const { client, asked } = serving();
    const photo = new Api.Photo({ ...reference, sizes: [size("y", 900), stripped, size("m", 300), cached] });
    for (const thumb of [undefined, 2, "m", photo.sizes[0]]) await client.downloadMedia(photo as never, { thumb: thumb as number });
    expect(asked.map((location) => location.split(" ")[1])).toEqual(["y", "m", "m", "y"]);
    expect(await client.downloadMedia(photo as never, { thumb: cached })).toEqual(Buffer.from("cached"));
    expect(await client.downloadMedia(photo as never, { thumb: "none" as never })).toHaveLength(0);
});

test("a document, its thumbnail and a profile photo are asked from their data center", async () => {
    const { client, asked } = serving();
    const document = new Api.Document({ ...reference, dcId: 4, mimeType: "a/b", size: bigInt(7), attributes: [], thumbs: [size("m", 7)] });
    const user = new Api.User({ id: bigInt(5), accessHash: bigInt(1), photo: new Api.UserProfilePhoto({ photoId: bigInt(8), dcId: 5 }) });
    await client.downloadMedia(new Api.MessageMediaDocument({ document }));
    await client.downloadMedia(new Api.MessageMediaDocument({ document }), { thumb: 0 });
    await client.downloadProfilePhoto(user);
    expect([...new Set(asked)]).toEqual(["InputDocumentFileLocation  dc 4", "InputDocumentFileLocation m dc 4", "InputPeerPhotoFileLocation 8 dc 5"]);
});

test("the photo of somebody known only from a message is downloaded with the hash of that message", async () => {
    const { client } = serving();
    const photo = new Api.UserProfilePhoto({ photoId: bigInt(8), dcId: 5 });
    const build = vi.mocked(client._files.run);
    await client.downloadProfilePhoto(new Api.User({ id: bigInt(5), min: true, accessHash: bigInt(77), photo }));
    const { location } = build.mock.calls[0][2]() as unknown as { location: Api.InputPeerPhotoFileLocation };
    expect(location.peer).toMatchObject({ userId: bigInt(5), accessHash: bigInt(77) });
    await expect(client.downloadProfilePhoto(new Api.User({ id: bigInt(5), min: true, photo }))).rejects.toThrow("without accessHash");
});

test("a thumbnail of growing quality is downloaded whole, and a missing one still gives the document", async () => {
    const { client, asked } = serving();
    const progressive = new Api.PhotoSizeProgressive({ type: "y", w: 1, h: 1, sizes: [3, 7] });
    const thumbs = [progressive, size("m", 5)];
    const file = (size: number) => new Api.Document({ ...reference, mimeType: "a/b", size: bigInt(size), attributes: [], thumbs });
    const document = file(1_000_000);
    expect(await client.downloadMedia(document as never, { thumb: 1 })).toEqual(Buffer.from("content"));
    expect(await client.downloadMedia(document as never, { thumb: progressive })).toEqual(Buffer.from("content"));
    expect(await client.downloadMedia(file(7) as never, { thumb: 2 })).toEqual(Buffer.from("content"));
    expect(asked).toEqual(["InputDocumentFileLocation y dc 2", "InputDocumentFileLocation y dc 2", "InputDocumentFileLocation  dc 2"]);
    expect(document.thumbs).toEqual([progressive, thumbs[1]]);
});

test("a contact is saved as a card", async () => {
    const { client } = serving();
    const contact = { phoneNumber: "+123", firstName: "Ann", lastName: "Lee", userId: bigInt(1) };
    const made = await client.downloadMedia(new Api.MessageMediaContact({ ...contact, vcard: "" }));
    expect(String(made)).toBe("BEGIN:VCARD\r\nVERSION:4.0\r\nN:Lee;Ann;;;\r\nFN:Ann Lee\r\nTEL;TYPE=cell:+123\r\nEND:VCARD");
    expect(String(await client.downloadMedia(new Api.MessageMediaContact({ ...contact, vcard: "own" })))).toBe("own");
    const tricky = await client.downloadMedia(new Api.MessageMediaContact({ ...contact, firstName: "Ann;\nTEL:1", lastName: "", vcard: "" }));
    expect(String(tricky).split("\r\n")).toEqual(["BEGIN:VCARD", "VERSION:4.0", "N:;Ann\\;\\nTEL:1;;;", "FN:Ann\\;\\nTEL:1", "TEL;TYPE=cell:+123", "END:VCARD"]);
    const nameless = { phoneNumber: "+123", firstName: "Ann", vcard: "" } as Api.MessageMediaContact;
    expect(String(await client.downloadMedia(new Api.MessageMediaContact(nameless)))).toContain("N:;Ann;;;");
});

test("media without a file gives nothing or says why", async () => {
    const { client, asked } = serving();
    const empty = [new Api.MessageMediaPhoto({}), new Api.MessageMediaDocument({ document: new Api.DocumentEmpty({ id: bigInt(1) }) })];
    for (const media of empty) expect(await client.downloadMedia(media)).toHaveLength(0);
    expect(await client.downloadMedia(new Api.MessageMediaWebPage({ webpage: new Api.WebPage({ id: bigInt(2), url: "", displayUrl: "", hash: 0 }) }))).toBeUndefined();
    const profile = new Api.UserProfilePhoto({ photoId: bigInt(1), dcId: 2 });
    await expect(client.downloadMedia(profile as never)).rejects.toThrow("use client.downloadProfilePhoto(entity)");
    await expect(client.downloadMedia(new Api.MessageMediaEmpty())).rejects.toThrow("Cannot download media of type MessageMediaEmpty");
    expect(asked).toEqual([]);
});

test("a download canceled by its callback gives nothing, one that still waits is refused", async () => {
    const { client } = serving();
    const location = new Api.InputDocumentFileLocation({ ...reference, thumbSize: "" });
    const progressCallback = Object.assign(() => {}, { isCanceled: true });
    expect(await client.downloadFile(location, { dcId: 2, progressCallback })).toBeUndefined();
    const releases = await Promise.all(Array.from({ length: 5 }, () => client._files.acquireDownload(2, 1)));
    await expect(client.downloadFile(location, { dcId: 2, progressCallback, requestTimeout: 1 })).rejects.toThrow("Media operation aborted");
    for (const release of releases) release();
});
