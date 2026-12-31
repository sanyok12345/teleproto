import { getEventListeners } from "node:events";
import { expect, test } from "vitest";
import { Semaphore } from "../../teleproto/extensions/Semaphore";

const turn = () => new Promise((resolve) => setImmediate(resolve));

function tasks(places: number) {
    const semaphore = new Semaphore(places);
    const started: string[] = [];
    const end = new Map<string, (error?: Error) => void>();
    const run = (name: string, signal?: AbortSignal) =>
        semaphore.run(() => {
            started.push(name);
            return new Promise<string>((resolve, reject) => end.set(name, (error) => (error ? reject(error) : resolve(name))));
        }, signal);
    return { started, run, end: (name: string, error?: Error) => end.get(name)!(error) };
}

test("the tasks that wait start one after another, whether the ones before succeed or fail", async () => {
    const { started, run, end } = tasks(2);
    const [first, second, third, fourth] = ["a", "b", "c", "d"].map((name) => run(name));
    await turn();
    expect(started).toEqual(["a", "b"]);
    end("a", new Error("failed"));
    await expect(first).rejects.toThrow("failed");
    await turn();
    expect(started).toEqual(["a", "b", "c"]);
    for (const name of ["b", "c"]) end(name);
    await turn();
    end("d");
    expect([started, await second, await third, await fourth]).toEqual([["a", "b", "c", "d"], "b", "c", "d"]);
});

test("a task that is not wanted any more gives up its place in the row", async () => {
    const { started, run, end } = tasks(1);
    const controller = new AbortController();
    const first = run("a");
    const unwanted = run("b", controller.signal);
    const last = run("c", controller.signal);
    unwanted.catch(() => {});
    last.catch(() => {});
    controller.abort(new Error("enough"));
    await expect(unwanted).rejects.toThrow("enough");
    await expect(run("d", controller.signal)).rejects.toThrow("enough");
    end("a");
    await first;
    const next = run("e", new AbortController().signal);
    await turn();
    end("e");
    expect([await next, started]).toEqual(["e", ["a", "e"]]);
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
});
