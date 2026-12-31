import { getEventListeners } from "node:events";
import { expect, test } from "vitest";
import { DownloadPlaces, type DownloadPlace } from "../../teleproto/client/files/download/DownloadPlaces";
import { MediaAbortError } from "../../teleproto/errors";

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

test("no more downloads run at once than there are places, and the next one gets the place that is given back", async () => {
    const places = new DownloadPlaces();
    const started: string[] = [];
    const take = (name: string) => places.take("small", 2).then((place) => (started.push(name), place));
    const [first] = await Promise.all([take("1"), take("2")]);
    const others = [take("3"), take("4")];
    await turn();
    expect(started).toEqual(["1", "2"]);
    first.give();
    first.give();
    await turn();
    expect(started).toEqual(["1", "2", "3"]);
    (await others[0]).give();
    await others[1];
    expect((await places.take("large", 1)) !== undefined).toBe(true);
});

test("a download that pauses lets another one in and takes its place again later", async () => {
    const places = new DownloadPlaces();
    const reader = await places.take("small", 1);
    let next: DownloadPlace | undefined;
    void places.take("small", 1).then((place) => (next = place));
    reader.give();
    await turn();
    expect(next).toBeDefined();
    reader.take();
    next!.give();
    let last = false;
    void places.take("small", 1).then(() => (last = true));
    await turn();
    expect(last).toBe(false);
    reader.give();
    await turn();
    expect(last).toBe(true);
});

test("a download cancelled while it waits takes no place and leaves no listener", async () => {
    const places = new DownloadPlaces();
    const first = await places.take("small", 1);
    const controller = new AbortController();
    const cancelled = expect(places.take("small", 1, controller.signal)).rejects.toThrow(MediaAbortError);
    controller.abort();
    await cancelled;
    await expect(places.take("small", 1, controller.signal)).rejects.toThrow(MediaAbortError);
    first.give();
    await places.take("small", 1);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
});
