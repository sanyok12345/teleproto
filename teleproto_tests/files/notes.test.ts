import { expect, test } from "vitest";
import { Api } from "../../teleproto";
import { getAttributes } from "../../teleproto/Utils";
import { CustomFile } from "../../teleproto/client/methods/uploads";

const describe = (name: string, options: Parameters<typeof getAttributes>[1]) => {
    const { attrs, mimeType } = getAttributes(new CustomFile(name, 1, "", Buffer.alloc(1)), options);
    const audio = attrs.find((attribute) => attribute instanceof Api.DocumentAttributeAudio);
    const video = attrs.find((attribute) => attribute instanceof Api.DocumentAttributeVideo);
    return [mimeType, !!audio?.voice, !!video?.roundMessage];
};

test("bytes without a telling name are sent as the note they are said to be", () => {
    for (const name of ["unnamed", "voice.1"]) {
        expect(describe(name, { voiceNote: true })).toEqual(["audio/ogg", true, false]);
        expect(describe(name, { videoNote: true })).toEqual(["video/mp4", true, true]);
        expect(describe(name, {})).toEqual(["application/octet-stream", false, false]);
    }
});

test("a known type wins over the wish for a note", () => {
    expect(describe("a.mp3", { voiceNote: true })).toEqual(["audio/mpeg", true, false]);
    expect(describe("a.pdf", { voiceNote: true })).toEqual(["application/pdf", false, false]);
    expect(describe("a.mp4", { voiceNote: true })).toEqual(["video/mp4", false, false]);
});
